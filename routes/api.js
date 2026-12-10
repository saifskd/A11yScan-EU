import crypto from 'node:crypto';
import express from 'express';
import { config, getEnvStatus } from '../services/config.js';
import {
  addScan,
  countUserScansThisMonth,
  findOrCreateUserByEmail,
  getScanById,
  getScansByUser,
} from '../services/store.js';
import { fetchPageHtml, runAxeAudit } from '../services/scanner.js';
import { explainViolationsWithGemini } from '../services/gemini.js';
import {
  createBillingPortalSession,
  createMeteredCheckoutSession,
  getUpcomingInvoiceEstimate,
  sendScanMeterEvent,
  sendSimulatedUsageBatch,
  syncCheckoutSessionForUser,
} from '../services/stripe.js';
import { clearSessionCookie, requireUser, setSessionCookie } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

const router = express.Router();
const scanLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    subscriptionStatus: user.subscriptionStatus,
    hasStripeCustomer: Boolean(user.stripeCustomerId),
    hasSubscription: Boolean(user.stripeSubscriptionId),
    simulatedPagesThisMonth: user.simulatedPagesThisMonth || 0,
    createdAt: user.createdAt,
  };
}

function estimateTieredBillCents(totalPages) {
  const firstTierPages = Math.min(totalPages, 100);
  const secondTierPages = Math.max(0, totalPages - 100);
  return firstTierPages * 5 + secondTierPages * 3;
}

router.get('/health', (_req, res) => {
  const envStatus = getEnvStatus();
  res.json({
    ok: true,
    service: 'a11yscan-eu',
    envReady: envStatus.ready,
    missingRequired: envStatus.missingRequired,
  });
});

router.get('/config', (_req, res) => {
  const envStatus = getEnvStatus();
  res.json({
    publishableKey: config.stripePublishableKey || null,
    meterEventName: config.stripeMeterEventName,
    pricing: {
      currency: 'USD',
      tier1Limit: 100,
      tier1UnitCents: 5,
      tier2UnitCents: 3,
    },
    status: {
      geminiConfigured: envStatus.geminiConfigured,
      stripeConfigured: envStatus.stripeConfigured,
      webhookConfigured: envStatus.webhookConfigured,
      missingRequired: envStatus.missingRequired,
    },
  });
});

router.post('/auth/session', async (req, res, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email.length > 160 || !EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Please provide a valid test or work email address.' });
    }

    const user = await findOrCreateUserByEmail(email);
    await setSessionCookie(res, user.id);
    return res.json({ user: sanitizeUser(user) });
  } catch (err) {
    return next(err);
  }
});

router.get('/auth/me', (req, res) => {
  res.json({ user: sanitizeUser(req.user) });
});

