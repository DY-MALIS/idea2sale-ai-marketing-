import { startKhmerVideoJob } from '../_khmerVideo.js';
import { recordBillingUsage } from '../_billing.js';
import { videoCreditCost } from '../../shared/billingPlans.js';
import admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { initFirebaseAdmin } from '../_firebaseAdmin.js';
import { Client as QStashClient } from '@upstash/qstash';
import sharp from 'sharp';
import { logAudit } from '../_audit.js';
import { claimPendingPost, findRecentDuplicateTelegramPost } from '../_telegramClaim.js';
import { claimManualPublish, completeManualPublish } from '../_manualPublishClaim.js';
import { releaseApprovalHeldPosts } from '../_directPublishingMigration.js';
import { getScheduledCallbackBaseUrl } from '../_callbackUrl.js';
import { notifyAdmins } from '../_alert.js';
import { runUsageChecks } from '../_usageMonitor.js';
import { isAuthorizedScheduledRequest } from '../_cronAuth.js';
import { generateOpenRouterImage, generateOpenRouterText, startOpenRouterVideo } from '../_openrouter.js';
import { preparePlanVideoSpeech } from '../_videoSpeech.js';
import { generateKhmerSpeech } from '../_khmerNarration.js';
import { applyPosterTextOverlay } from '../_posterOverlay.js';
import { getUntransformedImageKitVideoUrl } from '../../shared/imageKitUrl.js';
import { attributeSharedTelegramPost, contentPlanCaptionText, resolveTelegramDestination as resolveAccountTelegramDestination } from '../_telegramDestination.js';
import { validateTelegramConnection, telegramFailure, TelegramConnectionError } from '../_telegramConnection.js';
import { telegramRetryPlan } from '../_telegramRetry.js';
import { queueContentPlanDestinations } from '../_contentPlanFanout.js';
import { contentPlanVideoReady } from '../_contentPlanVideoReady.js';
import { deleteGeneratedAsset, deleteRejectedPlanMedia, generatedAsset } from '../_contentPlanMedia.js';
import { contentPlanDay } from '../_contentPlanQuota.js';
import { contentPlanLeadMs, repairMissingContentPlanStarts } from '../_contentPlanTiming.js';
import { claimScheduledPlanItem, sendQuotaNotice } from '../_contentPlanClaim.js';
import reviewVideoHandler from './_review-video.js';
import { createCloudinaryUploadAuth } from '../_cloudinaryStorage.js';
import {
  applyImageKitDeliveryTransform,
  applyImageKitLogoOverlay,
  createImageKitUploadAuth,
  isImageKitMediaUrl,
  uploadMediaDataUrl as uploadImageKitMediaDataUrl,
} from '../_imagekitUpload.js';

export { applyImageKitDeliveryTransform, applyImageKitLogoOverlay, initFirebaseAdmin };

export const GENERATED_VIDEO_STATUSES = Object.freeze(['DONE', 'PROCESSING', 'REVIEW', 'READY']);

// A replacement can cancel an item while a paid provider call is in flight.
// Do not turn that cancelled item back into PROCESSING/FAILED afterwards.
const updateActivePlanItem = (db, ref, fields) => db.runTransaction(async (tx) => {
  const fresh = await tx.get(ref);
  if (!fresh.exists || fresh.data()?.status !== 'PROCESSING' || fresh.data()?.supersededBy) return false;
  tx.update(ref, fields);
  return true;
});

export const isStalledContentPlanVideoStart = (item, nowMs = Date.now()) => {
  const startedAtMs = item?.processingAt?.toMillis?.();
  return item?.status === 'PROCESSING' && item?.type === 'video' && !item?.videoJobId
    && typeof startedAtMs === 'number' && nowMs - startedAtMs > 10 * 60 * 1000;
};

export const isStalledContentPlanImage = (item, nowMs = Date.now()) => {
  const startedAtMs = item?.processingAt?.toMillis?.();
  return item?.status === 'PROCESSING' && item?.type === 'image'
    && typeof startedAtMs === 'number' && nowMs - startedAtMs > 10 * 60 * 1000;
};

// Server-side equivalent of PosterGen.tsx's applyLogoWatermark (that one uses
// the browser Canvas API, unavailable here) -- same compact logo badge,
// so a Content Plan image gets the business's actual logo instead of shipping
// as a generic AI image with no real branding on it.
const LOGO_MARGIN_RATIO = 0.045;
const LOGO_WIDTH_RATIO = 0.12;
export const applyLogoWatermarkServer = async (imageDataUrl, logoDataUrl) => {
  if (!logoDataUrl) return imageDataUrl;
  try {
    const baseMatch = String(imageDataUrl).match(/^data:([^;,]+);base64,(.+)$/);
    const logoMatch = String(logoDataUrl).match(/^data:([^;,]+);base64,(.+)$/);
    if (!baseMatch || !logoMatch) return imageDataUrl;
    const baseBuffer = Buffer.from(baseMatch[2], 'base64');
    const logoBuffer = Buffer.from(logoMatch[2], 'base64');
    const baseImage = sharp(baseBuffer);
    const { width } = await baseImage.metadata();
    if (!width) return imageDataUrl;
    const margin = Math.round(width * LOGO_MARGIN_RATIO);
    const badgeSize = Math.round(width * (LOGO_WIDTH_RATIO + 0.025));
    const logoMaxSize = Math.round(width * LOGO_WIDTH_RATIO);
    const resizedLogo = await sharp(logoBuffer).resize({ width: logoMaxSize, height: logoMaxSize, fit: 'inside' }).png().toBuffer();
    const { width: logoWidth, height: logoHeight } = await sharp(resizedLogo).metadata();
    if (!logoWidth || !logoHeight) return imageDataUrl;
    const badgeX = width - margin - badgeSize;
    const badge = Buffer.from(`<svg width="${badgeSize}" height="${badgeSize}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${badgeSize}" height="${badgeSize}" rx="${Math.round(badgeSize * 0.18)}" fill="#ffffff" fill-opacity="0.96"/></svg>`);
    const composited = await baseImage
      .composite([
        { input: badge, top: margin, left: badgeX },
        { input: resizedLogo, top: margin + Math.round((badgeSize - logoHeight) / 2), left: badgeX + Math.round((badgeSize - logoWidth) / 2) },
      ])
      .png()
      .toBuffer();
    return `data:image/png;base64,${composited.toString('base64')}`;
  } catch (error) {
    console.error('Logo watermark failed, using the unwatermarked image:', error?.message || error);
    return imageDataUrl;
  }
};


// Telegram rejects the whole send with "message caption is too long" if a photo/video/
// document caption exceeds 1024 characters (sendMessage's own text has a separate, higher
// 4096 limit) — truncate defensively so a long caption never silently blocks delivery.
export const TELEGRAM_CAPTION_LIMIT = 1024;
const TELEGRAM_MESSAGE_LIMIT = 4096;
export const truncateForTelegram = (text, limit) => {
  const value = String(text || '');
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
};

export const escapeTelegramHtml = (value = '') => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

export const formatTelegramHtml = (value = '') => escapeTelegramHtml(value)
  .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
  .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
  .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  // Single-marker italic, run after ** is already consumed above -- requires a
  // non-space character on both sides of the marker so things like "5 * 2" or a
  // lone bullet dash never get misread as the start of emphasis.
  .replace(/(?<![*\w])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?!\*)/g, '<i>$1</i>')
  .replace(/(?<![_\w])_([^\s_][^_\n]*?[^\s_]|[^\s_])_(?!_)/g, '<i>$1</i>')
  // Telegram has no <ul>/<li> -- the closest visual equivalent is a plain bullet.
  .replace(/^\s*[-*]\s+/gm, '• ');

// formatTelegramHtml can *expand* text (e.g. a markdown link's `[label](url)`
// becomes the longer `<a href="url">label</a>`), so truncating the raw markdown
// to `limit` first doesn't guarantee the formatted HTML sent to Telegram still
// fits under it. Binary-search the raw cutoff instead so the formatted result
// does. This stays well-formed because formatTelegramHtml only ever emits a tag
// for a *fully matched* markdown construct -- slicing raw text never leaves a
// half-open tag, it just leaves the trailing partial construct unmatched (and
// thus untouched, escaped plain text).
export const telegramTextFor = (text, limit) => {
  const raw = String(text || '');
  const full = formatTelegramHtml(raw);
  if (full.length <= limit) return full;

  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (formatTelegramHtml(raw.slice(0, mid)).length <= limit - 1) lo = mid;
    else hi = mid - 1;
  }
  return `${formatTelegramHtml(raw.slice(0, lo))}…`;
};

