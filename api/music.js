import admin from './_firebaseAdmin.js';
import { initFirebaseAdmin } from './_firebaseAdmin.js';
import { checkRateLimit, getClientIp } from './_rateLimit.js';

const MODEL_URL = 'https://queue.fal.run/fal-ai/minimax-music/v2.6';
const JOBS = 'music_jobs';

const providerJson = async (url, options = {}) => {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(25000),
    headers: {
      Authorization: `Key ${process.env.FAL_KEY}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Music provider error:', response.status, JSON.stringify(data).slice(0, 500));
    throw Object.assign(new Error(response.status === 401 || response.status === 403
      ? 'Music service credentials are invalid.'
      : response.status === 402
        ? 'Music service credits are insufficient.'
        : 'Music service could not complete this request.'), { statusCode: 502 });
  }
  return data;
};

const providerQueueUrl = (value) => {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === 'queue.fal.run' && !url.username && !url.password) return url.toString();
  } catch { /* Invalid provider response. */ }
  throw Object.assign(new Error('Music service returned an invalid job URL.'), { statusCode: 502 });
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const action = String(req.body?.action || '');
  if (action !== 'start' && action !== 'status') return res.status(400).json({ error: 'Unknown music action.' });
  if (!process.env.FAL_KEY) return res.status(503).json({ error: 'AI Song is not configured yet. Add FAL_KEY on the server.' });

  const idToken = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '');
  if (!idToken) return res.status(401).json({ error: 'Sign in to create a song.' });

  let owner;
  let db;
  try {
    db = initFirebaseAdmin();
    owner = await admin.auth().verifyIdToken(idToken, true);
  } catch {
    return res.status(401).json({ error: 'Authentication failed. Sign in again.' });
  }

  try {
    if (action === 'start') {
      const prompt = String(req.body?.prompt || '').trim();
      const lyrics = String(req.body?.lyrics || '').trim();
      const instrumental = req.body?.instrumental === true;
      if (prompt.length < 10 || prompt.length > 2000) return res.status(400).json({ error: 'Describe the song in 10–2000 characters.' });
      if (lyrics.length > 3500) return res.status(400).json({ error: 'Lyrics must be under 3500 characters.' });

      // Music generation is paid work. Both checks fail closed when Firestore
      // cannot enforce them; status polling has no paid-provider inference.
      for (const check of [
        { scope: 'music-ip-hour', key: getClientIp(req), limit: 6 },
        { scope: 'music-user-hour', key: owner.uid, limit: 3 },
        { scope: 'music-user-day', key: owner.uid, limit: 10, windowMs: 86400000 },
      ]) {
        const rate = await checkRateLimit(db, check);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          return res.status(429).json({ error: 'Song generation limit reached. Try again later.', retryAfterSeconds: rate.retryAfterSeconds });
        }
      }

      const result = await providerJson(MODEL_URL, {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          lyrics: instrumental ? '' : lyrics,
          is_instrumental: instrumental,
          lyrics_optimizer: !instrumental && !lyrics,
          audio_setting: { format: 'mp3' },
        }),
      });
      const requestId = String(result.request_id || '');
      if (!/^[a-f\d-]{20,80}$/i.test(requestId)) throw Object.assign(new Error('Music service returned an invalid job ID.'), { statusCode: 502 });
      const statusUrl = providerQueueUrl(result.status_url);
      const responseUrl = providerQueueUrl(result.response_url);
      await db.collection(JOBS).doc(requestId).set({
        ownerId: owner.uid,
        statusUrl,
        responseUrl,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return res.status(202).json({ requestId, status: 'IN_QUEUE' });
    }

    const requestId = String(req.body?.requestId || '');
    if (!/^[a-f\d-]{20,80}$/i.test(requestId)) return res.status(400).json({ error: 'Invalid song request.' });
    const doc = await db.collection(JOBS).doc(requestId).get();
    if (!doc.exists || doc.data()?.ownerId !== owner.uid) return res.status(404).json({ error: 'Song request not found.' });
    if (doc.data()?.audioUrl) return res.status(200).json({ status: 'COMPLETED', audioUrl: doc.data().audioUrl });

    const status = await providerJson(providerQueueUrl(doc.data().statusUrl));
    if (status.error) return res.status(502).json({ error: 'Song generation failed. Please try again.' });
    if (status.status !== 'COMPLETED') return res.status(200).json({ status: status.status || 'IN_PROGRESS' });

    const result = await providerJson(providerQueueUrl(doc.data().responseUrl));
    const audioUrl = result.audio?.url;
    if (typeof audioUrl !== 'string' || !/^https:\/\//i.test(audioUrl)) {
      return res.status(502).json({ error: 'The music service completed without an audio file.' });
    }
    await doc.ref.update({ audioUrl, completedAt: admin.firestore.FieldValue.serverTimestamp() });
    return res.status(200).json({ status: 'COMPLETED', audioUrl });
  } catch (error) {
    console.error('Music generation failed:', error?.message || error);
    return res.status(error?.statusCode || 503).json({ error: error?.message || 'Song generation is temporarily unavailable.' });
  }
}
