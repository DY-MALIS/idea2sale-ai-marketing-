import {
  assertVideoGenerationWithinBudget,
  isBudgetVideoModel,
  KHMER_VIDEO_MODEL,
  STANDARD_VIDEO_MODEL,
  VIDEO_RESOLUTION,
} from '../shared/videoCost.js';
import { imageQualityStandard } from '../shared/imageQualityStandard.js';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
// Empirically measured against the live API with the actual
// facebookIntelligenceScan prompt (27k chars, 15 verified businesses): most
// calls return in 3-5s, but a genuinely observed run took 94.5s with no sign
// of hanging -- normal load variance on a "preview" model, not a stuck
// request. The prior 70s value was silently cutting off legitimate slower
// completions (see the response.json() handling below for how that produced
// an empty result with no visible error instead of a clear failure). 180s
// still leaves headroom under this function's 300s Vercel maxDuration once
// the earlier parallel web-search calls are accounted for.
const TEXT_REQUEST_TIMEOUT_MS = 180_000;
const MEDIA_REQUEST_TIMEOUT_MS = 240_000;

const getApiKey = () => {
  const apiKey = process.env.OPEN_ROUTER_API_KEY || process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPEN_ROUTER_API_KEY is not configured in Vercel.');
  return apiKey;
};

// Defense-in-depth against a real incident: a secret pasted into the wrong
// Vercel env var (e.g. an API key value landing in a model-name field) gets
// sent to OpenRouter as if it were that field, and the provider's own error
// response can echo the bad value back verbatim ("X is not a valid model
// ID"). This app shows backend error messages directly to users for
// debuggability -- including inside AI Agent chat replies, which get
// persisted to Firestore -- so that echoed value would otherwise leak the
// live secret into a chat transcript. Scrubbing anything that looks like a
// secret token out of every thrown error message closes that leak at the
// source, regardless of which env var it ended up in or which call site hit
// the bad value first.
const SECRET_LIKE_PATTERNS = [
  /(?:invalid|unknown)\s+api[_ -]?key\s*(?:[:=]\s*)?[A-Za-z0-9_-]{6,}/gi,
  /sk-or-v1-[a-f0-9]{16,}/gi,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /AIza[A-Za-z0-9_-]{20,}/g,
  /\d{6,12}:[A-Za-z0-9_-]{30,}/g,
  /[A-Za-z0-9+/=_-]{40,}/g,
];
export const redactSecrets = (message) => {
  let text = String(message ?? '');
  for (const pattern of SECRET_LIKE_PATTERNS) {
    text = text.replace(pattern, '[redacted]');
  }
  return text;
};

const headers = (contentType = 'application/json') => ({
  Authorization: `Bearer ${getApiKey()}`,
  ...(contentType ? { 'Content-Type': contentType } : {}),
  'HTTP-Referer': process.env.APP_URL || 'https://aime.angkorgate.ai',
  'X-Title': 'aime.angkorgate',
});

const openRouterJson = async (path, body, timeoutMs = MEDIA_REQUEST_TIMEOUT_MS) => {
  const response = await fetch(`${OPENROUTER_BASE_URL}${path}`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: headers(),
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(redactSecrets(data?.error?.message || data?.message || 'OpenRouter request failed.'));
    error.statusCode = response.status;
    error.providerCode = String(data?.error?.code || '');
    throw error;
  }

  return data;
};

const fileToDataUrl = (base64, mimeType) => `data:${mimeType};base64,${base64}`;

const DEFAULT_REASONING_MODEL = 'openai/gpt-5.6-luna';
// GPT Image 2 was tried as the default (similar cost, slightly better
// benchmark scores) but its photorealism is realistic enough that Seedance
// 2.0 rejects the resulting avatar photo outright with
// InputImageSensitiveContentDetected.PrivacyInformation ("may contain real
// person"), blocking every Khmer avatar video. Seedream renders people with
// enough of an AI-generated look to pass that filter reliably.
const DEFAULT_IMAGE_MODEL = 'bytedance-seed/seedream-5-0-pro';
const LEGACY_MINI_MODEL_PATTERN = /(?:^|\/)(?:gpt-)?(?:4o-mini|5-mini|gpt-5-mini)$/i;

export const resolveOpenRouterTextModel = (model) => {
  const selected = String(model || process.env.OPEN_ROUTER_AGENT_MODEL || process.env.OPEN_ROUTER_MODEL || DEFAULT_REASONING_MODEL).trim();
  return LEGACY_MINI_MODEL_PATTERN.test(selected) ? DEFAULT_REASONING_MODEL : selected;
};

export const resolveOpenRouterImageModel = (model) => {
  const selected = String(model || process.env.OPEN_ROUTER_IMAGE_MODEL || DEFAULT_IMAGE_MODEL).trim();
  return selected || DEFAULT_IMAGE_MODEL;
};

