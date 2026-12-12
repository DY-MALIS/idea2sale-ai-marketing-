import crypto from 'crypto';
import { Receiver } from '@upstash/qstash';
import admin, { initFirebaseAdmin } from '../_firebaseAdmin.js';
import { logAudit } from '../_audit.js';
import { getAutomationAccessToken, recordTikTokPostSync, scheduleTikTokQStashDelivery, markAutomationTokenRevoked } from '../_tiktok.js';
import { claimManualPublish, completeManualPublish } from '../_manualPublishClaim.js';
import { claimPendingPost, findRecentDuplicateTikTokPost, findRecentDuplicateYouTubePost, isSourcePlanActive } from '../_telegramClaim.js';
import { approvalNeeded } from '../_telegramApproval.js';
import { isAuthorizedScheduledRequest } from '../_cronAuth.js';

import { getYouTubeAutomationAccessToken, publishVideoToYouTube, scheduleYouTubeQStashDelivery } from '../_youtube.js';
import { getFacebookPages, publishFacebookReel, publishFacebookPhoto, getFacebookReelStatus, scheduleFacebookQStashDelivery } from '../_facebook.js';
import { notifyAdmins } from '../_alert.js';
import { getUntransformedImageKitVideoUrl } from '../../shared/imageKitUrl.js';
import { downloadTrustedVideo, isTrustedVideoUrl } from '../_videoDownload.js';
import { prepareTikTokVideo } from '../_tiktokVideo.js';

const cancelReplacedPlanPost = async (db, ref, post) => {
  if (await isSourcePlanActive(db, post)) return false;
  await ref.update({ status: 'CANCELLED', cancelledReason: 'Content Plan was replaced.' });
  return true;
};

// Vercel's Hobby plan caps a deployment at 12 serverless functions; this file
// was already one of them, so QStash's per-post delivery callback lives here
// as an action (?action=deliver) instead of its own api/tiktok/deliver.js --
// a 13th function file failed the entire deployment outright ("No more than
// 12 Serverless Functions can be added to a Deployment on the Hobby plan"),
// silently leaving production on the previous build with none of this
// change's fixes.
export const config = { api: { bodyParser: false } };

const getRawBody = (req) => {
  if (typeof req.rawBody === 'string') return Promise.resolve(req.rawBody);
  if (Buffer.isBuffer(req.rawBody)) return Promise.resolve(req.rawBody.toString('utf8'));
  // Tests and other in-process callers can supply an already-parsed body.
  if (req.readableEnded) {
    return Promise.resolve(req.body && typeof req.body === 'object' ? JSON.stringify(req.body) : String(req.body || ''));
  }
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => { req.rawBody = data; resolve(data); });
    req.on('error', reject);
  });
};

async function parseJsonBody(req, res) {
  if (req.body && typeof req.body === 'object') return true;
  try {
    req.body = JSON.parse(await getRawBody(req));
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) return true;
  } catch {
    // Return the same client error for malformed and non-object JSON.
  }
  res.status(400).json({ error: 'A JSON object body is required.' });
  return false;
}

// The signed-in Firebase account must own the TikTok browser connection.
async function resolveActorUid(req) {
  const authHeader = req.headers.authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!idToken) return null;
  try {
    initFirebaseAdmin();
    const decoded = await admin.auth().verifyIdToken(idToken, true);
    return decoded.uid;
  } catch {
    return null;
  }
}

function videoFromDataUrl(videoUrl) {
  const match = String(videoUrl || '').match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) return null;

  const mimeType = match[1] || 'video/mp4';
  if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(mimeType)) {
    const error = new Error('TikTok accepts MP4, MOV, or WebM videos only.');
    // Without this, the catch-all handler below has no way to tell this apart
    // from a real server-side failure and reports it as a 500, which can mislead
    // client-side error handling/monitoring that treats 5xx as retryable/alertable.
    error.status = 400;
    error.code = 'unsupported_video_type';
    throw error;
  }

  return {
    mimeType,
    buffer: Buffer.from(match[2], 'base64'),
  };
}

async function tiktokJson(url, token, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => ({}));
  const apiError = data?.error;
  if (!response.ok || (apiError?.code && apiError.code !== 'ok')) {
    const message = apiError?.message || data?.message || `TikTok request failed with ${response.status}`;
    const code = apiError?.code || data?.code || 'tiktok_error';
    const error = new Error(message);
    error.status = response.status || 500;
    error.code = code;
    throw error;
  }

  return data;
}

const CREATOR_INFO_URL = 'https://open.tiktokapis.com/v2/post/publish/creator_info/query/';
const POST_STATUS_URL = 'https://open.tiktokapis.com/v2/post/publish/status/fetch/';

async function queryTikTokCreatorInfo(token) {
  const response = await tiktokJson(CREATOR_INFO_URL, token, {});
  return response?.data || {};
}

// mediaType 'photo' skips the video-only duration check and the duet/stitch
// toggles (TikTok's photo post_info schema has neither) -- everything else
// (privacy validation, commercial disclosure) applies the same way to a
// scheduled poster post as it does to a scheduled video.
function directPostInfo(creator, options, mediaType = 'video') {
  const fail = (message, code = 'invalid_direct_post_settings') => {
    throw Object.assign(new Error(message), { status: 400, code });
  };
  if (!options || options.consent !== true) fail('Review the TikTok post settings and agree before posting.');
  const privacy = String(options.privacyLevel || '');
  if (!Array.isArray(creator.privacy_level_options) || !creator.privacy_level_options.includes(privacy)) {
    fail('Select one of the privacy options returned by your TikTok account.', 'privacy_level_option_mismatch');
  }
  if (mediaType === 'video') {
    const duration = Number(options.durationSeconds);
    const maxDuration = Number(creator.max_video_post_duration_sec);
    if (!Number.isFinite(duration) || duration <= 0) fail('Wait for the video duration to load before posting.');
    if (Number.isFinite(maxDuration) && maxDuration > 0 && duration > maxDuration) {
      fail(`This TikTok account can post videos up to ${maxDuration} seconds.`);
    }
  }
  const disclosure = options.commercialDisclosure === true;
  const ownBrand = disclosure && options.ownBrand === true;
  const branded = disclosure && options.brandedContent === true;
  if (disclosure && !ownBrand && !branded) fail('Choose Your brand or Branded content for a commercial post.');
  if (branded && privacy === 'SELF_ONLY') fail('Branded content cannot be private. Choose another privacy option.');
  return {
    title: String(options.title || '').trim().slice(0, 2200),
    privacy_level: privacy,
    disable_comment: creator.comment_disabled === true || options.allowComment !== true,
    ...(mediaType === 'video' ? {
      disable_duet: creator.duet_disabled === true || options.allowDuet !== true,
      disable_stitch: creator.stitch_disabled === true || options.allowStitch !== true,
    } : {
      auto_add_music: options.autoAddMusic !== false,
    }),
    brand_content_toggle: branded,
    brand_organic_toggle: ownBrand,
    is_aigc: options.aiGenerated !== false,
  };
}

