# A11yScan EU

An AI-powered web accessibility compliance checker built for **EU online shops and SaaS teams** complying with the **European Accessibility Act (EAA / Directive (EU) 2019/882)**, **EN 301 549**, and **WCAG 2.1 AA**.

Users paste a storefront URL or raw HTML, the server audits it with **axe-core** inside **jsdom** (with SSRF protections), enriches violations using **Google Gemini** (`@google/genai`) into plain-English explanations and ready-to-copy code fixes, and bills **1 page per successful scan** via **Stripe Billing Meters** in **Test Mode**.

---

## Project Structure

```text
├── server.js               # Express entry point (raw webhook before JSON parser)
├── middleware/
│   ├── auth.js             # Signed HTTP-only cookie session auth
│   └── rateLimit.js        # Sliding-window rate limiter for /api/scan
├── routes/
│   ├── api.js              # Config, auth, checkout, usage, scan, history, portal
│   └── webhook.js          # Raw-body Stripe webhook handler with idempotency
├── services/
│   ├── config.js           # dotenv loader & missing-env startup check
│   ├── gemini.js           # @google/genai JSON fix generator + axe fallback
│   ├── scanner.js          # SSRF-safe page fetcher + jsdom/axe-core + scoring
│   ├── store.js            # Atomic JSON file persistence (data/store.json)
│   └── stripe.js           # Customers, metered Checkout, Meter Events, Invoices, Portal
├── public/
│   ├── index.html          # Landing page
│   ├── dashboard.html      # Compliance & billing dashboard
│   ├── css/styles.css      # Accessible light-theme stylesheet
│   └── js/
│       ├── landing.js
│       └── dashboard.js
├── .env.example            # Placeholder environment variables
├── .env                    # Local environment variables (gitignored)
└── README.md
```

---

## 1. Local Setup

### Prerequisites
- **Node.js 20+** (tested on Node 24)
- A **Google Gemini API key** from Google AI Studio
- A **Stripe account** switched to **Test mode** (Sandbox)
- **Stripe CLI** (for local webhook forwarding)

### Install & Configure

1. Install dependencies:
   ```bash
   npm install
   ```

