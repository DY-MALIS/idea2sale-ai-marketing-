import { describe, expect, it } from 'vitest';
import { deliveryForKhmerSegment, joinKhmerWavTakes, splitLongKhmerSpeech } from '../../api/_longKhmerSpeech.js';

const wavTake = (samples) => {
  const pcm = Buffer.alloc(samples * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return { audioUrl: `data:audio/wav;base64,${Buffer.concat([header, pcm]).toString('base64')}` };
};

describe('long Khmer voice', () => {
  it('varies delivery for a question, a worried beat, and a light beat', () => {
    expect(deliveryForKhmerSegment('លោកតាដឹងបានយ៉ាងម៉េច?').emotion).toBe('curious');
    expect(deliveryForKhmerSegment('អង្ករមួយថង់បាត់ពីជង្រុក។').emotion).toBe('concerned');
    expect(deliveryForKhmerSegment('នាយម៉ៅសើចខ្លាំង។').emotion).toBe('amused');
  });
  it('splits a story at sentence boundaries without losing its words', () => {
    const story = 'យប់មួយ អង្ករមួយថង់បាត់ពីជង្រុកលោកតាសុខ។ ព្រឹកឡើង គាត់រត់ទៅរកអ្នកប្រាជ្ញក្នុងភូមិ។ «ជួយខ្ញុំផង! អង្ករខ្ញុំបាត់មួយថង់!»';
    const parts = splitLongKhmerSpeech(story, 65);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 65)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, '')).toBe(story.replace(/\s+/g, ''));
  });

  it('keeps a new dialogue paragraph separate from its narrator', () => {
    const parts = splitLongKhmerSpeech('អ្នកប្រាជ្ញសួរ៖ តើអង្ករបាត់នៅឯណា?\n\nនាយម៉ៅសើច៖ «ខ្ញុំមិនដឹងទេ!»', 180);
    expect(parts).toHaveLength(2);
    expect(deliveryForKhmerSegment(parts[0]).emotion).toBe('concerned');
    expect(deliveryForKhmerSegment(parts[1]).emotion).toBe('amused');
  });

  it('joins verified PCM takes as one playable WAV with a short pause', () => {
    const joined = joinKhmerWavTakes([wavTake(24000), wavTake(24000)]);
    const wav = Buffer.from(joined.audioUrl.split(',')[1], 'base64');
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(joined.duration).toBeGreaterThan(2);
  });
});
