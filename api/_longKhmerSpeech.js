import { generateKhmerSpeech } from './_khmerNarration.js';
import { isDesignedKhmerSpeechConfigured } from './_designedKhmerSpeech.js';
import { uploadMediaDataUrl } from './_imagekitUpload.js';
import { synthesizeKhmerSpeechViaEdge } from './_edgeSpeech.js';
import { normalizeForKhmerSpeech } from './_openrouter.js';
import ffmpegPath from 'ffmpeg-static';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliveryForKhmerSegment } from '../shared/voiceDelivery.js';
export { deliveryForKhmerSegment } from '../shared/voiceDelivery.js';

const MAX_CHUNK_CHARACTERS = 390;
const MAX_STORY_SEGMENTS = 24;
const WAV_PREFIX = 'data:audio/wav;base64,';
const MP3_PREFIX = 'data:audio/mpeg;base64,';
const run = promisify(execFile);

export const splitLongKhmerSpeech = (input, maxCharacters = MAX_CHUNK_CHARACTERS) => {
  const text = String(input || '').trim();
  if (!text) return [];
  const parts = [];
  // A blank line usually marks a new speaker or narration beat. Preserve it
  // so one delivery setting is not applied across two different voices.
  const blocks = text.split(/\n\s*\n/u).map((block) => block.trim()).filter(Boolean);
  for (const block of blocks) {
    const sentences = block.match(/[^។!?]+[។!?]?[”»]?/gu) || [block];
    let current = '';
    const add = (piece) => {
      const value = piece.trim();
      if (!value) return;
      if (current && `${current} ${value}`.length > maxCharacters) {
        parts.push(current);
        current = '';
      }
      if (value.length <= maxCharacters) {
        current = current ? `${current} ${value}` : value;
        return;
      }
      const words = [...new Intl.Segmenter('km', { granularity: 'word' }).segment(value)].map(({ segment }) => segment);
      let portion = '';
      for (const word of words) {
        if (portion && (portion + word).length > maxCharacters) {
          parts.push(portion.trim());
          portion = '';
        }
        portion += word;
      }
      current = portion.trim();
    };
    for (const sentence of sentences) add(sentence);
    if (current) parts.push(current);
  }
  return parts;
};

export const joinKhmerWavTakes = (takes) => {
  const chunks = takes.map((take) => {
    if (!take.audioUrl?.startsWith(WAV_PREFIX)) throw new Error('A story segment did not return WAV audio.');
    const wav = Buffer.from(take.audioUrl.slice(WAV_PREFIX.length), 'base64');
    if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE'
      || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16) {
      throw new Error('A story segment returned invalid WAV audio.');
    }
    const rate = wav.readUInt32LE(24);
    const bytes = wav.readUInt32LE(40);
    if (rate < 8000 || rate > 48000 || bytes === 0 || wav.length < 44 + bytes) throw new Error('A story segment returned incomplete WAV audio.');
    return { rate, pcm: wav.subarray(44, 44 + bytes) };
  });
  if (!chunks.length || chunks.some(({ rate }) => rate !== chunks[0].rate)) throw new Error('Story audio sample rates did not match.');
  const pause = Buffer.alloc(Math.round(chunks[0].rate * 0.22) * 2);
  const pcm = Buffer.concat(chunks.flatMap(({ pcm }, index) => index ? [pause, pcm] : [pcm]));
  const wav = Buffer.alloc(44);
  wav.write('RIFF'); wav.writeUInt32LE(36 + pcm.length, 4); wav.write('WAVE', 8);
  wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(chunks[0].rate, 24); wav.writeUInt32LE(chunks[0].rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(pcm.length, 40);
  return { audioUrl: `${WAV_PREFIX}${Buffer.concat([wav, pcm]).toString('base64')}`, duration: pcm.length / (chunks[0].rate * 2) };
};

export const joinKhmerMp3Takes = async (takes) => {
  if (!ffmpegPath) throw new Error('Audio joining is unavailable.');
  const directory = await mkdtemp(join(tmpdir(), 'aime-khmer-story-'));
  try {
    const names = [];
    for (let index = 0; index < takes.length; index += 1) {
      if (!takes[index].audioUrl?.startsWith(MP3_PREFIX)) throw new Error('A story segment did not return MP3 audio.');
      const name = `part-${index}.mp3`;
      names.push(name);
      await writeFile(join(directory, name), Buffer.from(takes[index].audioUrl.slice(MP3_PREFIX.length), 'base64'));
    }
    await writeFile(join(directory, 'parts.txt'), names.map((name) => `file '${name}'`).join('\n'));
    await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', 'parts.txt', '-c', 'copy', 'story.mp3'],
      { cwd: directory, timeout: 120000, windowsHide: true });
    const bytes = await readFile(join(directory, 'story.mp3'));
    if (!bytes.length) throw new Error('The joined story audio is empty.');
    return { audioUrl: `${MP3_PREFIX}${bytes.toString('base64')}`, duration: takes.reduce((sum, take) => sum + Number(take.duration || 0), 0) };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

export const synthesizeLongKhmerEdge = async (input, voice) => {
  const spokenText = normalizeForKhmerSpeech(input);
  const parts = splitLongKhmerSpeech(input, 180).map(normalizeForKhmerSpeech);
  if (parts.length < 2 || parts.length > MAX_STORY_SEGMENTS) throw new Error('Please split this story into shorter requests.');
  const takes = new Array(parts.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(3, parts.length) }, async () => {
    while (nextIndex < parts.length) {
      const index = nextIndex++;
      const delivery = deliveryForKhmerSegment(parts[index]);
      takes[index] = await synthesizeKhmerSpeechViaEdge({ input: parts[index], voice, rate: delivery.rate, pitch: delivery.pitch });
    }
  }));
  return { ...(await joinKhmerMp3Takes(takes)), spokenText };
};

