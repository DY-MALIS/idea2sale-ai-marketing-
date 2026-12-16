import { createHmac, timingSafeEqual } from 'crypto';
import admin, { initFirebaseAdmin } from '../_firebaseAdmin.js';
import { logAudit } from '../_audit.js';
import { getAutomationAccessToken, recordTikTokPostSync } from '../_tiktok.js';
import { isImageKitMediaUrl, uploadMediaDataUrl } from '../_imagekitUpload.js';
import { claimManualPublish, completeManualPublish } from '../_manualPublishClaim.js';

const PHOTO_PROXY_PATH = '/api/tiktok/publish-photo';
const PHOTO_PROXY_LIFETIME_MS = 2 * 60 * 60 * 1000;
const MAX_PROXY_PHOTO_BYTES = 4 * 1024 * 1024;

const photoSignature = (mediaUrl, expires) => createHmac('sha256', String(process.env.TIKTOK_CLIENT_SECRET || ''))
  .update(`${expires}:${mediaUrl}`).digest('hex');

function publicPhotoUrl(mediaUrl) {
  const appUrl = String(process.env.APP_URL || 'https://aime.angkorgate.ai').trim().replace(/\/$/, '');
  if (!process.env.TIKTOK_CLIENT_SECRET || !/^https:\/\//i.test(appUrl)) {
    throw Object.assign(new Error('TikTok photo delivery needs a valid APP_URL and TIKTOK_CLIENT_SECRET.'), { status: 503, code: 'photo_delivery_not_configured' });
  }
  const expires = Date.now() + PHOTO_PROXY_LIFETIME_MS;
  const url = new URL(PHOTO_PROXY_PATH, `${appUrl}/`);
  url.searchParams.set('media', mediaUrl);
  url.searchParams.set('expires', String(expires));
  url.searchParams.set('signature', photoSignature(mediaUrl, expires));
  return url.toString();
}

async function servePhoto(req, res) {
  const mediaUrl = String(req.query?.media || '');
  const expires = Number(req.query?.expires);
  const signature = String(req.query?.signature || '');
  const now = Date.now();
  if (!process.env.TIKTOK_CLIENT_SECRET || !isImageKitMediaUrl(mediaUrl)
    || !Number.isSafeInteger(expires) || expires <= now || expires > now + PHOTO_PROXY_LIFETIME_MS
    || !/^[a-f0-9]{64}$/.test(signature)) {
    return res.status(403).json({ error: { message: 'Photo link is invalid or expired.' } });
  }
  const expected = Buffer.from(photoSignature(mediaUrl, expires), 'hex');
  const received = Buffer.from(signature, 'hex');
  if (!timingSafeEqual(expected, received)) {
    return res.status(403).json({ error: { message: 'Photo link is invalid or expired.' } });
  }
  try {
    const photo = await fetch(mediaUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: { Accept: 'image/jpeg,image/png,image/webp' },
    });
    const type = String(photo.headers.get('content-type') || '').split(';')[0].toLowerCase();
    const length = Number(photo.headers.get('content-length') || 0);
    if (!photo.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(type) || length > MAX_PROXY_PHOTO_BYTES) {
      return res.status(502).json({ error: { message: 'TikTok photo source is unavailable or too large.' } });
    }
    const bytes = Buffer.from(await photo.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_PROXY_PHOTO_BYTES) {
      return res.status(502).json({ error: { message: 'TikTok photo source is unavailable or too large.' } });
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(req.method === 'HEAD' ? undefined : bytes);
  } catch {
    return res.status(502).json({ error: { message: 'TikTok photo source could not be reached.' } });
  }
}

// Use the signed-in Firebase owner for every publish request, never a browser cookie.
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

