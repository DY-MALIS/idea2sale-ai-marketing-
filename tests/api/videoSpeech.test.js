import { describe, expect, it, vi, afterEach } from 'vitest';
import { preserveKhmerDuringTranslation, splitKhmerScript, nativeSpeechPrompt, compareKhmerTranscript, extractVideoDialogue, visualOnlyVideoPrompt, wantsSilentVideo, isKhmerOnlyNarration } from '../../shared/videoSpeech.js';
const mocks = vi.hoisted(() => ({ narration: vi.fn(), transcribe: vi.fn() }));
vi.mock('../../api/_khmerNarration.js', () => ({
  createKhmerNarration: mocks.narration,
  isUnreliableKhmerTranscript: (transcript) => {
    const text = String(transcript || '');
    return !/[\u1780-\u17ff]/u.test(text) && (text.match(/\d+/g) || []).length >= 3 && (text.match(/[A-Za-z]{2,}/g) || []).length <= 2;
  },
}));
vi.mock('../../api/_openrouter.js', () => ({
  transcribeAudioWithOpenRouter: mocks.transcribe,
  normalizeForKhmerSpeech: (text) => String(text).normalize('NFC').trim(),
}));
import { preparePlanVideoSpeech, verifyUploadedVideoSpeech } from '../../api/_videoSpeech.js';
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('native Khmer video speech', () => {
  it('requires an entirely Khmer-script narration for a Khmer voice request', () => {
    expect(isKhmerOnlyNarration('សួស្តី មិត្តភក្តិ។')).toBe(true);
    for (const script of ['Hello សួស្តី', 'សួស្តី AI', 'សួស្តី 24', 'សួស្តី สวัสดี', 'Hello']) {
      expect(isKhmerOnlyNarration(script)).toBe(false);
    }
  });
  it('repairs AI-authored mixed dialogue before a paid Khmer video starts', async () => {
    const line = 'សួស្តី AI ជួយការងារ 24 ម៉ោង។';
    mocks.narration.mockResolvedValue('សួស្តី បច្ចេកវិទ្យាជួយការងាររាល់ថ្ងៃ។');
    expect((await preparePlanVideoSpeech({prompt:`A presenter says in Khmer: ${line}`})).script).toBe('សួស្តី បច្ចេកវិទ្យាជួយការងាររាល់ថ្ងៃ។');
    expect(extractVideoDialogue(`says in Khmer: "${line}". Office lighting.`)).toEqual({script:line,visual:'speaks to the camera. Office lighting.'});
    expect(extractVideoDialogue(`says in Khmer: “${line}” (no subtitles)` ).script).toBe(line);
    expect(mocks.narration).toHaveBeenCalledWith(expect.stringContaining(line), 8, undefined);
  });
  it('preserves a user-edited mixed script for the speech track', async () => {
    const script = 'សួស្តី Example 24';
    expect((await preparePlanVideoSpeech({ prompt: 'Office', voiceOverText: script, allowScriptShortening: false })).script).toBe(script);
    expect(mocks.narration).not.toHaveBeenCalled();
  });
  it('distinguishes native speech without overdubbing from an actual silent request', () => {
    for (const prompt of ['Use native Khmer dialogue, no voice-over replacement.', 'Native speech, no voice over.', 'No narration replacement.']) expect(wantsSilentVideo(prompt)).toBe(false);
    for (const prompt of ['silent video', 'no speech', 'no dialogue', 'គ្មានសំឡេង']) expect(wantsSilentVideo(prompt)).toBe(true);
  });
  it('removes old dialogue before adding a segment-specific line', () => {
    const prompt = nativeSpeechPrompt('A presenter says in Khmer: សួស្តី AI។ (no subtitles).', 'អរគុណ។');
    expect(prompt).not.toContain('សួស្តី');
    expect(prompt).toContain('អរគុណ។');
    expect(prompt).toContain('No additional dialogue, subtitles');
    expect(nativeSpeechPrompt('says in Khmer: "សួស្តី។"', '')).not.toContain('សួស្តី');
  });
  it('removes stale English speech and hook directions from an audio-driven visual brief', () => {
    const visual = visualOnlyVideoPrompt('A Cambodian presenter in an office. She speaks in English about competitors. The presenter explains why customers should buy now.\nHook: Want to know your competitor?\nSlow camera push-in with cinematic slow motion. Warm camera light.');
    expect(visual).not.toMatch(/English|Want to know|Hook:/i);
    expect(visual).not.toMatch(/customers should buy|explains/i);
    expect(visual).not.toMatch(/slow[- ]motion|slow camera/i);
    expect(visual).toContain('stable camera');
    expect(visual).toContain('real-time motion');
    expect(visual).toContain('Warm camera light');
  });
  it('preserves Khmer words verbatim and fails closed on dropped or reordered placeholders', async () => {
    const prompt = 'Say សួស្តី មិត្តភក្តិ';
    expect(await preserveKhmerDuringTranslation(prompt, async s => s.replace('Say', 'Speak'))).toBe('Speak សួស្តី មិត្តភក្តិ');
    expect(await preserveKhmerDuringTranslation(prompt, async () => 'Say hello')).toBe(prompt);
    expect(await preserveKhmerDuringTranslation(prompt, async () => '__KHMER_1__ __KHMER_0__')).toBe(prompt);
  });
  it('distributes every word once across clips without cutting Khmer characters', () => {
    const text = 'សួស្តី មិត្តភក្តិ។ '.repeat(12).trim();
    const lines = splitKhmerScript(text, [8,8,8]);
    expect(lines.filter(Boolean).length).toBeGreaterThan(1);
    expect(lines.join('').replace(/\s/g,'')).toBe(text.replace(/\s/g,''));
    expect(lines.every(line => line.length <= 96)).toBe(true);
    expect(() => splitKhmerScript(text,[4])).toThrow();
  });
  it('keeps two planned spoken scenes separate for a longer video', () => {
    expect(splitKhmerScript('ដំបូងលាងផ្លែឈើ។\n\nបន្ទាប់មកកាត់ផ្លែឈើ។', [8, 8]))
      .toEqual(['ដំបូងលាងផ្លែឈើ។', 'បន្ទាប់មកកាត់ផ្លែឈើ។']);
    expect(splitKhmerScript('ដំបូងលាងផ្លែឈើ។ បន្ទាប់មកកាត់ផ្លែឈើ។', [8, 8]))
      .toEqual(['ដំបូងលាងផ្លែឈើ។', 'បន្ទាប់មកកាត់ផ្លែឈើ។']);
  });
  it('uses the selected gender and suppresses dialogue in unused segments', () => {
    const male = nativeSpeechPrompt('Office','សួស្តី','Male');
    const female = nativeSpeechPrompt('Office','សួស្តី','Female');
    expect(male).toContain('adult Cambodian man');
    expect(male).toContain('adult Cambodian male voice');
    expect(female).toContain('adult Cambodian woman');
    expect(female).toContain('adult Cambodian female voice');
    expect(male).toContain('normal brisk everyday conversational pace');
    expect(male).toContain('Time each action to begin with its related phrase');
    expect(nativeSpeechPrompt('Office','')).toContain('No speech');
  });
  it('compares actual words, rejects missing, wrong-language and repeated speech', () => {
    expect(compareKhmerTranscript('សួស្តី។','សួស្តី').passed).toBe(true);
    expect(compareKhmerTranscript(
      'បង្កើនប្រសិទ្ធភាពការងាររបស់អ្នកជាមួយ អេ អាយ, ហើយរៀនអនុវត្តផ្ទាល់នៅ ឌីជី អាកាដេមី។',
      'បង្កើន ប្រសិទ្ធភាព ការងារ របស់ អ្នក ជាមួយ AI ហើយ រៀន អនុវត្ត ផ្ទាល់ នៅ DG Academy.',
    ).passed).toBe(true);
    expect(compareKhmerTranscript(
      'បើសិនជាអ្នកចង់សន្សំពេលធ្វើការដោយការកាត់បន្ថយការងារដដែលៗ នោះអ្នកអាចប្រើ អេអាយ ដើម្បីជួយអ្នកជាមួយ ឌីជីអាខាដេមី។',
      'បើសិនជាអ្នកចង់សន្សំពេលធ្វើការដោយការកាត់បន្ថយការងាររ៉ាដែននោះ អ្នកអាចប្រើ AI ដើម្បីជួយអ្នកជាមួយនឹង DG Academy។',
    ).passed).toBe(true);
    for (const actual of ['', 'hello', 'សួស្តីសួស្តី', 'អរគុណ']) expect(compareKhmerTranscript('សួស្តី',actual).passed).toBe(false);
  });
  it('prepares an Edge-audio Seedance avatar and meaning-based motion', async () => {
    const prepared = await preparePlanVideoSpeech({ prompt:'Office',voiceOverText:'សួស្តី', voiceGender:'Male' });
    expect(prepared.script).toBe('សួស្តី');
    expect(prepared.prompt).toContain('supplied audio');
    expect(prepared.prompt).toContain('REAL-TIME SPEAKING SHOT');
    expect(prepared.prompt).toContain('unmistakably male adult voice');
    expect(prepared.avatarPrompt).toContain('adult Cambodian man');
    expect(prepared.avatarPrompt).toContain('age 18 to 25');
    expect(prepared.avatarPrompt).toContain('one clearly dominant photorealistic primary');
    expect(prepared.avatarPrompt).toContain('Dress the presenter neatly for the actual setting');
    expect(prepared.avatarPrompt).toContain('mouth closed before speech');
    expect(prepared.avatarPrompt).toContain('relevant product or task');
    expect(prepared.motionPrompt).toContain('TOP PRIORITY: PRECISE AUDIO-DRIVEN HUMAN SPEECH');
    expect(prepared.motionPrompt).toContain('ordinary real-world speed');
    expect(prepared.motionPrompt).toContain('MEANINGFUL ACTION');
    expect(prepared.motionPrompt).toContain('two or three distinct gestures or task steps');
    expect(prepared.motionPrompt).toContain('Let hands settle naturally');
    expect(prepared.motionPrompt).toContain('full natural mouth shapes');
    expect(prepared.mode).toBe('edge-seedance');
    expect(prepared.performanceStyle).toContain('natural Cambodian conversational voice');
    expect(prepared.performanceStyle).toContain('Fully pronounce every Khmer consonant');
    expect(prepared.motionPrompt).toContain('subtle breathing');
    expect(prepared.motionPrompt).toContain('synchronized frame by frame');
    expect(prepared.motionPrompt).toContain('facial reactions appropriate to the words');
    expect(prepared.prompt.length + prepared.motionPrompt.length).toBeLessThan(1400);
    expect(mocks.narration).not.toHaveBeenCalled();
  });
  it('keeps a selected female presenter and voice together in both visual prompts', async () => {
    const prepared = await preparePlanVideoSpeech({
      prompt: 'A cafe owner shows a fresh drink to a customer.',
      voiceOverText: 'សួស្តី',
      voiceGender: 'Female',
      duration: 6,
    });
    expect(prepared.prompt).toContain('Cambodian woman');
    expect(prepared.prompt).toContain('unmistakably female adult voice');
    expect(prepared.avatarPrompt).toContain('Cambodian woman');
    expect(prepared.avatarPrompt).toContain('cafe, shop or workplace');
    expect(prepared.motionPrompt).toContain('selected female presenter');
  });
  it('keeps an explicitly selected illustrated look in the presenter image', async () => {
    const prepared = await preparePlanVideoSpeech({
      prompt: 'A polished 3D cartoon cafe owner lifts a cup.',
      voiceOverText: 'សួស្តី',
      voiceGender: 'Female',
    });
    expect(prepared.avatarPrompt).toContain('one clearly dominant illustrated primary');
    expect(prepared.avatarPrompt).not.toContain('photorealistic primary');
    expect(prepared.avatarPrompt).toContain('3D cartoon style');
  });
  it('does not reject a visually short Khmer script from combining-mark character counts', async () => {
    const script = 'បង្កើនប្រសិទ្ធភាពការងាររបស់អ្នកឲ្យលឿនជាមួយបច្ចេកវិទ្យា និងក្រុមការងាររបស់យើងថ្ងៃនេះ។';
    expect(script.length).toBeGreaterThan(4 * 12);
    const prepared = await preparePlanVideoSpeech({ prompt: 'Office', voiceOverText: script, duration: 4 });
    expect(prepared.script).toBe(script);
  });
  it('fills legacy plans with missing dialogue but respects silent requests', async () => {
    mocks.narration.mockResolvedValue('សួស្តី');
    expect((await preparePlanVideoSpeech({prompt:'Office', duration: 4})).script).toBe('សួស្តី');
    expect(mocks.narration).toHaveBeenCalledWith('Office', 4, undefined);
    mocks.narration.mockClear();
    expect((await preparePlanVideoSpeech({prompt:'Office',voiceOverWanted:false})).mode).toBe('silent');
    expect(mocks.narration).not.toHaveBeenCalled();
  });
  it('keeps explicit Khmer narration when a visual prompt says no native speech', async () => {
    const prepared = await preparePlanVideoSpeech({
      prompt: 'Presenter in a cafe. No speech or dialogue from the video model.',
      voiceOverWanted: true,
      voiceOverText: 'សួស្តី មកទស្សនាហាងយើង។',
    });
    expect(prepared.mode).toBe('edge-seedance');
    expect(prepared.script).toBe('សួស្តី មកទស្សនាហាងយើង។');
  });
  it('blocks delivery verification on missing audio or mismatched transcription', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,arrayBuffer:async()=>new Uint8Array([1,2]).buffer}));
    mocks.transcribe.mockResolvedValue('អរគុណ');
    const deliveredUrl = 'https://ik.imagekit.io/test/telegram-media/test.mp4?tr=w-1280%2Cq-70%2Cf-mp4';
    await expect(verifyUploadedVideoSpeech(deliveredUrl,'សួស្តី')).rejects.toMatchObject({ speechVerification: { passed: false, transcript: 'អរគុណ', expected: 'សួស្តី' } });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    expect(await verifyUploadedVideoSpeech(deliveredUrl,'សួស្តី')).toMatchObject({passed:true,naturalnessReviewed:false});
    expect(mocks.transcribe).toHaveBeenLastCalledWith(expect.objectContaining({format:'mp4',languageHint:'Khmer',timeoutMs:18_000}));
    expect(decodeURIComponent(String(global.fetch.mock.calls[0][0]))).toContain('vc-none,ac-aac,f-mp4');
    expect(decodeURIComponent(String(global.fetch.mock.calls[0][0]))).not.toContain('w-1280,q-70');
    expect(global.fetch.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    await expect(verifyUploadedVideoSpeech('https://example.com/test.mp4','សួស្តី')).rejects.toThrow('Invalid');
  });
  it('re-transcribes the same audio when Chirp 3 hallucinates a wrong-script transcript, and accepts a later attempt that matches', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }));
    mocks.transcribe.mockResolvedValueOnce('হদিজি একাডেমি').mockResolvedValueOnce('សួស្តី');
    const deliveredUrl = 'https://ik.imagekit.io/test/telegram-media/test.mp4';
    await expect(verifyUploadedVideoSpeech(deliveredUrl, 'សួស្តី')).resolves.toMatchObject({ passed: true, transcript: 'សួស្តី' });
    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
  });
  it('still fails after exhausting every transcription attempt on a persistent mismatch', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }));
    mocks.transcribe.mockResolvedValue('អរគុណ');
    const deliveredUrl = 'https://ik.imagekit.io/test/telegram-media/test.mp4';
    await expect(verifyUploadedVideoSpeech(deliveredUrl, 'សួស្តី')).rejects.toMatchObject({ speechVerification: { passed: false, transcript: 'អរគុណ' } });
    expect(mocks.transcribe).toHaveBeenCalledTimes(3);
  });
  it('retains paid video for review when every speech transcript is a numeric hallucination', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }));
    mocks.transcribe.mockResolvedValue('song 2 100 400 200');
    await expect(verifyUploadedVideoSpeech('https://ik.imagekit.io/test/telegram-media/test.mp4', 'សួស្តី'))
      .rejects.toMatchObject({ verificationUnavailable: true, speechVerification: { unavailable: true, method: 'transcription-inconclusive' } });
    expect(mocks.transcribe).toHaveBeenCalledTimes(3);
  });
  it('retains paid video for review when Khmer audio is repeatedly transcribed as French', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }));
    mocks.transcribe.mockResolvedValue('Rien, prends pas, c’est que j’ai 2000.');
    await expect(verifyUploadedVideoSpeech('https://ik.imagekit.io/test/telegram-media/test.mp4', 'រៀនប្រើបច្ចេកវិទ្យាជាមួយយើង។'))
      .rejects.toMatchObject({ verificationUnavailable: true, speechVerification: { unavailable: true, method: 'transcription-inconclusive' } });
    expect(mocks.transcribe).toHaveBeenCalledTimes(3);
  });
  it('retries ImageKit extraction and routes persistent failures to manual review', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    const headers = { get: vi.fn(name => name === 'ik-error' ? 'Transformation is still processing' : null) };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 302, headers }));
    const waitForRetry = vi.fn().mockResolvedValue(undefined);
    await expect(verifyUploadedVideoSpeech(
      'https://ik.imagekit.io/test/telegram-media/test.mp4?tr=w-1280%2Cq-70%2Cf-mp4',
      'សួស្តី',
      { waitForRetry },
    )).rejects.toMatchObject({
      verificationUnavailable: true,
      speechVerification: {
        passed: false,
        unavailable: true,
        expected: 'សួស្តី',
        method: 'audio-extraction-unavailable',
        httpStatus: 302,
        providerError: 'Transformation is still processing',
      },
    });
    expect(global.fetch).toHaveBeenCalledTimes(5);
    expect(waitForRetry).toHaveBeenCalledTimes(4);
  });
  it('continues verification when ImageKit extraction succeeds after a retry', async () => {
    vi.stubEnv('IMAGEKIT_PUBLIC_KEY', 'public_test');
    vi.stubEnv('IMAGEKIT_PRIVATE_KEY', 'private_test');
    vi.stubEnv('IMAGEKIT_URL_ENDPOINT', 'https://ik.imagekit.io/test');
    const pending = { ok: false, status: 302, headers: { get: () => null } };
    const ready = { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([1, 2]).buffer };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(ready));
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const waitForRetry = vi.fn().mockResolvedValue(undefined);
    await expect(verifyUploadedVideoSpeech(
      'https://ik.imagekit.io/test/telegram-media/test.mp4',
      'សួស្តី',
      { waitForRetry },
    )).resolves.toMatchObject({ passed: true });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(waitForRetry).toHaveBeenCalledTimes(1);
  });
});