async function uploadVideo(uploadUrl, video) {
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': video.mimeType,
      'Content-Length': String(video.buffer.length),
      'Content-Range': `bytes 0-${video.buffer.length - 1}/${video.buffer.length}`,
    },
    body: video.buffer,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(detail || `TikTok upload failed with ${response.status}`);
  }
}

function publicUrlRequest(videoUrl) {
  return /^https:\/\//i.test(String(videoUrl || ''));
}

// PULL_FROM_URL requires TikTok to independently verify ownership of the
// video_url's domain (a DNS TXT record or URL-prefix property added in the
// TikTok Developer Portal -- see developers.tiktok.com/doc/content-posting-
// api-media-transfer-guide/#pull_from_url). Our scheduled videos are hosted
// on ImageKit's own shared ik.imagekit.io domain, which we don't control the
// DNS for and can never verify, so PULL_FROM_URL fails every time with "the
// user did not authorize the scope"/"review our URL ownership verification
// rules". Downloading the bytes ourselves and using FILE_UPLOAD instead sidesteps
// that requirement entirely -- TikTok never fetches our URL, so nothing about
// it needs to be pre-verified.
async function videoFromUrl(videoUrl) {
  return downloadTrustedVideo(getUntransformedImageKitVideoUrl(videoUrl, process.env.IMAGEKIT_URL_ENDPOINT || ''));
}

// Shared by the manual "Publish to TikTok" button (handlePublishRequest, cookie
// token) and the cron auto-publisher (runTikTokCron, stored automation token) --
// a data: URL only ever comes from the manual path (a freshly generated video
// still sitting in the browser); the cron path always passes an https:// URL
// (Firebase Storage/ImageKit) since scheduled videos are uploaded ahead of time.
// Both paths end up FILE_UPLOAD -- see videoFromUrl's comment for why the
// https:// case can't use PULL_FROM_URL.
export async function publishVideoToTikTok(token, { videoUrl, title: rawTitle, mode, directPostOptions, beforePublish }) {
  const title = String(rawTitle || 'AI Generated Content').slice(0, 2200);
  const postMode = String(mode || process.env.TIKTOK_POST_MODE || 'inbox').toLowerCase();
  if (!['direct', 'inbox'].includes(postMode)) {
    const error = new Error('Invalid TikTok delivery mode.');
    error.status = 400;
    error.code = 'invalid_post_mode';
    throw error;
  }
  const directPost = postMode === 'direct';
  const endpoint = directPost
    ? 'https://open.tiktokapis.com/v2/post/publish/video/init/'
    : 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/';

  const postInfo = directPost
    ? directPostInfo(await queryTikTokCreatorInfo(token), { ...directPostOptions, title })
    : null;
  const sourceVideo = publicUrlRequest(videoUrl) ? await videoFromUrl(videoUrl) : videoFromDataUrl(videoUrl);

  if (!sourceVideo) {
    const error = new Error('Generated video is missing or is not a valid MP4/MOV/WebM data URL.');
    error.status = 400;
    error.code = 'invalid_video';
    throw error;
  }
  const video = await prepareTikTokVideo(sourceVideo);

  const fileSourceInfo = {
    source: 'FILE_UPLOAD',
    video_size: video.buffer.length,
    chunk_size: video.buffer.length,
    total_chunk_count: 1,
  };

  const body = directPost
    ? {
        post_info: postInfo,
        source_info: fileSourceInfo,
      }
    : { source_info: fileSourceInfo };

  if (beforePublish) await beforePublish();
  const initData = await tiktokJson(endpoint, token, body);
  const publishId = initData?.data?.publish_id;
  const uploadUrl = initData?.data?.upload_url;
  if (!publishId || !uploadUrl) {
    throw Object.assign(new Error('TikTok did not return a publish ID and upload URL.'), { status: 502, code: 'invalid_upload_response' });
  }
  await uploadVideo(uploadUrl, video);

  return { publishId, directPost, title };
}

// Mirrors publishVideoToTikTok above, for a single-photo poster post instead
// of a video. Shared by the interactive "Post to TikTok" button
// (api/tiktok/publish-photo.js) and the Smart Scheduler / Content Plan
// auto-publish path below (deliverOneScheduledTikTokPost) so both go through
// the same TikTok Photo post_info validation instead of drifting apart.
export async function publishPhotoToTikTok(token, { photoUrl, title: rawTitle, mode, directPostOptions }) {
  const title = String(rawTitle || 'AI Generated Content').slice(0, 2200);
  const postMode = String(mode || process.env.TIKTOK_POST_MODE || 'inbox').toLowerCase();
  if (!['direct', 'inbox'].includes(postMode)) {
    const error = new Error('Invalid TikTok delivery mode.');
    error.status = 400;
    error.code = 'invalid_post_mode';
    throw error;
  }
  const directPost = postMode === 'direct';
  if (!/^https:\/\//i.test(String(photoUrl || ''))) {
    throw Object.assign(new Error('Generated poster is missing or could not be uploaded.'), { status: 400, code: 'invalid_image' });
  }

  const postInfo = directPost
    ? directPostInfo(await queryTikTokCreatorInfo(token), { ...directPostOptions, title }, 'photo')
    : { title };

  const body = {
    media_type: 'PHOTO',
    post_mode: directPost ? 'DIRECT_POST' : 'MEDIA_UPLOAD',
    post_info: postInfo,
    source_info: {
      source: 'PULL_FROM_URL',
      photo_images: [photoUrl],
      photo_cover_index: 0,
    },
  };

  const initData = await tiktokJson('https://open.tiktokapis.com/v2/post/publish/content/init/', token, body);
  const publishId = initData?.data?.publish_id;

  return { publishId, directPost, title };
}

async function handleCreatorInfoRequest(req, res) {
  const actorUid = await resolveActorUid(req);
  if (!actorUid) return res.status(401).json({ error: { message: 'Sign in to check TikTok posting settings.', code: 'not_authenticated' } });
  try {
    // Scheduled posts run without browser cookies, so inspect the same owner's
    // stored automation connection that the exact-time callback will use.
    const token = await getAutomationAccessToken(initFirebaseAdmin(), actorUid);
    if (!token) return res.status(401).json({ error: { message: 'Reconnect your TikTok account.', code: 'not_authenticated' } });
    return res.status(200).json({ creator: await queryTikTokCreatorInfo(token) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: { message: error.message, code: error.code || 'creator_info_failed' } });
  }
}

