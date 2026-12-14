import { describe, expect, it } from 'vitest';
import { contentPlanVideoReady } from '../../api/_contentPlanVideoReady.js';

describe('Content Plan video release', () => {
  const narrated = { type: 'video', voiceOverMode: 'edge-seedance', narrationAudio: { mediaUrl: 'https://example.com/voice.mp3' } };
  it('accepts a close transcript of muxed original narration', () => {
    expect(contentPlanVideoReady({ ...narrated, speechVerification: { passed: false, method: 'transcript-comparison', similarity: 0.867 } })).toBe(true);
  });
  it('continues to hold unverified, low similarity and unmuxed videos', () => {
    expect(contentPlanVideoReady({ ...narrated, speechVerification: { passed: false, unavailable: true } })).toBe(false);
    expect(contentPlanVideoReady({ ...narrated, speechVerification: { passed: false, method: 'transcript-comparison', similarity: 0.4 } })).toBe(false);
    expect(contentPlanVideoReady({ type: 'video', speechVerification: { passed: false, method: 'transcript-comparison', similarity: 0.867 } })).toBe(false);
  });
});
