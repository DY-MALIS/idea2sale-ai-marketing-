import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ speech: vi.fn(), configured: vi.fn(), upload: vi.fn(), edge: vi.fn() }));
vi.mock('../../api/_khmerNarration.js', () => ({ generateKhmerSpeech: mocks.speech }));
vi.mock('../../api/_designedKhmerSpeech.js', () => ({ isDesignedKhmerSpeechConfigured: mocks.configured }));
vi.mock('../../api/_imagekitUpload.js', () => ({ uploadMediaDataUrl: mocks.upload }));
vi.mock('../../api/_edgeSpeech.js', () => ({ synthesizeKhmerSpeechViaEdge: mocks.edge }));
vi.mock('../../api/_openrouter.js', () => ({ normalizeForKhmerSpeech: (text) => String(text).trim() }));
import { generateLongKhmerSpeech } from '../../api/_longKhmerSpeech.js';

const wavTake = () => {
  const pcm = Buffer.alloc(48_000);
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(24_000, 24);
  header.writeUInt32LE(48_000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, pcm]).toString('base64')}`;
};

afterEach(() => vi.resetAllMocks());

describe('long story speaker selection', () => {
  it.each(['Male', 'Female'])('uses one selected %s designed voice across every segment', async (voice) => {
    mocks.configured.mockReturnValue(true);
    mocks.speech.mockImplementation(async ({ input }) => ({
      audioUrl: wavTake(), duration: 1, provider: 'gemini-designed',
      voice: voice === 'Male' ? 'voice_male' : 'voice_female', spokenText: input,
    }));
    mocks.upload.mockResolvedValue({ mediaUrl: 'https://example.com/story.wav' });
    const result = await generateLongKhmerSpeech({ input: 'សួស្តីអ្នកទាំងអស់គ្នា។\n\nថ្ងៃនេះយើងមានរឿងថ្មី។', voice });
    expect(result).toMatchObject({ provider: 'gemini-designed', format: 'wav', audioUrl: 'https://example.com/story.wav' });
    expect(mocks.speech).toHaveBeenCalledTimes(2);
    expect(mocks.speech.mock.calls.every(([options]) => options.voice === voice && options.requireVerifiedLanguage === true)).toBe(true);
    expect(mocks.edge).not.toHaveBeenCalled();
  });

  it('keeps the selected voice when speech recognition is inconclusive and flags review', async () => {
    mocks.configured.mockReturnValue(true);
    mocks.speech.mockImplementation(async ({ input }) => ({
      audioUrl: wavTake(), duration: 1, provider: 'gemini-designed', voice: 'voice_male',
      spokenText: input, verificationInconclusive: true,
    }));
    mocks.upload.mockResolvedValue({ mediaUrl: 'https://example.com/story.wav' });
    const result = await generateLongKhmerSpeech({ input: 'សួស្តីអ្នកទាំងអស់គ្នា។\n\nថ្ងៃនេះយើងមានរឿងថ្មី។', voice: 'Male' });
    expect(result.provider).toBe('gemini-designed');
    expect(result.fallbackReason).toContain('Listen before publishing');
    expect(mocks.edge).not.toHaveBeenCalled();
  });
});
