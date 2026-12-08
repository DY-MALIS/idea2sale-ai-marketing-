import admin, { initFirebaseAdmin } from '../_firebaseAdmin.js';
import { isAuthorizedScheduledRequest } from '../_cronAuth.js';
import { dailyAndMonthToDateCsv, dailyUsageCaption, listAllUserAccounts, summarizeUsageForUsers, usageReportCaption, usageReportCsv, usageReportPeriods } from '../_usageReport.js';

const reportDefinitions = (now) => {
  const { day, monthStart, previousMonthStart } = usageReportPeriods(now);
  const nextDay = new Date(`${day}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const reports = [{
    kind: 'daily', key: `daily_${day}`, label: day, start: day,
    end: nextDay.toISOString().slice(0, 10), monthStart,
  }];
  if (day === monthStart) reports.push({
    kind: 'monthly', key: `monthly_${previousMonthStart.slice(0, 7)}`,
    label: previousMonthStart.slice(0, 7), start: previousMonthStart, end: monthStart,
  });
  return reports;
};

const sendReportToAdmin = async (fetchImpl, token, chatId, report, summary, monthToDate) => {
  const form = new FormData();
  form.set('chat_id', chatId);
  form.set('caption', report.kind === 'daily'
    ? dailyUsageCaption(report.label, summary.totals, monthToDate.totals)
    : usageReportCaption(report.kind, report.label, summary.totals));
  form.set('document', new Blob([
    report.kind === 'daily' ? dailyAndMonthToDateCsv(summary, monthToDate) : usageReportCsv(summary),
  ], { type: 'text/csv;charset=utf-8' }), `${report.key}.csv`);
  const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error(`Telegram report delivery failed: ${result.description || response.status}`);
};

const listAllUsers = () => listAllUserAccounts(admin.auth());

export const sendScheduledUsageReports = async (db, { now = new Date(), fetchImpl = fetch, token, chatId, listUsers = listAllUsers } = {}) => {
  if (!token || !chatId) throw new Error('Private admin Telegram chat is not configured.');
  const users = await listUsers();
  const outcomes = [];
  for (const report of reportDefinitions(now)) {
    const reportRef = db.collection('billing_reports').doc(report.key);
    const claimed = await db.runTransaction(async (tx) => {
      const saved = await tx.get(reportRef);
      const data = saved.data() || {};
      if (data.status === 'SENT' || (data.status === 'SENDING'
        && Date.parse(data.updatedAt || '') > now.getTime() - 10 * 60 * 1000)) return false;
      tx.set(reportRef, { status: 'SENDING', updatedAt: now.toISOString(), kind: report.kind, label: report.label }, { merge: true });
      return true;
    });
    if (!claimed) {
      outcomes.push({ kind: report.kind, label: report.label, skipped: true });
      continue;
    }
    try {
      const recordsSnapshot = await db.collection('billing_daily_usage')
        .where('day', '>=', report.start).where('day', '<', report.end).get();
      const summary = summarizeUsageForUsers(users, recordsSnapshot.docs.map((doc) => doc.data()));
      let monthToDate;
      if (report.kind === 'daily') {
        const monthSnapshot = await db.collection('billing_daily_usage')
          .where('day', '>=', report.monthStart).where('day', '<', report.end).get();
        monthToDate = summarizeUsageForUsers(users, monthSnapshot.docs.map((doc) => doc.data()));
      }
      await sendReportToAdmin(fetchImpl, token, chatId, report, summary, monthToDate);
      await reportRef.set({ status: 'SENT', updatedAt: new Date().toISOString(), userCount: summary.totals.userCount }, { merge: true });
      outcomes.push({ kind: report.kind, label: report.label, users: summary.totals.userCount, sent: true });
    } catch (error) {
      await reportRef.set({ status: 'FAILED', updatedAt: new Date().toISOString(), error: String(error?.message || error).slice(0, 300) }, { merge: true });
      throw error;
    }
  }
  return outcomes;
};

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!await isAuthorizedScheduledRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.setHeader?.('Cache-Control', 'no-store');
  try {
    const reports = await sendScheduledUsageReports(initFirebaseAdmin(), {
      token: String(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
      chatId: String(process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim(),
    });
    return res.status(200).json({ ok: true, reports });
  } catch (error) {
    console.error('Daily usage report failed:', error?.message || error);
    return res.status(503).json({ ok: false, error: 'Could not deliver the private usage report.' });
  }
}
