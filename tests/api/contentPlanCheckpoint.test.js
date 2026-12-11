import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ publishJSON: vi.fn(), delete: vi.fn() }));
vi.mock('@upstash/qstash', () => ({
  Client: class {
    publishJSON = mocks.publishJSON;
    messages = { delete: mocks.delete };
  },
}));
const { rearmEarlyContentPlanStart, repairMissingContentPlanStarts } = await import('../../api/_contentPlanTiming.js');

const planDb = (item) => {
  const updates = [];
  const doc = { id: 'plan-1', data: () => item };
  const ref = { get: async () => doc };
  let queriedType;
  const collection = {
    doc: () => ref,
    where: (field, _op, value) => { if (field === 'type') queriedType = value; return collection; },
    orderBy: () => collection,
    limit: () => collection,
    get: async () => ({ docs: queriedType === item.type ? [doc] : [] }),
  };
  return {
    updates,
    collection: () => collection,
    runTransaction: async (callback) => callback({
      get: async () => doc,
      update: (_ref, fields) => updates.push(fields),
    }),
  };
};

describe('Content Plan checkpoints', () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.stubEnv('QSTASH_TOKEN', 'test-token');
    vi.stubEnv('APP_URL', 'https://example.com');
    mocks.publishJSON.mockReset().mockResolvedValue({ messageId: 'checkpoint-1' });
    mocks.delete.mockReset();
  });

  it('re-arms an early checkpoint without starting generation', async () => {
    const db = planDb({ status: 'PENDING', nextGenerationAt: new Date(Date.now() + 12 * 24 * 60 * 60_000).toISOString() });
    expect(await rearmEarlyContentPlanStart('plan-1', db)).toBe(true);
    expect(mocks.publishJSON).toHaveBeenCalledOnce();
    expect(mocks.publishJSON.mock.calls[0][0].notBefore).toBeLessThanOrEqual(Math.ceil(Date.now() / 1000) + 6 * 24 * 60 * 60);
    expect(db.updates).toEqual([{ generationTriggerMessageId: 'checkpoint-1' }]);
  });

  it('lets a due checkpoint run the normal generator', async () => {
    const db = planDb({ status: 'PENDING', nextGenerationAt: new Date(Date.now() - 1000).toISOString() });
    expect(await rearmEarlyContentPlanStart('plan-1', db)).toBe(false);
    expect(mocks.publishJSON).not.toHaveBeenCalled();
  });

  it('repairs a saved item that has no trigger', async () => {
    const db = planDb({ type: 'image', status: 'PENDING', nextGenerationAt: new Date(Date.now() + 8 * 24 * 60 * 60_000).toISOString() });
    expect(await repairMissingContentPlanStarts(db)).toBe(1);
    expect(db.updates).toHaveLength(1);
  });
});
