import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegPath from 'ffmpeg-static';

const run = promisify(execFile);
const MIN_SIDE = 360;
const MAX_SIDE = 4096;
const MAX_BYTES = 50 * 1024 * 1024;

function videoDimensions(stderr) {
  const match = /Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(String(stderr || ''));
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

// TikTok accepts the upload before checking its decoded video frame size.
// Correct only out-of-range videos so compliant uploads keep their original
// quality and audio. This is shared by manual and scheduled Direct Posts.
export async function prepareTikTokVideo(video) {
  if (!ffmpegPath) throw Object.assign(new Error('Video size checking is unavailable. Please upload a 720p MP4.'), { status: 503, code: 'video_check_unavailable' });
  if (!video?.buffer?.length || video.buffer.length > MAX_BYTES) throw Object.assign(new Error('The TikTok video is empty or exceeds 50 MB.'), { status: 400, code: 'invalid_video_size' });
  const directory = await mkdtemp(join(tmpdir(), 'tiktok-video-'));
  try {
    const source = join(directory, 'source.video');
    const output = join(directory, 'ready.mp4');
    await writeFile(source, video.buffer);
    let stderr = '';
    try {
      await run(ffmpegPath, ['-hide_banner', '-nostdin', '-i', source], { timeout: 15_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
    } catch (error) {
      stderr = String(error?.stderr || '');
    }
    const dimensions = videoDimensions(stderr);
    if (!dimensions) throw Object.assign(new Error('Could not read the video frame size. Export an MP4 at 720 × 1280 and try again.'), { status: 400, code: 'invalid_video_dimensions' });
    if ([dimensions.width, dimensions.height].every((side) => side >= MIN_SIDE && side <= MAX_SIDE)) return video;

    const portrait = dimensions.height > dimensions.width;
    const landscape = dimensions.width > dimensions.height;
    const targetWidth = landscape ? 1280 : 720;
    const targetHeight = portrait ? 1280 : 720;
    const filter = `scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${targetWidth}:${targetHeight}:(ow-iw)/2:(oh-ih)/2`;
    try {
      await run(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', source,
        '-vf', filter, '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart', output,
      ], { timeout: 90_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
    } catch (error) {
      throw Object.assign(new Error('Could not resize this video for TikTok. Export an MP4 at 720 × 1280 and try again.'), { cause: error, status: 400, code: 'video_resize_failed' });
    }
    const buffer = await readFile(output);
    if (!buffer.length || buffer.length > MAX_BYTES) throw Object.assign(new Error('The resized TikTok video exceeds 50 MB.'), { status: 413, code: 'video_too_large' });
    return { buffer, mimeType: 'video/mp4', resizedFrom: dimensions };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
