import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ image: vi.fn(), video: vi.fn(), speech: vi.fn(), shorten: vi.fn(), expand: vi.fn() }));
vi.mock('../../api/_openrouter.js', () => ({ generateOpenRouterImage: mocks.image, startOpenRouterVideo: mocks.video }));
const credit = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('../../api/_videoCredit.js', () => ({ assertVideoCreditAvailable: credit.check }));
vi.mock('../../api/_khmerNarration.js', () => ({ generateKhmerSpeech: mocks.speech, shortenGeneratedKhmerNarration: mocks.shorten, expandGeneratedKhmerNarration: mocks.expand }));
vi.mock('../../api/_videoReferenceImage.js', () => ({
  ensureVideoImageDataUrl: async (source) => source,
  prepareVideoProductImageUrl: async (source) => source.replace(/\?tr=.*/, ''),
}));
import { fitKhmerClipDurationToNarration, startKhmerVideoJob } from '../../api/_khmerVideo.js';
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllEnvs(); });
const uploadStub = ({ audioDuration = 3.4, audioUrl = 'https://audio', imageUrl = 'https://image' } = {}) => vi.fn(async ({ mediaType }) => (
  mediaType === 'audio'
    ? { mediaUrl: audioUrl, duration: audioDuration }
    : { mediaUrl: imageUrl }
));
it('applies cooking how-to guidance inside the shared video engine', async () => {
  mocks.video.mockResolvedValue({ jobId: 'food-job' });

  await startKhmerVideoJob({}, { mode: 'silent', prompt: 'បង្កើតវីដេអូអំពីម្ហូបខ្មែរ' }, uploadStub(), { duration: 8 });

  const request = mocks.video.mock.calls[0][0];
  expect(request.prompt).toContain('FOOD PREPARATION DEFAULT');
  expect(request.prompt).toContain('recognizable ingredients and preparation');
  expect(request.prompt).toContain('key cooking action');
  expect(request.prompt).toContain('finished dish');
});

it('does not override an explicit food advertising format in the shared video engine', async () => {
  mocks.video.mockResolvedValue({ jobId: 'food-ad-job' });

  await startKhmerVideoJob({}, { mode: 'silent', prompt: 'Create a restaurant promotional video about Cambodian food' }, uploadStub(), { duration: 8 });

  expect(mocks.video.mock.calls[0][0].prompt).not.toContain('FOOD PREPARATION DEFAULT');
});

it('uses the same measured audio and supplied portrait for manual video lip sync', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
  const upload = uploadStub({ imageUrl: 'https://ik.imagekit.io/test/image.png?tr=w-1280%2Cq-auto%2Cf-auto' });
  const result = await startKhmerVideoJob({ voiceGender: 'Male' }, { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Normal speed' }, upload, { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }] });
  expect(mocks.image).not.toHaveBeenCalled();
  expect(mocks.speech).toHaveBeenCalledWith({
    input: 'សួស្តី',
    voice: 'Male',
    performanceStyle: 'Explain the meaning to one listener with natural emphasis and a clear ending.',
    context: 'Presenter',
    targetDuration: 4,
  });
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({ model: 'bytedance/seedance-2.0-mini', khmerSpeech: true, duration: 4, aspectRatio: '9:16', referenceUrls: ['https://ik.imagekit.io/test/image.png'], audioReferenceUrls: ['https://audio'], prompt: expect.stringContaining('3.40 seconds') }));
  expect(mocks.video.mock.calls[0][0].prompt).toContain('AUDIO MASTER CLOCK');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('only visible speaker is an adult Cambodian man');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('matching male voice');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('KHMER PHONEME TRANSCRIPT');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('"សួស្តី"');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Never infer, invent, speak, or visibly articulate any English word');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Do not use generic talking-mouth animation');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Speech, lips, jaw, tongue and cheeks remain synchronized frame by frame at natural 1x');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('two or three gestures tied to the spoken meaning');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('let hands settle briefly between actions');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('synchronized frame by frame');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Avoid filler gestures, frozen poses and slow motion');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('ZERO-LATENCY LIP SYNC');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Do not let the lips lag, trail, drift behind, catch up to, or echo the audio');
  expect(result.narrationAudio.mediaUrl).toBe('https://audio');
  expect(result.narrationAudio.provider).toBe('gemini');
});

