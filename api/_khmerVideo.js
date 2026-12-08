import { generateOpenRouterImage, startOpenRouterVideo } from './_openrouter.js';
import { expandGeneratedKhmerNarration, generateKhmerSpeech, shortenGeneratedKhmerNarration } from './_khmerNarration.js';
import { narrationEmotionDirection } from '../shared/voiceDelivery.js';
import { trimVideoNarrationSilence } from './_videoNarrationTiming.js';
import {
  assertVideoGenerationWithinBudget,
  BUDGET_AVATAR_IMAGE_MODEL,
  KHMER_VIDEO_MODEL,
  STANDARD_VIDEO_MODEL,
} from '../shared/videoCost.js';
import { getOriginalImageKitUrl } from '../shared/imageKitUrl.js';
import { assertVideoCreditAvailable } from './_videoCredit.js';
import { ensureVideoImageDataUrl, prepareVideoProductImageUrl } from './_videoReferenceImage.js';
import { isVideoImagePrivacyRejection } from './_videoImageRejection.js';
import { foodPreparationGuidance } from '../shared/foodCreativeGuidance.js';

const MIN_KHMER_CLIP_DURATION = 4;
const MAX_KHMER_CLIP_DURATION = 8;
const minimumSpokenDuration = (clipDuration) => clipDuration - 1;
const VIDEO_START_DEADLINE_MS = 275_000;
const VIDEO_SUBMISSION_RESERVE_MS = 90_000;
const VIDEO_PREPARATION_MAX_MS = 180_000;

const preparationTimeoutError = () => Object.assign(
  new Error('Preparing the Khmer voice and presenter took too long. No video job was started; please try again.'),
  { videoStartNotSubmitted: true, statusCode: 503 },
);

