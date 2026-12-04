import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken: async () => ({ uid: 'user-1' }) }) },
  initFirebaseAdmin: () => { throw new Error('Not used by reservation tests'); },
}));

import { activePlan, reserveBillingUsage } from '../../api/_billing.js';
import { billingCategoryForAction, BILLING_PLANS, videoCreditCost } from '../../shared/billingPlans.js';

const now = new Date('2026-12-02T00:00:00.000Z');
const initialSubscription = {
  planId: 'starter', status: 'active',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2027-01-01T00:00:00.000Z',
};

const fakeDb = () => {
  const docs = new Map([['subscriptions/user-1', initialSubscription]]);
  const db = {
    collection: (collection) => ({ doc: (id) => ({ path: `${collection}/${id}` }) }),
    runTransaction: async (callback) => callback({
      get: async (ref) => ({ exists: docs.has(ref.path), data: () => docs.get(ref.path) }),
      set: (ref, data) => docs.set(ref.path, data),
      update: (ref, fields) => {
        const original = docs.get(ref.path);
        const next = { ...original, counts: { ...(original.counts || {}) } };
        for (const [key, value] of Object.entries(fields)) {
          if (key.startsWith('counts.')) next.counts[key.slice(7)] = value;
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

  it('keeps billing off until explicitly enabled', async () => {
    const { db, docs } = fakeDb();
    expect(await reserveBillingUsage(db, 'user-1', 'video', 'request-1', now)).toEqual({ allowed: true, enabled: false });
    expect([...docs.keys()]).toEqual(['subscriptions/user-1']);
  });

  it('falls back to free after a paid period expires', () => {
    expect(activePlan(initialSubscription, new Date('2027-01-01T00:00:00.000Z')).planId).toBe('free');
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
    expect(billingCategoryForAction('socialAgent')).toBe('text');
    expect(billingCategoryForAction('videoStatus')).toBeNull();
    expect(BILLING_PLANS.business.priceUsd).toBe(99);
  });
});
