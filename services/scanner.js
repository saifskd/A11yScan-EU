import dns from 'node:dns/promises';
import net from 'node:net';
import { JSDOM } from 'jsdom';
import axe from 'axe-core';

const FETCH_TIMEOUT_MS = 12_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_REDIRECTS = 3;

const IMPACT_WEIGHTS = {
  critical: 15,
  serious: 10,
  moderate: 5,
  minor: 2,
};

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
}

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const num = ipv4ToInt(ip);
  const ranges = [
    ['0.0.0.0', 8],       // Current network
    ['10.0.0.0', 8],      // Private
    ['100.64.0.0', 10],   // Carrier-grade NAT
    ['127.0.0.0', 8],     // Loopback
    ['169.254.0.0', 16],  // Link-local / cloud metadata
    ['172.16.0.0', 12],   // Private
    ['192.0.0.0', 24],    // IETF protocol assignments
    ['192.0.2.0', 24],    // TEST-NET-1
    ['192.168.0.0', 16],  // Private
    ['198.18.0.0', 15],   // Benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24],  // TEST-NET-3
    ['224.0.0.0', 4],     // Multicast
    ['240.0.0.0', 4],     // Reserved
  ];
  for (const [base, prefix] of ranges) {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    if ((num & mask) === (ipv4ToInt(base) & mask)) {
      return true;
    }
  }
  return false;
}

function isPrivateOrReservedIp(rawIp) {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7 Unique local
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // fe80::/10 link-local
    if (ip.startsWith('ff')) return true; // ff00::/8 multicast

    // Check IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
      const tail = ip.slice(7);
      if (net.isIPv4(tail)) {
        return isPrivateOrReservedIpv4(tail);
      }
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateOrReservedIpv4(ipv4);
        }
      }
    }
    return false;
  }
  return true;
}

function isBlockedHostname(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) {
    return isPrivateOrReservedIp(host);
  }
  return false;
}

export async function assertSafePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Please enter a valid URL starting with http:// or https://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('Scanning localhost or private/internal network addresses is blocked for security.');
  }

  let addresses;
  try {
    addresses = await dns.lookup(parsed.hostname, { all: true });
  } catch {
    throw new Error(`Could not resolve hostname "${parsed.hostname}". Please verify the URL.`);
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`No DNS records found for "${parsed.hostname}".`);
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Target URL resolves to a private or reserved IP address and cannot be scanned.');
    }
  }

  return parsed.toString();
}

async function readResponseWithLimit(response, maxBytes) {
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new Error(`Page exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`);
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

export async function fetchPageHtml(initialUrl) {
  let currentUrl = await assertSafePublicUrl(initialUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'A11yScan-EU/1.0 (+https://a11yscan.eu; WCAG 2.1 AA Compliance Scanner)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'Accept-Language': 'en,de,fr;q=0.8',
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Received redirect (${response.status}) without a Location header.`);
        }
        if (redirectCount === MAX_REDIRECTS) {
          throw new Error('Too many redirects while fetching the page.');
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = await assertSafePublicUrl(nextUrl);
        continue;
      }

      if (!response.ok) {
        throw new Error(`Target site responded with HTTP ${response.status} (${response.statusText || 'Error'}).`);
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml') && !contentType.includes('text/plain')) {
        throw new Error(`Unsupported content type "${contentType}". Only HTML pages can be scanned.`);
      }

      const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
      if (contentLength > MAX_HTML_BYTES) {
        throw new Error(`Page exceeds maximum allowed size of ${Math.round(MAX_HTML_BYTES / (1024 * 1024))} MB.`);
      }

      const html = await readResponseWithLimit(response, MAX_HTML_BYTES);
      return { finalUrl: currentUrl, html };
    }

    throw new Error('Failed to fetch target URL.');
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Timed out after ${FETCH_TIMEOUT_MS / 1000}s waiting for the target page.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function computeAccessibilityScore(violations) {
  const counts = {
    critical: 0,
    serious: 0,
    moderate: 0,
    minor: 0,
    total: violations.length,
  };

  let penalty = 0;
  for (const v of violations) {
    const impact = IMPACT_WEIGHTS[v.impact] ? v.impact : 'moderate';
    counts[impact] += 1;
    const baseWeight = IMPACT_WEIGHTS[impact];
    const extraNodes = Math.max(0, (v.nodes?.length || 1) - 1);
    const nodeBonus = Math.min(extraNodes, 4) * Math.max(1, Math.floor(baseWeight / 4));
    penalty += baseWeight + nodeBonus;
  }

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  return { score, counts };
}

export async function runAxeAudit(html, pageUrl = 'https://example.com/') {
  if (!html || typeof html !== 'string' || !html.trim()) {
    throw new Error('HTML content is empty and cannot be audited.');
  }
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    throw new Error(`Pasted HTML exceeds maximum allowed size of ${Math.round(MAX_HTML_BYTES / (1024 * 1024))} MB.`);
  }

  const dom = new JSDOM(html, {
    url: pageUrl,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });

  try {
    dom.window.eval(axe.source);
    const results = await dom.window.axe.run(dom.window.document, {
      resultTypes: ['violations'],
    });

    const violations = (results.violations || []).map((v) => ({
      id: v.id,
      impact: v.impact || 'moderate',
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      tags: (v.tags || []).slice(0, 6),
      nodes: (v.nodes || []).slice(0, 5).map((n) => ({
        html: (n.html || '').slice(0, 500),
        target: Array.isArray(n.target) ? n.target.map(String) : [],
        failureSummary: (n.failureSummary || '').slice(0, 400),
      })),
    }));

    const { score, counts } = computeAccessibilityScore(violations);
    return {
      violations,
      score,
      counts,
      pageTitle: (dom.window.document.title || '').trim(),
    };
  } finally {
    dom.window.close();
  }
}