it('matches the standalone Voice preset for interactive Khmer video before the paid render', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 7.2, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'clear-voice-job' });
  await startKhmerVideoJob(
    { voiceGender: 'Male' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Natural movement' },
    uploadStub(),
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], matchStandaloneVoice: true },
  );
  expect(mocks.speech).toHaveBeenCalledWith(expect.objectContaining({
    voice: 'Male', requireVerifiedLanguage: true, voiceNameOverride: 'Charon', targetDuration: 8,
  }));
  expect(mocks.video).toHaveBeenCalledTimes(1);
});

it('uses a female voice and female speaking face when Female is selected', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 5.2, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'female-job' });
  await startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Cafe presenter', motionPrompt: 'Show the drink' },
    uploadStub(),
    { duration: 6, images: [{ mimeType: 'image/png', base64: 'AAAA' }], matchStandaloneVoice: true },
  );
  expect(mocks.speech).toHaveBeenCalledWith(expect.objectContaining({
    voice: 'Female', requireVerifiedLanguage: true, voiceNameOverride: 'Aoede', targetDuration: 6,
  }));
  expect(mocks.video.mock.calls[0][0].prompt).toContain('only visible speaker is an adult Cambodian woman');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('matching female voice');
});

it('does not submit a paid video when its clear narration cannot fit eight seconds', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 9, provider: 'gemini' });
  await expect(startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Natural movement' },
    uploadStub(),
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], matchStandaloneVoice: true },
  )).rejects.toThrow('longer than the 8-second video');
  expect(mocks.video).not.toHaveBeenCalled();
});
it('keeps a selected six-second clip short when manual narration is too long', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 7, provider: 'gemini' });
  await expect(startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Quick product demonstration' },
    uploadStub(),
    { duration: 6, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  )).rejects.toThrow('longer than the selected 6-second video');
  expect(mocks.video).not.toHaveBeenCalled();
});
it('passes news delivery to the Khmer narration before generating a video', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'news-job' });
  await startKhmerVideoJob(
    { voiceGender: 'Male', deliveryStyle: 'news', performanceStyle: 'Composed explanation.' },
    { script: 'ព័ត៌មានថ្មីនៅកម្ពុជា។', prompt: 'Reporter', motionPrompt: 'Normal speed' },
    uploadStub(),
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  );
  expect(mocks.speech).toHaveBeenCalledWith(expect.objectContaining({
    deliveryStyle: 'news', performanceStyle: 'Composed explanation.',
  }));
});
it('can render the narration and lip motion together when provider audio is requested', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub();

  await startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Normal speed' },
    upload,
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }], generateAudio: true },
  );

  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({
    audioReferenceUrls: ['https://audio'],
    generateAudio: true,
  }));
});

it('retries a rejected automatic presenter image as text-to-video for later Khmer voiceover', async () => {
  mocks.image.mockResolvedValue({ imageUrl: 'generated-portrait' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'edge' });
  mocks.video
    .mockRejectedValueOnce(Object.assign(new Error("HTTP 400: The request failed because the input image 'content[1]' may contain real person."), {
      statusCode: 400,
    }))
    .mockResolvedValueOnce({ jobId: 'text-video-job' });
  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter from the reference image', motionPrompt: 'Normal speed' },
    uploadStub(), { duration: 4, allowImageFallback: true },
  );

  expect(mocks.video).toHaveBeenCalledTimes(2);
  expect(mocks.video.mock.calls[0][0].referenceUrls).toEqual(['https://image']);
  expect(mocks.video.mock.calls[1][0]).toMatchObject({
    referenceUrls: [], audioReferenceUrls: [], generateAudio: false, duration: 4,
  });
  expect(mocks.video.mock.calls[1][0].prompt).toContain('No reference image or audio is supplied');
  expect(mocks.video.mock.calls[1][0].prompt).toContain('Do not show visible lips');
  expect(mocks.video.mock.calls[1][0].prompt).not.toContain('from the reference image');
  expect(result.job.jobId).toBe('text-video-job');
  expect(result.imageFallbackReason).toContain('rejected');
  expect(result.imageFallbackReason).toContain('Review lip sync');
});

