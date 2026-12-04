// Operator tool for activating a subscription after payment is independently
// confirmed. Dry run by default. This never charges a card or verifies a bank transfer.
import 'dotenv/config';
import admin, { initFirebaseAdmin } from '../api/_firebaseAdmin.js';
import { BILLING_PLANS } from '../shared/billingPlans.js';

const [identifier, planId, periodStart, periodEnd] = process.argv.slice(2).filter((arg) => arg !== '--apply');
const apply = process.argv.includes('--apply');
if (!identifier || !planId || !periodStart || !periodEnd || !BILLING_PLANS[planId] || planId === 'free') {
  console.error('Usage: npm run set-subscription -- <email-or-uid> <starter|pro|business> <start-ISO> <end-ISO> [--apply]');
  process.exit(1);
}
const start = new Date(periodStart);
const end = new Date(periodEnd);
if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
  console.error('The billing period must have a valid start and later end.');
  process.exit(1);
}
const db = initFirebaseAdmin();
const account = identifier.includes('@')
  ? await admin.auth().getUserByEmail(identifier)
  : await admin.auth().getUser(identifier);
const document = {
  planId,
  status: 'active',
  currentPeriodStart: start.toISOString(),
  currentPeriodEnd: end.toISOString(),
  source: 'manual',
  updatedAt: new Date().toISOString(),
};
console.log(JSON.stringify({ uid: account.uid, email: account.email || null, ...document, mode: apply ? 'apply' : 'dry-run' }, null, 2));
if (apply) {
  await db.collection('subscriptions').doc(account.uid).set(document, { merge: true });
  console.log('Subscription activated. Confirm the payment record and renewal date separately.');
}