// Speech-to-text via OpenRouter's dedicated /audio/transcriptions endpoint, used
// instead of the browser's built-in Web Speech API (SpeechRecognition) — that API's
// Khmer support is patchy-to-nonexistent across browsers. This is deliberately NOT
// the chat-completions `input_audio` content block: that path is for a model to
// *reason about* audio, not transcribe it verbatim — every chat model tried there
// (gpt-audio-mini, gemini-2.5-flash) just replied "I can't hear audio" regardless of
// the actual clip, since transcription isn't what that endpoint is for.
// Google's Chirp 3 is the default rather than openai/whisper-1: a direct live
// comparison (round-tripping the same Khmer sentence through this app's own TTS,
// then transcribing it with each model) showed whisper-1 outright failing on Khmer
// audio ("Provider returned 400") while Chirp 3 transcribed it almost verbatim —
// consistent with Google officially listing Khmer (km-KH) as a supported Chirp 3
// language, unlike Whisper. Falls back to whisper-1 if Chirp 3 itself fails for any
// reason (e.g. a transient outage on its preview-status endpoint).
const transcribeOnce = async ({ audioBase64, format, language, model, timeoutMs }) => {
  const data = await openRouterJson('/audio/transcriptions', {
    model,
    input_audio: { data: audioBase64, format },
    ...(language ? { language } : {}),
  }, timeoutMs);
  const transcript = data?.text;
  if (typeof transcript !== 'string') throw new Error('OpenRouter did not return a transcript.');
  return transcript.trim();
};

// Live testing surfaced Chirp 3 occasionally hallucinating a short, fluent-sounding
// but completely fabricated result in the WRONG script even for real, clearly-spoken
// Khmer audio (e.g. "मैं 1.7 100 x ^ 6Y" — Hindi script with random numbers, for
// audio that was actually Khmer) — a 200 OK response with plausible-looking text, not
// an error, so it can't be caught by try/catch. When Khmer was requested but the
// result has no Khmer script at all, that mismatch itself is the strongest available
// signal of a bad transcription.
const looksLikeScriptMismatch = (text, language) => language === 'km' && text && !/[ក-៿]/.test(text);

export async function transcribeAudioWithOpenRouter({ audioBase64, format = 'wav', languageHint = 'auto', model: modelOverride, timeoutMs }) {
  const language = languageHint === 'Khmer' ? 'km' : languageHint === 'English' ? 'en' : undefined;
  // A caller's timeout is for this whole transcription, including model
  // retries. Previously the retry loop dropped timeoutMs entirely, letting
  // each provider call use the 240-second media default. This consumed the
  // entire serverless video-start window on one verification pass.
  const deadlineAt = Number.isFinite(timeoutMs) ? Date.now() + Math.max(1, timeoutMs) : Infinity;

  if (modelOverride) {
    return transcribeOnce({ audioBase64, format, language, model: modelOverride, timeoutMs });
  }

  const primaryModel = process.env.OPEN_ROUTER_STT_MODEL || 'google/chirp-3';
  // Exhaustively tested every other transcription model OpenRouter offers (openai's
  // whole transcribe family, deepgram/nova-3, mistralai/voxtral-mini-transcribe,
  // qwen3-asr, microsoft/mai-transcribe) against real Khmer audio — every one of them
  // failed outright ("Provider returned 400"), consistent with Khmer being a
  // low-resource language most providers simply don't support; Chirp 3 is the only
  // one that works at all. So a *different* model is rarely a useful second opinion
  // for Khmer specifically — retrying the SAME model first is more likely to help,
  // since the observed failure (a fluent hallucination in the wrong script) looks
  // like occasional non-deterministic sampling rather than a deterministic gap.
  // Whisper is still tried last, purely for the non-Khmer/mixed-language case.
  const attempts = primaryModel === 'openai/whisper-1'
    ? [primaryModel]
    : [primaryModel, primaryModel, 'openai/whisper-1'];

  let bestResult;
  for (const model of attempts) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) break;
    let result;
    try {
      result = await transcribeOnce({
        audioBase64, format, language, model,
        timeoutMs: Number.isFinite(remainingMs) ? Math.max(1, Math.min(8_000, remainingMs)) : undefined,
      });
    } catch (error) {
      console.error(`STT model ${model} failed:`, error?.message);
      continue;
    }
    if (!looksLikeScriptMismatch(result, language)) return result;
    console.error(`STT model ${model} returned a script mismatch ("${result}"), trying next option`);
    // Keep the most recent mismatch, not the first -- there's no reason attempt 1
    // is more trustworthy than a later one (including the whisper fallback, tried
    // specifically for the non-Khmer/mixed-language case), and the old `=== undefined`
    // check locked this in permanently after the first failure.
    bestResult = result;
  }

  if (bestResult !== undefined) return bestResult;
  throw new Error('Every transcription attempt failed.');
}

// Text-to-speech via OpenRouter's dedicated /audio/speech endpoint — separate from
// generateOpenRouterSpeech (which uses chat-completions audio output for gpt-audio
// models). Dedicated TTS-only models like Gemini's TTS family are exposed through
// this endpoint instead, mirroring the same dedicated-endpoint pattern as transcription.
export async function synthesizeSpeechViaOpenRouter({ input, model, voice, format = 'mp3' }) {
  // See generateOpenRouterSpeech for why: spelling out English business/tech terms
  // phonetically in Khmer script helps Khmer-script TTS avoid mispronouncing them.
  const speechInput = containsKhmer(input) ? normalizeForKhmerSpeech(input) : input;
  const response = await fetch(`${OPENROUTER_BASE_URL}/audio/speech`, {
    method: 'POST',
    signal: AbortSignal.timeout(TEXT_REQUEST_TIMEOUT_MS),
    headers: headers(),
    body: JSON.stringify({ model, input: speechInput, voice, response_format: format }),
  });
  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`OpenRouter TTS failed (${response.status}): ${redactSecrets(errorText.slice(0, 400)) || response.statusText}`);
  }
  const arrayBuffer = await response.arrayBuffer();
  // Raw pcm has no container/header at all — wrap it in a WAV header (like the
  // chat-completions audio path already does) so it's actually playable/decodable,
  // rather than a bare byte stream mislabeled as audio/pcm.
  if (format === 'pcm') {
    return { audioUrl: pcm16ChunksToWavDataUrl([Buffer.from(arrayBuffer).toString('base64')]) };
  }
  return {
    audioUrl: fileToDataUrl(Buffer.from(arrayBuffer).toString('base64'), format === 'mp3' ? 'audio/mpeg' : 'audio/pcm'),
  };
}