it('keeps Khmer narration when automatic presenter image generation times out', async () => {
  mocks.image.mockRejectedValue(new Error('Image generation timed out'));
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'edge' });
  mocks.video.mockResolvedValue({ jobId: 'text-video-job' });

  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter from the reference image', motionPrompt: 'Normal speed' },
    uploadStub(), { duration: 4, allowImageFallback: true },
  );

  expect(mocks.video).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    referenceUrls: [], audioReferenceUrls: [], generateAudio: false, duration: 4,
  }));
  expect(result.avatarImage).toBeNull();
  expect(result.narrationAudio.mediaUrl).toBe('https://audio');
  expect(result.imageFallbackReason).toMatch(/review.*lip sync/i);
});

it('keeps a video job when the automatically generated portrait cannot be uploaded', async () => {
  mocks.image.mockResolvedValue({ imageUrl: 'generated-portrait' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'edge' });
  mocks.video.mockResolvedValue({ jobId: 'text-video-job' });
  const upload = vi.fn(async ({ mediaType }) => {
    if (mediaType === 'audio') return { mediaUrl: 'https://audio', duration: 3.4 };
    throw new Error('Portrait upload failed');
  });

  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter' }, upload,
    { duration: 4, allowImageFallback: true },
  );

  expect(mocks.video).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    referenceUrls: [], audioReferenceUrls: [], generateAudio: false,
  }));
  expect(result.narrationAudio.mediaUrl).toBe('https://audio');
  expect(result.imageFallbackReason).toMatch(/review.*lip sync/i);
});

it('does not discard a user supplied portrait when automatic image fallback is allowed', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4 });
  const upload = vi.fn(async ({ mediaType }) => {
    if (mediaType === 'audio') return { mediaUrl: 'https://audio', duration: 3.4 };
    throw new Error('Portrait upload failed');
  });
  await expect(startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter' }, upload,
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowImageFallback: true },
  )).rejects.toThrow('Portrait upload failed');
  expect(mocks.video).not.toHaveBeenCalled();
});

it('does not publish an audio-only fallback from an unattended scheduled video', async () => {
  mocks.image.mockResolvedValue({ imageUrl: 'generated-portrait' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4 });
  mocks.video.mockRejectedValue(Object.assign(new Error('image rejected'), {
    statusCode: 400,
    providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
  }));
  await expect(startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter' }, uploadStub(), { duration: 4 },
  )).rejects.toThrow('Change the scene or presenter description');
  expect(mocks.video).toHaveBeenCalledTimes(1);
});

it('keeps a rejected uploaded image as the first frame with an alternate video provider', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4 });
  mocks.video
    .mockRejectedValueOnce(Object.assign(new Error('image rejected'), {
      statusCode: 400,
      providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
    }))
    .mockResolvedValueOnce({ jobId: 'photo-video-job' });
  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter' }, uploadStub(),
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  );
  expect(mocks.video).toHaveBeenCalledTimes(2);
  expect(mocks.video.mock.calls[1][0]).toMatchObject({
    model: 'google/veo-3.1-lite',
    khmerSpeech: true,
    images: [{ mimeType: 'image/png', base64: 'AAAA' }],
    generateAudio: false,
    duration: 4,
  });
  expect(mocks.video.mock.calls[1][0].referenceUrls).toBeUndefined();
  expect(mocks.video.mock.calls[1][0].audioReferenceUrls).toBeUndefined();
  expect(result.job.jobId).toBe('photo-video-job');
  expect(result.narrationAudio.mediaUrl).toBe('https://audio');
  expect(result.imageFallbackReason).toContain('original image');
});

