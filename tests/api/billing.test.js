import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken: async () => ({ uid: 'user-1' }) }) },
  initFirebaseAdmin: () => { throw new Error('Not used by reservation tests'); },
}));

import { activePlan, bangkokUsageDay, billingStatusForUser, recordBillingUsage, reserveBillingUsage } from '../../api/_billing.js';
import { billingCategoryForAction, BILLING_PLANS, videoCreditCost } from '../../shared/billingPlans.js';

const now = new Date('2026-12-02T00:00:00.000Z');
const initialSubscription = {
  planId: 'starter', status: 'active',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2027-01-01T00:00:00.000Z',
};

const fakeDb = () => {
  const docs = new Map([['subscriptions/user-1', initialSubscription]]);
  let nextId = 0;
  const collection = (path) => ({
    doc: (id) => {
      const docPath = `${path}/${id || `event-${++nextId}`}`;
      return {
        path: docPath,
        collection: (name) => collection(`${docPath}/${name}`),
        get: async () => ({ exists: docs.has(docPath), data: () => docs.get(docPath) }),
      };
    },
    orderBy: () => ({ limit: (count) => ({ get: async () => ({ docs: [...docs.entries()]
      .filter(([key]) => key.startsWith(`${path}/`))
      .map(([key, value]) => ({ id: key.slice(path.length + 1), data: () => value }))
      .sort((a, b) => b.data().createdAt.localeCompare(a.data().createdAt))
      .slice(0, count) }) }) }),
  });
  const db = {
    collection,
    runTransaction: async (callback) => callback({
      get: async (ref) => ({ exists: docs.has(ref.path), data: () => docs.get(ref.path) }),
      set: (ref, data) => docs.set(ref.path, data),
      update: (ref, fields) => {
        const original = docs.get(ref.path);
        const next = { ...original, counts: { ...(original.counts || {}) }, observedCounts: { ...(original.observedCounts || {}) } };
        for (const [key, value] of Object.entries(fields)) {
          if (key.startsWith('counts.')) next.counts[key.slice(7)] = value;
          else if (key.startsWith('observedCounts.')) next.observedCounts[key.slice(15)] = value;
          else next[key] = value;
        }
        docs.set(ref.path, next);
      },
    }),
  };
  return { db, docs };
};