// A 200 OK response can still contain degenerate output -- the model stuck
// repeating the same short chunk of text indefinitely instead of a real
// answer. Observed disproportionately on Khmer-script prompts/outputs even
// when the same request in English succeeds, so this isn't purely an
// account-credit issue -- it also looks like occasional non-deterministic
// sampling for lower-resource-language generation, the same failure shape
// already handled by retrying the same model in transcribeAudioWithOpenRouter
// above. One retry before giving up recovers those transient cases instead of
// failing every Khmer request outright.
const looksDegenerate = (content) => /(.{1,12})\1{14,}/.test(content);

async function generateOpenRouterTextOnce({
  prompt,
  system = 'You are a helpful marketing assistant.',
  model,
  responseFormat,
  images,
  temperature,
  maxTokens,
  reasoningEffort = 'high',
  timeoutMs = TEXT_REQUEST_TIMEOUT_MS,
}) {
  const apiKey = getApiKey();

  const imageList = Array.isArray(images)
    ? images.filter((image) => image?.base64 && image?.mimeType)
    : [];

  const userContent = imageList.length
    ? [
        { type: 'text', text: prompt },
        ...imageList.map((image) => ({
          type: 'image_url',
          image_url: { url: fileToDataUrl(image.base64, image.mimeType) },
        })),
      ]
    : prompt;

  const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'https://aime.angkorgate.ai',
      'X-Title': 'aime.angkorgate',
    },
    body: JSON.stringify({
      model: resolveOpenRouterTextModel(model),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userContent },
      ],
      ...(Number.isFinite(temperature) ? { temperature } : {}),
      // Always send a bounded token budget. Leaving max_tokens undefined makes
      // OpenRouter reserve the model's full context allowance (65,536 on some
      // models), which can reject an otherwise small request when the account
      // credit cannot cover that theoretical maximum.
      max_tokens: Number.isFinite(maxTokens) ? maxTokens : 16000,
      ...(responseFormat ? { response_format: responseFormat } : {}),
      // None of this app's text tasks need deep chain-of-thought reasoning, and on
      // reasoning-capable models (e.g. the GPT-5 family) hidden reasoning tokens are
      // drawn from the same max_tokens budget as the visible answer — without this,
      // a small max_tokens can be entirely consumed by reasoning, leaving an empty
      // or truncated visible response. OpenRouter ignores this for models that don't
      // support it, so it's safe to always send.
      reasoning: { effort: ['low', 'medium', 'high'].includes(reasoningEffort) ? reasoningEffort : 'high' },
    }),
  });

  if (!response.ok) {
    // A non-2xx response can come back with a non-JSON body (HTML error page
    // during an outage, empty body, etc) -- without this fallback,
    // response.json() throws a raw SyntaxError that masks the intended
    // friendly error message below, for every one of this heavily-used
    // function's ~14+ callers across api/ai.js and api/telegram/webhook.js.
    const errorData = await response.json().catch(() => ({}));
    throw new Error(redactSecrets(errorData?.error?.message || errorData?.message || 'OpenRouter request failed.'));
  }
  // On a 200 OK response, let a malformed/incomplete body throw naturally
  // instead of swallowing it -- this previously used the same tolerant
  // .catch(() => ({})) as the error-response path above, which meant a
  // response cut short mid-stream (e.g. by the AbortSignal timeout above
  // firing while the body was still arriving) silently produced an empty
  // `data`, and therefore an empty `content` below, with no thrown error at
  // all. A real request that took longer than the timeout allowed looked
  // identical to a fast, genuinely empty answer.
  const data = await response.json();

  const content = data?.choices?.[0]?.message?.content || '';
  // On a reasoning-capable model, hidden reasoning tokens draw from the same
  // max_tokens budget as the visible answer -- a long structured-JSON task
  // can silently lose its tail sections (fields later in the schema) to
  // this even when max_tokens looks generous, with no error, just a
  // shorter-than-expected response. Surface it in server logs since callers
  // only see the (possibly truncated) content string, not finish_reason.
  if (data?.choices?.[0]?.finish_reason === 'length') {
    console.warn(`OpenRouter response hit the max_tokens limit (${maxTokens ?? 'default'}) for model ${resolveOpenRouterTextModel(model)} and was likely truncated (${content.length} chars returned).`);
  }
  if (looksDegenerate(content)) {
    throw new Error('The AI response was corrupted (stuck repeating the same text). This can happen when the OpenRouter account is low on credits. Check https://openrouter.ai/settings/credits and try again.');
  }

  return content;
}