it('explains when both providers reject the original uploaded image', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4 });
  mocks.video.mockRejectedValue(Object.assign(new Error('image rejected'), {
    statusCode: 400,
    providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
  }));
  await expect(startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter' }, uploadStub(),
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  )).rejects.toThrow('Both video providers rejected');
  expect(mocks.video).toHaveBeenCalledTimes(2);
});

it('does not resubmit a video for unrelated provider failures', async () => {
  mocks.image.mockResolvedValue({ imageUrl: 'generated-portrait' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4 });
  mocks.video.mockRejectedValue(Object.assign(new Error('provider unavailable'), { statusCode: 503 }));
  await expect(startKhmerVideoJob({}, { script: 'សួស្តី', prompt: 'Presenter' }, uploadStub(), { duration: 4 }))
    .rejects.toThrow('provider unavailable');
  expect(mocks.video).toHaveBeenCalledTimes(1);
});
it('does not silently expand a four-second clip for overlong speech', async () => {
  mocks.image.mockResolvedValue({ imageUrl: 'portrait' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub({ audioDuration: 4.5, imageUrl: 'https://image' });
  await expect(startKhmerVideoJob({}, { script: 'សួស្តី' }, upload, { duration: 4 }))
    .rejects.toThrow('longer than the selected 4-second video');
  expect(mocks.video).not.toHaveBeenCalled();
});

it('handles an avatar failure that occurs while narration is still running', async () => {
  let finishSpeech;
  mocks.image.mockRejectedValue(new Error('Avatar image unavailable'));
  mocks.speech.mockImplementation(() => new Promise((resolve) => { finishSpeech = resolve; }));
  const upload = uploadStub();
  const started = startKhmerVideoJob({}, { script: 'សួស្តី', prompt: 'Presenter' }, upload, { duration: 4 });
  await Promise.resolve();
  finishSpeech({ audioUrl: 'audio-data', duration: 3.4 });

  await expect(started).rejects.toThrow('Avatar image unavailable');
  expect(mocks.video).not.toHaveBeenCalled();
});
it('stops before narration and image preparation when video credit is exhausted', async () => {
  credit.check.mockRejectedValue(Object.assign(new Error('OpenRouter credits are exhausted.'), { statusCode: 402 }));
  await expect(startKhmerVideoJob({}, { script: 'សួស្តី', prompt: 'Presenter' }, uploadStub(), { duration: 4 }))
    .rejects.toMatchObject({ statusCode: 402 });
  expect(mocks.speech).not.toHaveBeenCalled();
  expect(mocks.image).not.toHaveBeenCalled();
  expect(mocks.video).not.toHaveBeenCalled();
});

it('stops a slow narration before submitting a paid video job', async () => {
  vi.useFakeTimers();
  mocks.image.mockResolvedValue({ imageUrl: 'portrait' });
  mocks.speech.mockImplementation(() => new Promise(() => {}));
  const started = startKhmerVideoJob({}, { script: 'សួស្តី', prompt: 'Presenter' }, uploadStub(), {
    duration: 4,
    deadlineAt: Date.now() + 91_500,
  });
  const rejected = expect(started).rejects.toMatchObject({ videoStartNotSubmitted: true });
  await vi.advanceTimersByTimeAsync(1_500);
  await rejected;
  expect(mocks.video).not.toHaveBeenCalled();
});

it('still rejects narration that exceeds the eight-second budget ceiling', async () => {
  mocks.image.mockResolvedValue({ imageUrl: 'portrait' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio' });
  const upload = uploadStub({ audioDuration: 8.1, imageUrl: 'image' });
  await expect(startKhmerVideoJob({}, { script: 'សួស្តី' }, upload, { duration: 8 })).rejects.toThrow('maximum 8-second clip');
  expect(mocks.speech).toHaveBeenCalledTimes(2);
  // The avatar image now starts in parallel with narration (it has no
  // dependency on narration audio), so it's fired before narration is known
  // to have failed -- an accepted, rare, budget-model-cost tradeoff for a
  // universal latency win on every successful generation. The video call
  // (the expensive one) stays correctly gated behind narration succeeding.
  expect(mocks.image).toHaveBeenCalledTimes(1);
  expect(mocks.video).not.toHaveBeenCalled();
});

it('shortens an overlong AI scanner script before starting a paid video', async () => {
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'long-audio', duration: 9.2, provider: 'gemini' })
    .mockResolvedValueOnce({ audioUrl: 'short-audio', duration: 7.2, provider: 'gemini', spokenText: 'ខ្លី និង ច្បាស់' });
  mocks.shorten.mockResolvedValue('ខ្លី និង ច្បាស់');
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub({ audioDuration: 7.2 });
  const result = await startKhmerVideoJob(
    { businessName: 'Example Cafe' },
    { script: 'ប្រយោគខ្មែរដែលវែងខ្លាំង', prompt: 'Presenter' },
    upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  );
  expect(mocks.shorten).toHaveBeenCalledWith('ប្រយោគខ្មែរដែលវែងខ្លាំង', 'Example Cafe', 80);
  expect(mocks.speech).toHaveBeenCalledTimes(2);
  expect(mocks.video).toHaveBeenCalledTimes(1);
  expect(result.narrationAudio.spokenText).toBe('ខ្លី និង ច្បាស់');
});

it('rewrites a Latin brand in AI scanner speech before synthesis', async () => {
  mocks.shorten.mockResolvedValue('ហាងកាហ្វេរបស់យើង');
  mocks.speech.mockResolvedValue({ audioUrl: 'audio', duration: 7.2, provider: 'edge' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub({ audioDuration: 7.2 });
  await startKhmerVideoJob(
    { businessName: 'Dating Cafe & Mart' },
    { script: 'សូមមក Dating Cafe & Mart', prompt: 'Cafe' },
    upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  );
  expect(mocks.speech).toHaveBeenCalledWith(expect.objectContaining({ input: 'ហាងកាហ្វេរបស់យើង' }));
  expect(mocks.shorten).toHaveBeenCalledWith(expect.any(String), 'Dating Cafe & Mart', 85);
});

it('expands a short AI content-plan narration before paying for an eight-second video', async () => {
  const original = 'សួស្តី';
  const expanded = 'សួស្តី មកមើលវិធីប្រើផលិតផលនេះឱ្យងាយស្រួលជាងមុន។';
  mocks.expand.mockResolvedValue(expanded);
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'short-audio', duration: 3.2, provider: 'edge' })
    .mockResolvedValueOnce({ audioUrl: 'full-audio', duration: 7.1, provider: 'edge', spokenText: expanded });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = vi.fn(async ({ mediaDataUrl, mediaType }) => ({ mediaUrl: mediaType === 'audio' ? `https://${mediaDataUrl}` : 'https://image' }));

  const result = await startKhmerVideoJob(
    { businessName: 'Example Shop' },
    { script: original, prompt: 'Product demonstration' },
    upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  );

  expect(mocks.expand).toHaveBeenCalledWith(original, 'Example Shop', 3.2, 8);
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({ duration: 8, audioReferenceUrls: ['https://full-audio'] }));
  expect(result.narrationAudio).toMatchObject({ duration: 7.1, spokenText: expanded, mediaUrl: 'https://full-audio' });
});

it('expands generated speech to fill a six-second video before rendering', async () => {
  mocks.expand.mockResolvedValue('សាកល្បងផលិតផលនេះ ដើម្បីសន្សំពេល និងធ្វើការងារបានងាយ។');
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'short-audio', duration: 2.6, provider: 'gemini' })
    .mockResolvedValueOnce({ audioUrl: 'full-audio', duration: 5.3, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'six-second-job' });
  await startKhmerVideoJob(
    { businessName: 'Example Shop' },
    { script: 'សាកល្បងផលិតផលនេះ', prompt: 'Product demonstration' },
    uploadStub(),
    { duration: 6, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  );
  expect(mocks.expand).toHaveBeenCalledWith('សាកល្បងផលិតផលនេះ', 'Example Shop', 2.6, 6);
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({
    duration: 6,
    audioReferenceUrls: ['https://audio'],
    prompt: expect.stringContaining('In the opening third'),
  }));
  expect(mocks.speech).toHaveBeenCalledTimes(2);
  expect(mocks.video.mock.calls[0][0].prompt).toContain('5.30 seconds inside a 6-second clip');
});

