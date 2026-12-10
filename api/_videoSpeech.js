import { createKhmerNarration, isUnreliableKhmerTranscript } from './_khmerNarration.js';
import { normalizeForKhmerSpeech, transcribeAudioWithOpenRouter } from './_openrouter.js';
import { compareKhmerTranscript, extractVideoDialogue, isKhmerOnlyNarration, nativeSpeechPrompt, visualOnlyVideoPrompt, wantsSilentVideo } from '../shared/videoSpeech.js';
import { applyImageKitAudioExtractionTransform, isImageKitMediaUrl } from './_imagekitUpload.js';
import { isCloudinaryMediaUrl } from './_cloudinaryStorage.js';
import { isR2MediaUrl } from './_r2Storage.js';
import { extractR2Audio } from './_r2Audio.js';

const wait = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds));

// CAST LOCK and REAL-TIME SPEAKING SHOT below are deliberately fixed boilerplate
// -- they exist to keep lip-sync and hand/face visibility reliable, and must
// not vary. But that same fixed wording is also why back-to-back videos for
// similar products end up looking like the same shoot: nothing about the
// lighting or mood changes from one generation to the next. This rotates only
// that cosmetic layer; it never touches framing, gesture or lip-sync wording.
const PRESENTER_LIGHT_MOODS = [
  'Use warm natural morning light with soft shadows.',
  'Use bright, clean daylight with crisp natural color.',
  'Use soft overcast diffused light with gentle even tones.',
  'Use warm cozy indoor lighting with a touch of ambient color.',
  'Use golden late-afternoon light with a warm glow.',
  'Use crisp cool daylight with clean, airy color.',
];
const randomPresenterLightMood = () => PRESENTER_LIGHT_MOODS[Math.floor(Math.random() * PRESENTER_LIGHT_MOODS.length)];

const verificationUnavailableError = ({ expected, cause, method, response }) => {
  const providerError = String(response?.headers?.get?.('ik-error') || '').slice(0, 500);
  const error = new Error('Automatic Khmer speech verification is temporarily unavailable. Video retained for manual review; not sent to Telegram.');
  error.verificationUnavailable = true;
  error.cause = cause;
  error.speechVerification = {
    passed: false,
    unavailable: true,
    expected,
    method,
    naturalnessReviewed: false,
    ...(Number(response?.status) > 0 ? { httpStatus: Number(response.status) } : {}),
    ...(providerError ? { providerError } : {}),
  };
  return error;
};

