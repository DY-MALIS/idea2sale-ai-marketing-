import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { prepareTikTokVideo } from '../../api/_tiktokVideo.js';

const run = promisify(execFile);
const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function sampleVideo(size) {
  const directory = await mkdtemp(join(tmpdir(), 'tiktok-video-test-'));
  directories.push(directory);
  const path = join(directory, 'source.mp4');
  await run(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `color=c=blue:s=${size}:r=30:d=0.5`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path,
  ], { timeout: 20_000, windowsHide: true });
  return { buffer: await readFile(path), mimeType: 'video/mp4' };
}

describe('TikTok video frame preparation', () => {
  it('upscales a too-small portrait clip while preserving audio and aspect', async () => {
    const prepared = await prepareTikTokVideo(await sampleVideo('256x448'));
    expect(prepared.mimeType).toBe('video/mp4');
    expect(prepared.resizedFrom).toEqual({ width: 256, height: 448 });
    const directory = await mkdtemp(join(tmpdir(), 'tiktok-video-probe-'));
    directories.push(directory);
    const path = join(directory, 'ready.mp4');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, prepared.buffer);
    let details = '';
    try {
      await run(ffmpegPath, ['-hide_banner', '-nostdin', '-i', path], { timeout: 15_000, windowsHide: true });
    } catch (error) {
      details = String(error.stderr || '');
    }
    expect(details).toMatch(/Video:[^\n]*720x1280/);
    expect(details).toMatch(/Audio:/);
  });

  it('keeps a compliant clip unchanged', async () => {
    const source = await sampleVideo('640x640');
    const prepared = await prepareTikTokVideo(source);
    expect(prepared).toBe(source);
  });
});