it('tries a second fuller script when the first revision still ends early', async () => {
  const first = 'សូមមើលវិធីប្រើផលិតផលនេះឱ្យងាយស្រួល។';
  const second = 'សូមមើលវិធីប្រើផលិតផលនេះឱ្យងាយស្រួល ហើយសួរយើងពីជំហានបន្ទាប់។';
  mocks.expand.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'initial', duration: 4.8 })
    .mockResolvedValueOnce({ audioUrl: 'first', duration: 6.6 })
    .mockResolvedValueOnce({ audioUrl: 'second', duration: 7.3, spokenText: second });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = vi.fn(async ({ mediaDataUrl }) => ({ mediaUrl: `https://${mediaDataUrl}` }));

  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Product demonstration' }, upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  );

  expect(mocks.expand).toHaveBeenNthCalledWith(2, first, undefined, 6.6, 8);
  expect(result.narrationAudio).toMatchObject({ duration: 7.3, spokenText: second });
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({ audioReferenceUrls: ['https://second'] }));
});

it('refuses to publish a very short generated narration when expansion cannot fit', async () => {
  mocks.expand.mockResolvedValue('វីដេអូនេះបង្ហាញផលិតផល និងព័ត៌មានលម្អិតបន្ថែមសម្រាប់អតិថិជន។');
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'short-audio', duration: 3.2, provider: 'edge' })
    .mockResolvedValueOnce({ audioUrl: 'overlong-audio', duration: 8.7, provider: 'edge' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = vi.fn(async ({ mediaDataUrl, mediaType }) => ({ mediaUrl: mediaType === 'audio' ? `https://${mediaDataUrl}` : 'https://image' }));

  await expect(startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Product' }, upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  )).rejects.toThrow('does not fill this 8-second video');

  expect(mocks.video).not.toHaveBeenCalled();
});

it('keeps fuller generated words by fitting a slightly long expanded read', async () => {
  const expanded = 'សូមមើលរបៀបប្រើផលិតផលនេះ និងស្វែងយល់ពីអត្ថប្រយោជន៍របស់វា។';
  mocks.expand.mockResolvedValue(expanded);
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'short-audio', duration: 3.2, provider: 'edge' })
    .mockResolvedValueOnce({ audioUrl: 'long-audio', duration: 8.7, provider: 'gemini' })
    .mockResolvedValueOnce({ audioUrl: 'fitted-audio', duration: 7.4, provider: 'edge', spokenText: expanded });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = vi.fn(async ({ mediaDataUrl, mediaType }) => ({ mediaUrl: mediaType === 'audio' ? `https://${mediaDataUrl}` : 'https://image' }));

  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Product' }, upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowScriptShortening: true },
  );

  expect(mocks.speech).toHaveBeenNthCalledWith(3, expect.objectContaining({
    input: expanded, forceEdge: true, edgeRate: expect.stringMatching(/^\+\d+%$/),
  }));
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({ audioReferenceUrls: ['https://fitted-audio'] }));
  expect(result.narrationAudio).toMatchObject({ duration: 7.4, spokenText: expanded });
});