export async function generateOpenRouterText(options) {
  try {
    return await generateOpenRouterTextOnce(options);
  } catch (error) {
    if (!/stuck repeating the same text/.test(error?.message || '')) throw error;
    console.error('OpenRouter returned degenerate output, retrying once:', error.message);
    return generateOpenRouterTextOnce(options);
  }
}

// Grounds a text request in live web search results via OpenRouter's "web" plugin
// (Exa-powered), instead of the model answering from training-data memory alone.
// Used where a claim needs to be backed by a real, checkable source URL -- e.g.
// finding real local businesses across public web sources without adding a
// separate places API that requires its own billing account.
// Returns both the raw text and any citation URLs OpenRouter attached as
// annotations. In practice those annotations only attach reliably to a single
// inline citation in free-flowing prose, not bulk/structured output, so
// callers needing to verify a specific claim (e.g. a business's URL is real)
// should independently check it themselves rather than depend on this array
// being populated -- see _webBusinessSearch.js for that pattern.
export async function generateOpenRouterWebSearch({ prompt, system = 'You are a careful research assistant. Only state facts you can find in the search results.', model, maxResults = 8, maxTokens = 12000, timeoutMs = 90_000, imageDataUrl = '' }) {
  const apiKey = getApiKey();
  const referenceImage = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(imageDataUrl)
    && imageDataUrl.length <= 500_000 ? imageDataUrl : '';

  const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'https://aime.angkorgate.ai',
      'X-Title': 'aime.angkorgate',
    },
    body: JSON.stringify({
      model: resolveOpenRouterTextModel(model),
      plugins: [{ id: 'web', max_results: maxResults }],
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: referenceImage ? [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: referenceImage } },
        ] : prompt },
      ],
      // Web results are short structured research, so a bounded allowance is
      // ample and prevents credit checks from pricing the full model maximum.
      max_tokens: maxTokens,
      reasoning: { effort: 'medium' },
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(redactSecrets(data?.error?.message || data?.message || 'OpenRouter web search request failed.'));
  }

  const message = data?.choices?.[0]?.message;
  const content = message?.content || '';
  const citations = (Array.isArray(message?.annotations) ? message.annotations : [])
    .filter((annotation) => annotation?.type === 'url_citation' && annotation?.url_citation?.url)
    .map((annotation) => ({
      url: String(annotation.url_citation.url),
      title: String(annotation.url_citation.title || ''),
      snippet: String(annotation.url_citation.content || '').slice(0, 500),
    }));

  return { content, citations };
}

// If the configured/current default image model fails (unavailable, erroring,
// or simply not returning image data), one retry against this previously-
// stable model is far better than the whole generation coming back as a bare
// error -- same resilience pattern already used for TTS below (Gemini ->
// gpt-audio-mini -> Google Translate).
const FALLBACK_IMAGE_MODEL = 'bytedance-seed/seedream-4.5';

export async function generateOpenRouterImage({ prompt, aspectRatio = '1:1', model, timeoutMs, referenceImages = [] }) {
  const primaryModel = resolveOpenRouterImageModel(model);
  const finalPrompt = imageQualityStandard(prompt);
  const references = Array.isArray(referenceImages)
    ? referenceImages.filter((url) => /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(String(url)) && url.length <= 3_000_000).slice(0, 4)
    : [];
  const buildBody = (modelId) => ({
    model: modelId,
    prompt: finalPrompt,
    aspect_ratio: aspectRatio,
    output_format: 'png',
    n: 1,
    ...(references.length ? { input_references: references.map((url) => ({ type: 'image_url', image_url: { url } })) } : {}),
  });

  let data;
  try {
    data = await openRouterJson('/images', buildBody(primaryModel), timeoutMs);
    if (!data?.data?.[0]?.b64_json) throw new Error('OpenRouter did not return an image.');
  } catch (primaryError) {
    // A different image model cannot resolve an account-level credit shortage.
    if (primaryError?.statusCode === 402) throw primaryError;
    if (primaryModel === FALLBACK_IMAGE_MODEL) throw primaryError;
    console.error(`Image generation failed with ${primaryModel}, retrying with ${FALLBACK_IMAGE_MODEL}:`, primaryError?.message || primaryError);
    data = await openRouterJson('/images', buildBody(FALLBACK_IMAGE_MODEL), timeoutMs);
  }

  const image = data?.data?.[0];
  if (!image?.b64_json) throw new Error('OpenRouter did not return an image.');

  return {
    imageUrl: fileToDataUrl(image.b64_json, 'image/png'),
    usage: data?.usage,
  };
}

const speechModelCandidates = (model) => {
  const configured = model || process.env.OPEN_ROUTER_TTS_MODEL;
  return [
    configured,
    'openai/gpt-audio-mini',
    'openai/gpt-audio',
  ].filter(Boolean).filter((item, index, list) => list.indexOf(item) === index);
};

// OpenAI's realtime-style audio output streams raw signed 16-bit little-endian PCM
// at 24kHz mono — it has no container, so it must be wrapped in a WAV header before
// it can be played back as a file (data URL, <audio> tag, or handed to ffmpeg).
const pcm16ChunksToWavDataUrl = (base64Chunks, sampleRate = 24000, numChannels = 1) => {
  const pcmBuffer = Buffer.concat(base64Chunks.map((chunk) => Buffer.from(chunk, 'base64')));
  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return fileToDataUrl(Buffer.concat([header, pcmBuffer]).toString('base64'), 'audio/wav');
};