export const generateLongKhmerSpeech = async (options) => {
  const parts = splitLongKhmerSpeech(options.input);
  if (parts.length < 2) throw new Error('Long Khmer speech needs at least two segments.');
  if (parts.length > MAX_STORY_SEGMENTS) throw new Error('This story is too long for one voice request. Please split it into two parts.');
  const spokenText = normalizeForKhmerSpeech(options.input);
  if (isDesignedKhmerSpeechConfigured()) {
    try {
      const takes = new Array(parts.length);
      let nextIndex = 0;
      const workers = await Promise.allSettled(Array.from({ length: Math.min(3, parts.length) }, async () => {
        while (nextIndex < parts.length) {
          const index = nextIndex++;
          const take = await generateKhmerSpeech({ ...options, input: parts[index], requireVerifiedLanguage: true });
          if (take.provider !== 'gemini-designed') {
            throw new Error(`The selected voice was unavailable in part ${index + 1}.`);
          }
          takes[index] = take;
        }
      }));
      const failedWorker = workers.find((worker) => worker.status === 'rejected');
      if (failedWorker) throw failedWorker.reason;
      if (takes.some((take) => take.voice !== takes[0].voice)) {
        throw new Error('The selected voice changed between story segments.');
      }
      const joined = joinKhmerWavTakes(takes);
      const stored = await uploadMediaDataUrl({ mediaDataUrl: joined.audioUrl, mediaType: 'audio', folder: '/generated-voice', fileName: `khmer-story-${Date.now()}.wav` });
      return { audioUrl: stored.mediaUrl, duration: joined.duration,
        spokenText: takes.map((take) => take.spokenText).join(' '), provider: 'gemini-designed', format: 'wav',
        ...(takes.some((take) => take.verificationInconclusive)
          ? { fallbackReason: 'Speech recognition could not verify every story segment. Listen before publishing.' }
          : {}) };
    } catch (error) {
      console.warn('Selected long-story voice failed; using one consistent Khmer backup voice:', error?.message || error);
    }
  }
  try {
    // A Khmer-only neural voice reads a long script without Gemini's tendency
    // to invent dialogue. The STT verifier currently times out even on short
    // takes, so it cannot certify a long Gemini story reliably.
    const edge = await synthesizeLongKhmerEdge(spokenText,
      ['onyx', 'echo', 'male'].includes(String(options.voice).toLowerCase())
        ? 'km-KH-PisethNeural' : 'km-KH-SreymomNeural',
    );
    const audioUrl = edge.audioUrl.length < 3_500_000
      ? edge.audioUrl
      : (await uploadMediaDataUrl({ mediaDataUrl: edge.audioUrl, mediaType: 'audio', folder: '/generated-voice', fileName: `khmer-story-${Date.now()}.mp3` })).mediaUrl;
    return { audioUrl, duration: edge.duration, spokenText, provider: 'edge', format: 'mp3',
      fallbackReason: 'The selected voice was unavailable; a consistent Khmer backup voice read the whole story. Listen before publishing.' };
  } catch (error) {
    console.warn('Khmer-only long-story voice failed; trying verified natural segments:', error?.message || error);
  }
  const takes = new Array(parts.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(3, parts.length) }, async () => {
    while (nextIndex < parts.length) {
      const index = nextIndex++;
      const take = await generateKhmerSpeech({ ...options, input: parts[index], requireVerifiedLanguage: true });
      if (take.verificationInconclusive) throw new Error(`Could not verify the spoken words in part ${index + 1}. Please try again.`);
      takes[index] = take;
    }
  }));
  if (takes.some((take) => take.provider !== takes[0].provider || take.voice !== takes[0].voice)) {
    throw new Error('The story voice changed between segments. Please retry so every part uses one speaker.');
  }
  const joined = joinKhmerWavTakes(takes);
  const stored = await uploadMediaDataUrl({ mediaDataUrl: joined.audioUrl, mediaType: 'audio', folder: '/generated-voice', fileName: `khmer-story-${Date.now()}.wav` });
  return { audioUrl: stored.mediaUrl, duration: joined.duration, spokenText: takes.map((take) => take.spokenText).join(' '), provider: 'gemini', format: 'wav' };
};