async function handleStatusRequest(req, res) {
  const actorUid = await resolveActorUid(req);
  if (!actorUid) return res.status(401).json({ error: { message: 'Sign in to check TikTok post status.', code: 'not_authenticated' } });
  const publishId = String(req.query?.publishId || '');
  if (!/^[\x21-\x7e]{1,64}$/.test(publishId)) {
    return res.status(400).json({ error: { message: 'Invalid TikTok publish ID.', code: 'invalid_publish_id' } });
  }
  try {
    const token = await getAutomationAccessToken(initFirebaseAdmin(), actorUid);
    if (!token) return res.status(401).json({ error: { message: 'Connect your TikTok account.', code: 'not_authenticated' } });
    const response = await tiktokJson(POST_STATUS_URL, token, { publish_id: publishId });
    const data = response?.data || {};
    if (!['PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD', 'SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE', 'FAILED'].includes(data.status)) {
      throw Object.assign(new Error('TikTok returned an unknown post status.'), { status: 502, code: 'invalid_status_response' });
    }
    return res.status(200).json({
      publishId,
      status: data.status,
      failReason: data.fail_reason ? String(data.fail_reason) : null,
    });
  } catch (error) {
    return res.status(error.status || 500).json({ error: { message: error.message, code: error.code || 'status_failed' } });
  }
}

async function handlePublishRequest(req, res) {
  const actorUid = await resolveActorUid(req);
  if (!actorUid) return res.status(401).json({ error: { message: 'Sign in to publish to TikTok.', code: 'not_authenticated' } });

  let publishClaim;
  try {
    const token = await getAutomationAccessToken(initFirebaseAdmin(), actorUid);
    if (!token) return res.status(401).json({ error: { message: 'Connect your TikTok account.', code: 'not_authenticated' } });
    const videoUrl = String(req.body?.videoUrl || '');
    const { publishId, directPost, title } = await publishVideoToTikTok(token, {
      videoUrl,
      title: req.body?.title,
      mode: req.body?.mode,
      directPostOptions: req.body?.directPostOptions,
      beforePublish: async () => {
        publishClaim = await claimManualPublish(initFirebaseAdmin(), actorUid, 'TIKTOK_VIDEO', videoUrl);
      },
    });
    await completeManualPublish(publishClaim, { publishId });

    try {
      const db = initFirebaseAdmin();
      await logAudit(db, {
        action: 'tiktok_publish_video',
        actorUid,
        meta: { publishId, mode: directPost ? 'direct' : 'inbox' },
      });
      // Feeds the "Recent TikTok Syncs" widget in TikTokAnalytics.tsx, which reads
      // this collection -- server.ts (local dev) already wrote it, but this
      // production handler didn't, so every real publish was invisible there.
      await recordTikTokPostSync(db, {
        publishId,
        title,
        videoUrl,
        userId: actorUid,
        mode: directPost ? 'direct' : 'inbox',
      });
    } catch (auditError) {
      console.error('Audit log failed for tiktok_publish_video:', auditError?.message || auditError);
    }

    return res.status(200).json({
      success: true,
      publishId,
      mode: directPost ? 'direct' : 'inbox',
      message: directPost
        ? 'Video sent to TikTok for direct posting.'
        : 'Video uploaded to TikTok. Open your TikTok inbox/notification to finish editing and post.',
    });
  } catch (error) {
    const code = error.code || 'publish_failed';
    const status = error.status || (/scope/i.test(error.message || '') ? 401 : 500);
    return res.status(status).json({
      error: {
        message: error.message || 'TikTok publishing failed.',
        code,
      },
    });
  }
}