const audioFromChatCompletion = (data) => {
  const message = data?.choices?.[0]?.message;
  const audio = message?.audio || message?.content?.find?.((item) => item?.type === 'output_audio')?.audio;
  const base64 = audio?.data || audio?.b64_json || audio?.base64;
  if (!base64) return null;
  const format = audio?.format || 'mp3';
  return {
    audioUrl: format === 'pcm16'
      ? pcm16ChunksToWavDataUrl([base64])
      : fileToDataUrl(base64, format === 'wav' ? 'audio/wav' : 'audio/mpeg'),
    transcript: audio?.transcript || message?.content,
  };
};

const audioFromStreamingText = (streamText) => {
  const audioChunks = [];
  const transcriptChunks = [];
  const errors = [];
  let format = 'pcm16';

  for (const line of String(streamText).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;

    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;

    try {
      const event = JSON.parse(payload);
      const choice = event?.choices?.[0];
      const audio = choice?.delta?.audio || choice?.message?.audio;
      const audioData = audio?.data || audio?.b64_json || audio?.base64;
      const transcript = audio?.transcript || choice?.delta?.content || choice?.message?.content;
      const errorMessage = event?.error?.message || event?.error || choice?.finish_reason;

      if (audio?.format) format = audio.format;
      if (audioData) audioChunks.push(audioData);
      if (typeof transcript === 'string') transcriptChunks.push(transcript);
      if (typeof errorMessage === 'string' && errorMessage && errorMessage !== 'stop') errors.push(errorMessage);
    } catch {
      // Ignore keepalive or provider-specific stream lines that are not JSON.
    }
  }

  if (!audioChunks.length) {
    return errors.length ? { error: errors.join(' ') } : null;
  }

  return {
    audioUrl: format === 'pcm16'
      ? pcm16ChunksToWavDataUrl(audioChunks)
      : fileToDataUrl(audioChunks.join(''), 'audio/mpeg'),
    transcript: transcriptChunks.join(''),
  };
};

const jsonFromMaybeText = (text) => {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
};

const containsKhmer = (text) => /[\u1780-\u17FF]/.test(text || '');

