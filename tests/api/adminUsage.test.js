import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ adminAccess: true, records: [], listUsers: vi.fn(), verify: vi.fn() }));
vi.mock('../../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken: mocks.verify, listUsers: mocks.listUsers }) },
  initFirebaseAdmin: () => ({
    collection: (name) => {
      if (name === 'admins') return { doc: () => ({ get: async () => ({ exists: mocks.adminAccess }) }) };
      if (name === 'billing_daily_usage') {
        const filters = [];
        const query = {
          where: (field, op, value) => { filters.push({ field, op, value }); return query; },
          get: async () => ({ docs: mocks.records.filter((record) => filters.every(({ field, op, value }) =>
            op === '>=' ? record[field] >= value : record[field] < value)).map((record) => ({ data: () => record })) }),
        };
        return query;
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  }),
}));

import handler from '../../api/admin/usage.js';

const response = () => ({ status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn() });

beforeEach(() => {
  mocks.adminAccess = true;
  mocks.records = [{ uid: 'u1', day: '2026-12-02', counts: { video: 2 }, chargedCounts: { video: 2 }, featureCounts: { 'video-khmer': 2 } }];
  mocks.verify.mockResolvedValue({ uid: 'admin-1' });
  mocks.listUsers.mockResolvedValue({ users: [{ uid: 'u1', email: 'one@example.com' }, { uid: 'u2', email: 'two@example.com' }] });
});

it('requires a signed-in administrator for cross-account usage', async () => {
  const unauthenticated = response();
  await handler({ method: 'GET', headers: {}, query: { month: '2026-12' } }, unauthenticated);
  expect(unauthenticated.status).toHaveBeenCalledWith(401);
  mocks.adminAccess = false;
  const nonAdmin = response();
  await handler({ method: 'GET', headers: { authorization: 'Bearer token' }, query: { month: '2026-12' } }, nonAdmin);
  expect(nonAdmin.status).toHaveBeenCalledWith(403);
});

it('returns a monthly trend and all users, including users with zero activity', async () => {
  const res = response();
  await handler({ method: 'GET', headers: { authorization: 'Bearer token' }, query: { month: '2026-12' } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  const data = res.json.mock.calls[0][0];
  expect(data.totals).toMatchObject({ userCount: 2, activeUsers: 1, counts: { video: 2 } });
  expect(data.rows).toHaveLength(2);
  expect(data.trend).toEqual([expect.objectContaining({ day: '2026-12-02', video: 2 })]);
});
