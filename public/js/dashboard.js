const SAMPLE_BUGGY_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body>
  <header>
    <img src="logo.png">
    <nav><a href="/cart"></a></nav>
  </header>
  <main>
    <h3>Summer Sneakers €89</h3>
    <input type="text" placeholder="Discount code">
    <button style="background:#ccc;color:#fff;"></button>
  </main>
</body>
</html>`;

const state = {
  config: null,
  user: null,
  usage: null,
  scans: [],
  currentScan: null,
  inputMode: 'url',
  scanning: false,
};

const els = {
  liveAnnouncer: document.getElementById('live-announcer'),
  configBanner: document.getElementById('config-banner'),
  configBannerText: document.getElementById('config-banner-text'),
  authSection: document.getElementById('auth-section'),
  authForm: document.getElementById('auth-form'),
  emailInput: document.getElementById('email-input'),
  authError: document.getElementById('auth-error'),
  authSubmitBtn: document.getElementById('auth-submit-btn'),
  dashboardSection: document.getElementById('dashboard-section'),
  userPill: document.getElementById('user-pill'),
  userEmailDisplay: document.getElementById('user-email-display'),
  logoutBtn: document.getElementById('logout-btn'),
  subscribeTopBtn: document.getElementById('subscribe-top-btn'),
  manageBillingBtn: document.getElementById('manage-billing-btn'),
  simulateUsageBtn: document.getElementById('simulate-usage-btn'),
  downloadReportBtn: document.getElementById('download-report-btn'),
  statusBanner: document.getElementById('status-banner'),
  statusBannerMessage: document.getElementById('status-banner-message'),
  statusBannerActions: document.getElementById('status-banner-actions'),
  statPages: document.getElementById('stat-pages'),
  statPagesSub: document.getElementById('stat-pages-sub'),
  statBill: document.getElementById('stat-bill'),
  statBillSub: document.getElementById('stat-bill-sub'),
  statStatusBadge: document.getElementById('stat-status-badge'),
  statStatusSub: document.getElementById('stat-status-sub'),
  tabUrl: document.getElementById('tab-url'),
  tabHtml: document.getElementById('tab-html'),
  panelUrl: document.getElementById('panel-url'),
  panelHtml: document.getElementById('panel-html'),
  scanForm: document.getElementById('scan-form'),
  scanUrlInput: document.getElementById('scan-url-input'),
  scanHtmlInput: document.getElementById('scan-html-input'),
  loadSampleHtmlBtn: document.getElementById('load-sample-html-btn'),
  scanSubmitBtn: document.getElementById('scan-submit-btn'),
  scanBtnText: document.getElementById('scan-btn-text'),
  scanHtmlSubmitBtn: document.getElementById('scan-html-submit-btn'),
  scanHtmlBtnText: document.getElementById('scan-html-btn-text'),
  scanError: document.getElementById('scan-error'),
  resultsEmpty: document.getElementById('results-empty'),
  resultsLoading: document.getElementById('results-loading'),
  resultsContent: document.getElementById('results-content'),
  scoreRingArc: document.getElementById('score-ring-arc'),
  resultScoreNum: document.getElementById('result-score-num'),
  resultTarget: document.getElementById('result-target'),
  resultMeta: document.getElementById('result-meta'),
  resultSeverityBadges: document.getElementById('result-severity-badges'),
  resultAiNotice: document.getElementById('result-ai-notice'),
  issuesList: document.getElementById('issues-list'),
  historyEmpty: document.getElementById('history-empty'),
  historyTableWrap: document.getElementById('history-table-wrap'),
  historyTbody: document.getElementById('history-tbody'),
};

function announce(msg) {
  els.liveAnnouncer.textContent = msg;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatMoney(cents, currency = 'USD') {
  const value = (Number(cents || 0) / 100).toFixed(2);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(value));
  } catch {
    return `$${value}`;
  }
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

function showStatusBanner(type, message, actionButton = null) {
  els.statusBanner.className = `banner banner-${type}`;
  els.statusBannerMessage.textContent = message;
  els.statusBannerActions.innerHTML = '';
  if (actionButton) {
    els.statusBannerActions.appendChild(actionButton);
  }
  els.statusBanner.classList.remove('hidden');
}

function hideStatusBanner() {
  els.statusBanner.classList.add('hidden');
}

function makeActionButton(label, onClick, variant = 'btn-primary') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `btn ${variant} btn-sm`;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderConfigBanner() {
  const missing = state.config?.status?.missingRequired || [];
  if (missing.length > 0) {
    els.configBannerText.textContent = `Missing required env vars in .env: ${missing.join(', ')}. Some AI or Stripe billing calls will fail until configured.`;
    els.configBanner.classList.remove('hidden');
  } else {
    els.configBanner.classList.add('hidden');
  }
}

function renderSubscriptionState() {
  const status = state.user?.subscriptionStatus || 'inactive';
  const labels = {
    active: 'Active',
    inactive: 'Inactive',
    past_due: 'Past due',
    canceled: 'Canceled',
  };

  els.statStatusBadge.textContent = labels[status] || status;
  els.statStatusBadge.className = `badge badge-${status}`;

  const isActive = status === 'active';
  els.subscribeTopBtn.classList.toggle('hidden', isActive);
  els.manageBillingBtn.disabled = !state.user?.hasStripeCustomer;
  els.simulateUsageBtn.disabled = !isActive;

  if (status === 'past_due') {
    els.statStatusSub.textContent = 'Payment failed — update your card to resume scans';
    showStatusBanner(
      'danger',
      'Your latest subscription invoice payment failed (past due). Update your payment method in Stripe to continue scanning.',
      makeActionButton('Manage billing', startPortal)
    );
  } else if (status === 'inactive' || status === 'canceled') {
    els.statStatusSub.textContent = 'Subscribe in test mode to unlock scanning';
    showStatusBanner(
      'info',
      status === 'canceled'
        ? 'Your subscription was canceled. Resubscribe to scan pages and record metered usage.'
        : 'Subscribe in Stripe Test Mode (card 4242 4242 4242 4242) to activate page scanning.',
      makeActionButton('Subscribe', startCheckout)
    );
  } else {
    els.statStatusSub.textContent = 'Metered billing active (pages_scanned)';
  }
}

function renderUsageStats() {
  if (!state.usage) return;
  const { pagesScannedThisMonth, realScansThisMonth, simulatedPagesThisMonth, estimatedBillCents, currency, upcomingInvoice } =
    state.usage;

  els.statPages.textContent = Number(pagesScannedThisMonth || 0).toLocaleString();
  if (simulatedPagesThisMonth > 0) {
    els.statPagesSub.innerHTML = `${realScansThisMonth} real scans + <span class="badge badge-demo">Simulated usage: ${simulatedPagesThisMonth.toLocaleString()}</span>`;
  } else {
    els.statPagesSub.textContent = `${realScansThisMonth} real pages audited this month`;
  }

  els.statBill.textContent = formatMoney(estimatedBillCents, currency || 'USD');
  if (upcomingInvoice && !upcomingInvoice.unavailableReason) {
    els.statBillSub.textContent = 'Live estimate from Stripe Upcoming Invoice API';
  } else {
    els.statBillSub.textContent = 'Tiered estimate ($0.05 first 100, then $0.03)';
  }
}

function renderScanResults(scan) {
  state.currentScan = scan;
  els.downloadReportBtn.disabled = !scan;

  if (!scan) {
    els.resultsEmpty.classList.remove('hidden');
    els.resultsLoading.classList.add('hidden');
    els.resultsContent.classList.add('hidden');
    return;
  }

  els.resultsEmpty.classList.add('hidden');
  els.resultsLoading.classList.add('hidden');
  els.resultsContent.classList.remove('hidden');

  const score = Math.max(0, Math.min(100, Number(scan.score || 0)));
  const circumference = 2 * Math.PI * 37; // ~232.48
  const offset = circumference - (score / 100) * circumference;
  els.scoreRingArc.style.strokeDashoffset = String(offset);
  els.scoreRingArc.style.stroke = score >= 85 ? '#15803d' : score >= 60 ? '#b45309' : '#b91c1c';
  els.resultScoreNum.textContent = String(score);

  els.resultTarget.textContent = scan.targetUrl === 'pasted-html' ? 'Pasted HTML Snippet' : scan.targetUrl;
  const meterStatus = scan.meterEventSent
    ? '1 billable page recorded to Stripe'
    : `Meter pending${scan.meterError ? ` (${scan.meterError})` : ''}`;
  els.resultMeta.textContent = `${formatDate(scan.createdAt)} • ${scan.violationsCount} rule(s) flagged • ${meterStatus}`;

  const counts = scan.counts || { critical: 0, serious: 0, moderate: 0, minor: 0 };
  els.resultSeverityBadges.innerHTML = `
    <span class="badge badge-critical">${counts.critical} Critical</span>
    <span class="badge badge-serious">${counts.serious} Serious</span>
    <span class="badge badge-moderate">${counts.moderate} Moderate</span>
    <span class="badge badge-minor">${counts.minor} Minor</span>
  `;

  if (scan.geminiFallbackReason) {
    els.resultAiNotice.textContent = scan.geminiFallbackReason;
    els.resultAiNotice.classList.remove('hidden');
  } else if (scan.geminiUsed) {
    els.resultAiNotice.textContent = 'AI explanations and EN 301 549 fixes generated by Gemini.';
    els.resultAiNotice.classList.remove('hidden');
  } else {
    els.resultAiNotice.classList.add('hidden');
  }

  els.issuesList.innerHTML = '';
  const issues = scan.issues || [];
  if (issues.length === 0) {
    els.issuesList.innerHTML = `
      <div class="banner banner-success" style="margin-bottom:0;">
        <div><strong>No WCAG 2.1 AA / axe-core violations detected on this page!</strong> Score: 100/100.</div>
      </div>
    `;
    return;
  }

  issues.forEach((issue, idx) => {
    const card = document.createElement('article');
    card.className = 'issue-item';

    const triggerId = `issue-trigger-${idx}`;
    const bodyId = `issue-body-${idx}`;
    const expandedByDefault = idx === 0;

    const affectedHtml = (issue.affectedNodes || [])
      .map((n) => n.html)
      .filter(Boolean)
      .join('\n');

    card.innerHTML = `
      <button
        type="button"
        id="${triggerId}"
        class="issue-trigger"
        aria-expanded="${expandedByDefault ? 'true' : 'false'}"
        aria-controls="${bodyId}"
      >
        <span class="issue-trigger-left">
          <span class="badge badge-${escapeHtml(issue.priority || 'moderate')}">${escapeHtml(issue.priority || 'moderate')}</span>
          <span class="issue-title">${escapeHtml(issue.title || issue.ruleId)}</span>
          <span class="issue-rule-id">${escapeHtml(issue.ruleId)}</span>
        </span>
        <span aria-hidden="true" class="issue-chevron">${expandedByDefault ? '▲' : '▼'}</span>
      </button>
      <div id="${bodyId}" class="issue-body ${expandedByDefault ? '' : 'hidden'}" role="region" aria-labelledby="${triggerId}">
        <div class="issue-detail-block">
          <h4>Plain-English explanation</h4>
          <p>${escapeHtml(issue.explanation)}</p>
        </div>
        <div class="issue-detail-block">
          <h4>EU compliance impact (EAA / EN 301 549 / WCAG 2.1 AA)</h4>
          <p>${escapeHtml(issue.euCompliance)}</p>
        </div>
        ${
          affectedHtml
            ? `<div class="issue-detail-block">
                <h4>Affected HTML element</h4>
                <pre class="code-block affected-html"><code>${escapeHtml(affectedHtml)}</code></pre>
              </div>`
            : ''
        }
        <div class="issue-detail-block">
          <h4>Corrected code fix</h4>
          <div class="code-wrap">
            <button type="button" class="copy-btn">Copy fix</button>
            <pre class="code-block"><code>${escapeHtml(issue.codeFix)}</code></pre>
          </div>
        </div>
        ${
          issue.helpUrl
            ? `<div class="issue-detail-block">
                <a href="${escapeHtml(issue.helpUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:0.86rem;color:var(--primary);">
                  Deque / WCAG rule reference &rarr;
                </a>
              </div>`
            : ''
        }
      </div>
    `;

    const triggerBtn = card.querySelector('.issue-trigger');
    const bodyEl = card.querySelector('.issue-body');
    const chevron = card.querySelector('.issue-chevron');
    triggerBtn.addEventListener('click', () => {
      const isOpen = triggerBtn.getAttribute('aria-expanded') === 'true';
      triggerBtn.setAttribute('aria-expanded', String(!isOpen));
      bodyEl.classList.toggle('hidden', isOpen);
      chevron.textContent = isOpen ? '▼' : '▲';
    });

    const copyBtn = card.querySelector('.copy-btn');
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(issue.codeFix || '');
        copyBtn.textContent = 'Copied!';
        announce('Code fix copied to clipboard');
        setTimeout(() => {
          copyBtn.textContent = 'Copy fix';
        }, 1800);
      } catch {
        copyBtn.textContent = 'Copy failed';
      }
    });

    els.issuesList.appendChild(card);
  });
}

function renderHistory() {
  const scans = state.scans || [];
  if (scans.length === 0) {
    els.historyEmpty.classList.remove('hidden');
    els.historyTableWrap.classList.add('hidden');
    return;
  }

  els.historyEmpty.classList.add('hidden');
  els.historyTableWrap.classList.remove('hidden');
  els.historyTbody.innerHTML = '';

  for (const s of scans) {
    const tr = document.createElement('tr');
    const label = s.targetUrl === 'pasted-html' ? 'Pasted HTML' : s.targetUrl;
    tr.innerHTML = `
      <td style="max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(label)}">${escapeHtml(label)}</td>
      <td>${escapeHtml(formatDate(s.createdAt))}</td>
      <td><strong>${Number(s.score)}/100</strong></td>
      <td>${Number(s.violationsCount)}</td>
      <td>${s.meterEventSent ? '<span class="badge badge-active">1 page</span>' : '<span class="badge badge-inactive">Pending</span>'}</td>
      <td><button type="button" class="btn btn-secondary btn-sm">View</button></td>
    `;
    tr.querySelector('button').addEventListener('click', () => loadScanById(s.id));
    els.historyTbody.appendChild(tr);
  }
}

async function loadScanById(scanId) {
  try {
    const data = await apiFetch(`/api/scans/${encodeURIComponent(scanId)}`);
    renderScanResults(data.scan);
    document.getElementById('results-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    showStatusBanner('danger', err.message);
  }
}

async function refreshUsageAndHistory() {
  const [usageData, scansData] = await Promise.all([apiFetch('/api/usage'), apiFetch('/api/scans')]);
  state.usage = usageData;
  state.scans = scansData.scans || [];
  renderUsageStats();
  renderHistory();
  if (!state.currentScan && state.scans.length > 0) {
    await loadScanById(state.scans[0].id);
  }
}

async function startCheckout() {
  try {
    showStatusBanner('info', 'Redirecting to Stripe Checkout (Test Mode)...');
    const data = await apiFetch('/api/checkout', { method: 'POST', body: '{}' });
    if (data.url) {
      window.location.href = data.url;
    }
  } catch (err) {
    showStatusBanner('danger', `Checkout failed: ${err.message}`);
  }
}

async function startPortal() {
  try {
    const data = await apiFetch('/api/portal', { method: 'POST', body: '{}' });
    if (data.url) {
      window.location.href = data.url;
    }
  } catch (err) {
    showStatusBanner('danger', `Could not open billing portal: ${err.message}`);
  }
}

async function simulateUsage() {
  els.simulateUsageBtn.disabled = true;
  try {
    const res = await apiFetch('/api/simulate-usage', { method: 'POST', body: '{}' });
    state.user = res.user;
    await refreshUsageAndHistory();
    showStatusBanner(
      'success',
      `Simulated usage sent to Stripe (${res.addedPages.toLocaleString()} pages across 2 batch meter events). Refreshing estimate...`
    );
  } catch (err) {
    showStatusBanner('danger', err.message);
  } finally {
    els.simulateUsageBtn.disabled = state.user?.subscriptionStatus !== 'active';
  }
}

function downloadAuditorReport() {
  const scan = state.currentScan;
  if (!scan) return;
  const target = scan.targetUrl === 'pasted-html' ? 'Pasted HTML Snippet' : scan.targetUrl;
  const issuesHtml = (scan.issues || [])
    .map(
      (issue, i) => `
      <section style="border:1px solid #cbd5e1;border-radius:8px;padding:16px;margin-bottom:14px;page-break-inside:avoid;">
        <h3 style="margin:0 0 8px;">${i + 1}. [${escapeHtml(String(issue.priority || '').toUpperCase())}] ${escapeHtml(issue.title)} (${escapeHtml(issue.ruleId)})</h3>
        <p><strong>Plain-English explanation:</strong> ${escapeHtml(issue.explanation)}</p>
        <p><strong>EU Accessibility Act / EN 301 549 impact:</strong> ${escapeHtml(issue.euCompliance)}</p>
        <p><strong>Recommended code fix:</strong></p>
        <pre style="background:#0f172a;color:#f8fafc;padding:12px;border-radius:6px;overflow-x:auto;white-space:pre-wrap;">${escapeHtml(issue.codeFix)}</pre>
      </section>`
    )
    .join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>A11yScan EU Compliance Report - ${escapeHtml(scan.id)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; max-width: 900px; margin: 32px auto; padding: 0 20px; line-height: 1.5; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="no-print" style="margin-bottom:20px;">
    <button onclick="window.print()" style="padding:8px 16px;font-weight:600;cursor:pointer;">Print / Save as PDF</button>
  </div>
  <h1>A11yScan EU — European Accessibility Act Audit Report</h1>
  <p><strong>Target:</strong> ${escapeHtml(target)}<br/>
  <strong>Scan ID:</strong> ${escapeHtml(scan.id)}<br/>
  <strong>Audited At:</strong> ${escapeHtml(formatDate(scan.createdAt))}<br/>
  <strong>Accessibility Score:</strong> ${Number(scan.score)} / 100<br/>
  <strong>Violations Summary:</strong> Critical: ${scan.counts?.critical || 0}, Serious: ${scan.counts?.serious || 0}, Moderate: ${scan.counts?.moderate || 0}, Minor: ${scan.counts?.minor || 0}</p>
  <hr/>
  <h2>Findings &amp; Remediation</h2>
  ${issuesHtml || '<p>No accessibility violations were found on this page.</p>'}
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `a11yscan-eu-report-${scan.id}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function setInputMode(mode) {
  state.inputMode = mode;
  const isUrl = mode === 'url';
  els.tabUrl.setAttribute('aria-selected', String(isUrl));
  els.tabHtml.setAttribute('aria-selected', String(!isUrl));
  els.panelUrl.classList.toggle('hidden', !isUrl);
  els.panelHtml.classList.toggle('hidden', isUrl);
  els.scanError.classList.add('hidden');
}