const splitLongSpeechText = (text, maxLength = 145) => {
  const chunks = [];
  let remaining = String(text || '').trim();

  while (remaining.length > maxLength) {
    const slice = remaining.slice(0, maxLength);
    const breakAt = Math.max(
      slice.lastIndexOf('។'),
      slice.lastIndexOf('!'),
      slice.lastIndexOf('?'),
      slice.lastIndexOf('.'),
      slice.lastIndexOf(','),
      slice.lastIndexOf(' '),
    );
    const cut = breakAt > 40 ? breakAt + 1 : maxLength;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
};

const speechSegmentsForTranslate = (text) => {
  const tokens = String(text || '').match(/[\u1780-\u17FF]+|[A-Za-z0-9][A-Za-z0-9'._-]*|\s+|[^\sA-Za-z0-9\u1780-\u17FF]+/g) || [];
  const segments = [];

  for (const token of tokens) {
    const lang = containsKhmer(token) ? 'km' : 'en';
    const previous = segments[segments.length - 1];
    if (previous && previous.lang === lang) {
      previous.text += token;
    } else if (/^\s+$/.test(token) && previous) {
      previous.text += token;
    } else {
      segments.push({ lang, text: token });
    }
  }

  return segments
    .flatMap((segment) => splitLongSpeechText(segment.text).map((textChunk) => ({ ...segment, text: textChunk })))
    .filter((segment) => segment.text.trim());
};

// Spells out numerals as Khmer words before TTS. Raw digits left in Khmer-context text
// (e.g. "ម៉ោង 8 យប់" or a Khmer numeral like "៨") are a likely cause of unclear/mumbled
// narration and STT mis-hearing them — Khmer TTS handles a written-out number far more
// reliably than a bare digit. Covers 0-9999, which is every duration, time, price, and
// count this app's content realistically uses; falls back to leaving larger numbers
// as-is rather than risk a wrong conversion.
const KHMER_DIGIT_WORDS = ['សូន្យ', 'មួយ', 'ពីរ', 'បី', 'បួន', 'ប្រាំ', 'ប្រាំមួយ', 'ប្រាំពីរ', 'ប្រាំបី', 'ប្រាំបួន'];
const KHMER_TENS_WORDS = ['', '', 'ម្ភៃ', 'សាមសិប', 'សែសិប', 'ហាសិប', 'ហុកសិប', 'ចិតសិប', 'ប៉ែតសិប', 'កៅសិប'];

const khmerNumberToWords = (n) => {
  if (n === 0) return KHMER_DIGIT_WORDS[0];
  const thousands = Math.floor(n / 1000);
  const hundreds = Math.floor((n % 1000) / 100);
  const tensDigit = Math.floor((n % 100) / 10);
  const onesDigit = n % 10;

  let words = '';
  // Unlike the tens position (10 is just "ដប់", no "one" prefix), Khmer requires the
  // digit word even for exactly one hundred/thousand ("មួយរយ", "មួយពាន់"), never a bare
  // "រយ"/"ពាន់" on its own.
  if (thousands) words += `${KHMER_DIGIT_WORDS[thousands]}ពាន់`;
  if (hundreds) words += `${KHMER_DIGIT_WORDS[hundreds]}រយ`;
  if (tensDigit === 1) {
    words += onesDigit ? `ដប់${KHMER_DIGIT_WORDS[onesDigit]}` : 'ដប់';
  } else if (tensDigit > 1) {
    words += KHMER_TENS_WORDS[tensDigit] + (onesDigit ? KHMER_DIGIT_WORDS[onesDigit] : '');
  } else if (onesDigit || !words) {
    words += KHMER_DIGIT_WORDS[onesDigit];
  }
  return words;
};

const KHMER_NUMERAL_TO_ARABIC = { '០': '0', '១': '1', '២': '2', '៣': '3', '៤': '4', '៥': '5', '៦': '6', '៧': '7', '៨': '8', '៩': '9' };

const spellOutNumbers = (text) => String(text || '')
  .replace(/[០-៩]+/g, (khmerDigits) => [...khmerDigits].map((d) => KHMER_NUMERAL_TO_ARABIC[d]).join(''))
  .replace(/\d+/g, (digits) => {
    const n = Number(digits);
    return Number.isFinite(n) && n <= 9999 ? khmerNumberToWords(n) : digits;
  });

export const normalizeForKhmerSpeech = (text) => {
  const replacements = [
    [/\bDGACADEMY\b/gi, 'ឌីជី អាកាដេមី'],
    [/\bAI\b/g, 'អេ អាយ'],
    [/\bAPI\b/g, 'អេ ភី អាយ'],
    [/\bsystem\b/gi, 'ស៊ីស្ទឹម'],
    [/\bworkflow\b/gi, 'វើកហ្វ្លូ'],
    [/\baction\b/gi, 'អាក់សិន'],
    [/\bbuilder\b/gi, 'ប៊ីលឌឺ'],
    [/\bconcept\b/gi, 'ខនសេប'],
    [/\bupload\b/gi, 'អាប់ឡូត'],
    [/\bvideo\b/gi, 'វីដេអូ'],
    [/\bvoice\b/gi, 'វ៉យស៍'],
    [/\bmarketing\b/gi, 'ម៉ាឃីតធីង'],
    [/\bcontent\b/gi, 'ខនថិន'],
    [/\bbrand\b/gi, 'ប្រេន'],
  ];

  const withWordsReplaced = replacements.reduce((value, [pattern, replacement]) => (
    value.replace(pattern, replacement)
  ), String(text || ''));
  return spellOutNumbers(withWordsReplaced)
    .normalize('NFC')
    // U+200B separates Khmer words in many pasted scripts. Preserve that
    // boundary as a pause instead of joining adjacent words together.
    .replace(/\u200B/g, ' ')
    .replace(/\uFEFF/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([។៕!?.,])/g, '$1')
    .trim();
};

export async function generateTranslateSpeech({ input }) {
  const expressiveInput = normalizeForKhmerSpeech(input)
    .replace(/\s+/g, ' ')
    .replace(/([។.!?])\s*/g, '$1 ')
    .trim();
  const segments = speechSegmentsForTranslate(expressiveInput);
  if (!segments.length) throw new Error('Text is required.');

  const audioBuffers = [];
  for (const segment of segments) {
    const params = new URLSearchParams({
      ie: 'UTF-8',
      client: 'tw-ob',
      tl: segment.lang,
      ttsspeed: '1',
      q: segment.text,
    });
    const response = await fetch(`https://translate.google.com/translate_tts?${params.toString()}`, {
      signal: AbortSignal.timeout(30_000),
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://translate.google.com/',
      },
    });

    if (!response.ok) {
      throw new Error(`Khmer TTS fallback failed with status ${response.status}.`);
    }

    audioBuffers.push(Buffer.from(await response.arrayBuffer()));
  }

  return {
    audioUrl: fileToDataUrl(Buffer.concat(audioBuffers).toString('base64'), 'audio/mpeg'),
    transcript: input,
    model: 'khmer-translate-tts-fallback',
  };
};

export async function generateOpenRouterSpeech({
  input,
  voice = 'alloy',
  model,
  languageHint = 'auto',
  performanceStyle = 'real human conversational speech, natural emotion, casual warmth, not AI narration',
}) {
  // Spelling out common English business/tech terms phonetically in Khmer script
  // (e.g. "AI" -> "អេ អាយ") measurably helps Khmer-script TTS engines, which can
  // otherwise stumble or mispronounce English words embedded in Khmer sentences —
  // this was previously only applied to the Google Translate fallback voice.
  const speechInput = containsKhmer(input) ? normalizeForKhmerSpeech(input) : input;
  let lastError;

  for (const speechModel of speechModelCandidates(model)) {
    try {
      const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(TEXT_REQUEST_TIMEOUT_MS),
        headers: headers(),
        body: JSON.stringify({
          model: speechModel,
          modalities: ['text', 'audio'],
          audio: {
            voice,
            format: 'pcm16',
          },
          stream: true,
          messages: [
            {
              role: 'system',
              content: [
                `You are a real person speaking naturally with a warm, clear human conversational tempo.`,
                `The language mode is ${languageHint}.`,
                `Performance style: ${performanceStyle}.`,
                'Sound like a confident real human speaker with natural breath-like phrasing and believable emotion.',
                'Say every word exactly once, clearly and correctly. Do not repeat, stutter, restart, or say any word or syllable twice.',
                // The model has no real numeric speed control, so asking it to "speak faster"
                // in the prompt is unenforceable and was pushing pronunciation quality down,
                // especially for Khmer. Playback speed is now applied afterward as an actual
                // ffmpeg audio filter instead — this prompt just asks for clear, natural pacing.
                'Speak at a natural, unhurried pace with clear, fully-formed pronunciation of every syllable, short natural pauses, and emphasis only where a person would naturally emphasize.',
                'Do not drag vowels, do not pause after every word, and do not use a slow audiobook or announcer cadence.',
                'Do not sound like AI narration, a robot, a formal announcer, a newsreader, a language learner, or someone reading letter by letter.',
                'For marketing copy, speak warmly and directly to one person, like a helpful creator explaining something in real life.',
                'If the text contains Khmer, pronounce the Khmer text as Khmer, not as English transliteration.',
                'If the text mixes Khmer and English, preserve each language pronunciation exactly as written.',
                'Do not read these instructions aloud. Return clear, clean audio only.',
              ].join(' '),
            },
            {
              role: 'user',
              content: `Text to read aloud:\n${speechInput}`,
            },
          ],
        }),
      });

      const responseText = await response.text();
      if (!response.ok) {
        const data = jsonFromMaybeText(responseText);
        throw new Error(redactSecrets(data?.error?.message || data?.message || 'OpenRouter speech request failed.'));
      }

      const audio = /(^|\n)data: /.test(responseText)
        ? audioFromStreamingText(responseText)
        : audioFromChatCompletion(jsonFromMaybeText(responseText));
      if (audio?.error) throw new Error(redactSecrets(audio.error));
      if (!audio?.audioUrl) throw new Error('OpenRouter did not return audio.');

      return { ...audio, model: speechModel };
    } catch (error) {
      lastError = error;
      // Always try the next candidate rather than only on specific known-retryable
      // messages -- a plain transient network failure (fetch throwing "fetch
      // failed"/ECONNRESET/a timeout) matches neither isMissingModelError nor
      // isRetryableSpeechError, so the old narrow allowlist gave up after just one
      // attempt on exactly the class of error this per-model fallback exists to
      // survive. Only 2-3 candidates ever exist (speechModelCandidates), so trying
      // them all even on a fatal error (e.g. a bad API key) costs little.
    }
  }

  throw lastError || new Error('OpenRouter speech request failed.');
}

