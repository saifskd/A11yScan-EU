import Stripe from 'stripe';
import { config } from './config.js';
import { updateUser } from './store.js';

let stripeClient = null;

export function getStripeClient() {
  if (!config.stripeSecretKey) {
    throw new Error('Stripe is not configured. Please set STRIPE_SECRET_KEY in .env.');
  }
  if (!stripeClient) {
    stripeClient = new Stripe(config.stripeSecretKey);
  }
  return stripeClient;
}

export async function ensureStripeCustomer(user) {
  const stripe = getStripeClient();
  if (user.stripeCustomerId) {
    return user.stripeCustomerId;
  }
  const customer = await stripe.customers.create({
    email: user.email,
    metadata: {
      appUserId: user.id,
    },
  });
  await updateUser(user.id, { stripeCustomerId: customer.id });
  return customer.id;
}

export async function createMeteredCheckoutSession(user) {
  if (!config.stripePriceId) {
    throw new Error('STRIPE_PRICE_ID is not configured in .env.');
  }
  const stripe = getStripeClient();
  const customerId = await ensureStripeCustomer(user);

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [
      {
        price: config.stripePriceId,
      },
    ],
    success_url: `${config.appBaseUrl}/dashboard.html?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.appBaseUrl}/dashboard.html?checkout=canceled`,
    client_reference_id: user.id,
    metadata: {
      appUserId: user.id,
    },
    subscription_data: {
      metadata: {
        appUserId: user.id,
      },
    },
  });

  return session;
}

export async function syncCheckoutSessionForUser(sessionId, user) {
  const stripe = getStripeClient();
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['subscription'],
  });

  if (session.customer && user.stripeCustomerId && session.customer !== user.stripeCustomerId) {
    throw new Error('Checkout session does not belong to the signed-in user.');
  }

  const subscriptionId =
    typeof session.subscription === 'string'
      ? session.subscription
      : session.subscription?.id || user.stripeSubscriptionId;

  const subStatus =
    typeof session.subscription === 'object' && session.subscription?.status
      ? session.subscription.status
      : session.status === 'complete'
        ? 'active'
        : user.subscriptionStatus;

  const mappedStatus =
    subStatus === 'active' || subStatus === 'trialing'
      ? 'active'
      : subStatus === 'past_due'
        ? 'past_due'
        : subStatus === 'canceled'
          ? 'canceled'
          : user.subscriptionStatus;

  return updateUser(user.id, {
    stripeCustomerId: session.customer || user.stripeCustomerId,
    stripeSubscriptionId: subscriptionId,
    subscriptionStatus: mappedStatus,
  });
}

export async function sendScanMeterEvent({ stripeCustomerId, value = 1, identifier }) {
  if (!stripeCustomerId) {
    throw new Error('Cannot record meter event without a Stripe customer ID.');
  }
  const stripe = getStripeClient();
  const event = await stripe.billing.meterEvents.create({
    event_name: config.stripeMeterEventName,
    payload: {
      stripe_customer_id: stripeCustomerId,
      value: String(value),
    },
    identifier,
  });
  return event;
}

export async function sendSimulatedUsageBatch(user, batches = [1200, 800]) {
  if (!user.stripeCustomerId) {
    throw new Error('Please subscribe first so a Stripe customer exists for metered billing.');
  }
  const results = [];
  let totalAdded = 0;
  const stamp = Date.now();

  for (let i = 0; i < batches.length; i += 1) {
    const qty = batches[i];
    const identifier = `sim_${user.id}_${stamp}_${i}`;
    const ev = await sendScanMeterEvent({
      stripeCustomerId: user.stripeCustomerId,
      value: qty,
      identifier,
    });
    results.push({ identifier, value: qty, eventId: ev.identifier || identifier });
    totalAdded += qty;
  }

  const updatedUser = await updateUser(user.id, {
    simulatedPagesThisMonth: (user.simulatedPagesThisMonth || 0) + totalAdded,
  });

  return {
    addedPages: totalAdded,
    events: results,
    user: updatedUser,
  };
}

export async function getUpcomingInvoiceEstimate(user) {
  if (!user.stripeCustomerId || !config.stripeSecretKey) {
    return null;
  }
  const stripe = getStripeClient();

  try {
    const previewParams = {
      customer: user.stripeCustomerId,
    };
    if (user.stripeSubscriptionId) {
      previewParams.subscription = user.stripeSubscriptionId;
    }

    const invoice = await stripe.invoices.createPreview(previewParams);
    const lines = (invoice.lines?.data || []).map((line) => ({
      description: line.description || 'Metered page scans',
      quantity: line.quantity ?? null,
      amount: line.amount,
      currency: line.currency,
    }));

    const meteredQuantity = lines.reduce((sum, l) => sum + (typeof l.quantity === 'number' ? l.quantity : 0), 0);

    return {
      amountDueCents: invoice.amount_due,
      subtotalCents: invoice.subtotal,
      totalCents: invoice.total,
      currency: (invoice.currency || 'usd').toUpperCase(),
      periodStart: invoice.period_start ? new Date(invoice.period_start * 1000).toISOString() : null,
      periodEnd: invoice.period_end ? new Date(invoice.period_end * 1000).toISOString() : null,
      meteredQuantity,
      lines,
    };
  } catch (err) {
    // Expected when customer has no active subscription or invoice preview is unavailable yet
    return {
      unavailableReason: err.message,
    };
  }
}

export async function createBillingPortalSession(user) {
  if (!user.stripeCustomerId) {
    throw new Error('No Stripe customer record found for this account. Please subscribe first.');
  }
  const stripe = getStripeClient();
  return stripe.billingPortal.sessions.create({
    customer: user.stripeCustomerId,
    return_url: `${config.appBaseUrl}/dashboard.html`,
  });
}

export function verifyWebhookSignature(rawBody, signature) {
  if (!config.stripeWebhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET is not configured.');
  }
  const stripe = getStripeClient();
  return stripe.webhooks.constructEvent(rawBody, signature, config.stripeWebhookSecret);
}