it('retries an overlong expressive read at a measured Edge rate without changing the script', async () => {
  mocks.speech
    .mockResolvedValueOnce({ audioUrl: 'expressive-audio', duration: 8.4, provider: 'gemini' })
    .mockResolvedValueOnce({ audioUrl: 'fitted-audio', model: 'edge-km-KH-SreymomNeural', fallbackReason: 'fitted' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub({ audioDuration: 7.7 });

  const result = await startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Natural movement' },
    upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  );

  expect(mocks.speech).toHaveBeenNthCalledWith(2, expect.objectContaining({
    input: 'សួស្តី',
    forceEdge: true,
    edgeRate: '+14%',
  }));
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({ duration: 8, audioReferenceUrls: ['https://audio'] }));
  expect(result.narrationAudio.duration).toBe(7.7);
});

it('does not spend on an eight-second shot with only a brief spoken line', async () => {
  expect(fitKhmerClipDurationToNarration(2.5, 8)).toBe(8);
  expect(fitKhmerClipDurationToNarration(4.8, 8)).toBe(8);
  expect(fitKhmerClipDurationToNarration(6.8, 8)).toBe(8);
  expect(fitKhmerClipDurationToNarration(5.928, 8)).toBe(8);
  expect(fitKhmerClipDurationToNarration(4.8, 4)).toBe(5);
  expect(fitKhmerClipDurationToNarration(6.8, 6)).toBe(7);

  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 2.5, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub();

  await expect(startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Natural movement' },
    upload,
    { duration: 8, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  )).rejects.toThrow('Add more spoken words or select a shorter video');
  expect(mocks.video).not.toHaveBeenCalled();
});

