import admin, { initFirebaseAdmin } from '../_firebaseAdmin.js';
import { listAllUserAccounts, monthlyDashboardData, usageReportPeriods } from '../_usageReport.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader?.('Cache-Control', 'no-store');
  const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return res.status(401).json({ error: 'Sign in required.' });
  const month = String(req.query?.month || usageReportPeriods().monthStart.slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Invalid month.' });
  try {
    const db = initFirebaseAdmin();
    const actor = await admin.auth().verifyIdToken(token, true);
    const adminDoc = await db.collection('admins').doc(actor.uid).get();
    if (!adminDoc.exists) return res.status(403).json({ error: 'Admin access required.' });
    const nextMonth = new Date(`${month}-01T00:00:00.000Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const [users, records] = await Promise.all([
      listAllUserAccounts(admin.auth()),
      db.collection('billing_daily_usage').where('day', '>=', `${month}-01`)
        .where('day', '<', nextMonth.toISOString().slice(0, 10)).get(),
    ]);
    return res.status(200).json(monthlyDashboardData(users, records.docs.map((doc) => doc.data()), month));
  } catch (error) {
    if (error?.code === 'auth/id-token-expired' || error?.code === 'auth/argument-error') {
      return res.status(401).json({ error: 'Sign in again.' });
    }
    console.error('Admin usage dashboard failed:', error?.message || error);
    return res.status(503).json({ error: 'Could not load the usage dashboard.' });
  }
}
