import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ edge: vi.fn(), gemini: vi.fn(), designed: vi.fn(), designedConfigured: vi.fn(), kiri: vi.fn(), kiriConfigured: vi.fn(), transcribe: vi.fn(), translate: vi.fn(), text: vi.fn() }));
vi.mock('../../api/_edgeSpeech.js', () => ({ synthesizeKhmerSpeechViaEdge: mocks.edge }));
vi.mock('../../api/_geminiSpeech.js', () => ({ generateGeminiSpeech: mocks.gemini }));
vi.mock('../../api/_designedKhmerSpeech.js', () => ({ generateDesignedKhmerSpeech: mocks.designed, isDesignedKhmerSpeechConfigured: mocks.designedConfigured }));
vi.mock('../../api/_kiriSpeech.js', () => ({ generateKiriSpeech: mocks.kiri, isKiriConfigured: mocks.kiriConfigured }));
vi.mock('../../api/_openrouter.js', () => ({
  generateTranslateSpeech: mocks.translate,
  generateOpenRouterText: mocks.text,
  transcribeAudioWithOpenRouter: mocks.transcribe,
  normalizeForKhmerSpeech: (text) => String(text).normalize('NFC').trim(),
}));
import { createKhmerNarration, expandGeneratedKhmerNarration, generateKhmerConversationSpeech, generateKhmerSpeech, shortenGeneratedKhmerNarration } from '../../api/_khmerNarration.js';
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe('Khmer narration', () => {
  beforeEach(() => { vi.stubEnv('KHMER_TTS_PROVIDER', 'gemini'); });
  it.each([['Female', 'Female'], ['Male', 'Male']])('uses the designed %s voice for authored speech', async (voice, expected) => {
    mocks.designedConfigured.mockReturnValue(true);
    mocks.designed.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini-designed', duration: 2 });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice, performanceStyle: 'Playful product reveal.', requireVerifiedLanguage: true });
    expect(result.provider).toBe('gemini-designed');
    expect(mocks.designed).toHaveBeenCalledWith(expect.objectContaining({ voice: expected, performanceStyle: 'Playful product reveal.', deliveryStyle: 'conversational' }));
    expect(mocks.gemini).not.toHaveBeenCalled();
  });
  it('retains the prebuilt voice if the designed voice fails', async () => {
    mocks.designedConfigured.mockReturnValue(true);
    mocks.designed.mockRejectedValue(new Error('provider unavailable'));
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Male', requireVerifiedLanguage: true });
    expect(result.provider).toBe('gemini');
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({ voiceOverride: 'Achird' }));
  });
  it('uses Kiri for a verified Khmer video narration when the key is configured', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'kiri');
    mocks.kiriConfigured.mockReturnValue(true);
    mocks.kiri.mockResolvedValue({ audioUrl: 'data:audio/mpeg;base64,YXVkaW8=', provider: 'kiri-tts', duration: 6 });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Female', targetDuration: 8 });
    expect(result).toMatchObject({ provider: 'kiri-tts', spokenText: 'សួស្តី' });
    expect(mocks.gemini).not.toHaveBeenCalled();
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('uses the standalone Voice preset instead of Kiri for an eight-second video when requested', async () => {
    mocks.kiriConfigured.mockReturnValue(true);
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({
      input: 'សួស្តី', voice: 'Male', targetDuration: 8,
      requireVerifiedLanguage: true, voiceNameOverride: 'Charon',
    });
    expect(result.provider).toBe('gemini');
    expect(mocks.kiri).not.toHaveBeenCalled();
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({ voiceOverride: 'Charon' }));
  });
  it('reports when Kiri fails and Gemini supplies the video voice', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'kiri');
    mocks.kiriConfigured.mockReturnValue(true);
    mocks.kiri.mockRejectedValue(new Error('service unavailable'));
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 8 });
    expect(result).toMatchObject({ provider: 'gemini', fallbackReason: expect.stringContaining('Kiri') });
  });
  it('leaves live conversation speech on its existing voice', async () => {
    mocks.kiriConfigured.mockReturnValue(true);
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    const result = await generateKhmerConversationSpeech({ input: 'សួស្តី' });
    expect(result.provider).toBe('gemini');
    expect(mocks.kiri).not.toHaveBeenCalled();
  });
  it('uses Gemini first for video even when a Kiri key is configured', async () => {
    mocks.kiriConfigured.mockReturnValue(true);
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Female', targetDuration: 8 });
    expect(result.provider).toBe('gemini');
    expect(mocks.kiri).not.toHaveBeenCalled();
  });
  it('retries the natural male voice when the first Khmer transcription is inconclusive', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValueOnce('Hello everyone').mockResolvedValueOnce('Hello everyone')
      .mockResolvedValueOnce('សួស្តីអ្នកទាំងអស់គ្នា');
    const result = await generateKhmerSpeech({ input: 'សួស្តីអ្នកទាំងអស់គ្នា', voice: 'onyx', requireVerifiedLanguage: true, preferNaturalVoice: true });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តីអ្នកទាំងអស់គ្នា' });
    expect(mocks.gemini).toHaveBeenCalledTimes(2);
    expect(mocks.gemini.mock.calls[0][0]).toMatchObject({ voiceOverride: 'Achird', performanceStyle: expect.stringContaining('relaxed conversation') });
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('uses the reference-matched male voice only when standalone Voice requests it', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'onyx', voiceNameOverride: 'Charon', requireVerifiedLanguage: true });
    expect(result.provider).toBe('gemini');
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({ voiceOverride: 'Charon' }));
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('rejects an unverified backup when both voices fail to match Khmer', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('Hello everyone');
    await expect(generateKhmerSpeech({ input: 'សួស្តី', requireVerifiedLanguage: true }))
      .rejects.toThrow('Could not generate a natural Khmer voice');
    expect(mocks.edge).toHaveBeenCalledWith(expect.objectContaining({ voice: 'km-KH-SreymomNeural' }));
  });
  it('returns a playable verified Khmer backup when the natural voice reads the wrong words', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.edge.mockResolvedValue({ audioUrl: 'data:audio/mpeg;base64,YXVkaW8=', provider: 'edge', duration: 2 });
    mocks.transcribe.mockResolvedValueOnce('Hello everyone').mockResolvedValueOnce('Hello everyone')
      .mockResolvedValueOnce('Hello everyone').mockResolvedValueOnce('Hello everyone')
      .mockResolvedValueOnce('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', requireVerifiedLanguage: true });
    expect(result).toMatchObject({ provider: 'edge', spokenText: 'សួស្តី', fallbackReason: expect.stringContaining('backup') });
  });
  it('keeps the natural voice when the speech recognizer is unavailable', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockRejectedValue(new Error('STT timeout'));
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'onyx', requireVerifiedLanguage: true, preferNaturalVoice: true });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី', fallbackReason: expect.stringContaining('could not verify') });
    expect(mocks.gemini).toHaveBeenCalledTimes(1);
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('accepts a recognizably Khmer natural voice when transcription misses a few words', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តីអ្នកទាំងអស់');
    const result = await generateKhmerSpeech({ input: 'សួស្តីអ្នកទាំងអស់គ្នា', requireVerifiedLanguage: true, preferNaturalVoice: true });
    expect(result.provider).toBe('gemini');
    expect(mocks.gemini).toHaveBeenCalledTimes(1);
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('uses Edge directly only with the explicit opt-out (KHMER_TTS_PROVIDER=edge)', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'edge');
    mocks.edge.mockResolvedValue({ audioUrl: 'khmer', provider: 'edge' });
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Female' });
    expect(result).toMatchObject({ audioUrl: 'khmer', spokenText: 'សួស្តី', fallbackReason: '' });
    expect(mocks.edge).toHaveBeenCalledWith({ input: 'សួស្តី', voice: 'km-KH-SreymomNeural', rate: '+6%' });
    expect(mocks.gemini).not.toHaveBeenCalled();
  });
  it('keeps mixed-script narration on Gemini instead of a Khmer-only fallback', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'edge');
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី Example');
    const result = await generateKhmerSpeech({ input: 'សួស្តី Example', targetDuration: 8 });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី Example' });
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('does not substitute a Khmer-only voice when mixed-script speech is wrong', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី ខុស');
    await expect(generateKhmerSpeech({ input: 'សួស្តី Example', targetDuration: 8 }))
      .rejects.toThrow('mixed-script narration');
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it.each(['', 'unknown'])('defaults to the Gemini voice (same as Live Agent), not Edge, for ordinary narration (%s)', async (provider) => {
    vi.stubEnv('KHMER_TTS_PROVIDER', provider);
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Female', targetDuration: 6 });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី' });
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('falls back to Gemini when the Khmer neural voice is completely unavailable', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'edge');
    mocks.edge.mockRejectedValue(new Error('voice unavailable'));
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    const result = await generateKhmerSpeech({ input: 'សួស្តី' });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី', fallbackReason: expect.any(String) });
    expect(mocks.gemini).toHaveBeenCalledTimes(1);
  });
  it('plays a natural Agent voice immediately, without a verification round-trip', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', '');
    const script = '\u179f\u17bd\u179f\u17d2\u178f\u17b8';
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    const result = await generateKhmerSpeech({ input: script, preferNaturalVoice: true, edgeRate: '+0%' });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: script });
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(mocks.gemini.mock.calls[0][0].performanceStyle).toContain('relaxed conversation');
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('uses a clear Khmer voice if the Agent conversation call itself fails outright', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', '');
    const script = '\u179f\u17bd\u179f\u17d2\u178f\u17b8';
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockResolvedValue({ audioUrl: 'khmer', provider: 'edge' });
    const result = await generateKhmerSpeech({ input: script, preferNaturalVoice: true, edgeRate: '+0%' });
    expect(result).toMatchObject({ provider: 'edge', spokenText: script });
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(mocks.edge).toHaveBeenCalledWith({ input: script, voice: 'km-KH-SreymomNeural', rate: '+0%' });
  });
  it('uses expressive Gemini speech first and preserves delivery direction', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'natural-khmer', provider: 'gemini' });
    expect(await generateKhmerSpeech({ input: 'សួស្តី', voice: 'onyx', performanceStyle: 'warm', context: 'training' }))
      .toMatchObject({ audioUrl: 'natural-khmer', provider: 'gemini', spokenText: 'សួស្តី' });
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({
      input: 'សួស្តី', voice: 'onyx', performanceStyle: expect.stringContaining('crisp initial and final consonants'), context: 'training',
    }));
    expect(mocks.edge).not.toHaveBeenCalled();
  });
  it('keeps the news delivery direction through the Khmer speech adapter', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'news-khmer', provider: 'gemini' });
    await generateKhmerSpeech({ input: 'ព័ត៌មានថ្មីនៅកម្ពុជា។', deliveryStyle: 'news', performanceStyle: 'Composed explanation.' });
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({
      deliveryStyle: 'news',
      performanceStyle: expect.stringContaining('brief breath-sized pauses between meaningful clauses'),
    }));
    expect(mocks.gemini.mock.calls[0][0].performanceStyle).toContain('Composed explanation.');
    expect(mocks.gemini.mock.calls[0][0].performanceStyle).not.toContain('social-video pace');
  });

  it('asks narration for natural rising-and-falling intonation, not a flat monotone read', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'natural-khmer', provider: 'gemini' });
    await generateKhmerSpeech({ input: 'សួស្តី' });
    expect(mocks.gemini.mock.calls[0][0].performanceStyle).toContain('pitch genuinely rising and falling like a real person talking');
  });

  it('uses the exact same Aoede/Achird Gemini voice pair as Live Agent for narration too, not Gemini\'s default Kore/Charon', async () => {
    // "Primary provider is Gemini" alone isn't "sounds like Live Agent" --
    // Gemini has several distinct voice presets, and generateGeminiSpeech
    // falls back to Kore/Charon unless voiceOverride is set. The user
    // specifically compared narration to Live Agent's voice and asked for
    // narration to match it, not just share the same provider.
    mocks.gemini.mockResolvedValue({ audioUrl: 'natural-khmer', provider: 'gemini' });
    await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Female' });
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({ voiceOverride: 'Aoede' }));
    mocks.gemini.mockClear();
    await generateKhmerSpeech({ input: 'សួស្តី', voice: 'Male' });
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({ voiceOverride: 'Achird' }));
  });

  it('asks the voice to preserve every word while fitting the target clip', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 6 });
    expect(mocks.gemini.mock.calls[0][0].performanceStyle).toContain('within 5.85 seconds');
    expect(mocks.gemini.mock.calls[0][0].performanceStyle).toContain('Do not omit, abbreviate or cut off any word');
    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(mocks.transcribe).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 18_000 }));
  });

  it('uses the Khmer neural voice when a paid video Gemini read changes the words', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('ខុសទាំងស្រុង');
    mocks.edge.mockResolvedValue({ audioUrl: 'clear-khmer', provider: 'edge' });
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 8 });
    expect(result).toMatchObject({ provider: 'edge', spokenText: 'សួស្តី' });
    expect(result.fallbackReason).toContain('unclear');
  });

  it('keeps verified Gemini speech when a second transcription recognizes the same Khmer waveform', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValueOnce('ខុសទាំងស្រុង').mockResolvedValueOnce('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 4 });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី' });
    expect(mocks.gemini).toHaveBeenCalledTimes(1);
    expect(mocks.transcribe.mock.calls[0][0]).not.toHaveProperty('model');
    expect(mocks.edge).not.toHaveBeenCalled();
  });

  it('retries a failed transcription before discarding the generated speech', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockRejectedValueOnce(new Error('STT unavailable')).mockResolvedValueOnce('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 4 });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី' });
    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
    expect(mocks.edge).not.toHaveBeenCalled();
  });

  it('uses the known Khmer neural voice when verification produces no usable transcript', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockRejectedValue(new Error('Every transcription attempt failed.'));
    mocks.edge.mockResolvedValue({ audioUrl: 'clear-khmer', provider: 'edge' });
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 4 });
    expect(result).toMatchObject({ provider: 'edge', spokenText: 'សួស្តី' });
    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
    expect(mocks.gemini).toHaveBeenCalledTimes(1);
    expect(mocks.edge).toHaveBeenCalledTimes(1);
  });

  it('retries a changed Gemini read with simple directions before using Edge', async () => {
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValueOnce('ខុសទាំងស្រុង').mockResolvedValueOnce('ខុសទាំងស្រុង').mockResolvedValueOnce('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 4 });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី' });
    expect(mocks.gemini).toHaveBeenCalledTimes(2);
    expect(mocks.gemini.mock.calls[1][0].performanceStyle).toContain('Read only the exact script');
    expect(mocks.edge).not.toHaveBeenCalled();
  });

  it('uses the requested measured rate when an overlong read is retried with Edge', async () => {
    mocks.edge.mockResolvedValue({ audioUrl: 'fitted-khmer', provider: 'edge' });
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 8, forceEdge: true, edgeRate: '+14%' });
    expect(mocks.gemini).not.toHaveBeenCalled();
    expect(mocks.edge).toHaveBeenCalledWith({ input: 'សួស្តី', voice: 'km-KH-SreymomNeural', rate: '+14%' });
    expect(result.fallbackReason).toContain('preserved the full script');
  });

  it('falls back to a natural-speed Edge female Khmer voice', async () => {
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockResolvedValue({ audioUrl: 'khmer', provider: 'edge' });
    expect(await generateKhmerSpeech({ input: 'សួស្តី', performanceStyle: 'warm', context: 'training' })).toMatchObject({
      audioUrl: 'khmer',
      provider: 'edge',
      fallbackReason: expect.any(String),
    });
    expect(mocks.edge).toHaveBeenCalledWith({ input: 'សួស្តី', voice: 'km-KH-SreymomNeural', rate: '+6%' });
  });

  it('keeps the requested male voice when Gemini falls back to Edge', async () => {
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockResolvedValue({ audioUrl: 'khmer', provider: 'edge' });
    await generateKhmerSpeech({ input: 'សួស្តី', voice: 'onyx' });
    expect(mocks.edge).toHaveBeenCalledWith({ input: 'សួស្តី', voice: 'km-KH-PisethNeural', rate: '+6%' });
  });

  it('surfaces a clear combined failure -- not the raw Edge error code -- when expressive, fallback and last-resort voices all fail', async () => {
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockRejectedValue(new Error('auth failed'));
    // The raw Edge error (an unofficial-API code) means nothing to the
    // person who typed the request and would misleadingly imply the final
    // cause was Edge again, even when (as tested below) the last-resort
    // Gemini take was really what failed.
    await expect(generateKhmerSpeech({ input: 'សួស្តី' })).rejects.toThrow('both the primary and backup Khmer voices failed');
    expect(mocks.translate).not.toHaveBeenCalled();
  });
  it('verifies the last-resort Gemini take the same way as the primary one during a paid video', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'edge');
    mocks.edge.mockRejectedValue(new Error('Unexpected server response: 403'));
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 4 });
    expect(result).toMatchObject({ provider: 'gemini', spokenText: 'សួស្តី' });
    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(mocks.gemini).toHaveBeenCalledTimes(1);
  });
  it('uses the existing backup speech provider for video only after its Khmer words are verified', async () => {
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockRejectedValue(new Error('voice unavailable'));
    mocks.translate.mockResolvedValue({ audioUrl: 'data:audio/mpeg;base64,YXVkaW8=', duration: 6, provider: 'translate' });
    mocks.transcribe.mockResolvedValue('សួស្តី');
    const result = await generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 8 });
    expect(result).toMatchObject({ provider: 'translate', duration: 6, spokenText: 'សួស្តី' });
    expect(mocks.transcribe).toHaveBeenCalledWith(expect.objectContaining({ format: 'mp3', languageHint: 'Khmer' }));
  });
  it('rejects backup audio when the Khmer words cannot be verified', async () => {
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockRejectedValue(new Error('voice unavailable'));
    mocks.translate.mockResolvedValue({ audioUrl: 'data:audio/mpeg;base64,YXVkaW8=', duration: 6 });
    mocks.transcribe.mockResolvedValue('ខុសទាំងស្រុង');
    await expect(generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 8 }))
      .rejects.toThrow('both the primary and backup Khmer voices failed');
  });
  it('does not deliver a last-resort Gemini take whose transcript never matches the script, and logs the mismatch for diagnosis', async () => {
    vi.stubEnv('KHMER_TTS_PROVIDER', 'edge');
    mocks.edge.mockRejectedValue(new Error('Unexpected server response: 403'));
    mocks.gemini.mockResolvedValue({ audioUrl: 'data:audio/wav;base64,YXVkaW8=', provider: 'gemini' });
    mocks.transcribe.mockResolvedValue('ខុសទាំងស្រុង');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(generateKhmerSpeech({ input: 'សួស្តី', targetDuration: 4 }))
      .rejects.toThrow('both the primary and backup Khmer voices failed');
    expect(mocks.gemini).toHaveBeenCalledTimes(2);
    // Previously this exact failure (both takes transcribed but confirmed
    // mismatched, with Edge also down) logged nothing at all -- a real
    // production occurrence of it was undiagnosable from the server logs.
    expect(warnSpy.mock.calls.some((call) => String(call[0] || '').includes('did not match the script'))).toBe(true);
    warnSpy.mockRestore();
  });
  it('keeps a spoken Agent reply available when Edge returns empty audio', async () => {
    const script = '\u179f\u17bd\u179f\u17d2\u178f\u17b8';
    mocks.gemini.mockRejectedValue(new Error('provider unavailable'));
    mocks.edge.mockRejectedValue(new Error('Edge TTS returned empty audio.'));
    mocks.translate.mockResolvedValue({ audioUrl: 'data:audio/mp3;base64,YXVkaW8=', provider: 'translate' });
    const result = await generateKhmerConversationSpeech({ input: script });
    expect(result).toMatchObject({ audioUrl: 'data:audio/mp3;base64,YXVkaW8=', spokenText: script });
    expect(mocks.translate).toHaveBeenCalledWith({ input: script });
  });
  it('rejects generated scripts in the wrong language', async () => {
    mocks.text.mockResolvedValue('Hello');
    await expect(createKhmerNarration('product')).rejects.toThrow('Khmer narration');
  });
  it('rejects generated scripts that still mix Khmer with an unknown Latin word', async () => {
    mocks.text.mockResolvedValue('សួស្តី Example');
    await expect(createKhmerNarration('product')).rejects.toThrow('Khmer narration');
    expect(mocks.text).toHaveBeenCalledTimes(2);
  });
  it('retries once when a script leaves an English loanword unspelled, pointing the retry at that exact word', async () => {
    mocks.text.mockResolvedValueOnce('សួស្តី automation។').mockResolvedValueOnce('សួស្តី អូតូម៉ាស្យូង។');
    const result = await createKhmerNarration('automation tips');
    expect(result).toBe('សួស្តី អូតូម៉ាស្យូង។');
    expect(mocks.text).toHaveBeenCalledTimes(2);
    expect(mocks.text.mock.calls[1][0].prompt).toContain('automation');
    expect(mocks.text.mock.calls[1][0].prompt).toContain('Latin letters');
  });
  it('requests a fuller 8-second narration instead of a short hook', async () => {
    mocks.text.mockResolvedValue('\u1780');
    await createKhmerNarration('competitor research', 8, 'DGACADEMY');
    expect(mocks.text).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringContaining('aiming for 80-100 total characters'),
    }));
    expect(mocks.text.mock.calls[0][0].prompt).toContain('two or three connected short clauses');
    expect(mocks.text.mock.calls[0][0].prompt).toContain('specific observation or practical action');
    expect(mocks.text.mock.calls[0][0].prompt).toContain('DGACADEMY');
  });
  it('writes a 16-second story as two connected eight-second spoken beats', async () => {
    mocks.text.mockResolvedValueOnce('ដំបូងលាងផ្លែឈើឱ្យស្អាត។')
      .mockResolvedValueOnce('បន្ទាប់មកកាត់ហើយដាក់ចានសម្រាប់ញ៉ាំ។');
    const script = await createKhmerNarration('Show how to prepare fruit', 16, 'ហាងសុខា');
    expect(script).toBe('ដំបូងលាងផ្លែឈើឱ្យស្អាត។\n\nបន្ទាប់មកកាត់ហើយដាក់ចានសម្រាប់ញ៉ាំ។');
    expect(mocks.text).toHaveBeenCalledTimes(2);
    expect(mocks.text.mock.calls[1][0].prompt).toContain('Continue after this first line');
    expect(mocks.text.mock.calls[1][0].prompt).not.toContain('Start with the useful point immediately');
  });
  it('rewrites a measured short content-plan line for most of an eight-second clip', async () => {
    const fuller = 'សួស្តី មកមើលវិធីប្រើផលិតផលនេះឱ្យងាយស្រួលជាងមុន។';
    mocks.text.mockResolvedValue(fuller);
    expect(await expandGeneratedKhmerNarration('សួស្តី', 'ហាងសាកល្បង', 3.2)).toBe(fuller);
    expect(mocks.text.mock.calls[0][0].prompt).toContain('spoken in 3.2 seconds');
    expect(mocks.text.mock.calls[0][0].prompt).toContain('7.1 to 7.7 seconds');
  });
  it('rewrites an AI plan line with a Latin brand into spoken Khmer', async () => {
    mocks.text.mockResolvedValue('សូមមកហាងកាហ្វេរបស់យើង។');
    const result = await shortenGeneratedKhmerNarration('សូមមក Dating Cafe & Mart។', 'Dating Cafe & Mart', 45);
    expect(result).toBe('សូមមកហាងកាហ្វេរបស់យើង។');
    expect(mocks.text.mock.calls[0][0].prompt).toContain('45 Khmer characters');
  });
  it('rejects a rewrite that still leaves an unknown Latin brand', async () => {
    mocks.text.mockResolvedValue('សូមមក Example Cafe។');
    await expect(shortenGeneratedKhmerNarration('សូមមក Example Cafe។')).rejects.toThrow('clear Khmer narration');
  });
});
