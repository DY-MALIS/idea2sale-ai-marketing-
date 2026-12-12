import admin, { initFirebaseAdmin } from '../_firebaseAdmin.js';
import { logAudit } from '../_audit.js';
import { getAutomationAccessToken, recordTikTokPostSync } from '../_tiktok.js';
import { uploadMediaDataUrl } from '../_imagekitUpload.js';
import { claimManualPublish, completeManualPublish } from '../_manualPublishClaim.js';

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
  if (req.method === 'GET') return res.status(200).json({ mode: String(process.env.TIKTOK_POST_MODE || 'inbox').toLowerCase() === 'direct' ? 'direct' : 'inbox' });
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: { message: 'Method not allowed' } });
  }

  const actorUid = await resolveActorUid(req);
  if (!actorUid) return res.status(401).json({ error: { message: 'Sign in to publish to TikTok.', code: 'not_authenticated' } });

  let publishClaim;
  try {
    const token = await getAutomationAccessToken(initFirebaseAdmin(), actorUid);
    if (!token) return res.status(401).json({ error: { message: 'Connect your TikTok account.', code: 'not_authenticated' } });
    const imageDataUrl = String(req.body?.imageDataUrl || '');
    const imageUrl = String(req.body?.imageUrl || '');
    const title = String(req.body?.title || 'AI Generated Poster').slice(0, 90);
    const postMode = String(process.env.TIKTOK_POST_MODE || 'inbox').toLowerCase();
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
    publishClaim = await claimManualPublish(initFirebaseAdmin(), actorUid, 'TIKTOK_PHOTO', imageDataUrl || imageUrl);

    const body = {
      media_type: 'PHOTO',
      post_mode: directPost ? 'DIRECT_POST' : 'MEDIA_UPLOAD',
      post_info: postInfo,
      is_aigc: true,
      source_info: {
        source: 'PULL_FROM_URL',
        photo_images: [photoUrl],
        photo_cover_index: 0,
      },
    };

    const initData = await tiktokJson('https://open.tiktokapis.com/v2/post/publish/content/init/', token, body);
    const publishId = initData?.data?.publish_id;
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
    const code = error.code || 'publish_failed';
    const status = error.status || (/scope/i.test(error.message || '') ? 401 : 500);
    return res.status(status).json({
      error: {
        message: error.message || 'TikTok photo publishing failed.',
        code,
      },
    });
  }
}
