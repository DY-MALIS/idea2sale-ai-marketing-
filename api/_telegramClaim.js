import { FieldValue } from 'firebase-admin/firestore';
import { validContentPlanPost } from './_telegramApproval.js';

// Atomically claims a scheduled post for delivery: reads the doc, and only if
// it is still PENDING, flips it to PROCESSING in the same transaction. Used by
// both api/telegram/deliver.js (QStash webhook) and api/telegram/run-scheduled.js
// (cron poller) — both can race to deliver the same post around its due time,
// and a plain get()-then-update() has a window where both see "PENDING" and
// both publish to Telegram. The transaction makes the claim compare-and-swap
// so only one caller ever wins it.
export async function claimPendingPost(db, ref) {
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { skipped: 'not_found' };
    const data = { id: snap.id, ...snap.data() };
    if (data.status !== 'PENDING') return { skipped: data.status };
    if (data.nextAttemptAt && new Date(data.nextAttemptAt).getTime() > Date.now()) return { skipped: 'backoff' };
    if (ref.parent?.id === 'scheduled_posts' && data.approvalRequired === true && data.approvalStatus !== 'APPROVED') {
      return { skipped: 'legacy_approval_hold' };
    }
    if (ref.parent?.id === 'scheduled_posts' && new Date(data.scheduledTime).getTime() > Date.now()) return { skipped: 'not_due' };
    if (data.sourcePlanItemId) {
      const source = await tx.get(db.collection('content_plan_items').doc(data.sourcePlanItemId));
      if (!source.exists || source.data()?.supersededBy || !validContentPlanPost(ref.id, data, source.data())) {
        tx.update(ref, { status: 'CANCELLED', cancelledReason: 'Content Plan was replaced.' });
        return { skipped: 'plan_replaced' };
      }
    }
    tx.update(ref, { status: 'PROCESSING', processingAt: FieldValue.serverTimestamp() });
    return { post: data };
  });
  return result;
}

export async function isSourcePlanActive(db, post) {
  if (!post?.sourcePlanItemId) return true;
  const source = await db.collection('content_plan_items').doc(post.sourcePlanItemId).get();
  return source.exists && !source.data()?.supersededBy
    && validContentPlanPost(post.id, post, source.data());
}

// Second, cross-document safety net: the atomic claim above only stops the
// *same* scheduled_posts doc from being sent twice. It can't stop two
// *different* docs that ended up holding the same media -- e.g. a
// double-submitted schedule form, or a client retry after a network error
// that actually reached the server. Both docs independently claim fine and
// each publishes, so the same video/photo goes out to Telegram twice. Equality-
// only filters (platform/mediaUrl/status) need no composite index.
const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;

export async function findRecentDuplicateTelegramPost(db, post) {
  return findRecentDuplicatePost(db, 'TELEGRAM', post, 'mediaUrl');
}

// Same cross-document safety net, for TikTok's scheduled_posts docs (see
// runTikTokCron in api/tiktok/publish.js) -- a double-submitted Smart Scheduler
// form there is just as capable of creating two separate PENDING docs for the
// same video, and claimPendingPost alone can't stop two *different* docs from
// each independently publishing it. A TikTok video post stores its media under
// `videoUrl` (see SchedulerHub.tsx); a TikTok photo post (Content Plan image
// items auto-published to TikTok) stores it under `mediaUrl` instead.
export async function findRecentDuplicateTikTokPost(db, post) {
  return findRecentDuplicatePost(db, 'TIKTOK', post, post?.mediaType === 'photo' ? 'mediaUrl' : 'videoUrl');
}

// Same cross-document safety net, for YouTube's scheduled_posts docs (see
// runYouTubeCron in api/tiktok/publish.js).
export async function findRecentDuplicateYouTubePost(db, post) {
  return findRecentDuplicatePost(db, 'YOUTUBE', post, 'videoUrl');
}

async function findRecentDuplicatePost(db, platform, post, urlField) {
  const url = String(post?.[urlField] || '').trim();
  // A media URL can be reused by different customers. Never treat another
  // customer's upload as this owner's completed post.
  const ownerId = String(post?.userId || '').trim();
  if (!url || !ownerId) return null;

  const snapshot = await db
    .collection('scheduled_posts')
    .where('platform', '==', platform)
    .where(urlField, '==', url)
    .get();

  const cutoff = Date.now() - DUPLICATE_WINDOW_MS;
  const match = snapshot.docs.find((docSnap) => {
    if (docSnap.id === post.id) return false;
    const data = docSnap.data();
    if (data?.userId !== ownerId || data?.status !== 'PUBLISHED') return false;
    const publishedAtMs = data.publishedAt?.toMillis?.();
    return typeof publishedAtMs === 'number' && publishedAtMs >= cutoff;
  });

  return match ? match.id : null;
}
