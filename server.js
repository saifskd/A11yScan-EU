import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { config, logEnvStartupCheck } from './services/config.js';
import { attachUser } from './middleware/auth.js';
import webhookRoutes from './routes/webhook.js';
import apiRoutes from './routes/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

logEnvStartupCheck();

app.set('trust proxy', 1);
app.use(cors({ origin: config.appBaseUrl, credentials: true }));

// Stripe webhook MUST receive raw body before express.json()
app.use(webhookRoutes);

app.use(express.json({ limit: '2500kb' }));
app.use(attachUser);

app.use('/api', apiRoutes);
app.use(express.static(path.join(__dirname, 'public')));

app.use((err, _req, res, _next) => {
  console.error('[SERVER ERROR]', err.message);
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload is too large.' });
  }
  return res.status(500).json({ error: 'An unexpected server error occurred.' });
});

app.listen(config.port, () => {
  console.log(`A11yScan EU listening at ${config.appBaseUrl} (port ${config.port})`);
});