async function uploadImageDataUrlToImageKit(imageDataUrl) {
  const uploaded = await uploadMediaDataUrl({
    mediaDataUrl: imageDataUrl,
    mediaType: 'photo',
    folder: '/tiktok-photo-posts',
  });
  return uploaded.mediaUrl;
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

function directPhotoPostInfo(creator, options, title) {
  const fail = (message) => { throw Object.assign(new Error(message), { status: 400, code: 'invalid_direct_post_settings' }); };
  if (options?.consent !== true) fail('Review the TikTok photo settings and agree before posting.');
  const privacy = String(options.privacyLevel || '');
  if (!Array.isArray(creator.privacy_level_options) || !creator.privacy_level_options.includes(privacy)) {
    fail('Select a visibility option returned by your TikTok account.');
  }
  const disclosure = options.commercialDisclosure === true;
  const ownBrand = disclosure && options.ownBrand === true;
  const branded = disclosure && options.brandedContent === true;
  if (disclosure && !ownBrand && !branded) fail('Choose Your brand or Branded content for a commercial photo.');
  if (branded && privacy === 'SELF_ONLY') fail('Branded content cannot be private.');
  return {
    title, privacy_level: privacy,
    disable_comment: creator.comment_disabled === true || options.allowComment !== true,
    auto_add_music: true,
    brand_content_toggle: branded,
    brand_organic_toggle: ownBrand,
  };
}

export default async function handler(req, res) {
  if ((req.method === 'GET' || req.method === 'HEAD') && req.query?.media) return servePhoto(req, res);
  if (req.method === 'GET') return res.status(200).json({ mode: String(process.env.TIKTOK_POST_MODE || 'inbox').toLowerCase() === 'direct' ? 'direct' : 'inbox' });
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, HEAD, POST');
    return res.status(405).json({ error: { message: 'Method not allowed' } });
  }

  const actorUid = await resolveActorUid(req);
  if (!actorUid) return res.status(401).json({ error: { message: 'Sign in to publish to TikTok.', code: 'not_authenticated' } });

  let publishClaim;
  let acceptedByTikTok = false;
  try {
    const token = await getAutomationAccessToken(initFirebaseAdmin(), actorUid);
    if (!token) return res.status(401).json({ error: { message: 'Connect your TikTok account.', code: 'not_authenticated' } });
    const imageDataUrl = String(req.body?.imageDataUrl || '');
    const imageUrl = String(req.body?.imageUrl || '');
    const title = String(req.body?.title || 'AI Generated Poster').slice(0, 90);
    const postMode = String(req.body?.mode || process.env.TIKTOK_POST_MODE || 'inbox').toLowerCase();
    if (!['direct', 'inbox'].includes(postMode)) {
      return res.status(400).json({ error: { message: 'Choose direct post or TikTok draft.', code: 'invalid_post_mode' } });
    }
    const directPost = postMode === 'direct';
    const postInfo = directPost
      ? directPhotoPostInfo(
          (await tiktokJson('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', token, {}))?.data || {},
          req.body?.directPostOptions, title)
      : { title };

    if (!imageDataUrl && !imageUrl) return res.status(400).json({ error: { message: 'Generated poster is missing.', code: 'invalid_image' } });

    const photoUrl = /^https:\/\//i.test(imageUrl)
      ? imageUrl
      : await uploadImageDataUrlToImageKit(imageDataUrl);

    if (!photoUrl) {
      return res.status(400).json({
        error: {
          message: 'Generated poster is missing or could not be uploaded.',
          code: 'invalid_image',
        },
      });
    }
    // TikTok rejects ImageKit/R2/CDN URLs unless that separate CDN domain is
    // verified in the TikTok Developer Portal. Serve the same image from our
    // own app domain without a redirect so the owner only verifies one domain.
    const deliveryUrl = isImageKitMediaUrl(photoUrl) ? publicPhotoUrl(photoUrl) : photoUrl;
    publishClaim = await claimManualPublish(initFirebaseAdmin(), actorUid, 'TIKTOK_PHOTO', imageDataUrl || imageUrl);

    const body = {
      media_type: 'PHOTO',
      post_mode: directPost ? 'DIRECT_POST' : 'MEDIA_UPLOAD',
      post_info: postInfo,
      is_aigc: true,
      source_info: {
        source: 'PULL_FROM_URL',
        photo_images: [deliveryUrl],
        photo_cover_index: 0,
      },
    };

    const initData = await tiktokJson('https://open.tiktokapis.com/v2/post/publish/content/init/', token, body);
    const publishId = initData?.data?.publish_id;
    if (!publishId) {
      throw Object.assign(new Error('TikTok did not return a photo publish ID.'), { status: 502, code: 'invalid_publish_response' });
    }
    acceptedByTikTok = true;
    await completeManualPublish(publishClaim, { publishId });

    try {
      const db = initFirebaseAdmin();
      await logAudit(db, {
        action: 'tiktok_publish_photo',
        actorUid,
        meta: { publishId, mode: directPost ? 'direct' : 'inbox' },
      });
      // Feeds the "Recent TikTok Syncs" widget in TikTokAnalytics.tsx, which reads
      // this collection -- server.ts (local dev) writes it for video publishes, but
      // this production handler didn't write it at all, so photo publishes never
      // showed up there.
      await recordTikTokPostSync(db, {
        publishId,
        title,
        videoUrl: photoUrl,
        mediaType: 'photo',
        userId: actorUid,
        mode: directPost ? 'direct' : 'inbox',
      });
    } catch (auditError) {
      console.error('Audit log failed for tiktok_publish_photo:', auditError?.message || auditError);
    }

    return res.status(200).json({
      success: true,
      publishId,
      mode: directPost ? 'direct' : 'inbox',
      message: directPost
        ? 'Poster sent to TikTok for direct posting.'
        : 'Poster uploaded to TikTok. Open your TikTok inbox/notification to finish editing and post.',
    });
  } catch (error) {
    // TikTok explicitly rejected the request, so this photo must be retryable
    // after the creator fixes permissions or domain verification. Keep claims
    // after an ambiguous network/server failure to avoid duplicate posts.
    if (publishClaim && !acceptedByTikTok && error.status >= 400 && error.status < 500) {
      try { await publishClaim.delete(); }
      catch (claimError) { console.error('Could not release rejected TikTok photo claim:', claimError?.message || claimError); }
    }
    const code = error.code || 'publish_failed';
    const status = error.status || (/scope/i.test(error.message || '') ? 401 : 500);
    const domain = (() => { try { return new URL(process.env.APP_URL || 'https://aime.angkorgate.ai').hostname; } catch { return 'the app domain'; } })();
    const message = code === 'url_ownership_unverified'
      ? `TikTok has not verified ${domain} for photos. Verify this domain in TikTok Developer Portal under Content Posting API URL properties, then retry.`
      : code === 'scope_not_authorized'
        ? 'TikTok has not granted the posting permission. Enable video.publish for direct posts or video.upload for drafts in TikTok Developer Portal, then reconnect TikTok in the app.'
        : code === 'unaudited_client_can_only_post_to_private_accounts'
          ? 'TikTok currently allows this developer app to post privately only. Choose Only me or complete TikTok Content Posting API audit.'
      : error.message || 'TikTok photo publishing failed.';
    return res.status(status).json({
      error: {
        message,
        code,
      },
    });
  }
}
