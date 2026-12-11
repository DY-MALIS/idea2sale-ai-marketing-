import { Client as QStashClient } from '@upstash/qstash';
import { getScheduledCallbackBaseUrl } from './_callbackUrl.js';

export const contentPlanLeadMs = (type) => type === 'video' ? 15 * 60_000 : 5 * 60_000;
// QStash Free permits at most seven days of delay. Leave a full day of margin
// for clock skew and delivery retries, then re-arm long-range plans on wake-up.
export const contentPlanCheckpointMs = 6 * 24 * 60 * 60_000;

export const contentPlanNotBefore = (nextGenerationAt, now = Date.now()) => {
  const due = new Date(nextGenerationAt).getTime();
  if (!Number.isFinite(due)) throw new Error('Invalid Content Plan generation time.');
  return Math.ceil(Math.max(now + 1000, Math.min(due, now + contentPlanCheckpointMs)) / 1000);
};

export const contentPlanTiming = (scheduledAt, type, now = Date.now()) => {
  const due = new Date(scheduledAt).getTime();
  if (!Number.isFinite(due)) throw new Error('Invalid Content Plan scheduled time.');
  return {
    approvalDueAt: new Date(due).toISOString(),
    nextGenerationAt: new Date(Math.max(now, due - contentPlanLeadMs(type))).toISOString(),
  };
};

// Asia/Bangkok has no daylight-saving shift, so adding a day preserves the
// customer's local clock time when a daily quota defers an item.
export const nextContentPlanQuotaTiming = (approvalDueAt, type, now = Date.now()) => {
  let due = new Date(approvalDueAt).getTime();
  if (!Number.isFinite(due)) throw new Error('Invalid Content Plan approval time.');
  do { due += 24 * 60 * 60_000; } while (due - contentPlanLeadMs(type) <= now);
  return { approvalDueAt: new Date(due).toISOString(), nextGenerationAt: new Date(due - contentPlanLeadMs(type)).toISOString() };
};

const qstashClient = () => {
  const token = String(process.env.QSTASH_TOKEN || '').trim();
  if (!token) throw new Error('QSTASH_TOKEN is not configured.');
  return new QStashClient({ token, baseUrl: process.env.QSTASH_URL });
};

export async function cancelContentPlanStart(messageId) {
  if (messageId) await qstashClient().messages.delete(messageId);
}

export async function scheduleContentPlanStart(itemId, nextGenerationAt, db = null) {
  const client = qstashClient();
  const queued = await client.publishJSON({
    url: `${getScheduledCallbackBaseUrl()}/api/telegram/deliver`,
    body: { contentPlanStartId: itemId },
    notBefore: contentPlanNotBefore(nextGenerationAt),
  });
  if (db && queued?.messageId) {
    const ref = db.collection('content_plan_items').doc(itemId);
    const active = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.data()?.status !== 'PENDING' || snap.data()?.nextGenerationAt !== nextGenerationAt) return false;
      tx.update(ref, { generationTriggerMessageId: queued.messageId });
      return true;
    });
    if (!active) await cancelContentPlanStart(queued.messageId);
  }
  return queued;
}

export async function rearmEarlyContentPlanStart(itemId, db) {
  const snapshot = await db.collection('content_plan_items').doc(itemId).get();
  const item = snapshot.data();
  if (!item || item.status !== 'PENDING') return true;
  if (!item.nextGenerationAt || new Date(item.nextGenerationAt).getTime() <= Date.now()) return false;
  await scheduleContentPlanStart(itemId, item.nextGenerationAt, db);
  return true;
}

// The hourly scheduler scan also repairs plans saved before checkpoint support
// was deployed, including rows whose initial QStash publish was rejected.
export async function repairMissingContentPlanStarts(db) {
  let repaired = 0;
  for (const type of ['image', 'video']) {
    let attempts = 0;
    const snapshot = await db.collection('content_plan_items')
      .where('status', '==', 'PENDING')
      .where('type', '==', type)
      .orderBy('scheduledDate', 'asc')
      .limit(200)
      .get();
    for (const doc of snapshot.docs) {
      const item = doc.data();
      if (item.generationTriggerMessageId || !item.nextGenerationAt || new Date(item.nextGenerationAt).getTime() <= Date.now()) continue;
      if (attempts >= 10) break;
      attempts += 1;
      try {
        await scheduleContentPlanStart(doc.id, item.nextGenerationAt, db);
        repaired += 1;
      } catch (error) {
        console.error(`Content Plan trigger repair failed for ${doc.id}:`, error);
      }
    }
  }
  return repaired;
}
