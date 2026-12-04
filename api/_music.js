import admin, { initFirebaseAdmin } from './_firebaseAdmin.js';
import { checkRateLimit, getClientIp } from './_rateLimit.js';
import { uploadMediaDataUrl } from './_imagekitUpload.js';
import { billingEnabled, billingDenial, reserveBillingUsage } from './_billing.js';

const MODEL = 'google/lyria-3-pro-preview';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MAX_AUDIO_BYTES = 48 * 1024 * 1024;

const musicError = (message, statusCode = 502) => Object.assign(new Error(message), { statusCode });

const songInstructions = ({ prompt, lyrics, instrumental }) => [
  'Create an original, complete song with a polished musical arrangement.',
  prompt,
  instrumental
    ? 'Instrumental only. Do not include singing, spoken words, or vocal samples.'
    : lyrics
      ? `Sing these original lyrics in the language written below. Preserve their words and section order.\n\nLyrics:\n${lyrics}`
      : 'Write original lyrics that fit the requested topic and sing them in the requested language.',
].join('\n\n');

// OpenRouter streams base64 fragments in SSE delta.audio.data. Decode only
// after joining all fragments; individual fragments may not be valid base64.
const readMusicStream = async (response) => {
  if (!response.body) throw musicError('Music service did not return audio.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let chars = 0;
  const fragments = [];
  let finished = false;

  const consumeFrame = (frame) => {
    for (const line of frame.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trimStart();
      if (payload === '[DONE]') { finished = true; continue; }
      let event;
      try { event = JSON.parse(payload); } catch { throw musicError('Music service returned an invalid stream.'); }
      if (event.error) throw musicError('Music service could not complete this request.');
      for (const choice of event.choices || []) {
        const fragment = choice?.delta?.audio?.data;
        if (typeof fragment !== 'string' || !fragment) continue;
        chars += fragment.length;
        if (chars > Math.ceil(MAX_AUDIO_BYTES * 4 / 3) + 4) throw musicError('Generated song is too large to save.');
        fragments.push(fragment);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      pending = pending.replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = pending.indexOf('\n\n')) >= 0) {
        consumeFrame(pending.slice(0, boundary));
        pending = pending.slice(boundary + 2);
      }
      if (pending.length > 16 * 1024 * 1024) throw musicError('Music service returned an oversized stream event.');
    }
    pending += decoder.decode();
    if (pending.trim()) consumeFrame(pending.replace(/\r\n/g, '\n'));
  } finally {
    reader.releaseLock();
  }

  if (!finished || !fragments.length) throw musicError('Music service completed without an audio file.');
  const base64 = fragments.join('');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw musicError('Music service returned invalid audio data.');
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) throw musicError('Generated song is too large to save.');
  return base64;
};

const generateMusic = async (input) => {
  const key = process.env.OPEN_ROUTER_API_KEY || process.env.OPENROUTER_API_KEY;
  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    // Leave time for the media upload within the function's 300s limit.
    signal: AbortSignal.timeout(150000),
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'https://aime.angkorgate.ai',
      'X-Title': 'aime.angkorgate.ai',
    },
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      modalities: ['text', 'audio'],
      audio: { format: 'mp3' },
      messages: [{ role: 'user', content: songInstructions(input) }],
    }),
  });
  if (!response.ok) {
    // Provider errors can echo credentials, so never reflect their body.
    console.error('OpenRouter music request failed:', response.status);
    throw musicError(response.status === 401 || response.status === 403
      ? 'OpenRouter music credentials are invalid.'
      : response.status === 402
        ? 'OpenRouter credits are insufficient.'
        : 'Music service could not complete this request.');
  }
  const base64 = await readMusicStream(response);
  const stored = await uploadMediaDataUrl({
    mediaDataUrl: `data:audio/mpeg;base64,${base64}`,
    mediaType: 'audio',
    folder: '/ai-songs',
    fileName: `song-${Date.now()}.mp3`,
  });
  if (!stored?.mediaUrl) throw musicError('Could not save the generated song.');
  return stored.mediaUrl;
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  if (req.body?.action !== 'musicStart') return res.status(400).json({ error: 'Unknown music action.' });
  if (!(process.env.OPEN_ROUTER_API_KEY || process.env.OPENROUTER_API_KEY)) {
    return res.status(503).json({ error: 'AI Song is not configured yet. Add OPEN_ROUTER_API_KEY on the server.' });
  }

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

  const prompt = String(req.body?.prompt || '').trim();
  const lyrics = String(req.body?.lyrics || '').trim();
  const instrumental = req.body?.instrumental === true;
  if (prompt.length < 10 || prompt.length > 2000) return res.status(400).json({ error: 'Describe the song in 10-2000 characters.' });
  if (lyrics.length > 3500) return res.status(400).json({ error: 'Lyrics must be under 3500 characters.' });

  try {
    // Fail closed before paid work. Do not auto-retry; the provider may have
    // charged despite a network error.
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
    if (billingEnabled()) {
      const result = await reserveBillingUsage(db, owner.uid, 'music');
      if (!result.allowed) return billingDenial(res, { ...result, category: 'music' });
    }
    const audioUrl = await generateMusic({ prompt, lyrics: instrumental ? '' : lyrics, instrumental });
    return res.status(200).json({ status: 'COMPLETED', audioUrl });
  } catch (error) {
    console.error('Music generation failed:', error?.message || error);
    return res.status(error?.statusCode || 503).json({ error: error?.statusCode ? error.message : 'Song generation is temporarily unavailable.' });
  }
}