router.post('/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.post('/checkout', requireUser, async (req, res, next) => {
  try {
    const session = await createMeteredCheckoutSession(req.user);
    return res.json({ url: session.url, sessionId: session.id });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/checkout/sync', requireUser, async (req, res, next) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (!sessionId || !sessionId.startsWith('cs_')) {
      return res.status(400).json({ error: 'Invalid Checkout Session ID.' });
    }
    const updatedUser = await syncCheckoutSessionForUser(sessionId, req.user);
    return res.json({ user: sanitizeUser(updatedUser) });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/portal', requireUser, async (req, res) => {
  try {
    const portalSession = await createBillingPortalSession(req.user);
    return res.json({ url: portalSession.url });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.get('/usage', requireUser, async (req, res, next) => {
  try {
    const realScansThisMonth = await countUserScansThisMonth(req.user.id);
    const simulatedPages = req.user.simulatedPagesThisMonth || 0;
    const localTotalPages = realScansThisMonth + simulatedPages;
    const upcomingInvoice = await getUpcomingInvoiceEstimate(req.user);

    const stripeHasQuantity =
      upcomingInvoice && !upcomingInvoice.unavailableReason && typeof upcomingInvoice.meteredQuantity === 'number';
    const pagesThisMonth = stripeHasQuantity && upcomingInvoice.meteredQuantity > 0
      ? Math.max(upcomingInvoice.meteredQuantity, localTotalPages)
      : localTotalPages;

    const fallbackEstimateCents = estimateTieredBillCents(pagesThisMonth);

    res.json({
      pagesScannedThisMonth: pagesThisMonth,
      realScansThisMonth,
      simulatedPagesThisMonth: simulatedPages,
      subscriptionStatus: req.user.subscriptionStatus,
      estimatedBillCents:
        upcomingInvoice && !upcomingInvoice.unavailableReason && typeof upcomingInvoice.amountDueCents === 'number'
          ? upcomingInvoice.amountDueCents
          : fallbackEstimateCents,
      currency: upcomingInvoice?.currency || 'USD',
      upcomingInvoice,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/simulate-usage', requireUser, async (req, res) => {
  try {
    if (req.user.subscriptionStatus !== 'active') {
      return res.status(402).json({
        error: 'Subscribe first before sending simulated metered usage to Stripe.',
        code: 'SUBSCRIPTION_REQUIRED',
      });
    }
    const result = await sendSimulatedUsageBatch(req.user, [1200, 800]);
    return res.json({
      simulated: true,
      label: 'Simulated usage',
      addedPages: result.addedPages,
      events: result.events,
      user: sanitizeUser(result.user),
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/scan', requireUser, scanLimiter, async (req, res) => {
  const status = req.user.subscriptionStatus;
  if (status === 'past_due') {
    return res.status(402).json({
      error: 'Your payment is past due. Update your card in Manage billing to resume scanning.',
      code: 'PAYMENT_PAST_DUE',
      subscriptionStatus: status,
    });
  }
  if (status !== 'active') {
    return res.status(402).json({
      error: 'An active metered subscription is required before scanning pages. Subscribe in test mode to start.',
      code: 'SUBSCRIPTION_REQUIRED',
      subscriptionStatus: status,
    });
  }

  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const rawHtml = typeof req.body?.html === 'string' ? req.body.html.trim() : '';

  if (!rawUrl && !rawHtml) {
    return res.status(400).json({ error: 'Please provide either a page URL or pasted HTML to scan.' });
  }
  if (rawUrl && rawUrl.length > 2048) {
    return res.status(400).json({ error: 'URL must be 2048 characters or fewer.' });
  }
  if (rawHtml && Buffer.byteLength(rawHtml, 'utf8') > 2 * 1024 * 1024) {
    return res.status(400).json({ error: 'Pasted HTML must be 2 MB or smaller.' });
  }

  let targetUrl = 'pasted-html';
  let sourceType = 'html';
  let htmlContent = rawHtml;

  try {
    if (rawUrl) {
      sourceType = 'url';
      const fetched = await fetchPageHtml(rawUrl);
      targetUrl = fetched.finalUrl;
      htmlContent = fetched.html;
    }

    const audit = await runAxeAudit(htmlContent, sourceType === 'url' ? targetUrl : 'https://pasted-page.example/');
    const aiResult = await explainViolationsWithGemini(audit.violations, targetUrl);

    const scanId = `scan_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    let meterEventSent = false;
    let meterEventId = null;
    let meterError = null;

    try {
      const meterRes = await sendScanMeterEvent({
        stripeCustomerId: req.user.stripeCustomerId,
        value: 1,
        identifier: scanId,
      });
      meterEventSent = true;
      meterEventId = meterRes?.identifier || scanId;
    } catch (stripeErr) {
      meterError = stripeErr.message;
      console.error(`[METER ERROR] Scan ${scanId}: ${stripeErr.message}`);
    }

    const scanRecord = {
      id: scanId,
      userId: req.user.id,
      targetUrl,
      sourceType,
      pageTitle: audit.pageTitle,
      score: audit.score,
      counts: audit.counts,
      violationsCount: audit.violations.length,
      issues: aiResult.issues,
      geminiUsed: aiResult.geminiUsed,
      geminiFallbackReason: aiResult.geminiFallbackReason,
      billablePages: 1,
      meterEventSent,
      meterEventId,
      meterError,
      createdAt: new Date().toISOString(),
    };

    await addScan(scanRecord);
    return res.json({ scan: scanRecord });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Scan failed.' });
  }
});

router.get('/scans', requireUser, async (req, res, next) => {
  try {
    const scans = await getScansByUser(req.user.id);
    const summaries = scans.map((s) => ({
      id: s.id,
      targetUrl: s.targetUrl,
      sourceType: s.sourceType,
      pageTitle: s.pageTitle,
      score: s.score,
      counts: s.counts,
      violationsCount: s.violationsCount,
      geminiUsed: s.geminiUsed,
      meterEventSent: s.meterEventSent,
      createdAt: s.createdAt,
    }));
    res.json({ scans: summaries });
  } catch (err) {
    next(err);
  }
});

router.get('/scans/:id', requireUser, async (req, res, next) => {
  try {
    const scan = await getScanById(req.params.id, req.user.id);
    if (!scan) {
      return res.status(404).json({ error: 'Scan report not found.' });
    }
    return res.json({ scan });
  } catch (err) {
    return next(err);
  }
});

export default router;
