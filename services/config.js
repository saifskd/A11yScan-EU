import dotenv from 'dotenv';

dotenv.config();

const REQUIRED_ENV_VARS = [
  'GEMINI_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_PUBLISHABLE_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_ID',
];

const OPTIONAL_ENV_VARS = [
  'GEMINI_MODEL',
  'STRIPE_METER_EVENT_NAME',
  'APP_BASE_URL',
  'PORT',
];

export const config = {
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || '').trim() || 'gemini-2.5-flash',
  stripeSecretKey: (process.env.STRIPE_SECRET_KEY || '').trim(),
  stripePublishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || '').trim(),
  stripeWebhookSecret: (process.env.STRIPE_WEBHOOK_SECRET || '').trim(),
  stripePriceId: (process.env.STRIPE_PRICE_ID || '').trim(),
  stripeMeterEventName: (process.env.STRIPE_METER_EVENT_NAME || '').trim() || 'pages_scanned',
  appBaseUrl: ((process.env.APP_BASE_URL || '').trim() || 'http://localhost:3000').replace(/\/+$/, ''),
  port: Number.parseInt(process.env.PORT || '3000', 10) || 3000,
};

export function getMissingEnvVars() {
  const missing = [];
  for (const name of [...REQUIRED_ENV_VARS, ...OPTIONAL_ENV_VARS]) {
    const val = (process.env[name] || '').trim();
    if (!val) {
      missing.push(name);
    }
  }
  return missing;
}

export function getEnvStatus() {
  const missingRequired = REQUIRED_ENV_VARS.filter((name) => !(process.env[name] || '').trim());
  const missingOptional = OPTIONAL_ENV_VARS.filter((name) => !(process.env[name] || '').trim());
  return {
    missingRequired,
    missingOptional,
    geminiConfigured: Boolean(config.geminiApiKey),
    stripeConfigured: Boolean(config.stripeSecretKey && config.stripePublishableKey && config.stripePriceId),
    webhookConfigured: Boolean(config.stripeWebhookSecret),
    ready: missingRequired.length === 0,
  };
}

export function logEnvStartupCheck() {
  const { missingRequired, missingOptional } = getEnvStatus();
  if (missingRequired.length > 0 || missingOptional.length > 0) {
    console.error('============================================================');
    console.error('[CONFIG ERROR] Missing or empty environment variables:');
    if (missingRequired.length > 0) {
      console.error(`  Required: ${missingRequired.join(', ')}`);
    }
    if (missingOptional.length > 0) {
      console.warn(`  Optional (using defaults): ${missingOptional.join(', ')}`);
    }
    console.error('  Copy .env.example to .env and populate all required keys.');
    console.error('  Billing and AI features will return configuration errors until set.');
    console.error('============================================================');
  } else {
    console.log('[CONFIG] All environment variables are present.');
  }
}