function setScanningState(isScanning) {
  state.scanning = isScanning;
  els.scanSubmitBtn.disabled = isScanning;
  els.scanHtmlSubmitBtn.disabled = isScanning;
  els.scanSubmitBtn.setAttribute('aria-busy', String(isScanning));
  els.scanHtmlSubmitBtn.setAttribute('aria-busy', String(isScanning));
  els.scanBtnText.innerHTML = isScanning ? '<span class="spinner" aria-hidden="true"></span> Scanning...' : 'Scan page';
  els.scanHtmlBtnText.innerHTML = isScanning ? '<span class="spinner" aria-hidden="true"></span> Scanning...' : 'Scan HTML';

  if (isScanning) {
    els.resultsEmpty.classList.add('hidden');
    els.resultsContent.classList.add('hidden');
    els.resultsLoading.classList.remove('hidden');
  }
}

async function handleScanSubmit(e) {
  e.preventDefault();
  if (state.scanning) return;
  els.scanError.classList.add('hidden');

  const payload =
    state.inputMode === 'url'
      ? { url: els.scanUrlInput.value.trim() }
      : { html: els.scanHtmlInput.value.trim() };

  if (state.inputMode === 'url' && !payload.url) {
    els.scanError.textContent = 'Please enter a valid page URL starting with https:// or http://.';
    els.scanError.classList.remove('hidden');
    return;
  }
  if (state.inputMode === 'html' && !payload.html) {
    els.scanError.textContent = 'Please paste HTML markup or click "Load sample shop HTML".';
    els.scanError.classList.remove('hidden');
    return;
  }

  setScanningState(true);
  announce('Scanning page for accessibility issues');

  try {
    const data = await apiFetch('/api/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    renderScanResults(data.scan);
    await refreshUsageAndHistory();
    announce(`Scan complete. Score ${data.scan.score} out of 100.`);
  } catch (err) {
    renderScanResults(state.currentScan);
    els.scanError.innerHTML = '';
    const msgSpan = document.createElement('span');
    msgSpan.textContent = err.message;
    els.scanError.appendChild(msgSpan);

    if (err.code === 'SUBSCRIPTION_REQUIRED') {
      els.scanError.appendChild(document.createTextNode(' '));
      els.scanError.appendChild(makeActionButton('Subscribe', startCheckout));
    } else if (err.code === 'PAYMENT_PAST_DUE') {
      els.scanError.appendChild(document.createTextNode(' '));
      els.scanError.appendChild(makeActionButton('Manage billing', startPortal));
    }
    els.scanError.classList.remove('hidden');
  } finally {
    setScanningState(false);
  }
}

async function handleCheckoutReturn() {
  const params = new URLSearchParams(window.location.search);
  const checkoutState = params.get('checkout');
  const sessionId = params.get('session_id');

  if (checkoutState === 'success' && sessionId) {
    try {
      const synced = await apiFetch('/api/checkout/sync', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });
      state.user = synced.user;
      showStatusBanner('success', 'Subscription activated in Stripe Test Mode! You can now scan pages.');
    } catch (err) {
      showStatusBanner('warning', `Checkout completed, waiting for webhook confirmation (${err.message}).`);
    }
    window.history.replaceState({}, '', '/dashboard.html');
  } else if (checkoutState === 'canceled') {
    showStatusBanner('warning', 'Stripe Checkout was canceled. Click Subscribe whenever you are ready.');
    window.history.replaceState({}, '', '/dashboard.html');
  }
}