const finishPreparationBefore = async (preparation, timeoutMs) => {
  if (timeoutMs < 1_000) throw preparationTimeoutError();
  let timer;
  try {
    return await Promise.race([
      preparation,
      new Promise((_, reject) => { timer = setTimeout(() => reject(preparationTimeoutError()), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
// Generated lettering is not a reliable way to render Khmer. This path is
// shared by scheduled and interactive clips and bypasses ai.js's visual prompt.
const visualPrompt = (prompt = '') => {
  const illustrated = /3D cartoon|flat vector illustration|illustrated look|បែបតុក្កតា 3D|បែបគំនូរវិចិត្រ/iu.test(prompt);
  const rendering = illustrated
    ? 'SELECTED ILLUSTRATED STYLE: Keep the exact requested illustration or 3D cartoon look throughout the presenter image and moving video. Use coherent characters, expressive faces, crisp detail, stable colors and believable motion within that style. Never switch to a photoreal person.'
    : 'PHOTOREALISM: Film this like a real camera shot on location -- never an illustration, cartoon, 3D render, or plastic/synthetic-looking AI image. Use natural realistic lighting, true-to-life shadows and authentic material texture.';
  return `${prompt}${foodPreparationGuidance(prompt, 'video')}\nVISUAL TEXT RULE: Do not generate readable text, invented letters, subtitles or captions anywhere. Show computer and phone screens as clean icon-based interfaces, charts and colored blocks without text; show documents, labels and signs as blank surfaces. Never paint the spoken transcript into the scene. Preserve an existing supplied logo without inventing or changing its lettering. Exact text must be added separately with a real font renderer.\n${rendering} Keep the entire frame in crisp, high-detail sharp focus -- no blur, haze, softness, or low-resolution artifacts anywhere. Render every subject, object and action named above exactly as described; the background and any visible props must genuinely belong to that scene and relate naturally to it -- never a generic, empty, or mismatched backdrop. ${/(?:wearing|with|add|include)\s+(?:a\s+)?(?:hat|headwear)|ពាក់មួក/iu.test(prompt) ? '' : 'Every visible person has natural, uncovered hair appropriate to the scene. Do not add costume accessories to signal Cambodian identity.'}`;
};

const textOnlyPresenterRequest = ({ speech, duration, aspectRatio }) => ({
  model: KHMER_VIDEO_MODEL,
  khmerSpeech: true,
  prompt: `${visualPrompt(speech.prompt).replace(/from the reference image/gi, 'described in the scene')}\n${speech.motionPrompt || ''}\nNo reference image or audio is supplied. This is a Khmer voiceover scene, not an on-camera speaking shot. Show the product, hands, work, or an over-the-shoulder view with the speaker's mouth out of frame. Do not show visible lips, a talking face, or mouth movement anywhere in the clip. The final Khmer narration will be added after rendering; do not invent audible speech or captions.`,
  duration,
  aspectRatio,
  referenceUrls: [],
  audioReferenceUrls: [],
  generateAudio: false,
});

export const fitKhmerClipDurationToNarration = (narrationDuration, requestedDuration) => {
  const requested = [4, 6, 8].includes(Number(requestedDuration)) ? Number(requestedDuration) : 8;
  // Keep the requested shot length. A short narration must not turn an
  // eight-second video into a four-second (or shorter) delivered clip.
  // Still allow a legacy shorter request to expand when its speech needs it.
  const measured = Number(narrationDuration);
  if (!Number.isFinite(measured) || measured <= 0) return requested;
  const fitted = Math.max(MIN_KHMER_CLIP_DURATION, Math.ceil(measured + 0.05));
  return Math.min(MAX_KHMER_CLIP_DURATION, Math.max(requested, fitted));
};

export const startKhmerVideoJob = async (item, speech, uploadMediaDataUrl, {
  duration = 8,
  images = [],
  aspectRatio = item.aspectRatio || '9:16',
  generateAudio,
  allowScriptShortening = false,
  allowImageFallback = false,
  matchStandaloneVoice = false,
  // An ImageKit URL of a real product photo (from the business's saved
  // profile gallery) the presenter should hold/showcase alongside their own
  // identity -- see the PRODUCT REFERENCE block built below.
  productImageUrl = '',
  deadlineAt = Date.now() + VIDEO_START_DEADLINE_MS,
  onVideoSubmissionStart,
  creditChecked = false,
} = {}) => {
  const preparationStartedAt = Date.now();
  const selectedGender = item.voiceGender === 'Male' ? 'Male' : 'Female';
  const selectedPresenter = selectedGender === 'Male' ? 'adult Cambodian man' : 'adult Cambodian woman';
  speech = {
    ...speech,
    motionPrompt: `CAST AND VOICE LOCK: The only visible speaker is an ${selectedPresenter}. The supplied narration has a matching ${selectedGender.toLowerCase()} voice; face, body, lips and voice must agree. If a user reference photo depicts a person of another gender, use it for the product or setting only, never as the speaking face. ${speech.motionPrompt || ''}`,
  };
  const hasKhmerSpeech = speech.mode !== 'silent';
  assertVideoGenerationWithinBudget({
    duration,
    khmerSpeech: hasKhmerSpeech,
    model: hasKhmerSpeech ? KHMER_VIDEO_MODEL : STANDARD_VIDEO_MODEL,
  });
  if (!creditChecked) await assertVideoCreditAvailable();
  if (speech.mode === 'silent') {
    const timeoutMs = deadlineAt - Date.now() - 5_000;
    if (timeoutMs < 15_000) throw preparationTimeoutError();
    onVideoSubmissionStart?.();
    return { job: await startOpenRouterVideo({ prompt: visualPrompt(speech.prompt), duration, aspectRatio, timeoutMs }), avatarImage: null };
  }
  // Only this preparation promise may outlive its deadline. The paid video
  // submission sits after the race, so a late TTS or image response cannot
  // create a job after the server has reported a safe pre-submission failure.
  const prepare = async () => {
  // Start the avatar image now, in parallel with the narration pipeline below
  // -- it only depends on speech.avatarPrompt/aspectRatio/images, none of
  // which involve narration audio at all, so there's no reason the (often
  // slow, sometimes multi-step: TTS, duration-fit retries, expand/shorten
  // rewrites) narration work below should block it from starting. Awaited
  // just before it's actually needed, right after the narration pipeline
  // finishes and fittedDuration is known.
  // Validate and enlarge a saved product reference before any paid video
  // request. Stored thumbnails can be smaller than the provider's 300px floor.
  const normalizedProductImageUrl = productImageUrl
    ? await prepareVideoProductImageUrl(productImageUrl, uploadMediaDataUrl)
    : '';
  const imagePromise = (images.length
    ? Promise.resolve({ imageUrl: `data:${images[0].mimeType};base64,${images[0].base64}` })
    : generateOpenRouterImage({ prompt: visualPrompt(speech.avatarPrompt), aspectRatio, model: BUDGET_AVATAR_IMAGE_MODEL, timeoutMs: 55_000 }))
    // Attach the rejection handler immediately. Narration may take minutes,
    // and an image request that fails before the later await would otherwise
    // become an unhandled rejection and could terminate the function.
    .then((image) => ({ image }), (error) => ({ error }));

  let spokenScript = speech.script;
  let scriptShortened = false;
  if (allowScriptShortening && /[A-Za-z]{2,}/.test(spokenScript)) {
    spokenScript = await shortenGeneratedKhmerNarration(spokenScript, item.businessName, duration === 8 ? 85 : 55);
    // The 8-second rewrite transliterates the brand without forcing a short
    // line; leave the overlong-audio retry available after measuring it.
    scriptShortened = duration !== 8;
  }
  const speechOptions = {
    input: spokenScript,
    voice: selectedGender,
    performanceStyle: speech.performanceStyle || item.performanceStyle || narrationEmotionDirection(spokenScript),
    ...(item.deliveryStyle === 'news' ? { deliveryStyle: 'news' } : {}),
    context: item.prompt || speech.prompt || '',
    targetDuration: duration,
    ...(matchStandaloneVoice ? {
      requireVerifiedLanguage: true,
      voiceNameOverride: selectedGender === 'Male' ? 'Charon' : 'Aoede',
    } : {}),
  };

  let audio = await trimVideoNarrationSilence(await generateKhmerSpeech(speechOptions));
  let uploadedNarration;
  let measuredDuration = Number(audio.duration);
  if (!(measuredDuration > 0) || measuredDuration <= MAX_KHMER_CLIP_DURATION) {
    uploadedNarration = await uploadMediaDataUrl({ mediaDataUrl: audio.audioUrl, mediaType: 'audio' });
    measuredDuration = Number(audio.duration || uploadedNarration.duration);
  }

  if (measuredDuration > duration && allowScriptShortening && !scriptShortened) {
    spokenScript = duration === 8
      ? await shortenGeneratedKhmerNarration(spokenScript, item.businessName, 80)
      : await shortenGeneratedKhmerNarration(spokenScript, item.businessName, Math.floor(duration * 9), duration);
    speechOptions.input = spokenScript;
    audio = await trimVideoNarrationSilence(await generateKhmerSpeech(speechOptions));
    measuredDuration = Number(audio.duration);
    uploadedNarration = undefined;
    scriptShortened = true;
    if (!(measuredDuration > 0) || measuredDuration <= MAX_KHMER_CLIP_DURATION) {
      uploadedNarration = await uploadMediaDataUrl({ mediaDataUrl: audio.audioUrl, mediaType: 'audio' });
      measuredDuration = Number(audio.duration || uploadedNarration.duration);
    }
  }

  // Keep every word. If the expressive voice (or the normal Edge fallback)
  // exceeds the hard budget, retry the same script once with a measured,
  // pitch-preserving neural speech-rate increase before any paid image/video
  // preparation starts.
  if (measuredDuration > duration && duration < MAX_KHMER_CLIP_DURATION) {
    throw new Error(`The narration is ${measuredDuration.toFixed(1)} seconds, longer than the selected ${duration}-second video. Shorten the spoken script and try again; no paid video job was started.`);
  }
  if (measuredDuration > MAX_KHMER_CLIP_DURATION) {
    if (matchStandaloneVoice) {
      throw new Error('The clear narration is longer than the 8-second video. Shorten the spoken script and try again; no paid video job was started.');
    }
    if ([...spokenScript].some((character) =>
      (/\p{L}/u.test(character) && !/\p{Script=Khmer}/u.test(character)) || /\p{N}/u.test(character))) {
      throw new Error('The mixed-script narration is longer than the 8-second video. Shorten the text and try again.');
    }
    const currentRateFactor = /edge-/i.test(String(audio.provider || audio.model || '')) ? 1.12 : 1;
    const requiredRatePercent = Math.min(35, Math.max(14,
      Math.ceil(((currentRateFactor * measuredDuration) / (MAX_KHMER_CLIP_DURATION - 0.15) - 1) * 100) + 2));
    audio = await trimVideoNarrationSilence(await generateKhmerSpeech({
      ...speechOptions,
      forceEdge: true,
      edgeRate: `+${requiredRatePercent}%`,
    }));
    uploadedNarration = await uploadMediaDataUrl({ mediaDataUrl: audio.audioUrl, mediaType: 'audio' });
    measuredDuration = Number(audio.duration || uploadedNarration.duration);
  }

  // Measure the real, silence-trimmed waveform. Character counts alone let
  // the example Telegram video speak for only about five of its eight seconds.
  // AI-written scripts may be revised twice before any paid video submission;
  // manually entered words are left exactly as supplied.
  if (allowScriptShortening) {
    for (let attempt = 0; attempt < 2 && measuredDuration > 0
      && measuredDuration < minimumSpokenDuration(duration)
      && Date.now() - preparationStartedAt < 145_000; attempt += 1) {
      try {
        const expandedScript = await expandGeneratedKhmerNarration(
          spokenScript, item.businessName, measuredDuration, duration,
        );
        if (!expandedScript || expandedScript === spokenScript) break;
        let expandedAudio = await trimVideoNarrationSilence(await generateKhmerSpeech({ ...speechOptions, input: expandedScript }));
        let expandedDuration = Number(expandedAudio.duration);
        let expandedUpload;
        if (!(expandedDuration > 0) || expandedDuration <= MAX_KHMER_CLIP_DURATION) {
          expandedUpload = await uploadMediaDataUrl({ mediaDataUrl: expandedAudio.audioUrl, mediaType: 'audio' });
          expandedDuration = Number(expandedAudio.duration || expandedUpload.duration);
        }
        // A slightly long read can keep all its words with a measured faster
        // Edge take. The final acceptance still requires a natural seven-second
        // read, so an excessively sped-up take is never forced into the result.
        if (!matchStandaloneVoice && expandedDuration > MAX_KHMER_CLIP_DURATION && expandedDuration <= 10.5
          && Date.now() - preparationStartedAt < 150_000) {
          const rate = Math.min(35, Math.max(14,
            Math.ceil((expandedDuration / (MAX_KHMER_CLIP_DURATION - 0.15) - 1) * 100) + 3));
          expandedAudio = await trimVideoNarrationSilence(await generateKhmerSpeech({
            ...speechOptions, input: expandedScript, forceEdge: true, edgeRate: `+${rate}%`,
          }));
          expandedUpload = await uploadMediaDataUrl({ mediaDataUrl: expandedAudio.audioUrl, mediaType: 'audio' });
          expandedDuration = Number(expandedAudio.duration || expandedUpload.duration);
        }
        if (expandedDuration > measuredDuration + 0.2 && expandedDuration <= duration) {
          spokenScript = expandedScript;
          speechOptions.input = expandedScript;
          audio = expandedAudio;
          uploadedNarration = expandedUpload;
          measuredDuration = expandedDuration;
        } else {
          break;
        }
      } catch (error) {
        console.warn('Could not expand short generated narration:', error?.message || error);
        break;
      }
    }
    if (measuredDuration > 0 && measuredDuration < minimumSpokenDuration(duration)) {
      throw new Error(`The generated narration does not fill this ${duration}-second video. Add a fuller spoken script and try again; no paid video job was started.`);
    }
  }
  if (!allowScriptShortening && measuredDuration > 0 && measuredDuration < minimumSpokenDuration(duration)) {
    throw new Error(`The narration only lasts ${measuredDuration.toFixed(1)} seconds in a ${duration}-second video. Add more spoken words or select a shorter video; no paid video job was started.`);
  }

  const narrationAudio = { ...uploadedNarration, duration: measuredDuration };
  if (!(narrationAudio.duration > 0 && narrationAudio.duration <= MAX_KHMER_CLIP_DURATION)) throw new Error('Khmer narration exceeds the maximum 8-second clip. Use a longer video workflow or adjust the delivery pace.');
  const fittedDuration = fitKhmerClipDurationToNarration(narrationAudio.duration, duration);
  assertVideoGenerationWithinBudget({ duration: fittedDuration, khmerSpeech: true, model: KHMER_VIDEO_MODEL });
  const imageResult = await imagePromise;
  if ('error' in imageResult) {
    if (!allowImageFallback || images.length) throw imageResult.error;
    return {
      videoRequest: textOnlyPresenterRequest({ speech, duration: fittedDuration, aspectRatio }),
      avatarImage: null, narrationAudio, audio, fittedDuration,
      avatarReferenceUrl: '', normalizedProductImageUrl: '', productReferenceBlock: '', spokenScript,
      imageFallbackReason: 'The presenter image could not be generated. The video was created from the scene and the original Khmer narration was added afterward. Review the speaker and lip sync before publishing.',
    };
  }
  const image = imageResult.image;
  let avatarImage;
  try {
    const avatarDataUrl = await ensureVideoImageDataUrl(image.imageUrl);
    avatarImage = await uploadMediaDataUrl({ mediaDataUrl: avatarDataUrl, mediaType: 'photo' });
  } catch (error) {
    if (!allowImageFallback || images.length) throw error;
    return {
      videoRequest: textOnlyPresenterRequest({ speech, duration: fittedDuration, aspectRatio }),
      avatarImage: null, narrationAudio, audio, fittedDuration,
      avatarReferenceUrl: '', normalizedProductImageUrl: '', productReferenceBlock: '', spokenScript,
      imageFallbackReason: 'The presenter image could not be uploaded. The video was created from the scene and the original Khmer narration was added afterward. Review the speaker and lip sync before publishing.',
    };
  }
  const avatarReferenceUrl = getOriginalImageKitUrl(avatarImage.mediaUrl, process.env.IMAGEKIT_URL_ENDPOINT || '');
  // startOpenRouterVideo silently drops any referenceUrls entry that isn't an
  // https:// URL (api/_openrouter.js), and a Khmer presenter request always
  // carries audioReferenceUrls -- so an unusable avatar reference doesn't
  // surface as "avatar upload failed" but as the paid provider rejecting the
  // resulting audio-only request ("reference_audio cannot be the only
  // reference input"), after the narration cost (and sometimes a real video
  // submission attempt) has already been spent. Fail loudly here instead,
  // before any of that money is at risk.
  if (!/^https:\/\//.test(avatarReferenceUrl)) {
    if (allowImageFallback && !images.length) {
      return {
        videoRequest: textOnlyPresenterRequest({ speech, duration: fittedDuration, aspectRatio }),
        avatarImage: null, narrationAudio, audio, fittedDuration,
        avatarReferenceUrl: '', normalizedProductImageUrl: '', productReferenceBlock: '', spokenScript,
        imageFallbackReason: 'The presenter image upload returned no usable URL. The video was created from the scene and the original Khmer narration was added afterward. Review the speaker and lip sync before publishing.',
      };
    }
    throw new Error('Could not prepare the presenter image for this video (upload returned no usable URL). Please try generating again.');
  }
  // Image generation (generateOpenRouterImage above) is text-to-image only --
  // there is no way to pre-compose "presenter holding this exact product"
  // into one avatar image. Instead, send the product photo as a second
  // reference image straight to the video model and describe both in the
  // prompt; the video model already supports more than one input_references
  // entry (see startOpenRouterVideo's Seedance branch).
  const extraReferenceUrls = [];
  for (const image of images.slice(1)) {
    const dataUrl = await ensureVideoImageDataUrl(`data:${image.mimeType};base64,${image.base64}`);
    const uploaded = await uploadMediaDataUrl({ mediaDataUrl: dataUrl, mediaType: 'photo', folder: '/video-references' });
    const url = getOriginalImageKitUrl(uploaded?.mediaUrl, process.env.IMAGEKIT_URL_ENDPOINT || '');
    if (!/^https:\/\//.test(url)) throw new Error('Could not prepare an additional video image. Please try again.');
    extraReferenceUrls.push(url);
  }
  const userReferenceBlock = extraReferenceUrls.length
    ? ` USER IMAGE REFERENCES: Reference image 1 supplies the starting composition and, when its person matches the selected speaker gender, the presenter identity; otherwise use its product and setting only. Reference images 2 through ${extraReferenceUrls.length + 1} are additional user-selected photos. Include the distinct subjects from every selected photo naturally in this single continuous shot, preserving recognizable products, colors and setting details. Do not ignore any selected photo.`
    : '';
  const productReferenceBlock = normalizedProductImageUrl
    ? ` PRODUCT REFERENCE: Reference image 1 shows the presenter identity when its person matches the selected speaker gender; otherwise use it for product and setting only. Reference image ${extraReferenceUrls.length + 2} shows a real product photo: reproduce this exact product's packaging, label text, logo, color and shape unchanged and legible, held naturally in the presenter's hand or set on a nearby surface as part of a natural showcase gesture. Work it into the existing hand gestures -- lift it into view, turn it to show the label, or gesture toward it at least once during the narration. Never invent a different product or redesign its packaging. The background and setting must suit this specific product naturally (a fitting clean surface or environment for it, e.g. a vanity/counter for skincare or a cafe table for a drink) rather than a generic or unrelated backdrop.`
    : '';
  const exactKhmerTranscript = String(narrationAudio.spokenText || spokenScript || '').trim();
  const speechLanguageDirection = /[A-Za-z]/u.test(exactKhmerTranscript)
    ? 'The only speech and mouth movement follows the supplied bilingual Khmer and English audio waveform. Do not add, omit, translate, or paraphrase either language.'
    : 'Never infer, invent, speak, or visibly articulate any English word. The only speech and mouth movement is Cambodian Khmer from the supplied audio waveform.';
  const transcriptLabel = /[A-Za-z]/u.test(exactKhmerTranscript) ? 'BILINGUAL' : 'KHMER';
  const videoRequest = {
    // Mini retains image/audio reference support while keeping an 8-second
    // Khmer presenter video (including avatar + narration reserve) under $0.80.
    model: KHMER_VIDEO_MODEL,
    khmerSpeech: true,
    prompt: `${visualPrompt(speech.prompt)}\n${speech.motionPrompt}${userReferenceBlock}${productReferenceBlock}\nSHORT-FORM PACING: Begin speaking and acting within the first half-second. In the opening third, make one clear gesture or start the task; in the middle third, demonstrate one real step at normal human speed; in the final third, reveal the product or result while finishing the spoken line. Let each action complete before the next. Use quick, motivated camera reframing; no slow push-ins, looping gestures, lingering setup, static posing or empty ending time.\nLANGUAGE LOCK: The English wording in these production directions describes visuals only. ${speechLanguageDirection} ${transcriptLabel} PHONEME TRANSCRIPT (exact, never translate or paraphrase): ${JSON.stringify(exactKhmerTranscript)}. AUDIO MASTER CLOCK: ${narrationAudio.duration.toFixed(2)} seconds inside a ${fittedDuration}-second clip. The supplied waveform is authoritative: start the matching visible mouth shape on every phoneme and stop precisely on the last phoneme. ZERO-LATENCY LIP SYNC: each mouth shape must open or close on the exact same frame as its matching phoneme's sound, never one or more frames after it. A mouth that is still closed, still opening, or still mid-transition after its phoneme is already audible is a failure. Do not let the lips lag, trail, drift behind, catch up to, or echo the audio at any point in the clip -- re-anchor to the waveform every phoneme rather than letting a small delay accumulate over the clip. Speech, lips, jaw, tongue and cheeks remain synchronized frame by frame at natural 1x. Do not use generic talking-mouth animation. Keep the lips closed before the first phoneme. HARD MOUTH STOP: by ${narrationAudio.duration.toFixed(2)} seconds the speaker finishes the final phoneme, closes their mouth, and stays silent for the rest of the clip. Allow small natural head turns, gaze shifts and facial reactions while keeping the speaking mouth visible. Use crisp, natural body language with two or three gestures tied to the spoken meaning; let hands settle briefly between actions while the face stays engaged. After speech, finish the relevant task or reveal the product at a normal pace. Avoid filler gestures, frozen poses and slow motion.`,
    duration: fittedDuration,
    aspectRatio,
    referenceUrls: [avatarReferenceUrl, ...extraReferenceUrls, ...(normalizedProductImageUrl ? [normalizedProductImageUrl] : [])],
    audioReferenceUrls: [narrationAudio.mediaUrl],
    generateAudio,
  };
  return { videoRequest, avatarImage, narrationAudio, audio, fittedDuration, avatarReferenceUrl, normalizedProductImageUrl, productReferenceBlock, userReferenceBlock, extraReferenceUrls, spokenScript };
  };
  let prepared;
  try {
    const remainingMs = deadlineAt - Date.now() - VIDEO_SUBMISSION_RESERVE_MS;
    if (remainingMs < 1_000) throw preparationTimeoutError();
    prepared = await finishPreparationBefore(prepare(), Math.min(VIDEO_PREPARATION_MAX_MS, remainingMs));
  } catch (error) {
    if (error && typeof error === 'object') error.videoStartNotSubmitted = true;
    throw error;
  }
  const { videoRequest, avatarImage, narrationAudio, audio, fittedDuration, avatarReferenceUrl, normalizedProductImageUrl, productReferenceBlock, userReferenceBlock, extraReferenceUrls, spokenScript } = prepared;
  const submitVideo = (request) => {
    const timeoutMs = Math.min(VIDEO_SUBMISSION_RESERVE_MS, deadlineAt - Date.now() - 5_000);
    if (timeoutMs < 15_000) throw preparationTimeoutError();
    onVideoSubmissionStart?.();
    return startOpenRouterVideo({ ...request, timeoutMs });
  };
  let job;
  let imageFallbackReason = prepared.imageFallbackReason || '';
  try {
    job = await submitVideo(videoRequest);
  } catch (error) {
    if (!isVideoImagePrivacyRejection(error)) throw error;

    // The product photo is the "extra" input on top of an otherwise-working
    // presenter flow -- drop it and retry once before falling through to the
    // existing presenter-image handling below. This also sidesteps needing to
    // parse provider error text for which reference index was flagged, which
    // isn't reliably available.
    if (normalizedProductImageUrl || extraReferenceUrls.length) {
      try {
        job = await submitVideo({
          ...videoRequest,
          prompt: videoRequest.prompt.replace(productReferenceBlock, '').replace(userReferenceBlock, ''),
          referenceUrls: [avatarReferenceUrl],
        });
        imageFallbackReason = 'The video provider rejected one or more selected reference photos. The clip was created showing the presenter only.';
      } catch (retryError) {
        if (!isVideoImagePrivacyRejection(retryError)) throw retryError;
        error = retryError;
      }
    }

    if (!job) {
      if (images.length) {
        // Seedance 2.x does not accept direct uploads of real human faces.
        // Veo's image-to-video path can use the user's original photo as the
        // actual first frame. Keep the supplied Khmer narration for browser
        // muxing, but do not claim lip sync from this alternate model.
        try {
          job = await submitVideo({
            model: STANDARD_VIDEO_MODEL,
            khmerSpeech: true,
            prompt: `${visualPrompt(speech.prompt)}\nAnimate the supplied first-frame photo as a natural short camera shot. Preserve its people, products, setting and composition. Do not create dialogue, speech, subtitles or conspicuous talking-mouth motion; the original Khmer narration is added after rendering.`,
            images: images.slice(0, 1),
            duration: fittedDuration,
            aspectRatio,
            generateAudio: false,
          });
          imageFallbackReason = 'Seedance rejected the uploaded photo, so the original image was animated with Veo and the Khmer narration was added afterward. Review the result and lip sync before publishing.';
        } catch (alternateError) {
          if (isVideoImagePrivacyRejection(alternateError)) {
            if (!allowImageFallback) {
              throw Object.assign(new Error('Both video providers rejected the uploaded starting image because it may show an identifiable person. Use a product or scene photo without visible faces.'), { statusCode: 400 });
            }
            imageFallbackReason = 'Both video providers rejected the uploaded image because it may show an identifiable person. The clip was created from the scene description without that image, and the original Khmer narration was added afterward.';
            job = await submitVideo(textOnlyPresenterRequest({ speech, duration: fittedDuration, aspectRatio }));
          } else {
            throw alternateError;
          }
        }
      }
      if (!job && !allowImageFallback) {
        throw Object.assign(new Error('The video provider rejected the automatically generated presenter image. Change the scene or presenter description before creating this scheduled video.'), { statusCode: 400 });
      }
      if (!job) {
        // Seedance rejects an audio reference as the only reference input. Make
        // an actual text-to-video request instead; the browser will mux the
        // original Khmer narration after generation.
        imageFallbackReason = 'The video provider rejected the generated presenter image. The clip was created from the scene and the original Khmer narration was added afterward. Review lip sync before publishing.';
        job = await submitVideo(textOnlyPresenterRequest({ speech, duration: fittedDuration, aspectRatio }));
      }
    }
  }
  return {
    job: { ...job, outputDuration: fittedDuration },
    avatarImage,
    imageFallbackReason,
    narrationAudio: {
      ...narrationAudio,
      provider: audio.provider || audio.model || 'unknown',
      fallbackReason: audio.fallbackReason || '',
      spokenText: audio.spokenText || spokenScript,
    },
  };
};