2. Open `.env` (already created from `.env.example`, never commit `.env`) and paste your keys:
   - `GEMINI_API_KEY`: Your Gemini API key from Google AI Studio.
   - `GEMINI_MODEL`: `gemini-2.5-flash` (default).
   - `STRIPE_SECRET_KEY`: Your Stripe **Test mode** secret key (`sk_test_...`) from **Developers -> API keys**.
   - `STRIPE_PUBLISHABLE_KEY`: Your Stripe **Test mode** publishable key (`pk_test_...`) from **Developers -> API keys**.
   - `STRIPE_PRICE_ID`: Your metered recurring **Price ID** (`price_...`, not `prod_...`) created in step 2 below.
   - `STRIPE_METER_EVENT_NAME`: `pages_scanned` (must match your Stripe Billing Meter's event name).
   - `STRIPE_WEBHOOK_SECRET`: The `whsec_...` secret printed by `stripe listen` in step 3 below.
   - `APP_BASE_URL`: `http://localhost:3000`
   - `PORT`: `3000`

3. Start the server:
   ```bash
   npm start
   ```
   Open `http://localhost:3000` in your browser.

---

## 2. Create the Meter & Metered Price in Stripe Sandbox

1. Log in to the **Stripe Dashboard** and toggle **Test mode** ON.
2. Go to **Billing -> Meters** (or search **Meters** in the dashboard) and click **Create meter**:
   - **Meter name**: `Pages Scanned`
   - **Event name**: `pages_scanned` (must match `STRIPE_METER_EVENT_NAME`)
   - **Aggregation**: **Sum**
   - **Event payload value key**: `value`
   - **Customer mapping key**: `stripe_customer_id`
3. Go to **Product catalog -> Add product**:
   - **Name**: `A11yScan EU — Per-Page Compliance`
   - **Pricing model**: **Usage-based** (Metered), **Recurring** (Monthly)
   - **Meter**: Select `Pages Scanned` (`pages_scanned`)
   - **Tiered pricing (graduated)** (recommended to match the landing page):
     - First `100` units: `$0.05` per unit
     - `101` to `∞` units: `$0.03` per unit
   - Save the product and copy the **Price ID** (`price_...`) into `STRIPE_PRICE_ID` in `.env`.
4. Ensure **Customer Portal** is configured in **Settings -> Billing -> Customer portal** (activate test-mode portal link) so the **Manage billing** button works.

---

## 3. Run the Stripe CLI for Local Webhooks

1. Install and authenticate the Stripe CLI:
   ```bash
   stripe login
   ```
2. Forward webhook events to your local Express server:
   ```bash
   stripe listen --forward-to localhost:3000/api/webhook
   ```
3. Copy the signing secret printed by the CLI (`whsec_...`) and paste it into `STRIPE_WEBHOOK_SECRET` in `.env`, then restart `npm start`.

---

## 4. Deploy to Render or Vercel

### Option A: Render (Recommended — persistent Node server & disk)
1. Push your repository to GitHub (confirm `.env` and `data/` are excluded by `.gitignore`).
2. Create a new **Web Service** on Render:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
3. Add a **Persistent Disk** mounted at `/opt/render/project/src/data` (or point to a managed DB if scaling horizontally) so `data/store.json` persists across deploys.
4. Set all environment variables from `.env.example` in Render's **Environment** tab, setting `APP_BASE_URL` to your `https://<your-app>.onrender.com` URL.
5. In Stripe Dashboard (**Developers -> Webhooks -> Add endpoint**), add `https://<your-app>.onrender.com/api/webhook` listening for:
   - `checkout.session.completed`
   - `invoice.paid`
   - `invoice.payment_failed`
   - `customer.subscription.deleted`
   - `customer.subscription.updated`
   Copy the endpoint's `whsec_...` signing secret into `STRIPE_WEBHOOK_SECRET`.

### Option B: Vercel
1. Configure `APP_BASE_URL` to your `https://<your-app>.vercel.app` domain and add all environment variables in Vercel Project Settings.
2. Add a `vercel.json` routing `/api/*` and `/*` to `server.js`, or export the Express `app` from an `api/index.js` serverless entry point (ensure `/api/webhook` receives the unparsed raw request body for `stripe.webhooks.constructEvent`).
3. **Important**: Vercel's serverless filesystem is ephemeral (`/tmp` only). For production on Vercel, replace `services/store.js` with a hosted database (e.g., Turso/LibSQL or Postgres) instead of local `data/store.json`.

---

## 5. 6-Step Demo Script

Use this script to demonstrate the complete end-to-end flow (Auth -> Checkout -> Scan -> Meter Event -> Invoice Preview -> Webhook Reaction):

1. **Sign in & open Dashboard**:
   - Visit `http://localhost:3000` and click **Start free test**.
   - Enter a test email (e.g. `audit@nordicshop.eu`) and click **Continue to Dashboard**.
   - Observe the **Inactive** subscription badge and try scanning — scanning is blocked with a friendly **Subscribe** prompt.
2. **Subscribe in Stripe Test Mode**:
   - Click **Subscribe**, complete Stripe Checkout using test card `4242 4242 4242 4242` (any future expiry, `424` CVC), and return to the dashboard.
   - Confirm the status badge turns **Active** (via `checkout.session.completed` webhook and session sync).
3. **Run a real page scan (1 billable page)**:
   - Either enter a public HTTPS URL (e.g. `https://example.com`) or switch to **Paste HTML**, click **Load sample shop HTML**, and click **Scan page** / **Scan HTML**.
   - Inspect the accessibility score ring, severity counts, expandable issue cards with Gemini plain-English & EN 301 549 explanations, and click **Copy fix**.
   - Click **Download report** to save the print-friendly auditor HTML report.
4. **Verify the Stripe Meter Event**:
   - Observe `Pages scanned this month` increment by `1`, and check Stripe Dashboard **Billing -> Meters -> pages_scanned** to see the event recorded with `value: 1` and unique `identifier: scan_...`.
5. **Simulate high-volume usage & inspect Upcoming Invoice**:
   - Click **Simulate usage** (**Simulated usage** demo button) to dispatch two batch meter events (`1200` + `800` = `2,000` pages).
   - Refresh/observe the **Estimated monthly bill** card pulling the live estimate from Stripe's Upcoming Invoice Preview API across both pricing tiers.
6. **Trigger & observe Webhook Reactions**:
   - Using the Stripe CLI in another terminal, simulate a failed payment or cancellation:
     ```bash
     stripe trigger invoice.payment_failed
     ```
     (Or update the customer's test payment method to failure card `4000 0000 0000 0002` in **Manage billing** / Customer Portal.)
   - Refresh the dashboard: the **Past due** banner appears and scanning is blocked until payment is resolved. Triggering `customer.subscription.deleted` transitions the account to **Canceled** and deactivates scanning; duplicate webhook deliveries are safely ignored via event ID idempotency.
