const MB = 1024 * 1024;
const TARGET_BYTES = 44 * MB;
const CORE_URL = 'https://unpkg.com/@ffmpeg/core@0.12.9/dist/esm';

const durationOf = (file: File): Promise<number> => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.onloadedmetadata = () => {
    URL.revokeObjectURL(url);
    Number.isFinite(video.duration) && video.duration > 0
      ? resolve(video.duration)
      : reject(new Error('Could not read the video duration.'));
  };
  video.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read this video.')); };
  video.src = url;
});

// Keep the original file in React state until this succeeds, so a failed
// conversion never schedules a corrupt or partial video.
export const compressScheduleVideo = async (file: File): Promise<File> => {
  const duration = await durationOf(file);
  const [{ FFmpeg }, { fetchFile, toBlobURL }] = await Promise.all([
    import('@ffmpeg/ffmpeg'), import('@ffmpeg/util'),
  ]);
  const ffmpeg = new FFmpeg();
  try {
    await ffmpeg.load({
      coreURL: await toBlobURL(`${CORE_URL}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${CORE_URL}/ffmpeg-core.wasm`, 'application/wasm'),
    });
    await ffmpeg.writeFile('schedule-input', await fetchFile(file));
    for (const fraction of [0.85, 0.67]) {
      const videoBitrate = Math.max(180_000, Math.floor((TARGET_BYTES * 8 * fraction) / duration) - 128_000);
      const result = await ffmpeg.exec([
        '-y', '-i', 'schedule-input', '-map', '0:v:0', '-map', '0:a?',
        '-vf', 'scale=w=720:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', String(videoBitrate),
        '-maxrate', String(videoBitrate), '-bufsize', String(videoBitrate * 2),
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', 'schedule-output.mp4',
      ]);
      if (result !== 0) throw new Error('Video compression failed.');
      const data = await ffmpeg.readFile('schedule-output.mp4');
      const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(data);
      if (bytes.length > 0 && bytes.length <= TARGET_BYTES) {
        return new File([new Uint8Array(bytes).buffer], file.name.replace(/\.[^.]+$/, '') + '-compressed.mp4', { type: 'video/mp4' });
      }
      await ffmpeg.deleteFile('schedule-output.mp4');
    }
    throw new Error('The compressed video is still too large for Telegram.');
  } finally {
    ffmpeg.terminate();
  }
};