export async function preparePlanVideoSpeech(item) {
  const prompt = String(item.prompt || '');
  const duration = [4, 6, 8].includes(Number(item.duration)) ? Number(item.duration) : 8;
  if (item.voiceOverWanted === false || (item.voiceOverWanted !== true && wantsSilentVideo(prompt))) {
    return { prompt: nativeSpeechPrompt(prompt, ''), script: '', mode: 'silent' };
  }
  // Calendar imports may embed exact dialogue in older English visual prompts.
  const embedded = extractVideoDialogue(prompt).script;
  const suppliedScript = String(item.voiceOverText || embedded || '').trim();
  let script = normalizeForKhmerSpeech(suppliedScript || await createKhmerNarration(prompt, duration, item.businessName));
  if (!isKhmerOnlyNarration(script) && suppliedScript
    && (item.allowScriptShortening === true || (item.allowScriptShortening === undefined && item.scriptEditedByUser !== true))) {
    // Scanner and calendar scripts are AI-authored. Repair an unknown Latin or
    // foreign word before submitting a paid video; preserve a user's edited line.
    script = normalizeForKhmerSpeech(await createKhmerNarration(
      `Video scene: ${prompt}. Intended spoken meaning: ${suppliedScript}`, duration, item.businessName,
    ));
  }
  // A user may deliberately mix Khmer with brand names, Latin words or digits.
  // Gemini can read that script directly; keep the user's wording for the
  // audio-driven video instead of rejecting it before narration is prepared.
  if (!script || !/[\u1780-\u17ff]/u.test(script)) throw new Error('Khmer narration text is required.');
  // Do not reject a single short clip from Khmer code-point counts. Khmer
  // vowels and combining signs make visually short text look artificially long
  // to String.length. The measured audio duration is the authoritative fit
  // check before a paid video is submitted.
  const performanceStyle = String(item.performanceStyle || 'Warm and trustworthy. Speak in a natural Cambodian conversational voice at an everyday social-video pace. Fully pronounce every Khmer consonant, vowel, syllable and word ending; keep neighboring words distinct. Use at most one brief clause-boundary pause, vary pitch naturally, and finish cleanly without an announcer tone or theatrical exaggeration.');
  const visual = visualOnlyVideoPrompt(prompt);
  const illustrated = /3D cartoon|flat vector illustration|illustrated look|បែបតុក្កតា 3D|បែបគំនូរវិចិត្រ/iu.test(visual);
  const male = item.voiceGender === 'Male';
  const presenter = male ? 'young adult Cambodian man, age 18 to 25' : 'young adult Cambodian woman, age 18 to 25';
  const selectedVoice = male ? 'male' : 'female';
  return {
    script,
    mode: 'edge-seedance',
    performanceStyle,
    prompt: `CAST LOCK: The only speaking presenter is a ${presenter}; the supplied narration is an unmistakably ${selectedVoice} adult voice. Face, body and voice all match this selection. ${visual}\nREAL-TIME SPEAKING SHOT. Keep the presenter's face and hands visible in an eye-level medium close-up, with the relevant product or task in frame. Only this presenter articulates speech. Match lip and jaw motion to the supplied audio; use crisp natural movement and no slow motion.`,
    avatarPrompt: `CAST LOCK: Create one clearly dominant ${illustrated ? 'illustrated' : 'photorealistic'} primary ${presenter}; never substitute a presenter of another gender. ${visual}\nCommercial starting frame: ${illustrated ? 'match the requested illustration or 3D cartoon style with stable character design, coherent colors and expressive features' : 'authentic location, flattering natural light, accurate skin and material textures'}, strong composition with the face and relevant product or task both easy to see. Dress the presenter neatly for the actual setting, such as a cafe, shop or workplace, instead of default office clothes. Frame from mid-torso upward at eye level; keep the face, mouth and both hands sharp and unobstructed. The presenter looks engaged and approachable, with a relaxed upright posture and mouth closed before speech. Hands rest naturally near the product or task, ready for the first action. Include supporting people only if the requested scene needs them; they remain secondary and silent. No generated text, captions or exaggerated pose.${illustrated ? '' : ` ${randomPresenterLightMood()}`}`,
    motionPrompt: `TOP PRIORITY: PRECISE AUDIO-DRIVEN HUMAN SPEECH. The selected ${selectedVoice} presenter makes full natural mouth shapes for each audible syllable; lips, jaw and cheeks stay synchronized frame by frame at ordinary real-world speed. MEANINGFUL ACTION: Start the first useful action immediately, then show two or three distinct gestures or task steps tied to the spoken clauses. Handle or demonstrate the real subject instead of waving, random pointing or constant hand motion. Let hands settle naturally between actions without a frozen pose. Keep subtle breathing, blinking, shifting gaze and facial reactions appropriate to the words. End on a clear product or result view. No slow motion, theatrical acting or robotic stop-start rhythm.`,
  };
}

