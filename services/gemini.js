import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';

const VALID_PRIORITIES = new Set(['critical', 'serious', 'moderate', 'minor']);
const GEMINI_TIMEOUT_MS = 20_000;

function stripMarkdownFences(text) {
  let cleaned = (text || '').trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  return cleaned;
}

function safeParseJson(text) {
  const cleaned = stripMarkdownFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    const startArr = cleaned.indexOf('[');
    const endArr = cleaned.lastIndexOf(']');
    if (startArr !== -1 && endArr > startArr) {
      return JSON.parse(cleaned.slice(startArr, endArr + 1));
    }
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    if (startObj !== -1 && endObj > startObj) {
      return JSON.parse(cleaned.slice(startObj, endObj + 1));
    }
    throw new Error('Could not parse JSON from Gemini response.');
  }
}

function buildFallbackIssue(v) {
  const firstNode = v.nodes?.[0];
  return {
    ruleId: v.id,
    title: v.help || v.id,
    priority: VALID_PRIORITIES.has(v.impact) ? v.impact : 'moderate',
    explanation: v.description || v.help || 'Accessibility rule violation detected by axe-core.',
    euCompliance:
      'Required under the European Accessibility Act (Directive (EU) 2019/882) via EN 301 549 and WCAG 2.1 Level AA.',
    codeFix: firstNode?.failureSummary
      ? `<!-- Fix guidance for ${v.id} -->\n<!-- ${firstNode.failureSummary.replace(/\n+/g, ' ')} -->\n${firstNode.html || ''}`
      : `<!-- Review rule "${v.id}" and update the affected element attributes/semantics. -->`,
    helpUrl: v.helpUrl,
    affectedNodes: v.nodes || [],
    source: 'axe-fallback',
  };
}

export async function explainViolationsWithGemini(violations, targetLabel) {
  if (!violations || violations.length === 0) {
    return {
      issues: [],
      geminiUsed: false,
      geminiFallbackReason: null,
    };
  }

  if (!config.geminiApiKey) {
    return {
      issues: violations.map(buildFallbackIssue),
      geminiUsed: false,
      geminiFallbackReason: 'GEMINI_API_KEY is not configured; showing raw axe-core findings.',
    };
  }

  const compactViolations = violations.slice(0, 20).map((v) => ({
    ruleId: v.id,
    impact: v.impact,
    help: v.help,
    description: v.description,
    sampleHtml: v.nodes?.[0]?.html || '',
    failureSummary: v.nodes?.[0]?.failureSummary || '',
  }));

  const prompt = `You are an EU digital accessibility compliance specialist advising an e-commerce/SaaS shop on the European Accessibility Act (EAA, Directive (EU) 2019/882), EN 301 549, and WCAG 2.1 AA.

Target scanned: ${targetLabel}

Given these axe-core violations JSON:
${JSON.stringify(compactViolations, null, 2)}

Return ONLY valid JSON (no markdown fences, no commentary) as an array of objects, one for each violation in the same order, with exact keys:
[
  {
    "ruleId": "string matching input ruleId",
    "explanation": "Clear plain-English explanation of what is broken for real shoppers (e.g. screen reader or keyboard users)",
    "euCompliance": "Why this matters for EU Accessibility Act / EN 301 549 / WCAG 2.1 AA compliance",
    "codeFix": "Ready-to-copy corrected HTML/ARIA/CSS snippet fixing the sampleHtml",
    "priority": "critical" | "serious" | "moderate" | "minor"
  }
]`;

  try {
    const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
    const modelsToTry = [config.geminiModel];
    if (config.geminiModel !== 'gemini-3.5-flash-lite') {
      modelsToTry.push('gemini-3.5-flash-lite');
    }

    let response = null;
    let lastErr = null;
    for (const modelName of modelsToTry) {
      try {
        const responsePromise = ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            temperature: 0.2,
          },
        });

        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Gemini API request timed out.')), GEMINI_TIMEOUT_MS)
        );

        response = await Promise.race([responsePromise, timeoutPromise]);
        break;
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || '');
        if (!msg.includes('NOT_FOUND') && !msg.includes('404')) {
          throw err;
        }
      }
    }

    if (!response) {
      throw lastErr || new Error('Gemini API request failed.');
    }

    const rawText = response?.text || '';
    const parsed = safeParseJson(rawText);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.issues) ? parsed.issues : [];

    if (list.length === 0) {
      throw new Error('Gemini returned an empty issues list.');
    }

    const byRuleId = new Map();
    for (const item of list) {
      if (item && typeof item.ruleId === 'string') {
        byRuleId.set(item.ruleId, item);
      }
    }

    const enriched = violations.map((v, index) => {
      const aiItem = byRuleId.get(v.id) || list[index];
      const fallback = buildFallbackIssue(v);
      if (!aiItem || typeof aiItem !== 'object') {
        return fallback;
      }
      const priority = VALID_PRIORITIES.has(String(aiItem.priority || '').toLowerCase())
        ? String(aiItem.priority).toLowerCase()
        : fallback.priority;

      return {
        ruleId: v.id,
        title: v.help || v.id,
        priority,
        explanation: typeof aiItem.explanation === 'string' && aiItem.explanation.trim()
          ? aiItem.explanation.trim()
          : fallback.explanation,
        euCompliance: typeof aiItem.euCompliance === 'string' && aiItem.euCompliance.trim()
          ? aiItem.euCompliance.trim()
          : fallback.euCompliance,
        codeFix: typeof aiItem.codeFix === 'string' && aiItem.codeFix.trim()
          ? aiItem.codeFix.trim()
          : fallback.codeFix,
        helpUrl: v.helpUrl,
        affectedNodes: v.nodes || [],
        source: 'gemini',
      };
    });

    return {
      issues: enriched,
      geminiUsed: true,
      geminiFallbackReason: null,
    };
  } catch (err) {
    console.warn(`[GEMINI FALLBACK] ${err.message}`);
    return {
      issues: violations.map(buildFallbackIssue),
      geminiUsed: false,
      geminiFallbackReason: 'AI explanation unavailable right now; showing verified axe-core audit details.',
    };
  }
}