it('fails loudly instead of submitting an audio-only request when the avatar upload returns no usable URL', async () => {
  // Reproduces a real failure: the primary avatar image model timed out, the
  // fallback model's upload produced no usable mediaUrl, and nothing caught
  // it -- startOpenRouterVideo silently drops a non-https referenceUrls entry,
  // so the paid provider rejected the resulting audio-only request instead of
  // this app explaining what actually went wrong.
  mocks.image.mockResolvedValue({ imageUrl: 'data:image/png;base64,AAAA' });
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4 });
  const upload = vi.fn(async ({ mediaType }) => (mediaType === 'audio' ? { mediaUrl: 'https://audio', duration: 3.4 } : { mediaUrl: '' }));
  await expect(startKhmerVideoJob({}, { script: 'សួស្តី', prompt: 'Presenter' }, upload, { duration: 4 }))
    .rejects.toThrow('Could not prepare the presenter image');
  expect(mocks.video).not.toHaveBeenCalled();
});

it('rejects an over-budget duration before any paid preparation starts', async () => {
  const upload = vi.fn();
  await expect(startKhmerVideoJob({}, { script: 'សួស្តី' }, upload, { duration: 16 })).rejects.toThrow('$0.80');
  expect(mocks.image).not.toHaveBeenCalled();
  expect(mocks.speech).not.toHaveBeenCalled();
  expect(mocks.video).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('sends the presenter and a saved product photo as two reference images with a product instruction', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
  const upload = uploadStub({ imageUrl: 'https://ik.imagekit.io/test/avatar.png?tr=w-1280' });
  const result = await startKhmerVideoJob(
    { voiceGender: 'Female' },
    { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Normal speed' },
    upload,
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }], productImageUrl: 'https://ik.imagekit.io/test/product.png?tr=w-1280' },
  );
  expect(mocks.video).toHaveBeenCalledWith(expect.objectContaining({
    referenceUrls: ['https://ik.imagekit.io/test/avatar.png', 'https://ik.imagekit.io/test/product.png'],
  }));
  expect(mocks.video.mock.calls[0][0].prompt).toContain('PRODUCT REFERENCE');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Reference image 2');
  expect(mocks.video.mock.calls[0][0].prompt).toContain('Never invent a different product');
  expect(result.job.jobId).toBe('job');
});

it('includes every selected photo and the saved product in one Khmer video', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'multi-image-job' });
  const upload = vi.fn(async ({ mediaType }) => ({
    mediaUrl: mediaType === 'audio' ? 'https://audio' : `https://ik.imagekit.io/test/ref-${upload.mock.calls.filter(([call]) => call.mediaType === 'photo').length}.png`,
    ...(mediaType === 'audio' ? { duration: 3.4 } : {}),
  }));
  await startKhmerVideoJob(
    {}, { script: 'Hello', prompt: 'Presenter', motionPrompt: 'Natural motion' }, upload,
    { duration: 4, images: [1, 2, 3].map(() => ({ mimeType: 'image/png', base64: 'AAAA' })), productImageUrl: 'https://product.jpg' },
  );
  const request = mocks.video.mock.calls[0][0];
  expect(request.referenceUrls).toEqual([
    'https://ik.imagekit.io/test/ref-1.png',
    'https://ik.imagekit.io/test/ref-2.png',
    'https://ik.imagekit.io/test/ref-3.png',
    'https://product.jpg',
  ]);
  expect(request.prompt).toContain('Reference images 2 through 3');
  expect(request.prompt).toContain('Reference image 4 shows a real product photo');
});