export async function startOpenRouterVideo({ prompt, images, referenceUrls, audioReferenceUrls, model, duration, aspectRatio = '9:16', voiceId, motionPrompt, expressiveness, khmerSpeech = false, generateAudio, timeoutMs }) {
  const imageList = Array.isArray(images)
    ? images.filter((image) => image?.base64 && image?.mimeType)
    : [];
  // Veo accepts a starting frame; Seedance accepts multiple image references.
  const configuredModel = model || (imageList.length > 1 ? KHMER_VIDEO_MODEL : process.env.OPEN_ROUTER_VIDEO_MODEL || STANDARD_VIDEO_MODEL);
  // Never allow an old/expensive environment override to bypass the per-video
  // budget. Unknown models fall back to the approved low-cost default before
  // the paid request is submitted.
  const selectedModel = isBudgetVideoModel(configuredModel) ? configuredModel : STANDARD_VIDEO_MODEL;
  const clipDuration = Number.isFinite(duration) && duration > 0 ? duration : 8;
  const estimatedCost = assertVideoGenerationWithinBudget({ duration: clipDuration, khmerSpeech, model: selectedModel });
  const seedanceRatios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  const commonRatios = ['16:9', '9:16', '1:1'];
  const supportedRatios = selectedModel.startsWith('bytedance/seedance-2.0') ? seedanceRatios : commonRatios;
  const resolvedAspectRatio = supportedRatios.includes(String(aspectRatio)) ? String(aspectRatio) : '16:9';
  const body = {
    model: selectedModel,
    prompt,
    aspect_ratio: resolvedAspectRatio,
    resolution: VIDEO_RESOLUTION,
    duration: clipDuration,
    // The app either requests silence or adds its own narration/reference
    // audio, so paying the video provider for another generated track is waste.
    generate_audio: false,
  };

  if (selectedModel === 'heygen/avatar-iv') {
    // Avatar IV derives output duration from the spoken script. Its model
    // metadata does not advertise fixed duration or frame-image support.
    delete body.duration;
    const urls = Array.isArray(referenceUrls) ? referenceUrls.filter(url => /^https:\/\//.test(url)) : [];
    if (!urls.length) throw new Error('HeyGen Avatar IV requires one uploaded presenter image.');
    body.input_references = [{ type: 'image_url', image_url: { url: urls[0] } }];
    if (voiceId) body.voice_id = String(voiceId);
    if (motionPrompt) body.motion_prompt = String(motionPrompt).slice(0, 1000);
    if (Number.isFinite(expressiveness)) body.expressiveness = expressiveness;
  }

  if (selectedModel.startsWith('bytedance/seedance-2.0')) {
    const refs = [];
    const imageUrls = [
      ...(Array.isArray(referenceUrls) ? referenceUrls : []).filter(url => /^https:\/\//.test(url)),
      ...imageList.map((image) => fileToDataUrl(image.base64, image.mimeType)),
    ];
    const audioUrls = (Array.isArray(audioReferenceUrls) ? audioReferenceUrls : []).filter(url => /^https:\/\//.test(url));
    if (audioUrls.length && !imageUrls.length) {
      throw new Error('Seedance requires a presenter image together with narration audio.');
    }
    if (imageUrls.length > 1 || (imageUrls.length && audioUrls.length)) {
      // OpenRouter treats frame_images and input_references as different modes;
      // frame_images wins when both are present. A talking-avatar request must
      // therefore keep the portrait and narration together in input_references,
      // otherwise Seedance can ignore the audio that is meant to drive the lips.
      for (const url of imageUrls) refs.push({ type: 'image_url', image_url: { url } });
    } else if (imageUrls.length) {
      // Lock the full-quality presenter portrait as the actual first frame.
      // This is appropriate only when no audio reference needs multimodal
      // reference-to-video mode.
      body.frame_images = [{
        type: 'image_url',
        image_url: { url: imageUrls[0] },
        frame_type: 'first_frame',
      }];
      for (const url of imageUrls.slice(1)) refs.push({ type: 'image_url', image_url: { url } });
    }
    for (const url of audioUrls) refs.push({ type: 'audio_url', audio_url: { url } });
    if (refs.length) body.input_references = refs;
    // Audio references steer lip motion, while generate_audio controls whether
    // Seedance also renders an output track. Interactive generation explicitly
    // disables that second render and muxes the exact uploaded narration in the
    // browser. This avoids Seedance's output-audio copyright filter rejecting an
    // otherwise valid talking video. Scheduled delivery can retain the default
    // audible output because it has no browser-side muxing step.
    body.generate_audio = typeof generateAudio === 'boolean'
      ? generateAudio
      : refs.some((reference) => reference.type === 'audio_url');
  }

  if (imageList.length && selectedModel !== 'heygen/avatar-iv' && !selectedModel.startsWith('bytedance/seedance-2.0')) {
    // The first uploaded image is the actual opening frame, not merely a loose
    // style reference. OpenRouter gives frame_images precedence and routes the
    // request through image-to-video; using input_references alone lets the
    // provider reinterpret the composition and often produces near-static,
    // hesitant motion. This also makes chained clips start from the previous
    // clip's extracted last frame, yielding materially smoother continuity.
    const [firstFrame, ...referenceImages] = imageList;
    body.frame_images = [{
      type: 'image_url',
      image_url: { url: fileToDataUrl(firstFrame.base64, firstFrame.mimeType) },
      frame_type: 'first_frame',
    }];
    if (referenceImages.length) {
      body.input_references = referenceImages.map((image) => ({
        type: 'image_url',
        image_url: { url: fileToDataUrl(image.base64, image.mimeType) },
      }));
    }
  }

  const job = await openRouterJson('/videos', body, timeoutMs);
  const jobId = job?.id;
  if (!jobId) throw new Error('OpenRouter did not return a video job id.');

  return { jobId, status: job.status, pollingUrl: job.polling_url, estimatedCost };
}

export async function pollOpenRouterVideo({ jobId, preferRemoteUrl = false }) {
  const statusResponse = await fetch(`${OPENROUTER_BASE_URL}/videos/${encodeURIComponent(jobId)}`, {
    headers: headers(null),
    signal: AbortSignal.timeout(TEXT_REQUEST_TIMEOUT_MS),
  });
  const status = await statusResponse.json().catch(() => ({}));
  if (!statusResponse.ok) {
    const error = new Error(redactSecrets(status?.error?.message || status?.message || 'OpenRouter video polling failed.'));
    error.statusCode = statusResponse.status;
    throw error;
  }
  if (status.status === 'failed' || status.status === 'cancelled' || status.status === 'expired') {
    const providerError = typeof status.error === 'string'
      ? status.error
      : status.error?.message || status.error?.code || '';
    const error = new Error(redactSecrets(providerError) || `OpenRouter video generation ${status.status}.`);
    error.videoTerminal = true;
    error.providerCode = String(status.error?.code || '');
    throw error;
  }
  if (status.status !== 'completed') {
    return { jobId, status: status.status, usage: status.usage };
  }

  // The polling response includes an unsigned, public download URL. Let the
  // media store fetch it directly for interactive jobs so this function does
  // not download and base64-encode the entire clip inside a serverless request.
  const remoteUrl = status.unsigned_urls?.find((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  });
  if (preferRemoteUrl && remoteUrl) {
    return { contentUrl: remoteUrl, jobId, status: status.status, usage: status.usage };
  }

  const contentResponse = await fetch(`${OPENROUTER_BASE_URL}/videos/${encodeURIComponent(jobId)}/content?index=0`, {
    headers: headers(null),
    signal: AbortSignal.timeout(MEDIA_REQUEST_TIMEOUT_MS),
  });
  if (!contentResponse.ok) {
    const data = await contentResponse.json().catch(() => ({}));
    const error = new Error(redactSecrets(data?.error?.message || data?.message || 'OpenRouter video download failed.'));
    error.statusCode = contentResponse.status;
    throw error;
  }
  const video = Buffer.from(await contentResponse.arrayBuffer()).toString('base64');
  return {
    videoUrl: fileToDataUrl(video, contentResponse.headers.get('content-type') || 'video/mp4'),
    jobId,
    status: status.status,
    usage: status.usage,
  };
}