const verifyUser = async (req) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) {
    const error = new Error('Please sign in before scheduling auto-posts.');
    error.statusCode = 401;
    throw error;
  }
  // Some user-facing actions (publishing-status and immediate post) verify
  // authentication before their handler needs Firestore. On a cold Vercel
  // invocation there is no default Admin app yet, so admin.auth() would throw
  // before the saved Telegram destination could be read. Initialization is
  // idempotent and must happen before every direct Admin Auth access.
  initFirebaseAdmin();
  return admin.auth().verifyIdToken(token, true);
};

const createSignedUpload = async (req, res) => {
  const decoded = await verifyUser(req);
  const folder = `/telegram-media/${decoded.uid}`;
  const auth = req.body?.provider === 'cloudinary'
    ? createCloudinaryUploadAuth({ folder })
    : await createImageKitUploadAuth({ folder, fileName: req.body?.fileName || 'media.mp4', contentType: req.body?.contentType || 'video/mp4' });

  return res.status(200).json({
    ok: true,
    ...auth,
    folder,
  });
};

export const uploadMediaDataUrl = (options) => uploadImageKitMediaDataUrl({
  folder: '/telegram-media',
  ...options,
});

// ImageKit can return 403 "Video transformations limit exceeded" even for a
// plain video URL because its default delivery optimizes video automatically.
// Uploaded MP4s need no processing for Telegram; orig-true serves their bytes
// without spending video transformation quota. Keep substantive transforms
// (such as narration or logo overlays) on generated videos intact.
export const telegramMediaUrlFor = (mediaUrl, mediaType) => {
  const source = String(mediaUrl || '').trim();
  if (mediaType !== 'video' || !isImageKitMediaUrl(source)) {
    return applyImageKitDeliveryTransform(source, mediaType === 'video' ? 'video' : 'photo');
  }
  return getUntransformedImageKitVideoUrl(source, process.env.IMAGEKIT_URL_ENDPOINT || '');
};

const MAX_TELEGRAM_UPLOAD_BYTES = 50 * 1000 * 1000;
const MAX_TELEGRAM_PHOTO_BYTES = 10 * 1000 * 1000;
const isTrustedMediaDownloadUrl = (mediaUrl) => {
  if (isImageKitMediaUrl(mediaUrl)) return true;
  try {
    const url = new URL(mediaUrl);
    return url.protocol === 'https:' && ['firebasestorage.googleapis.com', 'storage.googleapis.com'].includes(url.hostname);
  } catch {
    return false;
  }
};