describe('monthly billing limits', () => {
  afterEach(() => { delete process.env.BILLING_ENFORCEMENT_ENABLED; });

  it('records usage without enforcing limits until billing is enabled', async () => {
    const { db, docs } = fakeDb();
    expect(await reserveBillingUsage(db, 'user-1', 'video', 'request-1', now)).toMatchObject({ allowed: true, enabled: false, used: 0, observed: 1 });
    expect(docs.get('billing_usage/user-1_2026-12-01').counts.video).toBeUndefined();
    expect(docs.get('billing_usage/user-1_2026-12-01').observedCounts.video).toBe(1);
    expect([...docs.keys()].filter((key) => key.includes('/events/'))).toHaveLength(1);
    expect(docs.get('billing_daily_usage/2026-12-02_user-1').counts.video).toBe(1);
  });

  it('groups daily activity by Bangkok date and does not count a retry twice', async () => {
    expect(bangkokUsageDay(new Date('2026-12-01T17:30:00Z'))).toBe('2026-12-02');
    const { db, docs } = fakeDb();
    const atBoundary = new Date('2026-12-01T17:30:00Z');
    await reserveBillingUsage(db, 'user-1', 'video', 'same-job', atBoundary, 2, 'video-khmer');
    await reserveBillingUsage(db, 'user-1', 'video', 'same-job', atBoundary, 2, 'video-khmer');
    expect(docs.get('billing_daily_usage/2026-12-02_user-1')).toMatchObject({
      counts: { video: 2 }, chargedCounts: {}, featureCounts: { 'video-khmer': 2 },
    });
  });

  it('falls back to free after a paid period expires', () => {
    expect(activePlan(initialSubscription, new Date('2027-01-01T00:00:00.000Z')).planId).toBe('free');
  });

  it('does not block generation if usage recording fails while limits are off', async () => {
    const db = { runTransaction: async () => { throw new Error('temporary database outage'); } };
    expect(await recordBillingUsage(db, 'user-1', 'image', '', now, 1, 'imageGenerate'))
      .toMatchObject({ allowed: true, enabled: false, trackingUnavailable: true });
  });

  it('does not turn earlier observed activity into charged credits when limits turn on', async () => {
    const { db } = fakeDb();
    await reserveBillingUsage(db, 'user-1', 'video', 'unmetered', now, 2, 'video-khmer');
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    expect(await reserveBillingUsage(db, 'user-1', 'video', 'charged', now, 1, 'video-standard'))
      .toMatchObject({ allowed: true, used: 1, observed: 3 });
    const status = await billingStatusForUser(db, 'user-1', now);
    expect(status.used.video).toBe(1);
    expect(status.observed.video).toBe(3);
    expect(status.history.map((entry) => entry.charged)).toContain(false);
  });

  it('allows 20 standard starter videos and does not charge a retry twice', async () => {
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    const { db, docs } = fakeDb();
    for (let index = 1; index <= 20; index += 1) {
      expect((await reserveBillingUsage(db, 'user-1', 'video', `request-${index}`, now)).allowed).toBe(true);
    }
    expect((await reserveBillingUsage(db, 'user-1', 'video', 'request-1', now)).alreadyReserved).toBe(true);
    expect(await reserveBillingUsage(db, 'user-1', 'video', 'request-21', now)).toMatchObject({ allowed: false, used: 20, limit: 20, reason: 'quota_exceeded' });
    expect(docs.get('billing_usage/user-1_2026-12-01').counts.video).toBe(20);
    expect([...docs.keys()].filter((key) => key.includes('/events/'))).toHaveLength(20);
  });

  it('reports each charged feature and its units for the signed-in billing period', async () => {
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    const { db } = fakeDb();
    await reserveBillingUsage(db, 'user-1', 'video', 'video-1', now, 2, 'video-khmer');
    await reserveBillingUsage(db, 'user-1', 'image', '', now, 1, 'imageGenerate');
    const status = await billingStatusForUser(db, 'user-1', now);
    expect(status.used).toMatchObject({ video: 2, image: 1 });
    expect(status.observed).toMatchObject({ video: 2, image: 1 });
    expect(status.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'video', units: 2, source: 'video-khmer', charged: true }),
      expect.objectContaining({ category: 'image', units: 1, source: 'imageGenerate' }),
    ]));
  });

  it('charges two credits for each Khmer video and respects mixed usage', async () => {
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    const { db } = fakeDb();
    expect(videoCreditCost({ khmerSpeech: true })).toBe(2);
    expect(videoCreditCost({ khmerSpeech: false })).toBe(1);
    for (let index = 1; index <= 9; index += 1) {
      expect((await reserveBillingUsage(db, 'user-1', 'video', `khmer-${index}`, now, 2)).allowed).toBe(true);
    }
    expect((await reserveBillingUsage(db, 'user-1', 'video', 'standard-1', now, 1)).used).toBe(19);
    expect(await reserveBillingUsage(db, 'user-1', 'video', 'khmer-10', now, 2)).toMatchObject({ allowed: false, used: 19, limit: 20 });
    expect((await reserveBillingUsage(db, 'user-1', 'video', 'standard-2', now, 1)).used).toBe(20);
  });

  it('maps only AI generation actions to a paid category', () => {
    expect(billingCategoryForAction('videoGenerate')).toBe('video');
    expect(billingCategoryForAction('imageGenerate')).toBe('image');
    expect(billingCategoryForAction('imageRefine')).toBe('image');
    expect(billingCategoryForAction('socialAgent')).toBe('text');
    expect(billingCategoryForAction('videoStatus')).toBeNull();
    expect(BILLING_PLANS.business.priceUsd).toBe(99);
  });
});