// Claims and publishes exactly one due TikTok scheduled_posts doc. Shared by
// the cron poller's batch loop below and api/tiktok/deliver.js (QStash's
// precise per-post callback) so both paths can never drift apart.
export async function deliverOneScheduledTikTokPost(db, docRef, token) {
  const claim = await claimPendingPost(db, docRef);
  if (!claim.post) return { ok: true, skipped: true };
  const post = claim.post;

  const duplicateId = await findRecentDuplicateTikTokPost(db, post);
  if (duplicateId) {
    await docRef.update({
      status: 'CANCELLED',
      tiktokPublishId: null,
      duplicateOfPostId: duplicateId,
      duplicateSkipped: true,
      errorMessage: `Skipped -- duplicate of already-published post ${duplicateId}`,
    });
    return { ok: true, skippedDuplicate: duplicateId };
  }

  try {
    const requestedMode = post.publishMode === 'TIKTOK_UPLOAD_DRAFT'
      ? 'inbox'
      : post.publishMode === 'TIKTOK_DIRECT_POST'
        ? 'direct'
        : undefined;
    if (await cancelReplacedPlanPost(db, docRef, post)) return { ok: true, skipped: 'plan_replaced' };
    const isPhoto = post.mediaType === 'photo';
    const { publishId, directPost } = isPhoto
      ? await publishPhotoToTikTok(token, {
          photoUrl: post.mediaUrl,
          title: post.content,
          mode: requestedMode,
          directPostOptions: requestedMode === 'direct' ? post.directPostOptions : undefined,
        })
      : await publishVideoToTikTok(token, {
          videoUrl: post.videoUrl,
          title: post.content,
          mode: requestedMode,
          directPostOptions: requestedMode === 'direct' ? post.directPostOptions : undefined,
        });
    await docRef.update({
      // Inbox upload only transfers a draft. The creator must open TikTok and
      // finish the post; reporting it as PUBLISHED made failed expectations
      // impossible to diagnose from the Scheduler.
      status: directPost ? 'SUBMITTED' : 'UPLOADED',
      tiktokPublishId: publishId || null,
      tiktokDeliveryMode: directPost ? 'direct' : 'inbox',
      ...(directPost
        ? { submittedAt: admin.firestore.FieldValue.serverTimestamp() }
        : { uploadedAt: admin.firestore.FieldValue.serverTimestamp() }),
      errorMessage: null,
      tiktokErrorCode: null,
    });
    try {
      await recordTikTokPostSync(db, {
        publishId,
        title: post.content,
        videoUrl: isPhoto ? post.mediaUrl : post.videoUrl,
        mediaType: isPhoto ? 'photo' : 'video',
        userId: post.userId,
        mode: directPost ? 'direct' : 'inbox',
      });
    } catch (syncError) {
      console.error('TikTok post tracking failed after upload:', syncError?.message || syncError);
    }
    if (directPost) {
      // The upload succeeding is not the same as TikTok publishing the post.
      // Ask TikTok for the final result even when its webhook is unavailable.
      await scheduleTikTokQStashDelivery(null, docRef.id, new Date(Date.now() + 2 * 60 * 1000));
    }
    return { ok: true, publishId };
  } catch (error) {
    const code = error?.code || null;
    const message = code === 'unaudited_client_can_only_post_to_private_accounts'
      ? 'Until this app passes TikTok audit, Direct Post requires a private creator account and Only me video visibility. Reconnect an eligible account and create a new schedule.'
      : error?.message || 'TikTok publish failed.';
    await docRef.update({
      status: 'FAILED',
      errorMessage: message,
      tiktokErrorCode: code,
      failedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { ok: false, error: message };
  }
}

export async function refreshSubmittedTikTokPost(docRef, token) {
  const snap = await docRef.get();
  const post = snap.data();
  if (post?.status !== 'SUBMITTED' || !post.tiktokPublishId || post.tiktokDeliveryMode !== 'direct') {
    return { ok: true, skipped: true };
  }
  try {
    const response = await tiktokJson(POST_STATUS_URL, token, { publish_id: post.tiktokPublishId });
    const status = response?.data?.status;
    if (status === 'PUBLISH_COMPLETE') {
      await docRef.update({ status: 'PUBLISHED', publishedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: null });
    } else if (status === 'FAILED') {
      const message = String(response?.data?.fail_reason || 'TikTok did not publish this video.').slice(0, 200);
      await docRef.update({ status: 'FAILED', failedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: message });
      return { ok: false, error: message };
    } else if (['PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD'].includes(status)) {
      const submittedAt = post.submittedAt?.toMillis?.() || new Date(post.submittedAt || post.scheduledTime).getTime();
      if (Number.isFinite(submittedAt) && Date.now() - submittedAt < 60 * 60 * 1000) {
        await scheduleTikTokQStashDelivery(null, docRef.id, new Date(Date.now() + 2 * 60 * 1000));
      }
    } else {
      throw new Error(`Unexpected TikTok Direct Post status: ${status || 'missing'}`);
    }
    return { ok: true, status };
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not check TikTok post status.' };
  }
}

// A scheduled_posts doc that stays claimed (PROCESSING) longer than this got
// interrupted mid-upload by a prior cron invocation timing out/crashing -- once
// claimed it's no longer PENDING, so nothing would ever retry it without this.
const STALE_PROCESSING_MS = 3 * 60 * 1000;
const TIKTOK_NOT_CONNECTED_ERROR = 'Connect your own TikTok account in TikTok Activity, then retry this post.';

async function failUnconnectedTikTokPost(db, ref) {
  const claim = await claimPendingPost(db, ref);
  if (!claim.post) return false;
  await ref.update({
    status: 'FAILED',
    errorMessage: TIKTOK_NOT_CONNECTED_ERROR,
    tiktokErrorCode: 'not_connected',
    failedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return true;
}

// Auto-publishes due TikTok posts created via Smart Scheduler (SchedulerHub.tsx,
// platform TIKTOK). Unlike the manual button above, there's no browser session to
// read a cookie token from, so this uses the stored automation token (see
// getAutomationAccessToken in ../_tiktok.js) -- populated when someone connects
// TikTok via api/tiktok/callback.js. Invoked by vercel.json's cron and the
// GitHub Action fallback poller, both hitting ?action=cron.
async function runTikTokCron(req, res) {
  if (!await isAuthorizedScheduledRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const db = initFirebaseAdmin();
  const nowIso = new Date().toISOString();

  try {
    const staleCutoff = Date.now() - STALE_PROCESSING_MS;
    const stuckSnapshot = await db.collection('scheduled_posts')
      .where('platform', '==', 'TIKTOK')
      .where('status', '==', 'PROCESSING')
      .get();
    await Promise.all(stuckSnapshot.docs.map(async (stuckDoc) => {
      const processingAtMs = stuckDoc.data()?.processingAt?.toMillis?.();
      if (typeof processingAtMs !== 'number' || processingAtMs >= staleCutoff) return;
      // Re-check inside a transaction immediately before resetting -- the run that
      // originally claimed this post can complete (-> PUBLISHED/FAILED) in the gap
      // between the snapshot read above and this write. Only reset if it's still
      // PROCESSING with the same processingAt observed, so a newer attempt's
      // outcome never gets clobbered back to PENDING.
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(stuckDoc.ref);
        const freshData = freshSnap.data();
        const freshProcessingAtMs = freshData?.processingAt?.toMillis?.();
        if (freshData?.status === 'PROCESSING' && freshProcessingAtMs === processingAtMs) {
          tx.update(stuckDoc.ref, { status: 'PENDING' });
        }
      });
    }));

    const snapshot = await db.collection('scheduled_posts')
      .where('platform', '==', 'TIKTOK')
      .where('status', '==', 'PENDING')
      .where('scheduledTime', '<=', nowIso)
      .orderBy('scheduledTime', 'asc')
      .limit(25)
      .get();

    const submitted = await db.collection('scheduled_posts')
      .where('platform', '==', 'TIKTOK')
      .where('status', '==', 'SUBMITTED')
      .limit(10)
      .get();

    const dueDocs = snapshot.docs
      .slice(0, 5); // video uploads/inits are heavy -- keep each tick small

    if (dueDocs.length === 0 && submitted.docs.length === 0) {
      return res.status(200).json({ ok: true, checkedAt: nowIso, processed: 0, results: [] });
    }

    const results = [];
    for (const doc of dueDocs) {
      if (await approvalNeeded(db, doc.ref)) {
        results.push({ id: doc.id, ok: true, skipped: 'awaiting_approval' });
        continue;
      }
      const ownerId = doc.data()?.userId;
      let tokenRefreshFailed = false;
      const token = ownerId ? await getAutomationAccessToken(db, ownerId).catch((error) => {
        console.error('TikTok token refresh failed for post owner:', error?.message);
        tokenRefreshFailed = true;
        return null;
      }) : null;
      if (tokenRefreshFailed) {
        results.push({ id: doc.id, ok: true, skipped: 'token_refresh_failed' });
        continue;
      }
      if (!token) {
        const markedFailed = await failUnconnectedTikTokPost(db, doc.ref);
        results.push({ id: doc.id, ok: false, skipped: markedFailed ? 'owner_not_connected' : 'already_handled' });
        continue;
      }
      const result = await deliverOneScheduledTikTokPost(db, doc.ref, token);
      results.push({ id: doc.id, ...result });
      if (!result.ok) await notifyAdmins(`TikTok scheduled post ${doc.id} failed (cron): ${result.error}`);
    }

    for (const doc of submitted.docs) {
      const ownerId = doc.data()?.userId;
      const token = ownerId ? await getAutomationAccessToken(db, ownerId).catch(() => null) : null;
      if (!token) continue;
      const result = await refreshSubmittedTikTokPost(doc.ref, token);
      results.push({ id: doc.id, ...result });
    }

    return res.status(200).json({ ok: true, checkedAt: nowIso, processed: results.length, results });
  } catch (error) {
    const message = error?.message || 'Scheduled TikTok runner failed.';
    await notifyAdmins(`TikTok cron runner crashed: ${message}`);
    return res.status(500).json({ ok: false, error: message });
  }
}

// Called by SchedulerHub.tsx right after it writes a TikTok or YouTube scheduled_posts
// doc directly to Firestore (unlike Telegram scheduling, TikTok's create path
// is a plain client-side addDoc, not a server endpoint, so nothing else here
// would ever get a chance to enqueue precise delivery). Best-effort: the
// periodic cron/GitHub Action poller still covers this post if QStash
// scheduling itself fails. Return queue status so the UI can explain a slower
// fallback without misreporting the already-saved post as a failed schedule.
async function handleScheduleQstash(req, res) {
  const authHeader = req.headers.authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!idToken) return res.status(401).json({ error: 'Authentication required.' });
  // Firebase Admin must be initialized before verifying a token. This action
  // is often a cold serverless invocation, separate from the create request.
  const uid = await resolveActorUid(req);
  if (!uid) return res.status(401).json({ error: 'Invalid or expired session.' });

  const postId = String(req.body?.postId || '').trim();
  if (!postId) {
    return res.status(400).json({ error: 'postId and a valid scheduledTime are required.' });
  }

  try {
    const db = initFirebaseAdmin();
    const snap = await db.collection('scheduled_posts').doc(postId).get();
    if (!snap.exists || snap.data()?.userId !== uid) {
      return res.status(404).json({ error: 'Scheduled post not found.' });
    }
    const post = snap.data();
    const scheduledDate = new Date(String(post.scheduledTime || ''));
    if (!['TIKTOK', 'YOUTUBE', 'FACEBOOK'].includes(post.platform) || post.status !== 'PENDING' || Number.isNaN(scheduledDate.getTime())) {
      return res.status(400).json({ error: 'A pending TikTok, YouTube, or Facebook post with a valid scheduled time is required.' });
    }
    const queued = post.platform === 'YOUTUBE'
      ? await scheduleYouTubeQStashDelivery(req, postId, scheduledDate)
      : post.platform === 'FACEBOOK'
        ? await scheduleFacebookQStashDelivery(postId, scheduledDate)
        : await scheduleTikTokQStashDelivery(req, postId, scheduledDate);
    return res.status(200).json({ ok: true, preciseDeliveryQueued: queued === true });
  } catch (error) {
    console.error('Failed to schedule QStash delivery:', error?.message || error);
  }
  return res.status(200).json({ ok: true, preciseDeliveryQueued: false });
}

// When the precise queue and periodic poller both lag, the owner can deliver
// an already-due post from the timeline. The normal claim transaction still
// prevents duplicate uploads if QStash or a cron run races with this request.
async function handleDeliverDueRequest(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  const uid = await resolveActorUid(req);
  if (!uid) return res.status(401).json({ error: 'Sign in to deliver this post.' });
  const postId = String(req.body?.postId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(postId)) return res.status(400).json({ error: 'Invalid post ID.' });

  try {
    const db = initFirebaseAdmin();
    const ref = db.collection('scheduled_posts').doc(postId);
    const snap = await ref.get();
    const post = snap.data();
    if (!snap.exists || post?.userId !== uid || !['TIKTOK', 'YOUTUBE', 'FACEBOOK'].includes(post.platform)) {
      return res.status(404).json({ error: 'Scheduled post not found.' });
    }
    if (post.status !== 'PENDING') return res.status(409).json({ error: 'This post is no longer pending.' });
    const dueAt = new Date(post.scheduledTime).getTime();
    if (!Number.isFinite(dueAt) || dueAt > Date.now()) {
      return res.status(400).json({ error: 'This post is not due yet.' });
    }
    if (await approvalNeeded(db, ref)) return res.status(409).json({ error: 'Waiting for approval in Telegram.' });
    const expectsPhotoMedia = (post.platform === 'FACEBOOK' || post.platform === 'TIKTOK') && post.mediaType === 'photo';
    if (expectsPhotoMedia ? !post.mediaUrl : !post.videoUrl) {
      return res.status(400).json({ error: 'This scheduled post has no attached media.' });
    }

    let result;
    if (post.platform === 'TIKTOK') {
      const token = await getAutomationAccessToken(db, uid);
      if (!token) return res.status(409).json({ error: 'Reconnect TikTok before delivering this post.' });
      result = await deliverOneScheduledTikTokPost(db, ref, token);
    } else if (post.platform === 'YOUTUBE') {
      result = await deliverOneScheduledYouTubePost(db, ref);
    } else {
      result = await deliverOneScheduledFacebookPost(db, ref);
    }
    if (!result.ok) return res.status(502).json({ ok: false, error: result.error || 'Delivery failed.' });
    return res.status(200).json(result);
  } catch (error) {
    console.error('Owner-requested delivery failed:', error?.message || error);
    return res.status(500).json({ ok: false, error: error?.message || 'Delivery failed.' });
  }
}

// QStash's precise per-post callback (see scheduleTikTokQStashDelivery in
// ../_tiktok.js for why this exists rather than relying solely on the
// periodic poller). Mirrors api/telegram/deliver.js's signature-verification
// shape. Vercel bodyParser is disabled for this route so the signature is
// checked against the exact bytes QStash sent, including whitespace.
async function handleDeliverAction(req, res, platform = 'TIKTOK') {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  const rawBody = await getRawBody(req);

  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY;
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY;
  if (!currentSigningKey || !nextSigningKey) {
    console.error('QStash signing keys are not configured; refusing unsigned delivery work.');
    return res.status(500).json({ error: 'QStash signing keys are not configured.' });
  }
  const signature = req.headers['upstash-signature'];
  if (!signature) {
    return res.status(401).json({ error: 'Missing QStash signature.' });
  }
  try {
    const receiver = new Receiver({ currentSigningKey, nextSigningKey });
    const isValid = await receiver.verify({ signature, body: rawBody });
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid QStash signature.' });
    }
  } catch (error) {
    return res.status(401).json({ error: error?.message || 'QStash signature verification failed.' });
  }

  let payload;
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  const postId = String(payload?.postId || '').trim();
  if (!postId) {
    return res.status(400).json({ error: 'postId is required.' });
  }

  try {
    const db = initFirebaseAdmin();
    const ref = db.collection('scheduled_posts').doc(postId);

    const postSnap = await ref.get();
    if (!postSnap.exists || postSnap.data()?.platform !== platform) {
      return res.status(200).json({ ok: true, skipped: 'wrong_platform_or_missing' });
    }
    if (await approvalNeeded(db, ref)) return res.status(200).json({ ok: true, skipped: 'awaiting_approval' });
    if (platform === 'YOUTUBE') {
      const result = await deliverOneScheduledYouTubePost(db, ref);
      if (!result.ok) await notifyAdmins(`YouTube scheduled post ${postId} failed (QStash): ${result.error}`);
      return res.status(200).json(result);
    }
    if (platform === 'FACEBOOK') {
      const result = postSnap.data()?.status === 'SUBMITTED'
        ? await refreshFacebookReelStatus(db, ref)
        : await deliverOneScheduledFacebookPost(db, ref);
      if (!result.ok) await notifyAdmins(`Facebook scheduled post ${postId} failed (QStash): ${result.error}`);
      return res.status(200).json(result);
    }
    const ownerId = postSnap.data()?.userId;
    let token;
    try {
      token = ownerId ? await getAutomationAccessToken(db, ownerId) : null;
    } catch (error) {
      const message = error?.message || 'TikTok token refresh failed.';
      await notifyAdmins(`TikTok auto-publish token refresh failed (QStash delivery for ${postId}): ${message}`);
      return res.status(200).json({ ok: true, skipped: 'token_refresh_failed' });
    }
    if (!token) {
      const markedFailed = await failUnconnectedTikTokPost(db, ref);
      return res.status(200).json({ ok: false, skipped: markedFailed ? 'not_connected' : 'already_handled' });
    }

    const result = postSnap.data()?.status === 'SUBMITTED'
      ? await refreshSubmittedTikTokPost(ref, token)
      : await deliverOneScheduledTikTokPost(db, ref, token);
    if (!result.ok) {
      await notifyAdmins(`TikTok scheduled post ${postId} failed (QStash): ${result.error}`);
    }
    return res.status(200).json(result);
  } catch (error) {
    const message = error?.message || 'Delivery failed.';
    await notifyAdmins(`${platform} QStash delivery crashed for post ${postId}: ${message}`);
    return res.status(500).json({ ok: false, error: message });
  }
}

// Human-readable mapping for authorization.removed's numeric `reason` code --
// see https://developers.tiktok.com/doc/webhooks-events.
const WEBHOOK_REVOKE_REASONS = {
  0: 'an unknown reason',
  1: 'the user disconnecting the app',
  2: 'the account being deleted',
  3: 'the account holder\'s age changing',
  4: 'the account being banned',
  5: 'the developer revoking access',
};

export async function applyTikTokPublishEvent(db, event, content) {
  const status = {
    'post.publish.inbox_delivered': 'SEND_TO_USER_INBOX',
    'post.publish.complete': 'PUBLISH_COMPLETE',
    'post.publish.failed': 'FAILED',
    'post.publish.publicly_available': 'PUBLISH_COMPLETE',
  }[event];
  const publishId = String(content?.publish_id || '');
  if (!status || !publishId || publishId.includes('/') || publishId.length > 128) return false;
  const postRef = db.collection('tiktok_posts').doc(publishId);
  const postSnapshot = await postRef.get();
  if (!postSnapshot.exists) return false;
  await postRef.update({
    status,
    ...(status === 'FAILED' ? { failReason: String(content?.reason || 'TikTok did not publish this video.').slice(0, 200) } : {}),
    ...(content?.post_id ? { postId: String(content.post_id) } : {}),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  if (status === 'PUBLISH_COMPLETE' || status === 'FAILED') {
    const scheduled = await db.collection('scheduled_posts').where('tiktokPublishId', '==', publishId).limit(10).get();
    await Promise.all(scheduled.docs.map((doc) => doc.ref.update(status === 'FAILED'
      ? { status: 'FAILED', errorMessage: String(content?.reason || 'TikTok did not publish this video.').slice(0, 200), failedAt: admin.firestore.FieldValue.serverTimestamp() }
      : { status: 'PUBLISHED', publishedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: null })));
  }
  return true;
}

// TikTok's Webhooks product (see vercel.json's rewrite of /api/tiktok/webhook
// to here -- a dedicated api/tiktok/webhook.js file would be the deployment's
// 13th serverless function, which the Hobby plan rejects outright, the same
// constraint that put ?action=deliver here instead of its own file). Reacts to
// authorization.removed so a disconnected/banned/revoked automation account is
// caught the instant TikTok tells us, instead of only surfacing as a string of
// failed scheduled posts once someone notices.
async function handleWebhookAction(req, res) {
  const rawBody = await getRawBody(req);

  const clientSecret = (process.env.TIKTOK_CLIENT_SECRET || process.env.VITE_TIKTOK_CLIENT_SECRET || '').trim();
  if (!clientSecret) {
    console.error('TIKTOK_CLIENT_SECRET is not configured; refusing an unverifiable TikTok webhook.');
    return res.status(500).json({ error: 'TIKTOK_CLIENT_SECRET is not configured.' });
  }

  // Header shape per TikTok's docs: "t=<unix_seconds>,s=<hex hmac-sha256>".
  const signatureHeader = String(req.headers['tiktok-signature'] || '');
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((pair) => pair.split('=').map((v) => v.trim()))
  );
  const timestamp = parts.t;
  const signature = parts.s;
  if (!timestamp || !signature) {
    return res.status(401).json({ error: 'Missing or malformed Tiktok-Signature header.' });
  }

  // Rejects both stale retries and a captured signature being replayed later.
  const WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;
  if (!Number.isFinite(Number(timestamp)) || Math.abs(Date.now() - Number(timestamp) * 1000) > WEBHOOK_MAX_AGE_MS) {
    return res.status(401).json({ error: 'Stale webhook signature.' });
  }

  const expected = crypto.createHmac('sha256', clientSecret).update(`${timestamp}.${rawBody}`).digest('hex');
  const signatureBuffer = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  const isValid = signatureBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(signatureBuffer, expectedBuffer);
  if (!isValid) {
    return res.status(401).json({ error: 'Invalid webhook signature.' });
  }

  let payload;
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  // TikTok requires an immediate 200 to acknowledge receipt and retries on
  // anything else -- do the (fast, non-blocking) work first, but never let a
  // downstream hiccup (Firestore, the alert) turn into a TikTok retry storm.
  try {
    if (payload?.event === 'authorization.removed') {
      let reasonCode;
      try {
        reasonCode = JSON.parse(payload?.content || '{}')?.reason;
      } catch {
        reasonCode = undefined;
      }
      const reasonLabel = WEBHOOK_REVOKE_REASONS[reasonCode] || `reason code ${reasonCode}`;
      const db = initFirebaseAdmin();
      const revoked = await markAutomationTokenRevoked(db, { openId: payload?.user_openid, reason: reasonLabel });
      if (revoked) {
        await notifyAdmins(`TikTok disconnected the automation account (${reasonLabel}). Scheduled TikTok posts are paused until someone reconnects TikTok.`);
      }
    } else if (String(payload?.event || '').startsWith('post.publish.')) {
      const content = typeof payload?.content === 'string' ? JSON.parse(payload.content) : payload?.content;
      const db = initFirebaseAdmin();
      await applyTikTokPublishEvent(db, payload.event, content);
    }
  } catch (error) {
    console.error('TikTok webhook processing failed:', error?.message || error);
  }

  return res.status(200).json({ ok: true });
}

// Claims and publishes exactly one due YOUTUBE scheduled_posts doc -- mirrors
// deliverOneScheduledTikTokPost above. Unlike TikTok, the YouTube
// Data API takes raw video bytes (no publish-by-URL option), so this
// downloads the stored clip first.
async function deliverOneScheduledYouTubePost(db, docRef) {
  const claim = await claimPendingPost(db, docRef);
  if (!claim.post) return { ok: true, skipped: true };
  const post = claim.post;

  const duplicateId = await findRecentDuplicateYouTubePost(db, post);
  if (duplicateId) {
    const original = (await db.collection('scheduled_posts').doc(duplicateId).get()).data() || {};
    if (!original.youtubeVideoId) {
      const error = `Duplicate of post ${duplicateId}; its YouTube video ID is unknown. Check YouTube Studio before retrying.`;
      await docRef.update({ status: 'FAILED', errorMessage: error, failedAt: admin.firestore.FieldValue.serverTimestamp() });
      return { ok: false, error };
    }
    await docRef.update({
      status: 'CANCELLED',
      youtubeVideoId: original.youtubeVideoId,
      youtubePrivacyStatus: original.youtubePrivacyStatus || null,
      youtubeUploadStatus: original.youtubeUploadStatus || null,
      youtubeChannelId: original.youtubeChannelId || null,
      youtubeChannelTitle: original.youtubeChannelTitle || null,
      duplicateOfPostId: duplicateId,
      duplicateSkipped: true,
      errorMessage: `Skipped -- duplicate of already-published post ${duplicateId}`,
    });
    return { ok: true, skippedDuplicate: duplicateId };
  }

  try {
    const accessToken = post.userId ? await getYouTubeAutomationAccessToken(db, post.userId) : null;
    if (!accessToken) {
      throw Object.assign(new Error('YouTube is not connected. Connect it from Smart Scheduler.'), { code: 'not_connected' });
    }
    if (!post.videoUrl) throw new Error('This scheduled post has no video to upload.');

    const { buffer: videoBuffer, mimeType } = await downloadTrustedVideo(getUntransformedImageKitVideoUrl(post.videoUrl, process.env.IMAGEKIT_URL_ENDPOINT || ''));

    if (await cancelReplacedPlanPost(db, docRef, post)) return { ok: true, skipped: 'plan_replaced' };
    const { videoId, privacyStatus, uploadStatus, channelId, channelTitle } = await publishVideoToYouTube(accessToken, {
      videoBuffer,
      mimeType,
      title: post.content,
      description: post.content,
      privacyStatus: ['private', 'unlisted', 'public'].includes(post.youtubeRequestedPrivacyStatus)
        ? post.youtubeRequestedPrivacyStatus
        : process.env.YOUTUBE_PRIVACY_STATUS,
    });
    await docRef.update({
      status: 'PUBLISHED',
      youtubeVideoId: videoId,
      youtubePrivacyStatus: privacyStatus,
      youtubeUploadStatus: uploadStatus,
      youtubeChannelId: channelId,
      youtubeChannelTitle: channelTitle,
      publishedAt: admin.firestore.FieldValue.serverTimestamp(),
      errorMessage: null,
      youtubeErrorCode: null,
    });
    return { ok: true, videoId };
  } catch (error) {
    await docRef.update({
      status: 'FAILED',
      errorMessage: error?.message || 'YouTube publish failed.',
      youtubeErrorCode: error?.code || null,
      failedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { ok: false, error: error?.message || 'YouTube publish failed.' };
  }
}

// Auto-publishes due YouTube posts created via Smart Scheduler
// (SchedulerHub.tsx, platform YOUTUBE). Invoked by vercel.json's cron, same
// shared-secret check as runTikTokCron above.
async function runYouTubeCron(req, res) {
  if (!await isAuthorizedScheduledRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const db = initFirebaseAdmin();
  const nowIso = new Date().toISOString();

  try {
    const staleCutoff = Date.now() - STALE_PROCESSING_MS;
    const stuckSnapshot = await db.collection('scheduled_posts')
      .where('platform', '==', 'YOUTUBE')
      .where('status', '==', 'PROCESSING')
      .get();
    await Promise.all(stuckSnapshot.docs.map(async (stuckDoc) => {
      const processingAtMs = stuckDoc.data()?.processingAt?.toMillis?.();
      if (typeof processingAtMs !== 'number' || processingAtMs >= staleCutoff) return;
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(stuckDoc.ref);
        const freshData = freshSnap.data();
        const freshProcessingAtMs = freshData?.processingAt?.toMillis?.();
        if (freshData?.status === 'PROCESSING' && freshProcessingAtMs === processingAtMs) {
          tx.update(stuckDoc.ref, { status: 'PENDING' });
        }
      });
    }));

    const snapshot = await db.collection('scheduled_posts')
      .where('platform', '==', 'YOUTUBE')
      .where('status', '==', 'PENDING')
      .where('scheduledTime', '<=', nowIso)
      .orderBy('scheduledTime', 'asc')
      .limit(10)
      .get();

    const dueDocs = snapshot.docs
      .slice(0, 3); // video downloads/uploads are heavy -- keep each tick small

    const results = [];
    for (const doc of dueDocs) {
      results.push(await deliverOneScheduledYouTubePost(db, doc.ref));
    }

    return res.status(200).json({ ok: true, checkedAt: nowIso, processed: results.length, results });
  } catch (error) {
    const message = error?.message || 'YouTube cron failed.';
    console.error('YouTube cron failed:', message);
    await notifyAdmins(`YouTube auto-publish cron crashed: ${message}`);
    return res.status(500).json({ error: message });
  }
}

async function refreshFacebookReelStatus(db, docRef) {
  const snap = await docRef.get();
  const post = snap.data();
  if (post?.status !== 'SUBMITTED' || !post.facebookVideoId) return { ok: true, skipped: true };
  try {
    const connection = await getFacebookPages(db, post.userId);
    const page = connection?.pages?.find(item => item.id === post.facebookPageId);
    if (!page) throw new Error('Facebook Page connection was removed. Reconnect your Page.');
    const data = await getFacebookReelStatus(page.accessToken, post.facebookVideoId);
    const state = data.status?.video_status;
    if (state === 'published' || data.status?.publishing_phase?.status === 'complete') {
      await docRef.update({ status: 'PUBLISHED', publishedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: null });
    } else if (state === 'error' || data.status?.publishing_phase?.status === 'error') {
      await docRef.update({ status: 'FAILED', failedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: 'Facebook could not process this Reel.' });
      return { ok: false, error: 'Facebook could not process this Reel.' };
    } else {
      // A single two-minute check can still see Facebook processing the Reel.
      // Continue polling for the first hour; the daily cron remains a fallback
      // when QStash is unavailable or processing takes longer.
      const submittedAt = post.submittedAt?.toMillis?.() || new Date(post.submittedAt || post.scheduledTime).getTime();
      if (Number.isFinite(submittedAt) && Date.now() - submittedAt < 60 * 60 * 1000) {
        await scheduleFacebookQStashDelivery(docRef.id, new Date(Date.now() + 2 * 60 * 1000));
      }
    }
    return { ok: true, status: state || 'processing' };
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not check Facebook Reel status.' };
  }
}

async function deliverOneScheduledFacebookPost(db, docRef) {
  const claim = await claimPendingPost(db, docRef);
  if (!claim.post) return { ok: true, skipped: true };
  const post = claim.post;
  try {
    const connection = await getFacebookPages(db, post.userId);
    const page = connection?.pages?.find(item => item.id === post.facebookPageId);
    if (!page) throw new Error('Facebook Page is not connected. Connect the Page again in Smart Scheduler.');
    if (post.mediaType === 'photo') {
      if (!post.mediaUrl) throw new Error('This scheduled Facebook photo has no image.');
      if (!isTrustedVideoUrl(post.mediaUrl)) throw new Error('Upload the photo to the app storage before publishing.');
      if (await cancelReplacedPlanPost(db, docRef, post)) return { ok: true, skipped: 'plan_replaced' };
      const facebookPhotoId = await publishFacebookPhoto(page.accessToken, page.id, post.mediaUrl, post.content);
      await docRef.update({ status: 'PUBLISHED', facebookPhotoId, publishedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: null });
      return { ok: true, facebookPhotoId, status: 'PUBLISHED' };
    }
    if (!post.videoUrl) throw new Error('This scheduled Facebook post has no video.');
    const duplicate = await db.collection('scheduled_posts')
      .where('platform', '==', 'FACEBOOK').where('videoUrl', '==', post.videoUrl).get();
    const recent = duplicate.docs.find(item => item.id !== post.id && item.data()?.facebookPageId === post.facebookPageId
      && ['SUBMITTED', 'PUBLISHED'].includes(item.data()?.status)
      && Math.abs(new Date(item.data()?.scheduledTime).getTime() - new Date(post.scheduledTime).getTime()) < 15 * 60 * 1000);
    if (recent) {
      const original = recent.data();
      await docRef.update({
        status: original.status,
        facebookVideoId: original.facebookVideoId || null,
        duplicateSkipped: true,
        errorMessage: `Skipped duplicate of ${recent.id}`,
        ...(original.status === 'PUBLISHED' ? { publishedAt: admin.firestore.FieldValue.serverTimestamp() } : { submittedAt: admin.firestore.FieldValue.serverTimestamp() }),
      });
      return { ok: true, skippedDuplicate: recent.id };
    }
    // Use the same source clip as TikTok and YouTube. The preview URL may
    // contain an ImageKit delivery transform that Meta cannot fetch reliably.
    const facebookVideoUrl = getUntransformedImageKitVideoUrl(post.videoUrl, process.env.IMAGEKIT_URL_ENDPOINT || '');
    if (await cancelReplacedPlanPost(db, docRef, post)) return { ok: true, skipped: 'plan_replaced' };
    const facebookVideoId = await publishFacebookReel(page.accessToken, facebookVideoUrl, post.content);
    await docRef.update({ status: 'SUBMITTED', facebookVideoId, facebookPageId: page.id, submittedAt: admin.firestore.FieldValue.serverTimestamp(), errorMessage: null });
    await scheduleFacebookQStashDelivery(docRef.id, new Date(Date.now() + 2 * 60 * 1000));
    return { ok: true, facebookVideoId, status: 'SUBMITTED' };
  } catch (error) {
    const message = error?.message || 'Facebook publish failed.';
    await docRef.update({ status: 'FAILED', errorMessage: message, facebookErrorCode: error?.code || null, failedAt: admin.firestore.FieldValue.serverTimestamp() });
    return { ok: false, error: message };
  }
}

async function runFacebookCron(req, res) {
  if (!await isAuthorizedScheduledRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const db = initFirebaseAdmin();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const pending = await db.collection('scheduled_posts')
      .where('platform', '==', 'FACEBOOK').where('status', '==', 'PENDING')
      .where('scheduledTime', '<=', nowIso).orderBy('scheduledTime', 'asc').limit(5).get();
    const submitted = await db.collection('scheduled_posts')
      .where('platform', '==', 'FACEBOOK').where('status', '==', 'SUBMITTED')
      .where('scheduledTime', '<=', nowIso).orderBy('scheduledTime', 'asc').limit(5).get();
    const processing = await db.collection('scheduled_posts')
      .where('platform', '==', 'FACEBOOK').where('status', '==', 'PROCESSING').get();
    const results = [];
    for (const doc of pending.docs) results.push(await deliverOneScheduledFacebookPost(db, doc.ref));
    for (const doc of submitted.docs) results.push(await refreshFacebookReelStatus(db, doc.ref));
    for (const doc of processing.docs) {
      if (now - (doc.data()?.processingAt?.toMillis?.() || now) > STALE_PROCESSING_MS) {
        await doc.ref.update({ status: 'FAILED', errorMessage: 'Facebook delivery was interrupted. Check the Page before retrying to avoid a duplicate.', failedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
    }
    return res.status(200).json({ ok: true, processed: results.length, results });
  } catch (error) {
    console.error('Facebook cron failed:', error?.message || error);
    return res.status(500).json({ error: error?.message || 'Facebook cron failed.' });
  }
}

export default async function handler(req, res) {
  if (req.query?.action === 'status') {
    if (req.method !== 'GET') return res.status(405).json({ error: { message: 'Method not allowed' } });
    return handleStatusRequest(req, res);
  }
  if (req.query?.action === 'creatorInfo') {
    if (req.method !== 'GET') return res.status(405).json({ error: { message: 'Method not allowed' } });
    return handleCreatorInfoRequest(req, res);
  }
  if (req.query?.action === 'cron') {
    return runTikTokCron(req, res);
  }

  if (req.query?.action === 'youtubeCron') {
    return runYouTubeCron(req, res);
  }
  if (req.query?.action === 'facebookCron') {
    return runFacebookCron(req, res);
  }

  if (req.query?.action === 'deliver') {
    return handleDeliverAction(req, res);
  }

  if (req.query?.action === 'youtubeDeliver') {
    return handleDeliverAction(req, res, 'YOUTUBE');
  }
  if (req.query?.action === 'facebookDeliver') {
    return handleDeliverAction(req, res, 'FACEBOOK');
  }

  if (req.query?.action === 'webhook') {
    return handleWebhookAction(req, res);
  }

  if (req.query?.action === 'scheduleQstash') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
    if (!await parseJsonBody(req, res)) return;
    return handleScheduleQstash(req, res);
  }

  if (req.query?.action === 'deliverDue') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
    if (!await parseJsonBody(req, res)) return;
    return handleDeliverDueRequest(req, res);
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: { message: 'Method not allowed' } });
  }

  if (!await parseJsonBody(req, res)) return;
  return handlePublishRequest(req, res);
}