// Telegram can fetch at most 20 MB from a URL, while multipart video uploads
// may be up to 50 MB. Download only our own storage URLs and upload the bytes
// directly so large videos and long ImageKit filenames can be published.
export const uploadTelegramMediaUrl = async ({ token, chatId, mediaUrl, mediaType, caption }) => {
  if (!isTrustedMediaDownloadUrl(mediaUrl)) throw new Error('The scheduled media URL is not from app storage. Please upload the file again.');
  const isVideo = mediaType === 'video';
  const maxBytes = isVideo ? MAX_TELEGRAM_UPLOAD_BYTES : MAX_TELEGRAM_PHOTO_BYTES;
  const source = await fetch(mediaUrl, { signal: AbortSignal.timeout(120000) });
  if (!source.ok) {
    throw new Error(source.status === 403 && isImageKitMediaUrl(mediaUrl)
      ? 'The stored video is unavailable from ImageKit. Please upload the original file again or restore the ImageKit video allowance.'
      : `The stored media could not be downloaded (HTTP ${source.status}). Please upload the file again.`);
  }
  const declaredSize = Number(source.headers.get('content-length'));
  if (declaredSize > maxBytes) throw new Error(isVideo
    ? 'Telegram accepts video files up to 50 MB. Please choose a smaller file.'
    : 'Telegram accepts photos up to 10 MB. Please choose a smaller image.');
  const bytes = Buffer.from(await source.arrayBuffer());
  if (!bytes.length || bytes.length > maxBytes) throw new Error(isVideo
    ? 'The video is empty or exceeds Telegram\'s 50 MB limit.'
    : 'The photo is empty or exceeds Telegram\'s 10 MB limit.');
  const contentType = source.headers.get('content-type') || '';
  if (isVideo && !/^video\//i.test(contentType)) throw new Error('The stored video URL did not return a video file. Please upload the file again.');
  const form = new FormData();
  form.set('chat_id', String(chatId));
  if (caption) {
    form.set('caption', caption);
    form.set('parse_mode', 'HTML');
  }
  form.set(isVideo ? 'video' : 'photo', new Blob([bytes], { type: isVideo ? 'video/mp4' : contentType || 'image/jpeg' }), isVideo ? 'telegram-video.mp4' : 'telegram-photo.jpg');
  let response;
  let data;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${isVideo ? 'sendVideo' : 'sendPhoto'}`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(120000),
    });
    data = await response.json();
  } catch {
    throw new TelegramConnectionError('SEND_UNCERTAIN', 'Telegram did not confirm this media send. Check the channel before retrying.', { permanent: false, retrySafe: false });
  }
  if (!response.ok || !data.ok) throw telegramFailure({ message: data?.description, statusCode: response.status }, { sendAttempted: true });
  if (!Number.isInteger(data.result?.message_id)) throw new TelegramConnectionError('SEND_UNCERTAIN', 'Telegram did not return a message ID. Check the channel before retrying.', { permanent: false, retrySafe: false });
  return { messageId: data.result.message_id };
};

const startPlanVideoJob = async (item, speech) => {
  const duration = 8;
  // content_plan_items is a client-writable collection (scoped to the owning
  // userId, same as every other field on it) -- a crafted/buggy write could set
  // productImageUrl to an arbitrary URL bypassing the picker UI, which would
  // otherwise be sent straight to the paid OpenRouter provider as a reference
  // image unchecked. Re-verify against the owner's saved gallery, same as the
  // interactive videoGenerate path in api/ai.js.
  let productImageUrl = '';
  const rawProductImageUrl = String(item.productImageUrl || '').trim();
  if (rawProductImageUrl) {
    try {
      const savedProfile = (await initFirebaseAdmin().collection('business_profiles').doc(item.userId).get()).data();
      const savedProductImages = Array.isArray(savedProfile?.productImages) ? savedProfile.productImages : [];
      if (savedProductImages.some((image) => image?.imageUrl === rawProductImageUrl)) productImageUrl = rawProductImageUrl;
    } catch (error) {
      // This path auto-publishes with no human review -- unlike the
      // interactive videoGenerate path, where a person sees the result before
      // it ships, a transient read failure here would otherwise silently
      // downgrade an intentionally product-specific video to a generic one
      // with nobody ever told. Surface it the same way every other
      // unattended failure in this file does.
      console.error('Could not verify selected product image ownership:', error?.message || error);
      await notifyAdmins(`Content plan item for ${item.userId}: could not verify saved product image, publishing without it: ${error?.message || error}`);
    }
  }
  return startKhmerVideoJob(item, speech, uploadMediaDataUrl, {
    duration,
    generateAudio: false,
    allowImageFallback: true,
    allowScriptShortening: item.scriptEditedByUser !== true,
    matchStandaloneVoice: true,
    aspectRatio: item.aspectRatio || '9:16',
    productImageUrl,
  });
};

// AI-generated images commonly come out as multi-megabyte, full-resolution (e.g.
// 2048x2048) PNGs — Telegram's sendPhoto/sendVideo, when given a URL rather than a
// direct file upload, silently refuses large files with the cryptic error "Bad
// Request: wrong type of the web page content" instead of a clear size-limit message
// (confirmed live: a 6.5MB PNG triggered exactly this). ImageKit can resize/
// recompress on the fly by inserting a transformation segment into the delivery URL,
// with no need to re-upload — cap dimensions and let it auto-pick quality/format.
export const scheduleQStashDelivery = async (req, postId, scheduledDate) => {
  const token = (process.env.QSTASH_TOKEN || '').trim();
  if (!token) return false;

  try {
    const client = new QStashClient({ token, baseUrl: process.env.QSTASH_URL });
    await client.publishJSON({
      url: `${getScheduledCallbackBaseUrl()}/api/telegram/deliver`,
      body: { postId },
      notBefore: Math.floor(scheduledDate.getTime() / 1000),
    });
    return true;
  } catch (error) {
    // Falls back to the periodic cron/GitHub Action poller, so a QStash
    // hiccup should never block scheduling the post itself -- but that poller
    // has been observed lagging its configured 10-minute schedule by two hours
    // or more, so an admin needs to know right away rather than discover it
    // from a late post.
    const message = error?.message || String(error);
    console.error('QStash scheduling failed:', message);
    await notifyAdmins(`Telegram QStash scheduling failed for post ${postId}, falling back to the periodic poller (can lag hours): ${message}`);
    return false;
  }
};

// Video generation takes minutes and this cron only runs once a day, so a
// video content-plan item can't finish within one cron invocation. Instead,
// QStash re-invokes api/telegram/deliver.js on a short delay to check the job
// again -- and re-schedules itself for another check if it's still running --
// turning a single daily cron tick into an effectively continuous poll for
// however long that one video job takes.
export const scheduleContentPlanPoll = async (req, itemId, delaySeconds = 20) => {
  const token = (process.env.QSTASH_TOKEN || '').trim();
  if (!token) throw new Error('QSTASH_TOKEN is not configured, so video generation cannot be polled to completion.');

  const client = new QStashClient({ token, baseUrl: process.env.QSTASH_URL });
  await client.publishJSON({
    url: `${getScheduledCallbackBaseUrl()}/api/telegram/deliver`,
    body: { contentPlanItemId: itemId },
    delay: delaySeconds,
  });
};

const createScheduledTelegramPost = async (req, res) => {
  const decoded = await verifyUser(req);
  const content = String(req.body?.content || '').trim();
  const scheduledTime = String(req.body?.scheduledTime || '').trim();
  const mediaDataUrl = String(req.body?.mediaDataUrl || '').trim();
  const mediaUrl = String(req.body?.mediaUrl || '').trim();
  const mediaName = String(req.body?.mediaName || '').trim();
  const requestedMediaType = String(req.body?.mediaType || '').trim().toLowerCase();
  const groupId = String(req.body?.groupId || '').trim();
  if (groupId && !/^[A-Za-z0-9_-]{8,100}$/.test(groupId)) {
    return res.status(400).json({ error: 'Invalid schedule group id.' });
  }

  if (!content && !mediaDataUrl && !mediaUrl) {
    return res.status(400).json({ error: 'Text or media is required.' });
  }

  const scheduledDate = new Date(scheduledTime);
  // The client already validated this against its own clock before uploading
  // media and calling this endpoint, which can take a while. Re-checking here
  // with no grace period would reject times that were valid when the user
  // picked them, so allow the same one-minute grace window as the client.
  if (!scheduledTime || Number.isNaN(scheduledDate.getTime()) || scheduledDate.getTime() < Date.now() - 60000) {
    return res.status(400).json({ error: 'Please choose a future publish time.' });
  }

  const db = initFirebaseAdmin();
  const destination = await resolveTelegramDestination(db, decoded.uid);
  if (!destination.token || !destination.chatId) {
    return res.status(409).json({ error: 'Check the Telegram bot and channel in Business Profile before scheduling.' });
  }
  try {
    await attributeSharedTelegramPost(db, decoded.uid, destination.chatId, content);
  } catch (error) {
    return res.status(409).json({ error: error?.message || 'Save a business name before scheduling to the shared Telegram channel.' });
  }
  try {
    await validateTelegramConnection(destination);
  } catch (error) {
    const failure = telegramFailure(error);
    return res.status(failure.permanent ? 409 : 503).json({ error: failure.message, code: failure.code });
  }
  let uploaded;
  if (mediaUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(mediaUrl);
    } catch {
      return res.status(400).json({ error: 'Invalid media URL.' });
    }
    if (!isImageKitMediaUrl(mediaUrl)) {
      return res.status(400).json({ error: 'Only media uploaded to the app storage can be scheduled.' });
    }
    uploaded = {
      mediaUrl,
      mediaType: requestedMediaType === 'video' || requestedMediaType === 'photo'
        ? requestedMediaType
        : /\.(?:mp4|mov|webm)(?:$|\?)/i.test(mediaUrl)
          ? 'video'
          : 'photo'
    };
  } else {
    uploaded = await uploadMediaDataUrl({
      mediaDataUrl,
      fileName: mediaName,
      mediaType: requestedMediaType
    });
  }

  const docRef = await db.collection('scheduled_posts').add({
    content,
    platform: 'TELEGRAM',
    scheduledTime: scheduledDate.toISOString(),
    status: 'PENDING',
    userId: decoded.uid,
    ...(groupId ? { groupId } : {}),
    aiSuggested: false,
    mediaUrl: uploaded.mediaUrl,
    mediaName: mediaName || null,
    mediaType: uploaded.mediaType,
    publishMode: 'TELEGRAM_AUTO_POST',
    createdAt: FieldValue.serverTimestamp()
  });

  await logAudit(db, {
    action: 'scheduled_post_created',
    actorUid: decoded.uid,
    actorLabel: decoded.email || null,
    meta: { postId: docRef.id, platform: 'TELEGRAM', scheduledTime: scheduledDate.toISOString(), hasMedia: true },
  });

  const preciseDeliveryQueued = await scheduleQStashDelivery(req, docRef.id, scheduledDate);

  return res.status(200).json({ ok: true, id: docRef.id, preciseDeliveryQueued });
};

// Immediate (non-scheduled) Telegram send, merged in from the former
// api/telegram/post.js route to stay under Vercel Hobby's 12-function limit.
// Unlike sendTelegram() above (used for scheduled posts, which only ever hold
// an ImageKit mediaUrl), this also accepts a raw mediaDataUrl upload.
export const postTelegramMessage = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let decoded;
  try {
    decoded = await verifyUser(req);
  } catch {
    return res.status(401).json({ error: 'Sign in to send to your Telegram channel.' });
  }
  const db = initFirebaseAdmin();
  const scheduledPostId = String(req.body?.postId || '').trim();
  if (scheduledPostId) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(scheduledPostId)) return res.status(400).json({ error: 'Invalid scheduled post ID.' });
    const scheduledSnap = await db.collection('scheduled_posts').doc(scheduledPostId).get();
    const scheduled = scheduledSnap.data();
    if (!scheduled || scheduled.userId !== decoded.uid || scheduled.platform !== 'TELEGRAM') return res.status(404).json({ error: 'Scheduled post not found.' });
    if (scheduled.approvalRequired === true && scheduled.approvalStatus !== 'APPROVED') return res.status(409).json({ error: 'Waiting for approval in Telegram.' });
    return res.status(409).json({ error: 'Use the timeline delivery action for scheduled posts.' });
  }
  const { token, chatId } = await resolveTelegramDestination(db, decoded.uid);

  if (!token || !chatId) {
    return res.status(503).json({
      error: 'Check the Telegram bot and channel in Business Profile before publishing.'
    });
  }

  const rawText = String(req.body?.text || '').trim();
  const mediaDataUrl = String(req.body?.mediaDataUrl || '').trim();
  const mediaName = String(req.body?.mediaName || 'telegram-media').trim();
  const mediaType = String(req.body?.mediaType || '').trim().toLowerCase();
  // Use original bytes for uploaded videos, and resize images for URL delivery.
  // The video branch below sends multipart so Telegram's 20 MB URL limit does
  // not block ordinary user uploads.
  const mediaUrl = telegramMediaUrlFor(req.body?.mediaUrl, mediaType);

  if (!rawText && !mediaUrl && !mediaDataUrl) {
    return res.status(400).json({ error: 'Telegram text, image, or video is required.' });
  }

  try {
    const hasMedia = !!(mediaUrl || mediaDataUrl);
    const attributedText = await attributeSharedTelegramPost(db, decoded.uid, chatId, rawText);
    const text = telegramTextFor(attributedText, hasMedia ? TELEGRAM_CAPTION_LIMIT : TELEGRAM_MESSAGE_LIMIT);
    const publishClaim = mediaType === 'video' && hasMedia
      ? await claimManualPublish(db, decoded.uid, 'TELEGRAM_VIDEO', mediaUrl || mediaDataUrl)
      : null;
    if (mediaUrl && !mediaDataUrl && mediaType === 'video') {
      const { messageId } = await uploadTelegramMediaUrl({ token, chatId, mediaUrl, mediaType, caption: text });
      await completeManualPublish(publishClaim, { messageId, chatId });
      return res.status(200).json({ ok: true, messageId });
    }
    const method = hasMedia
      ? mediaType === 'video'
        ? 'sendVideo'
        : 'sendPhoto'
      : 'sendMessage';

    let payload;
    let headers = { 'Content-Type': 'application/json' };

    if (mediaDataUrl) {
      const match = mediaDataUrl.match(/^data:([^;,]+);base64,(.+)$/);
      if (!match) {
        return res.status(400).json({ error: 'Invalid media data.' });
      }

      const contentType = match[1];
      const buffer = Buffer.from(match[2], 'base64');
      const form = new FormData();
      form.append('chat_id', chatId);
      if (text) {
        form.append('caption', text);
        form.append('parse_mode', 'HTML');
      }
      form.append(mediaType === 'video' ? 'video' : 'photo', new Blob([buffer], { type: contentType }), mediaName);
      payload = form;
      headers = undefined;
    } else {
      payload = mediaUrl
        ? {
            chat_id: chatId,
            [mediaType === 'video' ? 'video' : 'photo']: mediaUrl,
            caption: text || undefined,
            parse_mode: text ? 'HTML' : undefined
          }
        : {
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: false
          };
    }

    let telegramRes = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers,
      body: mediaDataUrl ? payload : JSON.stringify(payload)
    });

    const readTelegramJson = async (response) => {
      const responseText = await response.text();
      try {
        return responseText ? JSON.parse(responseText) : {};
      } catch {
        throw new Error(`Telegram returned HTTP ${response.status} instead of JSON.`);
      }
    };

    let data = await readTelegramJson(telegramRes);

    if (mediaUrl && (!telegramRes.ok || !data.ok)) {
      const uploaded = await uploadTelegramMediaUrl({ token, chatId, mediaUrl, mediaType, caption: text });
      await completeManualPublish(publishClaim, { messageId: uploaded.messageId, chatId });
      return res.status(200).json({ ok: true, messageId: uploaded.messageId });
    }

    if (!telegramRes.ok || !data.ok) {
      return res.status(502).json({
        error: data?.description || 'Telegram could not publish this message.'
      });
    }
    if (!Number.isInteger(data.result?.message_id)) {
      return res.status(502).json({ error: 'Telegram did not confirm a message ID. Check the channel before retrying.' });
    }

    await completeManualPublish(publishClaim, { messageId: data.result.message_id, chatId });

    return res.status(200).json({
      ok: true,
      messageId: data.result.message_id
    });
  } catch (error) {
    return res.status(error?.status || 500).json({
      error: error?.message || 'Telegram publish failed.'
    });
  }
};

export const resolveTelegramDestination = async (db, userId, allowShared = true) => {
  try {
    return await resolveAccountTelegramDestination(db, userId, allowShared);
  } catch (error) {
    console.error('Could not load the account\'s Telegram destination:', error?.message);
    return { token: '', chatId: '' };
  }
};

export const sendTelegram = async (post, db) => {
  const { token, chatId } = await resolveTelegramDestination(db, post.userId);

  if (!token || !chatId) {
    throw new TelegramConnectionError('NOT_CONFIGURED', 'Connect Telegram and save a channel in Business Profile before publishing.');
  }
  await validateTelegramConnection({ token, chatId });

  const rawText = await attributeSharedTelegramPost(db, post.userId, chatId, post.content);
  const mediaType = String(post.mediaType || '').trim().toLowerCase();
  // Uploaded videos use original bytes to avoid ImageKit's transformation quota;
  // generated videos retain any substantive narration or logo transforms.
  const mediaUrl = telegramMediaUrlFor(post.mediaUrl, mediaType);

  if (!rawText && !mediaUrl) {
    throw new Error('Post has no text or media URL.');
  }

  const text = telegramTextFor(rawText, mediaUrl ? TELEGRAM_CAPTION_LIMIT : TELEGRAM_MESSAGE_LIMIT);

  if (mediaUrl) {
    // Use multipart for photos as well as videos. Telegram's URL fetch limit
    // for photos is lower, and fetching through our trusted storage avoids a
    // scheduled photo failing because Telegram could not reach its URL.
    const { messageId } = await uploadTelegramMediaUrl({ token, chatId, mediaUrl, mediaType, caption: text });
    return { messageId, chatId };
  }

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: false
  };

  let response;
  let data;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(120000),
    });
    data = await response.json();
  } catch {
    throw new TelegramConnectionError('SEND_UNCERTAIN', 'Telegram did not confirm this send. Check the channel before retrying to avoid a duplicate.', { permanent: false, retrySafe: false });
  }
  if (!response.ok || !data.ok) throw telegramFailure({ message: data?.description, statusCode: response.status }, { sendAttempted: true });
  if (!Number.isInteger(data.result?.message_id)) throw new TelegramConnectionError('SEND_UNCERTAIN', 'Telegram accepted a response without a message ID. Check the channel before retrying.', { permanent: false, retrySafe: false });

  // chatId is returned alongside the message id (not just logged) so callers can
  // persist which chat a delivery actually landed in for diagnostics.
  return { messageId: data.result.message_id, chatId };
};

export default async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (req.method === 'POST' && req.query?.action === 'guest-token') {
    return res.status(410).json({ ok: false, error: 'Guest sign-in is no longer available. Sign in with email or Google.' });
  }

  if (req.method === 'POST' && req.query?.action === 'migrate-guest') {
    return res.status(410).json({ ok: false, error: 'Guest migration is no longer available. Refresh the app to continue with your existing session.' });
  }

  if (req.method === 'POST' && req.query?.action === 'publishing-status') {
    try {
      const decoded = await verifyUser(req);
      const destination = await resolveTelegramDestination(initFirebaseAdmin(), decoded.uid);
      res.setHeader('Cache-Control', 'no-store');
      try {
        return res.status(200).json(await validateTelegramConnection(destination));
      } catch (error) {
        const failure = telegramFailure(error);
        return res.status(200).json({ ready: false, channelLabel: destination.chatId || '', error: failure.message, code: failure.code });
      }
    } catch (error) {
      return res.status(error?.statusCode || 500).json({ error: error?.message || 'Could not check Telegram publishing.' });
    }
  }

  if (req.method === 'POST' && req.query?.action === 'create') {
    try {
      initFirebaseAdmin();
      return await createScheduledTelegramPost(req, res);
    } catch (error) {
      return res.status(error?.statusCode || 500).json({
        ok: false,
        error: error?.message || 'Could not schedule this Telegram post.'
      });
    }
  }

  if (req.method === 'POST' && req.query?.action === 'retry') {
    try {
      const decoded = await verifyUser(req);
      const postId = String(req.body?.postId || '');
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(postId)) return res.status(400).json({ error: 'Invalid post ID.' });
      const db = initFirebaseAdmin();
      const ref = db.collection('scheduled_posts').doc(postId);
      const snap = await ref.get();
      const post = snap.data();
      if (!post || post.userId !== decoded.uid || post.platform !== 'TELEGRAM') return res.status(404).json({ error: 'Post not found.' });
      if (post.status !== 'FAILED') return res.status(409).json({ error: 'Only failed posts can be retried.' });
      if (post.retrySafe !== true && !['BOT_NOT_MEMBER', 'MISSING_PERMISSION', 'CHANNEL_NOT_FOUND', 'INVALID_TOKEN', 'NOT_CONFIGURED'].includes(post.errorCode)) {
        return res.status(409).json({ error: 'The previous send outcome is uncertain. Check the channel before retrying to avoid a duplicate.' });
      }
      const destination = await resolveTelegramDestination(db, decoded.uid);
      try { await validateTelegramConnection(destination); }
      catch (error) { const failure = telegramFailure(error); return res.status(409).json({ error: failure.message, code: failure.code }); }
      const accepted = await db.runTransaction(async tx => {
        const current = await tx.get(ref);
        if (current.data()?.status !== 'FAILED' || current.data()?.telegramMessageId) return false;
        tx.update(ref, { status: 'PENDING', errorMessage: null, errorCode: null, retrySafe: null, failurePermanent: null, retryRequestedAt: FieldValue.serverTimestamp() });
        return true;
      });
      if (!accepted) return res.status(409).json({ error: 'Post changed while retrying. Refresh the timeline.' });
      const preciseDeliveryQueued = await scheduleQStashDelivery(req, postId, new Date());
      return res.status(200).json({ ok: true, preciseDeliveryQueued });
    } catch (error) {
      return res.status(error?.statusCode || 500).json({ error: 'Could not retry this Telegram post.' });
    }
  }

  if (req.method === 'POST' && req.query?.action === 'reschedule') {
    try {
      const decoded = await verifyUser(req);
      const postId = String(req.body?.postId || '');
      const scheduledTime = String(req.body?.scheduledTime || '');
      const date = new Date(scheduledTime);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(postId) || !Number.isFinite(date.getTime()) || date.getTime() < Date.now() + 60000) {
        return res.status(400).json({ error: 'Choose a valid time at least one minute in the future.' });
      }
      const db = initFirebaseAdmin();
      const ref = db.collection('scheduled_posts').doc(postId);
      const snap = await ref.get();
      const post = snap.data();
      if (!post || post.userId !== decoded.uid || post.platform !== 'TELEGRAM') return res.status(404).json({ error: 'Post not found.' });
      if (post.status === 'FAILED' && post.retrySafe !== true && !['BOT_NOT_MEMBER', 'MISSING_PERMISSION', 'CHANNEL_NOT_FOUND', 'INVALID_TOKEN', 'NOT_CONFIGURED'].includes(post.errorCode)) {
        return res.status(409).json({ error: 'The previous send outcome is uncertain. Check the channel before rescheduling.' });
      }
      if (post.status !== 'FAILED' && post.status !== 'PENDING') return res.status(409).json({ error: 'This post cannot be rescheduled.' });
      try { await validateTelegramConnection(await resolveTelegramDestination(db, decoded.uid)); }
      catch (error) { const failure = telegramFailure(error); return res.status(409).json({ error: failure.message }); }
      const accepted = await db.runTransaction(async tx => {
        const current = await tx.get(ref);
        if (!['FAILED', 'PENDING'].includes(current.data()?.status) || current.data()?.telegramMessageId) return false;
        tx.update(ref, { status: 'PENDING', scheduledTime: date.toISOString(), nextAttemptAt: null, errorMessage: null, errorCode: null, retrySafe: null, failurePermanent: null, retryCount: 0, rescheduledAt: FieldValue.serverTimestamp() });
        return true;
      });
      if (!accepted) return res.status(409).json({ error: 'Post changed while rescheduling. Refresh the timeline.' });
      const preciseDeliveryQueued = await scheduleQStashDelivery(req, postId, date);
      return res.status(200).json({ ok: true, preciseDeliveryQueued });
    } catch {
      return res.status(500).json({ error: 'Could not reschedule this Telegram post.' });
    }
  }

  if (req.method === 'POST' && req.query?.action === 'deliver-now') {
    try {
      const decoded = await verifyUser(req);
      const postId = String(req.body?.postId || '');
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(postId)) return res.status(400).json({ error: 'Invalid post ID.' });
      const db = initFirebaseAdmin();
      const ref = db.collection('scheduled_posts').doc(postId);
      const snap = await ref.get();
      const post = snap.data();
      if (!post || post.userId !== decoded.uid || post.platform !== 'TELEGRAM') return res.status(404).json({ error: 'Post not found.' });
      if (new Date(post.scheduledTime).getTime() > Date.now()) return res.status(409).json({ error: 'This post is not due yet.' });
      const claim = await claimPendingPost(db, ref);
      if (!claim.post) return res.status(409).json({ error: `Post is ${claim.skipped || 'unavailable'}. Refresh the timeline.` });
      const duplicateId = await findRecentDuplicateTelegramPost(db, claim.post);
      if (duplicateId) {
        await ref.update({ status: 'CANCELLED', duplicateOfPostId: duplicateId, errorMessage: `Skipped duplicate of post ${duplicateId}` });
        return res.status(200).json({ ok: true, skippedDuplicate: duplicateId });
      }
      try {
        const { messageId, chatId } = await sendTelegram(claim.post, db);
        await ref.update({ status: 'PUBLISHED', telegramMessageId: messageId, deliveredChatId: chatId, publishedAt: FieldValue.serverTimestamp(), errorMessage: null });
        return res.status(200).json({ ok: true, messageId });
      } catch (error) {
        const failure = telegramFailure(error, { sendAttempted: true });
        await ref.update({ status: 'FAILED', errorMessage: failure.message, errorCode: failure.code, retrySafe: failure.retrySafe, failurePermanent: failure.permanent, failedAt: FieldValue.serverTimestamp() });
        return res.status(409).json({ error: failure.message, code: failure.code });
      }
    } catch {
      return res.status(500).json({ error: 'Could not process this Telegram post. Refresh the timeline.' });
    }
  }

  if (req.method === 'POST' && req.query?.action === 'sign-upload') {
    try {
      initFirebaseAdmin();
      return await createSignedUpload(req, res);
    } catch (error) {
      return res.status(error?.statusCode || 500).json({
        ok: false,
        error: error?.message || 'Could not prepare the media upload.'
      });
    }
  }

  if (req.method === 'POST' && req.query?.action === 'review-video') {
    return reviewVideoHandler(req, res);
  }

  if (req.method === 'POST' && req.query?.action === 'post') {
    return await postTelegramMessage(req, res);
  }

  if (!await isAuthorizedScheduledRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const requestedPlanStartId = String(req.query?.planStartId || '').trim();
  if (requestedPlanStartId && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedPlanStartId)) {
    return res.status(400).json({ error: 'Invalid Content Plan item id.' });
  }

  // Proactive OpenRouter/ImageKit quota check, run on its own low-frequency
  // schedule (see .github/workflows/telegram-scheduler.yml) rather than on
  // every 10-minute cron tick, since it calls two external billing APIs.
  if (req.query?.action === 'usageCheck') {
    try {
      const { warnings } = await runUsageChecks();
      return res.status(200).json({ ok: true, warnings });
    } catch (error) {
      return res.status(500).json({ ok: false, error: error?.message || 'Usage check failed.' });
    }
  }

  try {
    const db = initFirebaseAdmin();
    if (!requestedPlanStartId && !req.query?.planVideoId && new Date().getUTCMinutes() < 10) {
      await repairMissingContentPlanStarts(db).catch((error) => console.error('Content Plan trigger repair scan failed:', error));
    }
    if (!requestedPlanStartId && !req.query?.planVideoId) {
      await releaseApprovalHeldPosts(db).catch((error) => console.error('Could not release legacy approval holds:', error?.message || error));
      for (const status of ['DELETING', 'DELETE_FAILED']) {
        const pendingDeletion = await db.collection('content_plan_items').where('status', '==', status).limit(100).get();
        for (const item of pendingDeletion.docs.filter((doc) => status !== 'DELETE_FAILED'
          || Number(doc.data()?.nextDeletionRetryAt || 0) <= Date.now()).slice(0, 5)) {
          const outcome = await deleteRejectedPlanMedia(db, item.id);
          if (outcome.error) console.error(`Content Plan media deletion ${item.id} failed:`, outcome.error);
        }
      }
    }
    const nowIso = new Date().toISOString();
    if (!requestedPlanStartId && !req.query?.planVideoId) {
      for (const noticeStatus of ['PENDING', 'SEND_FAILED']) {
        const notices = await db.collection('content_plan_items').where('quotaNoticeStatus', '==', noticeStatus).limit(10).get();
        for (const notice of notices.docs) await sendQuotaNotice(db, notice.ref);
      }
    }
    // Authenticated one-item trigger for an explicitly approved plan video.
    // It returns before the normal cron loops, so no other due content runs.
    const requestedPlanVideoId = String(req.query?.planVideoId || '').trim();
    if (requestedPlanVideoId) {
      if (!/^[A-Za-z0-9_-]{10,128}$/.test(requestedPlanVideoId)) {
        return res.status(400).json({ ok: false, error: 'Invalid content plan video id.' });
      }
      const planRef = db.collection('content_plan_items').doc(requestedPlanVideoId);
      const claim = await claimPendingPost(db, planRef);
      if (!claim.post) {
        return res.status(409).json({ ok: false, error: 'This content plan video is not pending.' });
      }
      const item = claim.post;
      if (item.type !== 'video') {
        await planRef.update({ status: 'PENDING', processingAt: null });
        return res.status(400).json({ ok: false, error: 'The selected content plan item is not a video.' });
      }
      try {
        {
          const billing = await recordBillingUsage(db, item.userId, 'video', requestedPlanVideoId,
            new Date(), videoCreditCost({ khmerSpeech: true }), 'content-plan-video');
          if (!billing.allowed) {
            await planRef.update({ status: 'PENDING', processingAt: null, billingBlockedAt: FieldValue.serverTimestamp(), billingMessage: 'Monthly video credits are used up. Open Plans to review your subscription.' });
            return res.status(402).json({ ok: false, code: 'MONTHLY_QUOTA_EXCEEDED', error: 'Monthly video credits are used up.' });
          }
        }
        const profileSnap = await db.collection('business_profiles').doc(item.userId).get().catch(() => null);
        item.businessName = String(item.businessName || profileSnap?.data()?.businessName || '').trim();
        const speech = await preparePlanVideoSpeech(item);
        const { job, avatarImage, narrationAudio: generatedNarrationAudio, imageFallbackReason } = await startPlanVideoJob(item, speech);
        const stillActive = await updateActivePlanItem(db, planRef, {
          status: 'PROCESSING', videoJobId: job.jobId, duration: job.outputDuration,
          voiceOverText: generatedNarrationAudio?.spokenText || speech.script, voiceOverMode: speech.mode,
          generationPrompt: speech.prompt, performanceStyle: speech.performanceStyle || '',
          ...(avatarImage ? { avatarImage } : {}),
          ...(generatedNarrationAudio ? { narrationAudio: generatedNarrationAudio } : {}),
          imageFallbackReason: imageFallbackReason || null,
          pollAttempts: 0, processingAt: FieldValue.serverTimestamp(),
        });
        if (!stillActive) return res.status(200).json({ ok: true, id: requestedPlanVideoId, skipped: 'superseded' });
        let pollingDeferred = false;
        try {
          await scheduleContentPlanPoll(req, requestedPlanVideoId);
          await planRef.update({ pollScheduledAt: FieldValue.serverTimestamp(), pollSchedulingError: null });
        } catch (scheduleError) {
          pollingDeferred = true;
          const scheduleMessage = scheduleError?.message || 'Could not schedule video polling.';
          await planRef.update({ pollSchedulingError: scheduleMessage, pollSchedulingFailedAt: FieldValue.serverTimestamp() });
          await notifyAdmins(`Video ${job.jobId} started, but polling was deferred and will be recovered by cron: ${scheduleMessage}`);
        }
        return res.status(200).json({ ok: true, id: requestedPlanVideoId, videoStarted: true, jobId: job.jobId, pollingDeferred });
      } catch (error) {
        const message = error?.message || 'Could not start video generation.';
        if (!(await updateActivePlanItem(db, planRef, { status: 'FAILED', errorMessage: message, failedAt: FieldValue.serverTimestamp() }))) {
          return res.status(200).json({ ok: true, id: requestedPlanVideoId, skipped: 'superseded' });
        }
        await notifyAdmins(`Content plan video item ${requestedPlanVideoId} failed to start manually: ${message}`);
        return res.status(500).json({ ok: false, id: requestedPlanVideoId, error: message });
      }
    }

    // Recover posts that got claimed (PROCESSING) but never finished — e.g. the
    // function timed out or crashed mid-send between the atomic claim and the
    // PUBLISHED/FAILED update. Once claimed, a post is no longer PENDING, so
    // neither this poller's normal query nor a QStash retry would ever touch
    // it again, leaving it stuck forever without this recovery step.
    const STALE_PROCESSING_MS = 3 * 60 * 1000;
    const staleCutoff = Date.now() - STALE_PROCESSING_MS;
    const stuckSnapshot = requestedPlanStartId ? { docs: [] } : await db
      .collection('scheduled_posts')
      .where('platform', '==', 'TELEGRAM')
      .where('status', '==', 'PROCESSING')
      .get();
    await Promise.all(stuckSnapshot.docs.map(async (stuckDoc) => {
      const processingAtMs = stuckDoc.data()?.processingAt?.toMillis?.();
      if (typeof processingAtMs !== 'number' || processingAtMs >= staleCutoff) return;

      // Re-check inside a transaction immediately before resetting: the send that
      // originally claimed this post can complete (-> PUBLISHED/FAILED) in the gap
      // between the snapshot read above and this write. An unconditional update
      // would clobber that outcome back to PENDING and send the post a second
      // time — exactly the duplicate-post race the atomic claim elsewhere in this
      // file exists to prevent. Only reset if it's still PROCESSING with the same
      // processingAt we observed (i.e. no newer attempt has claimed it since).
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(stuckDoc.ref);
        const freshData = freshSnap.data();
        const freshProcessingAtMs = freshData?.processingAt?.toMillis?.();
        if (freshData?.status === 'PROCESSING' && freshProcessingAtMs === processingAtMs) {
          tx.update(stuckDoc.ref, { status: 'FAILED', errorCode: 'SEND_UNCERTAIN', retrySafe: false, failurePermanent: false, errorMessage: 'Delivery was interrupted. Check the Telegram channel before retrying to avoid a duplicate.', failedAt: FieldValue.serverTimestamp() });
        }
      });
    }));

    // Image generation runs inside one function call. If that call crashes or
    // times out, no poller owns the claimed row. Mark it failed once the
    // maximum function duration has passed, without starting a second paid
    // generation or risking a duplicate Telegram post.
    const processingImages = requestedPlanStartId ? { docs: [] } : await db
      .collection('content_plan_items')
      .where('status', '==', 'PROCESSING')
      .where('type', '==', 'image')
      .limit(200)
      .get();
    await Promise.all(processingImages.docs.filter((doc) => isStalledContentPlanImage(doc.data())).map(async (doc) => {
      const originalProcessingAt = doc.data().processingAt.toMillis();
      const recovered = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        const item = fresh.data();
        if (!fresh.exists || item?.status !== 'PROCESSING' || item?.supersededBy
          || item?.processingAt?.toMillis?.() !== originalProcessingAt) return false;
        tx.update(doc.ref, {
          status: 'FAILED', errorCode: 'GENERATION_INTERRUPTED', retrySafe: false,
          errorMessage: 'Image generation was interrupted. Check the connected channels before retrying to avoid a duplicate post.',
          failedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (recovered) await notifyAdmins(`Content plan image item ${doc.id} was interrupted and marked FAILED.`);
    }));

    const results = [];
    const DAILY_IMAGE_CAP = 2;
    const DAILY_VIDEO_CAP = 1;
    const isPlanDue = (doc) => {
      const item = typeof doc.data === 'function' ? doc.data() : doc.data;
      const due = item?.nextGenerationAt || (item?.scheduledAt
        ? new Date(new Date(item.scheduledAt).getTime() - contentPlanLeadMs(item.type)).toISOString() : '');
      return !due || due <= new Date().toISOString();
    };
    const duePlanItemsFor = async (type) => {
      if (requestedPlanStartId) {
        const doc = await db.collection('content_plan_items').doc(requestedPlanStartId).get();
        return doc.exists && doc.data()?.type === type && doc.data()?.status === 'PENDING' && isPlanDue(doc) ? [doc] : [];
      }
      const pageSize = 20;
      let query = db.collection('content_plan_items')
        .where('status', '==', 'PENDING')
        .where('type', '==', type)
        .where('scheduledDate', '<=', contentPlanDay(new Date(Date.now() + contentPlanLeadMs(type))))
        .orderBy('scheduledDate', 'asc')
        .limit(pageSize);
      const candidates = [];
      // A claim can be deferred by an owner's quota. Return a bounded pool,
      // then let the caller keep looking until this invocation has actually
      // started its per-type allowance for eligible accounts.
      for (let page = 0; page < 20; page += 1) {
        const snapshot = await query.get();
        candidates.push(...snapshot.docs.filter(isPlanDue));
        if (snapshot.docs.length < pageSize) return candidates;
        query = query.startAfter(snapshot.docs.at(-1));
      }
      return candidates;
    };
    // Start due video before unrelated post or image delivery. Those jobs can
    // fail or consume this invocation's time without affecting video starts.
    try {
      await startDuePlanVideos();
    } catch (error) {
      const message = error?.message || 'Could not check due Content Plan videos.';
      results.push({ id: 'content-plan-videos', ok: false, contentPlan: true, error: message });
      await notifyAdmins(`Content Plan video check failed: ${message}`);
    }

    // Re-arm paid video jobs whose QStash chain was interrupted. Never reset
    // these to PENDING: that would submit a second paid generation and orphan
    // the first. Successful poll scheduling refreshes pollScheduledAt, so the
    // frequent fallback cron only touches jobs with no active chain.
    const videoPollRecoveryCutoff = Date.now() - 90 * 1000;
    const processingVideoSnapshot = requestedPlanStartId ? { docs: [] } : await db
      .collection('content_plan_items')
      .where('status', '==', 'PROCESSING')
      .where('type', '==', 'video')
      // Firestore can't express "pollScheduledAt OR processingAt is stale" as
      // a single indexed clause, so staleness is still filtered in memory below
      // -- but an unbounded read here would scale with the whole PROCESSING
      // backlog (worst case during an outage, exactly when it's most expensive).
      // 200 is far above any normal backlog while still bounding that worst case.
      .limit(200)
      .get();
    // A start can time out after its atomic claim but before a provider job ID
    // is saved. Poll recovery cannot help without that ID. Surface the failure
    // instead of leaving the plan indefinitely PROCESSING; never resubmit it
    // automatically because the provider may already have accepted payment.
    for (const stalledDoc of processingVideoSnapshot.docs.filter((doc) => isStalledContentPlanVideoStart(doc.data()))) {
      const message = 'Video start was interrupted before a job ID was saved. It was not retried automatically to avoid a duplicate charge.';
      await stalledDoc.ref.update({ status: 'FAILED', errorMessage: message, failedAt: FieldValue.serverTimestamp() });
      results.push({ id: stalledDoc.id, ok: false, contentPlan: true, startInterrupted: true, error: message });
      await notifyAdmins(`Content plan video item ${stalledDoc.id}: ${message}`);
    }
    const staleProcessingVideos = processingVideoSnapshot.docs
      .filter((doc) => {
        const video = doc.data();
        const lastScheduledMs = video?.pollScheduledAt?.toMillis?.()
          || video?.processingAt?.toMillis?.()
          || 0;
        return Boolean(video?.videoJobId) && lastScheduledMs < videoPollRecoveryCutoff;
      })
      .slice(0, 10);
    for (const processingDoc of staleProcessingVideos) {
      try {
        await scheduleContentPlanPoll(req, processingDoc.id);
        await processingDoc.ref.update({
          pollScheduledAt: FieldValue.serverTimestamp(),
          pollSchedulingError: null,
          pollRecoveredAt: FieldValue.serverTimestamp(),
        });
        results.push({ id: processingDoc.id, ok: true, contentPlan: true, pollRecovered: true });
      } catch (recoveryError) {
        const message = recoveryError?.message || 'Could not recover video polling.';
        await processingDoc.ref.update({ pollSchedulingError: message, pollSchedulingFailedAt: FieldValue.serverTimestamp() });
        results.push({ id: processingDoc.id, ok: false, contentPlan: true, pollRecoveryFailed: true, error: message });
      }
    }

    // Older narrated videos may already be waiting in REVIEW from the former
    // manual-approval flow. Move every successfully verified one into the same
    // deterministic scheduled-post outbox used by manual approval, so enabling
    // auto-post also drains that backlog without generating or sending twice.
    const verifiedReviewSnapshot = requestedPlanStartId ? { docs: [] } : await db
      .collection('content_plan_items')
      .where('status', '==', 'REVIEW')
      .where('type', '==', 'video')
      // See the same note on processingVideoSnapshot above -- bounded well
      // above any normal REVIEW backlog, just not unbounded.
      .limit(200)
      .get();
    const verifiedReviewDocs = verifiedReviewSnapshot.docs
      .filter((doc) => doc.data()?.autoPublishDestinations === true && !doc.data()?.archivedAt && !doc.data()?.supersededBy
        && contentPlanVideoReady(doc.data()) && doc.data()?.resultMediaUrl)
      .slice(0, 10);
    for (const reviewDoc of verifiedReviewDocs) {
      const claimed = await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(reviewDoc.ref);
        const item = freshSnap.data();
        if (item?.status !== 'REVIEW' || item?.archivedAt || item?.supersededBy || item?.approvalRequired === true
          || !contentPlanVideoReady(item) || !item?.resultMediaUrl) return false;
        tx.update(reviewDoc.ref, { status: 'PROCESSING', reviewRecoveryAt: FieldValue.serverTimestamp() });
        return true;
      });
      if (!claimed) continue;
      try {
        const fanout = await queueContentPlanDestinations(db, reviewDoc.id, reviewDoc.data().resultMediaUrl, req);
        if (typeof fanout.skipped === 'string') throw new Error(`Destination queue skipped: ${fanout.skipped}`);
        await reviewDoc.ref.update({ status: 'DONE', completedAt: FieldValue.serverTimestamp(), autoApproved: true,
          publishDestinationsQueued: fanout.queued, publishDestinationsSkipped: fanout.skipped, errorMessage: null });
        results.push({ id: reviewDoc.id, ok: true, contentPlan: true, legacyVideoQueued: true });
      } catch (error) {
        await reviewDoc.ref.update({ status: 'REVIEW', errorMessage: error?.message || 'Could not queue video destinations.' });
        results.push({ id: reviewDoc.id, ok: false, contentPlan: true, error: error?.message });
      }
    }

    const snapshot = requestedPlanStartId ? { docs: [] } : await db
      .collection('scheduled_posts')
      .where('platform', '==', 'TELEGRAM')
      .where('status', '==', 'PENDING')
      .where('scheduledTime', '<=', nowIso)
      .orderBy('scheduledTime', 'asc')
      .limit(25)
      .get();

    const dueDocs = snapshot.docs
      .slice(0, 10);

    for (const doc of dueDocs) {
      const claim = await claimPendingPost(db, doc.ref);

      if (!claim.post) {
        results.push({ id: doc.id, ok: true, skipped: true });
        continue;
      }

      const post = claim.post;

      const duplicateId = await findRecentDuplicateTelegramPost(db, post);
      if (duplicateId) {
        await doc.ref.update({
          status: 'CANCELLED',
          duplicateOfPostId: duplicateId,
          duplicateSkipped: true,
          errorMessage: `Skipped -- duplicate of already-published post ${duplicateId}`
        });
        results.push({ id: doc.id, ok: true, skippedDuplicate: duplicateId });
        continue;
      }

      try {
        const { messageId, chatId } = await sendTelegram(post, db);

        await doc.ref.update({
          status: 'PUBLISHED',
          telegramMessageId: messageId,
          deliveredChatId: chatId,
          publishedAt: FieldValue.serverTimestamp(),
          errorMessage: null
        });

        results.push({ id: doc.id, ok: true, messageId });
      } catch (error) {
        const failure = telegramFailure(error, { sendAttempted: true });
        const message = failure.message;
        const retry = telegramRetryPlan(post, failure);
        await doc.ref.update({
          status: retry ? 'PENDING' : 'FAILED',
          errorMessage: message,
          errorCode: failure.code,
          retrySafe: failure.retrySafe,
          failurePermanent: failure.permanent,
          ...(retry || {}),
          failedAt: FieldValue.serverTimestamp()
        });
        if (retry) await scheduleQStashDelivery(req, doc.id, new Date(retry.nextAttemptAt));
        results.push({ id: doc.id, ok: false, error: message });
        await notifyAdmins(`Telegram post ${doc.id} failed (cron): ${message}`);
      }
    }

    // Auto-generate content-plan items (see extractContentPlan in api/ai.js
    // and AIAgent.tsx's plan-upload UI) due today or earlier.
    //
    // Count each account's prior work in the same Bangkok calendar day as its
    // plan. A global cap let unrelated accounts exhaust this owner's quota.
    const duePlanItems = await duePlanItemsFor('image');
    const deferredImageOwners = new Set();
    let startedImages = 0;

    for (const planDoc of duePlanItems) {
      if (startedImages >= DAILY_IMAGE_CAP) break;
      if (deferredImageOwners.has(planDoc.data()?.userId)) continue;
      // Same atomic compare-and-swap claimPendingPost already uses for
      // scheduled_posts -- without it, two overlapping cron runs (a slow
      // prior invocation plus a fresh scheduled trigger, or a manual
      // re-trigger) can both read this doc as PENDING and both generate +
      // send the same image.
      const claim = await claimScheduledPlanItem(db, planDoc.ref);
      if (!claim.post) {
        if (claim.deferred) deferredImageOwners.add(planDoc.data()?.userId);
        results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: claim.deferred ? 'quota_deferred' : claim.skipped });
        continue;
      }
      const item = claim.post;
      try {
        {
          const billing = await recordBillingUsage(db, item.userId, 'image', planDoc.id, new Date(), 1, 'content-plan-image');
          if (!billing.allowed) {
            deferredImageOwners.add(item.userId);
            await planDoc.ref.update({ status: 'PENDING', billingBlockedAt: FieldValue.serverTimestamp(), billingMessage: 'Monthly image allowance reached. Open Plans to review your subscription.' });
            results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'billing_limit' });
            continue;
          }
        }
        startedImages += 1;
        const image = await generateOpenRouterImage({
          prompt: `${item.prompt}\n\nFor this content-plan image, make a credible real-camera photograph of the actual topic. Show a real Cambodian setting and purposeful subject or activity when relevant. Every visible person has natural uncovered hair appropriate to the actual scene. Keep upper-left and lower-left areas visually calm for exact typography while the main subject remains clear. Avoid generic posed models and invented symbols. Do not put any words, captions, signs, logos, buttons or poster layout in the photograph; the app will add exact typography separately.`,
          aspectRatio: item.aspectRatio || '1:1',
        });
        const profileSnap = await db.collection('business_profiles').doc(item.userId).get().catch(() => null);
        let headline = String(item.headline || '').trim();
        let cta = String(item.cta || '').trim();
        const khmer = /[\u1780-\u17ff]/u;
        if (headline && cta && khmer.test(headline) !== khmer.test(cta)) {
          try {
            const englishPart = khmer.test(headline) ? cta : headline;
            const translated = String(await generateOpenRouterText({
              system: 'Translate short poster copy into natural Khmer. Return only the translated phrase with no quotation marks or explanation. Preserve exact brand and product names.',
              prompt: `Translate this poster text into natural Khmer while preserving proper names exactly: ${englishPart}`,
              maxTokens: 120,
            }) || '').trim().replace(/^["'“”]+|["'“”]+$/g, '');
            if (khmer.test(translated)) {
              if (khmer.test(headline)) cta = translated.slice(0, 60);
              else headline = translated.slice(0, 120);
            }
          } catch (error) {
            console.error('Could not align poster text language:', error);
          }
        }
        const postered = await applyPosterTextOverlay(image.imageUrl, headline, cta);
        const watermarked = await applyLogoWatermarkServer(postered, profileSnap?.data()?.logoDataUrl);
        const uploaded = await uploadMediaDataUrl({ mediaDataUrl: watermarked, mediaType: 'photo' });
        // Persist the durable ImageKit URL as soon as the (paid) image exists, before
        // the Telegram send that follows can fail -- otherwise a transient delivery
        // failure (rate limit, timeout, missing bot config) hits the catch below and
        // discards an already-generated image, forcing a costly full regeneration on retry.
        const imageAsset = generatedAsset(uploaded, 'photo');
        if (!(await updateActivePlanItem(db, planDoc.ref, {
          resultMediaUrl: uploaded.mediaUrl,
          ...(imageAsset ? { generatedAssets: FieldValue.arrayUnion(imageAsset) } : {}),
        }))) {
          if (imageAsset) await deleteGeneratedAsset(imageAsset).catch((error) =>
            console.error(`Could not clean up superseded Content Plan image ${planDoc.id}:`, error));
          results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'superseded' });
          continue;
        }

        const fanout = await queueContentPlanDestinations(db, planDoc.id, uploaded.mediaUrl, req);
        if (fanout.skipped === 'inactive') {
          results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'superseded' });
          continue;
        }
        if (Array.isArray(fanout.skipped) && (fanout.queued.length || fanout.skipped.length)) {
          await updateActivePlanItem(db, planDoc.ref, { publishDestinationsQueued: fanout.queued, publishDestinationsSkipped: fanout.skipped });
        }

        if (item.autoPublishDestinations === true) {
          await updateActivePlanItem(db, planDoc.ref, {
            status: 'DONE', resultMediaUrl: uploaded.mediaUrl,
            completedAt: FieldValue.serverTimestamp(), errorMessage: null,
          });
          results.push({ id: planDoc.id, ok: true, contentPlan: true, destinationsQueued: true });
          continue;
        }

        const { token, chatId } = await resolveTelegramDestination(db, item.userId);
        if (!token || !chatId) {
          throw new Error('No Telegram bot/channel is connected to deliver this to. Connect one in Business Profile.');
        }

        const beforeSend = await planDoc.ref.get();
        if (beforeSend.data()?.status !== 'PROCESSING' || beforeSend.data()?.supersededBy) {
          results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'superseded' });
          continue;
        }

        const caption = telegramTextFor(await attributeSharedTelegramPost(db, item.userId, chatId, contentPlanCaptionText(item)), TELEGRAM_CAPTION_LIMIT);
        const telegramResponse = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            photo: uploaded.mediaUrl,
            caption: caption || undefined,
            parse_mode: caption ? 'HTML' : undefined,
          }),
        });
        const telegramData = await telegramResponse.json().catch(() => ({}));
        if (!telegramResponse.ok || !telegramData.ok) {
          throw new Error(telegramData?.description || 'Telegram could not deliver this image.');
        }

        await updateActivePlanItem(db, planDoc.ref, {
          status: 'DONE',
          resultMediaUrl: uploaded.mediaUrl,
          deliveredChatId: chatId,
          completedAt: FieldValue.serverTimestamp(),
          errorMessage: null,
        });
        results.push({ id: planDoc.id, ok: true, contentPlan: true });
      } catch (error) {
        const message = error?.message || 'Content plan generation failed.';
        if (!(await updateActivePlanItem(db, planDoc.ref, { status: 'FAILED', errorMessage: message, failedAt: FieldValue.serverTimestamp() }))) {
          results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'superseded' });
          continue;
        }
        results.push({ id: planDoc.id, ok: false, contentPlan: true, error: message });
        await notifyAdmins(`Content plan item ${planDoc.id} failed (cron): ${message}`);
      }
    }

    async function startDuePlanVideos() {
    // Video items: start the job here, then hand off to QStash (see
    // scheduleContentPlanPoll / api/telegram/deliver.js) to poll it to
    // completion -- a video job routinely takes minutes, far longer than this
    // once-a-day cron invocation should block on, so the actual wait happens
    // across separate short-lived QStash-triggered function calls instead.
    // PROCESSING and REVIEW count too, not just DONE -- a video started earlier
    // today already consumed today's quota while it is being generated or waits
    // for the required human quality check.
    const dueVideoPlanItems = await duePlanItemsFor('video');
    const deferredVideoOwners = new Set();
    let startedVideos = 0;

    for (const planDoc of dueVideoPlanItems) {
      if (startedVideos >= DAILY_VIDEO_CAP) break;
      if (deferredVideoOwners.has(planDoc.data()?.userId)) continue;
      // Same atomic claim as the image loop above -- without it, two
      // overlapping cron runs could both start a paid video generation job
      // for the same item (the second one's videoJobId would silently
      // clobber the first's, orphaning that job and its cost).
      const claim = await claimScheduledPlanItem(db, planDoc.ref);
      if (!claim.post) {
        if (claim.deferred) deferredVideoOwners.add(planDoc.data()?.userId);
        results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: claim.deferred ? 'quota_deferred' : claim.skipped });
        continue;
      }
      const item = claim.post;
      try {
        {
          const billing = await recordBillingUsage(db, item.userId, 'video', planDoc.id,
            new Date(), videoCreditCost({ khmerSpeech: true }), 'content-plan-video');
          if (!billing.allowed) {
            deferredVideoOwners.add(item.userId);
            await planDoc.ref.update({ status: 'PENDING', billingBlockedAt: FieldValue.serverTimestamp(), billingMessage: 'Monthly video credits are used up. Open Plans to review your subscription.' });
            results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'billing_limit' });
            continue;
          }
        }
        startedVideos += 1;
        const profileSnap = await db.collection('business_profiles').doc(item.userId).get().catch(() => null);
        item.businessName = String(item.businessName || profileSnap?.data()?.businessName || '').trim();
        const speech = await preparePlanVideoSpeech(item);
        const { job, avatarImage, narrationAudio: generatedNarrationAudio, imageFallbackReason } = await startPlanVideoJob(item, speech);
        const stillActive = await updateActivePlanItem(db, planDoc.ref, {
          status: 'PROCESSING',
          videoJobId: job.jobId,
          duration: job.outputDuration,
          voiceOverText: generatedNarrationAudio?.spokenText || speech.script,
          voiceOverMode: speech.mode,
          generationPrompt: speech.prompt,
          performanceStyle: speech.performanceStyle || '',
          ...(avatarImage ? { avatarImage } : {}),
          ...(generatedNarrationAudio ? { narrationAudio: generatedNarrationAudio } : {}),
          imageFallbackReason: imageFallbackReason || null,
          pollAttempts: 0,
          processingAt: FieldValue.serverTimestamp(),
        });
        if (!stillActive) {
          results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'superseded' });
          continue;
        }
        let pollingDeferred = false;
        try {
          await scheduleContentPlanPoll(req, planDoc.id);
          await planDoc.ref.update({ pollScheduledAt: FieldValue.serverTimestamp(), pollSchedulingError: null });
        } catch (scheduleError) {
          pollingDeferred = true;
          const scheduleMessage = scheduleError?.message || 'Could not schedule video polling.';
          await planDoc.ref.update({ pollSchedulingError: scheduleMessage, pollSchedulingFailedAt: FieldValue.serverTimestamp() });
          await notifyAdmins(`Video ${job.jobId} started, but polling was deferred and will be recovered by cron: ${scheduleMessage}`);
        }
        results.push({ id: planDoc.id, ok: true, contentPlan: true, videoStarted: true, pollingDeferred });
      } catch (error) {
        const message = error?.message || 'Could not start video generation.';
        if (!(await updateActivePlanItem(db, planDoc.ref, { status: 'FAILED', errorMessage: message, failedAt: FieldValue.serverTimestamp() }))) {
          results.push({ id: planDoc.id, ok: true, contentPlan: true, skipped: 'superseded' });
          continue;
        }
        results.push({ id: planDoc.id, ok: false, contentPlan: true, error: message });
        await notifyAdmins(`Content plan video item ${planDoc.id} failed to start (cron): ${message}`);
      }
    }
    }

    if (results.length > 0) {
      await logAudit(db, {
        action: 'telegram_cron_run',
        actorLabel: 'cron',
        meta: {
          processed: results.length,
          failed: results.filter((r) => !r.ok).length
        }
      });
    }

    return res.status(200).json({
      ok: true,
      checkedAt: nowIso,
      processed: results.length,
      results
    });
  } catch (error) {
    const message = error?.message || 'Scheduled Telegram runner failed.';
    await notifyAdmins(`Telegram cron runner crashed: ${message}`);
    return res.status(500).json({
      ok: false,
      error: message
    });
  }
}