export async function verifyUploadedVideoSpeech(videoUrl, expected, { waitForRetry = wait } = {}) {
  if (!expected) throw new Error('Missing reference dialogue. Review this video before sending.');
  if (!isImageKitMediaUrl(videoUrl)) throw new Error('Invalid uploaded video URL.');
  if (isR2MediaUrl(videoUrl) || isCloudinaryMediaUrl(videoUrl)) {
    let bytes;
    try { bytes = await extractR2Audio(videoUrl); }
    catch (cause) { throw verificationUnavailableError({ expected, cause, method: 'r2-audio-extraction-unavailable' }); }
    return verifyExtractedSpeech(bytes, expected);
  }
  const audioUrl = applyImageKitAudioExtractionTransform(videoUrl);
  let audio;
  let fetchCause;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      // ImageKit can return a redirect while a first-time video transform is
      // still processing. Inspect that response instead of following it to the
      // original MP4 and accidentally treating the full video as extracted audio.
      audio = await fetch(audioUrl, { redirect: 'manual', signal: AbortSignal.timeout(30000) });
      if (audio.ok) break;
    } catch (cause) {
      fetchCause = cause;
    }
    if (attempt < 4) await waitForRetry(1000 * (2 ** attempt));
  }
  if (!audio?.ok) {
    throw verificationUnavailableError({
      expected,
      cause: fetchCause || new Error(`ImageKit audio extraction returned HTTP ${audio?.status || 'unknown'}.`),
      method: 'audio-extraction-unavailable',
      response: audio,
    });
  }
  let bytes;
  try {
    bytes = Buffer.from(await audio.arrayBuffer());
  } catch (cause) {
    throw verificationUnavailableError({ expected, cause, method: 'audio-download-unavailable', response: audio });
  }
  if (!bytes.length || bytes.length > 6000000) {
    throw verificationUnavailableError({
      expected,
      cause: new Error('Invalid verification audio size.'),
      method: 'audio-extraction-invalid',
      response: audio,
    });
  }
  return verifyExtractedSpeech(bytes, expected);
}

async function verifyExtractedSpeech(bytes, expected) {
  if (!bytes.length || bytes.length > 6000000) throw verificationUnavailableError({ expected, method: 'audio-extraction-invalid' });
  // The narration audio itself is already the trusted Khmer TTS track (edge-seedance
  // videos mux the exact reference audio back in before this check ever runs); a
  // failed comparison here usually means the Chirp 3 STT model hallucinated the
  // transcript in the wrong script for this one attempt, not that the video is
  // actually wrong. Re-transcribing the same untouched audio bytes a couple more
  // times catches that transient failure instead of discarding a good video.
  const MAX_TRANSCRIPTION_ATTEMPTS = 3;
  let verification;
  let reliableMismatchCount = 0;
  for (let attempt = 1; attempt <= MAX_TRANSCRIPTION_ATTEMPTS; attempt += 1) {
    let transcript;
    try {
      transcript = await transcribeAudioWithOpenRouter({ audioBase64: bytes.toString('base64'), format: 'mp4', languageHint: 'Khmer', timeoutMs: 18_000 });
    } catch (cause) {
      if (attempt === MAX_TRANSCRIPTION_ATTEMPTS) {
        // The generated video is still a valid, paid-for artifact when the separate
        // STT provider is unavailable. Distinguish that infrastructure failure from
        // an actual transcript mismatch so the delivery worker can retain the video
        // for human review instead of presenting generation itself as FAILED (and
        // encouraging a second paid generation attempt).
        throw verificationUnavailableError({ expected, cause, method: 'transcription-unavailable' });
      }
      continue;
    }
    if (isUnreliableKhmerTranscript(transcript) || !/[\u1780-\u17ff]/u.test(transcript)) continue;
    const check = compareKhmerTranscript(expected, transcript);
    verification = { ...check, transcript, expected, method: 'transcript-comparison', naturalnessReviewed: false };
    if (check.passed) return verification;
    reliableMismatchCount += 1;
  }
  if (reliableMismatchCount < 2) {
    throw verificationUnavailableError({ expected, method: 'transcription-inconclusive' });
  }
  const error = new Error('Khmer speech could not be verified against the script. Video retained for review; not sent to Telegram.');
  error.speechVerification = verification;
  throw error;
}
