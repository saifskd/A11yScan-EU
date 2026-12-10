import express from 'express';
import { verifyWebhookSignature } from '../services/stripe.js';
import {
  getUserById,
  getUserByStripeCustomerId,
  hasProcessedEvent,
  markEventProcessed,
  updateUser,
} from '../services/store.js';

const router = express.Router();

async function resolveUserFromObject(obj) {
  const customerId = typeof obj?.customer === 'string' ? obj.customer : obj?.customer?.id;
  if (customerId) {
    const byCustomer = await getUserByStripeCustomerId(customerId);
    if (byCustomer) return byCustomer;
  }
  const appUserId = obj?.metadata?.appUserId || obj?.client_reference_id;
  if (appUserId) {
    return getUserById(appUserId);
  }
  return null;
}

router.post(
  '/api/webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const signature = req.headers['stripe-signature'];
    if (!signature) {
      return res.status(400).json({ error: 'Missing stripe-signature header.' });
    }

    let event;
    try {
      event = verifyWebhookSignature(req.body, signature);
    } catch (err) {
      console.error(`[WEBHOOK] Signature verification failed: ${err.message}`);
      return res.status(400).json({ error: 'Invalid webhook signature.' });
    }

    try {
      if (await hasProcessedEvent(event.id)) {
        return res.json({ received: true, duplicate: true });
      }

      const obj = event.data?.object;
      const user = await resolveUserFromObject(obj);

      switch (event.type) {
        case 'checkout.session.completed': {
          if (user) {
            const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id;
            await updateUser(user.id, {
              stripeCustomerId: obj.customer || user.stripeCustomerId,
              stripeSubscriptionId: subscriptionId || user.stripeSubscriptionId,
              subscriptionStatus: 'active',
            });
          }
          break;
        }

        case 'invoice.paid': {
          if (user) {
            const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id;
            await updateUser(user.id, {
              stripeSubscriptionId: subscriptionId || user.stripeSubscriptionId,
              subscriptionStatus: 'active',
            });
          }
          break;
        }

        case 'invoice.payment_failed': {
          if (user) {
            await updateUser(user.id, {
              subscriptionStatus: 'past_due',
            });
          }
          break;
        }

        case 'customer.subscription.deleted': {
          if (user) {
            await updateUser(user.id, {
              subscriptionStatus: 'canceled',
            });
          }
          break;
        }

        case 'customer.subscription.updated': {
          if (user && obj?.status) {
            const statusMap = {
              active: 'active',
              trialing: 'active',
              past_due: 'past_due',
              unpaid: 'past_due',
              canceled: 'canceled',
              incomplete_expired: 'canceled',
            };
            const mapped = statusMap[obj.status];
            if (mapped) {
              await updateUser(user.id, {
                stripeSubscriptionId: obj.id || user.stripeSubscriptionId,
                subscriptionStatus: mapped,
              });
            }
          }
          break;
        }

        default:
          break;
      }

      await markEventProcessed(event.id, event.type);
      console.log(`[WEBHOOK] Processed ${event.type} (${event.id})`);
      return res.json({ received: true });
    } catch (err) {
      console.error(`[WEBHOOK] Handler error for ${event.type}: ${err.message}`);
      return res.status(500).json({ error: 'Webhook processing failed.' });
    }
  }
);

export default router;
