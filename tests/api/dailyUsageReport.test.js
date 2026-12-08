import { describe, expect, it, vi } from 'vitest';
import handler, { sendScheduledUsageReports } from '../../api/telegram/daily-usage-report.js';
import { summarizeUsageForUsers, usageReportCsv, usageReportPeriods } from '../../api/_usageReport.js';

const reportDb = () => {
  const saved = new Map();
  const users = [
    { id: 'u1', data: () => ({ email: 'one@example.com', displayName: 'One' }) },
    { id: 'u2', data: () => ({ email: 'two@example.com', displayName: 'Two' }) },
  ];
  const daily = [
    { uid: 'u1', day: '2026-11-30', counts: { video: 2 }, chargedCounts: { video: 2 }, featureCounts: { 'video-khmer': 2 } },
    { uid: 'u1', day: '2026-12-01', counts: { image: 1 }, chargedCounts: {}, featureCounts: { imageGenerate: 1 } },
    { uid: 'u1', day: '2026-12-02', counts: { image: 1 }, chargedCounts: { image: 1 }, featureCounts: { imageGenerate: 1 } },
  ];
  const db = {
    collection: (name) => {
      if (name === 'billing_daily_usage') {
        const filters = [];
        const query = {
          where: (field, op, value) => { filters.push({ field, op, value }); return query; },
          get: async () => ({ docs: daily.filter((record) => filters.every(({ field, op, value }) =>
            op === '>=' ? record[field] >= value : record[field] < value)).map((record) => ({ data: () => record })) }),
        };
        return query;
      }
      return { doc: (id) => ({
        path: `${name}/${id}`,
        set: async (value) => saved.set(`${name}/${id}`, { ...(saved.get(`${name}/${id}`) || {}), ...value }),
      }) };
    },
    runTransaction: async (callback) => callback({
      get: async (ref) => ({ data: () => saved.get(ref.path) }),
      set: (ref, value) => saved.set(ref.path, { ...(saved.get(ref.path) || {}), ...value }),
    }),
  };
  return { db, users: users.map((user) => ({ uid: user.id, ...user.data() })) };
};

describe('private scheduled usage reports', () => {
  it('does not expose all-user usage to an unauthenticated caller', async () => {
    const req = { method: 'GET', headers: {}, query: {} };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Unauthorized' });
  });

  it('uses Bangkok dates and includes zero-activity users in the CSV', () => {
    expect(usageReportPeriods(new Date('2026-11-30T17:05:00Z'))).toMatchObject({
      day: '2026-12-01', previousMonthStart: '2026-11-01',
    });
    const summary = summarizeUsageForUsers([{ uid: 'u1', email: 'one@example.com' }, { uid: 'u2', email: 'two@example.com' }], [
      { uid: 'u1', counts: { video: 2 }, chargedCounts: { video: 2 }, featureCounts: { 'video-khmer': 2 } },
    ]);
    expect(summary.totals).toMatchObject({ userCount: 2, activeUsers: 1, counts: { video: 2 } });
    expect(usageReportCsv(summary)).toContain('two@example.com');
  });

  it('sends daily and previous-month CSV reports once to the admin chat', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }));
    const { db, users } = reportDb();
    const options = { now: new Date('2026-12-01T11:00:00Z'), fetchImpl, token: 'test-token', chatId: 'admin-chat', listUsers: async () => users };
    expect(await sendScheduledUsageReports(db, options)).toMatchObject([
      { kind: 'daily', sent: true, users: 2 }, { kind: 'monthly', sent: true, users: 2 },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][1].body.get('chat_id')).toBe('admin-chat');
    const monthlyCsv = await fetchImpl.mock.calls[1][1].body.get('document').text();
    expect(monthlyCsv).toContain('one@example.com');
    expect(monthlyCsv).toContain('video-khmer: 2');
    expect((await sendScheduledUsageReports(db, options)).every((report) => report.skipped)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('puts month-to-date totals beside daily activity in each daily report', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }));
    const { db, users } = reportDb();
    await sendScheduledUsageReports(db, {
      now: new Date('2026-12-02T11:00:00Z'), fetchImpl,
      token: 'test-token', chatId: 'admin-chat', listUsers: async () => users,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const form = fetchImpl.mock.calls[0][1].body;
    expect(form.get('caption')).toContain('image: today 1, month to date 2');
    const csv = await form.get('document').text();
    expect(csv).toContain('today image uses');
    expect(csv).toContain('month-to-date image uses');
    expect(csv).toContain('imageGenerate: 2');
    expect(csv).toContain('two@example.com');
  });
});
