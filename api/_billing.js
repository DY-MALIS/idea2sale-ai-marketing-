import { createHash } from 'node:crypto';
import admin, { initFirebaseAdmin } from './_firebaseAdmin.js';
import { BILLING_PLANS } from '../shared/billingPlans.js';

export const billingEnabled = () => process.env.BILLING_ENFORCEMENT_ENABLED === 'true';

const freePeriod = (now) => {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month, 1)).toISOString(),
    end: new Date(Date.UTC(year, month + 1, 1)).toISOString(),
  };
};

export const activePlan = (record, now = new Date()) => {
  const planId = String(record?.planId || '');
  const start = Date.parse(record?.currentPeriodStart || '');
  const end = Date.parse(record?.currentPeriodEnd || '');
  if (record?.status === 'active' && planId !== 'free' && BILLING_PLANS[planId]
    && Number.isFinite(start) && Number.isFinite(end) && start <= now.getTime() && now.getTime() < end) {
    return { planId, start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  }
  const period = freePeriod(now);
  return { planId: 'free', ...period };
};

const usageRefFor = (db, uid, start) => db.collection('billing_usage').doc(`${uid}_${start.slice(0, 10)}`);

export const billingStatusForUser = async (db, uid, now = new Date()) => {
  const subscription = await db.collection('subscriptions').doc(uid).get();
  const plan = activePlan(subscription.data(), now);
  const usage = await usageRefFor(db, uid, plan.start).get();
  return {
    enabled: billingEnabled(),
    planId: plan.planId,
    priceUsd: BILLING_PLANS[plan.planId].priceUsd,
    limits: BILLING_PLANS[plan.planId].limits,
    used: usage.data()?.counts || {},
    currentPeriodStart: plan.start,
    currentPeriodEnd: plan.end,
    checkoutAvailable: false,
  };
};

export const reserveBillingUsage = async (db, uid, category, idempotencyKey = '', now = new Date(), units = 1) => {
  if (!billingEnabled()) return { allowed: true, enabled: false };
  if (!['text', 'image', 'video', 'music'].includes(category)) throw new Error('Unknown billing category.');
  if (!Number.isInteger(units) || units < 1 || units > 2 || (category !== 'video' && units !== 1)) throw new Error('Invalid billing units.');
  const subscriptionRef = db.collection('subscriptions').doc(uid);
  return db.runTransaction(async (tx) => {
    const subscription = await tx.get(subscriptionRef);
    const plan = activePlan(subscription.data(), now);
    const limit = BILLING_PLANS[plan.planId].limits[category];
    const usageRef = usageRefFor(db, uid, plan.start);
    const reservationRef = idempotencyKey
      ? db.collection('billing_reservations').doc(createHash('sha256').update(`${uid}:${plan.start}:${category}:${idempotencyKey}`).digest('hex'))
      : null;
    const [usage, reservation] = await Promise.all([
      tx.get(usageRef),
      reservationRef ? tx.get(reservationRef) : Promise.resolve(null),
    ]);
    const used = Number(usage.data()?.counts?.[category] || 0);
    if (reservation?.exists) return { allowed: true, alreadyReserved: true, used, limit, planId: plan.planId };
    if (used + units > limit) return { allowed: false, used, limit, planId: plan.planId, reason: limit === 0 ? 'subscription_required' : 'quota_exceeded' };
    if (usage.exists) {
      tx.update(usageRef, { [`counts.${category}`]: used + units, updatedAt: now.toISOString() });
    } else {
      tx.set(usageRef, { uid, periodStart: plan.start, counts: { [category]: used + units }, updatedAt: now.toISOString() });
    }
    if (reservationRef) tx.set(reservationRef, { uid, category, units, periodStart: plan.start, createdAt: now.toISOString() });
    return { allowed: true, used: used + units, limit, planId: plan.planId };
  });
};

export const billingDenial = (res, result) => res.status(402).json({
  code: result.reason === 'quota_exceeded' ? 'MONTHLY_QUOTA_EXCEEDED' : 'SUBSCRIPTION_REQUIRED',
  error: result.reason === 'quota_exceeded'
    ? 'Monthly usage limit reached. Open Plans to review your subscription.'
    : 'A paid subscription is required for this feature. Open Plans to see prices.',
  category: result.category,
  planId: result.planId,
  used: result.used,
  limit: result.limit,
});

export default async function billingStatusHandler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader?.('Cache-Control', 'no-store');
  const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign-in required.' });
  try {
    const db = initFirebaseAdmin();
    const owner = await admin.auth().verifyIdToken(token, true);
    return res.status(200).json(await billingStatusForUser(db, owner.uid));
  } catch (error) {
    console.error('Billing status failed:', error?.message || error);
    return res.status(503).json({ error: 'Could not load subscription status.' });
  }
}
