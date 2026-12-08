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
export const bangkokUsageDay = (now = new Date()) => new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const billingStatusForUser = async (db, uid, now = new Date()) => {
  const subscription = await db.collection('subscriptions').doc(uid).get();
  const plan = activePlan(subscription.data(), now);
  const usage = await usageRefFor(db, uid, plan.start).get();
  const recentUsage = await usageRefFor(db, uid, plan.start)
    .collection('events').orderBy('createdAt', 'desc').limit(100).get();
  return {
    enabled: billingEnabled(),
    planId: plan.planId,
    priceUsd: BILLING_PLANS[plan.planId].priceUsd,
    limits: BILLING_PLANS[plan.planId].limits,
    used: usage.data()?.counts || {},
    observed: usage.data()?.observedCounts || usage.data()?.counts || {},
    history: recentUsage.docs.map((event) => ({
      id: event.id,
      category: event.data().category,
      units: event.data().units,
      source: event.data().source,
      charged: event.data().charged === true,
      createdAt: event.data().createdAt,
    })),
    currentPeriodStart: plan.start,
    currentPeriodEnd: plan.end,
    checkoutAvailable: false,
  };
};

export const reserveBillingUsage = async (db, uid, category, idempotencyKey = '', now = new Date(), units = 1, source = '') => {
  const enabled = billingEnabled();
  if (!['text', 'image', 'video', 'music'].includes(category)) throw new Error('Unknown billing category.');
  if (!Number.isInteger(units) || units < 1 || units > 2 || (category !== 'video' && units !== 1)) throw new Error('Invalid billing units.');
  const subscriptionRef = db.collection('subscriptions').doc(uid);
  return db.runTransaction(async (tx) => {
    const subscription = await tx.get(subscriptionRef);
    const plan = activePlan(subscription.data(), now);
    const limit = BILLING_PLANS[plan.planId].limits[category];
    const usageRef = usageRefFor(db, uid, plan.start);
    const day = bangkokUsageDay(now);
    const dailyRef = db.collection('billing_daily_usage').doc(`${day}_${uid}`);
    const feature = String(source || category).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || category;
    const reservationRef = idempotencyKey
      ? db.collection('billing_reservations').doc(createHash('sha256').update(`${uid}:${plan.start}:${category}:${idempotencyKey}`).digest('hex'))
      : null;
    const [usage, reservation, daily] = await Promise.all([
      tx.get(usageRef),
      reservationRef ? tx.get(reservationRef) : Promise.resolve(null),
      tx.get(dailyRef),
    ]);
    const used = Number(usage.data()?.counts?.[category] || 0);
    const observed = Number(usage.data()?.observedCounts?.[category] ?? usage.data()?.counts?.[category] ?? 0);
    if (reservation?.exists) return { allowed: true, enabled, alreadyReserved: true, used, observed, limit, planId: plan.planId };
    if (enabled && used + units > limit) return { allowed: false, enabled, used, limit, planId: plan.planId, reason: limit === 0 ? 'subscription_required' : 'quota_exceeded' };
    if (usage.exists) {
      tx.update(usageRef, {
        ...(enabled ? { [`counts.${category}`]: used + units } : {}),
        [`observedCounts.${category}`]: observed + units,
        updatedAt: now.toISOString(),
      });
    } else {
      tx.set(usageRef, {
        uid, periodStart: plan.start,
        counts: enabled ? { [category]: used + units } : {},
        observedCounts: { [category]: observed + units },
        updatedAt: now.toISOString(),
      });
    }
    tx.set(usageRef.collection('events').doc(), {
      category,
      units,
      source: feature,
      charged: enabled,
      createdAt: now.toISOString(),
    });
    const dailyCounts = daily.data()?.counts || {};
    const dailyCharged = daily.data()?.chargedCounts || {};
    const dailyFeatures = daily.data()?.featureCounts || {};
    tx.set(dailyRef, {
      uid, day,
      counts: { ...dailyCounts, [category]: Number(dailyCounts[category] || 0) + units },
      chargedCounts: { ...dailyCharged, ...(enabled ? { [category]: Number(dailyCharged[category] || 0) + units } : {}) },
      featureCounts: { ...dailyFeatures, [feature]: Number(dailyFeatures[feature] || 0) + units },
      updatedAt: now.toISOString(),
    });
    if (reservationRef) tx.set(reservationRef, { uid, category, units, periodStart: plan.start, createdAt: now.toISOString() });
    return { allowed: true, enabled, used: enabled ? used + units : used, observed: observed + units, limit, planId: plan.planId };
  });
};

// Meter usage even while limits are off. A temporary reporting failure must
// not stop generation unless quota enforcement is enabled.
export const recordBillingUsage = async (...args) => {
  try {
    return await reserveBillingUsage(...args);
  } catch (error) {
    if (billingEnabled()) throw error;
    console.warn('Could not record billing usage:', error?.message || error);
    return { allowed: true, enabled: false, trackingUnavailable: true };
  }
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