it('omits the product reference entirely when none is supplied (regression guard)', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  mocks.video.mockResolvedValue({ jobId: 'job' });
  const upload = uploadStub();
  await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Normal speed' }, upload,
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }] },
  );
  expect(mocks.video.mock.calls[0][0].referenceUrls).toEqual(['https://image']);
  expect(mocks.video.mock.calls[0][0].prompt).not.toContain('PRODUCT REFERENCE');
});

it('drops the product photo and retries once before touching the presenter handling', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  mocks.video
    .mockRejectedValueOnce(Object.assign(new Error('input image content[1] may contain a real person'), {
      statusCode: 400,
      providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
    }))
    .mockResolvedValueOnce({ jobId: 'presenter-only-job' });
  const upload = uploadStub();
  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter', motionPrompt: 'Normal speed' }, upload,
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }], productImageUrl: 'https://product.jpg' },
  );
  expect(mocks.video).toHaveBeenCalledTimes(2);
  expect(mocks.video.mock.calls[0][0].referenceUrls).toEqual(['https://image', 'https://product.jpg']);
  expect(mocks.video.mock.calls[1][0].referenceUrls).toEqual(['https://image']);
  expect(mocks.video.mock.calls[1][0].prompt).not.toContain('PRODUCT REFERENCE');
  expect(result.job.jobId).toBe('presenter-only-job');
  expect(result.imageFallbackReason).toContain('reference photos');
});

it('tries the original photo with Veo after the product and presenter references are rejected', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  const imageError = Object.assign(new Error('image rejected'), {
    statusCode: 400,
    providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
  });
  mocks.video.mockRejectedValueOnce(imageError)
    .mockRejectedValueOnce(imageError)
    .mockResolvedValueOnce({ jobId: 'original-photo-job' });
  const upload = uploadStub();
  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter' }, upload,
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }], productImageUrl: 'https://product.jpg' },
  );
  expect(mocks.video).toHaveBeenCalledTimes(3);
  expect(mocks.video.mock.calls[2][0]).toMatchObject({
    model: 'google/veo-3.1-lite',
    images: [{ mimeType: 'image/png', base64: 'AAAA' }],
    generateAudio: false,
  });
  expect(result.job.jobId).toBe('original-photo-job');
  expect(result.imageFallbackReason).toContain('original image');
});

it('creates a description-only Khmer video when both image models reject a real person', async () => {
  mocks.speech.mockResolvedValue({ audioUrl: 'audio-data', duration: 3.4, provider: 'gemini' });
  const imageError = Object.assign(
    new Error("HTTP 400: The request failed because the input image 'content[1]' may contain real person."),
    { statusCode: 400 },
  );
  mocks.video.mockRejectedValueOnce(imageError)
    .mockRejectedValueOnce(imageError)
    .mockResolvedValueOnce({ jobId: 'description-only-job' });
  const result = await startKhmerVideoJob(
    {}, { script: 'សួស្តី', prompt: 'Presenter at a computer' }, uploadStub(),
    { duration: 4, images: [{ mimeType: 'image/png', base64: 'AAAA' }], allowImageFallback: true },
  );
  expect(mocks.video).toHaveBeenCalledTimes(3);
  expect(mocks.video.mock.calls[2][0]).toMatchObject({
    referenceUrls: [], audioReferenceUrls: [], generateAudio: false,
  });
  expect(mocks.video.mock.calls[2][0].prompt).toContain('No reference image or audio is supplied');
  expect(result.job.jobId).toBe('description-only-job');
  expect(result.imageFallbackReason).toContain('scene description without that image');
});