async function bootstrap() {
  try {
    const [cfg, me] = await Promise.all([apiFetch('/api/config'), apiFetch('/api/auth/me')]);
    state.config = cfg;
    state.user = me.user;
    renderConfigBanner();
  } catch (err) {
    showStatusBanner('danger', `Unable to reach server: ${err.message}`);
    return;
  }

  if (!state.user) {
    els.authSection.classList.remove('hidden');
    els.dashboardSection.classList.add('hidden');
    els.userPill.classList.add('hidden');
    return;
  }

  els.authSection.classList.add('hidden');
  els.dashboardSection.classList.remove('hidden');
  els.userPill.classList.remove('hidden');
  els.userEmailDisplay.textContent = state.user.email;

  await handleCheckoutReturn();
  renderSubscriptionState();
  await refreshUsageAndHistory();
}

// Event bindings
els.authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.authError.classList.add('hidden');
  const email = els.emailInput.value.trim();
  els.authSubmitBtn.disabled = true;

  try {
    const data = await apiFetch('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    state.user = data.user;
    await bootstrap();
  } catch (err) {
    els.authError.textContent = err.message;
    els.authError.classList.remove('hidden');
  } finally {
    els.authSubmitBtn.disabled = false;
  }
});

els.logoutBtn.addEventListener('click', async () => {
  await apiFetch('/api/auth/logout', { method: 'POST', body: '{}' });
  state.user = null;
  state.usage = null;
  state.scans = [];
  state.currentScan = null;
  hideStatusBanner();
  await bootstrap();
});

els.subscribeTopBtn.addEventListener('click', startCheckout);
els.manageBillingBtn.addEventListener('click', startPortal);
els.simulateUsageBtn.addEventListener('click', simulateUsage);
els.downloadReportBtn.addEventListener('click', downloadAuditorReport);

els.tabUrl.addEventListener('click', () => setInputMode('url'));
els.tabHtml.addEventListener('click', () => setInputMode('html'));
els.loadSampleHtmlBtn.addEventListener('click', () => {
  els.scanHtmlInput.value = SAMPLE_BUGGY_HTML;
  els.scanHtmlInput.focus();
});
els.scanForm.addEventListener('submit', handleScanSubmit);

bootstrap();
