import React, { useState } from 'react';
import { 
  Sparkles, 
  Video as VideoIcon, 
  Mic, 
  Download,
  Loader2,
  RefreshCw,
  Volume2,
  Lock,
  Image as ImageIcon,
  Calendar,
  Youtube
} from 'lucide-react';
import { cn } from '../lib/utils';
import { uint8ArrayToBase64 } from '../lib/base64';
import { extractVideoDialogue, nativeSpeechPrompt, splitKhmerScript, wantsSilentVideo } from '../../shared/videoSpeech.js';
import { readImagesIntoState } from '../lib/imageUpload';
import { motion, AnimatePresence } from 'motion/react';
import { useLanguage } from '../contexts/LanguageContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../hooks/useToast';
import { formatImageKitUploadError } from '../../shared/imageKitError.js';
import { uploadCloudinaryFallback } from '../lib/cloudinaryFallback';
import {
  getOriginalImageKitUrl,
  getUntransformedImageKitVideoUrl,
  normalizeImageKitVideoUrl,
} from '../../shared/imageKitUrl.js';
import { BusinessProductImage, CreativeAutomationRequest, ScheduleHandoffRequest } from '../types';
import { getLatestBusinessBranding } from '../lib/businessBranding';
import BusinessPublishingContext from './BusinessPublishingContext';
import { ffprobeDurationSeconds, mp4DurationSeconds } from '../lib/mediaDuration';
import { audioShiftFilter, lastAudibleSpeechSecond, speechTailCutSecond } from '../lib/videoAudioTiming';
import { deleteGenerationHistory, GenerationHistoryEntry, saveGenerationHistory, useGenerationHistory } from '../lib/generationHistory';
import HistoryPanel from './HistoryPanel';
import StartingImageCrop from './StartingImageCrop';
import PromptBuilder from './PromptBuilder';
import { expandCreativeBrief } from '../lib/creativeBrief';
import { estimateVideoGenerationCostUsd, KHMER_VIDEO_MODEL, MAX_VIDEO_DURATION_SECONDS, MAX_VIDEO_GENERATION_COST_USD } from '../../shared/videoCost.js';
import { videoOptionsFromRecoveredStart } from '../lib/videoRecoveryState';
import { videoRequestFingerprint } from '../lib/videoRequestFingerprint';
import { resolveAutomationProductImageUrl } from '../lib/productImageMatch';

type ToolType = 'video' | 'voice';
type VoiceGender = 'Female' | 'Male';
type VoicePersona = 'sreymom' | 'piseth';
type VoiceDeliveryStyle = 'news' | 'conversational';
const NEWS_DELIVERY_DIRECTION = 'Speak in the script’s language like a clear, composed news explainer talking to one listener. Use native Cambodian pronunciation for Khmer. Keep a moderate flowing pace, gentle emphasis on important facts, brief breath-sized pauses between clauses, and a settled ending. Say every word completely. Avoid advertising energy, theatrical announcing, sing-song rhythm, and robotic monotone.';
type VideoAspectRatio = CreativeAutomationRequest['aspectRatio'];
type VideoNarrationLanguage = 'Khmer' | 'English' | 'Both';
type VideoStyle = 'documentary' | 'promotional' | 'inspirational' | 'educational' | 'ugc' | 'quick-demo';
type PhotoVideoPlan = { visualBrief: string; narrationBrief: string; photoSummary: string; sceneBeats: string[]; styleId: VideoStyle };
const DEFAULT_VIDEO_PROMPT = 'A lively product marketing video: show the product immediately, a hand picks it up and demonstrates it, quick natural camera reframing, warm daylight, sharp detail and a clear final product view.';
const VIDEO_STYLES: { id: VideoStyle; icon: string; label: string; labelKm: string; summary: string; summaryKm: string; direction: string }[] = [
  { id: 'documentary', icon: '🎬', label: 'Cinematic', labelKm: 'បែបភាពយន្ត', summary: 'Real people and natural light', summaryKm: 'មនុស្សពិត ពន្លឺធម្មជាតិ', direction: 'Cinematic documentary with authentic people, natural light, observational camera work, and realistic detail.' },
  { id: 'promotional', icon: '✨', label: 'Product ad', labelKm: 'ផ្សាយផលិតផល', summary: 'Polished product reveal', summaryKm: 'បង្ហាញផលិតផលឱ្យទាក់ទាញ', direction: 'Professional promotional video with a clear product or service focus, elegant composition, and polished camera movement.' },
  { id: 'inspirational', icon: '💛', label: 'Storytelling', labelKm: 'និទានរឿង', summary: 'Warm human moments', summaryKm: 'អារម្មណ៍កក់ក្តៅ មានរឿងរ៉ាវ', direction: 'Inspirational storytelling with a strong opening, meaningful human action, warm emotion, and a memorable final image.' },
  { id: 'educational', icon: '📚', label: 'Educational', labelKm: 'អប់រំ', summary: 'Show a clear process', summaryKm: 'បង្ហាញជំហានឱ្យច្បាស់', direction: 'Educational video showing one concrete process or idea clearly through relevant actions and readable visual progression.' },
  { id: 'ugc', icon: '📱', label: 'Creator review', labelKm: 'អ្នកបង្កើតមាតិកាពិនិត្យផលិតផល', summary: 'Natural social video', summaryKm: 'និយាយធម្មជាតិ និងបង្ហាញការប្រើប្រាស់', direction: 'Authentic creator-style social video. Show a person naturally using or demonstrating the requested product, with direct camera engagement, quick realistic gestures, and a credible personal point of view. Do not invent a testimonial or results.' },
  { id: 'quick-demo', icon: '⚡', label: 'Quick product demo', labelKm: 'បង្ហាញផលិតផលរហ័ស', summary: 'Action from the first frame', summaryKm: 'ចាប់ផ្ដើមសកម្មភាពភ្លាម', direction: 'Fast, clear product demonstration. Reveal the real product in the first frame, show its use through two or three distinct purposeful actions, and end with a strong clean product view.' },
];
type TikTokCreatorInfo = {
  creator_nickname: string;
  creator_username: string;
  privacy_level_options: string[];
  comment_disabled: boolean;
  duet_disabled: boolean;
  stitch_disabled: boolean;
  max_video_post_duration_sec: number;
};

const normalizeVideoAspectRatio = (value: unknown): '9:16' | '16:9' | '1:1' =>
  value === '16:9' || value === '1:1' ? value : '9:16';

// None of the five /api/ai calls in this file had a timeout of their own --
// if the connection itself stalls, the fetch just hangs forever with no
// error and no result, leaving the UI stuck on its loading state
// indefinitely. 70s covers ordinary calls, matching the pattern already used
// in src/lib/geminiService.ts.
const AI_FETCH_TIMEOUT_MS = 70000;
// videoStatus and videoGenerate are exceptions to the generic 70s budget:
// - videoStatus: once OpenRouter reports a clip "completed", api/ai.js uploads
//   it to ImageKit before returning a short hosted URL, so that final status
//   request includes a provider download + media upload and can take longer.
// - videoGenerate: for a Khmer-speech avatar video, this one request chains
//   an avatar image generation, an ImageKit upload, a TTS narration call and
//   a second ImageKit upload (see startKhmerVideoJob in api/_khmerVideo.js)
//   before it ever returns a jobId.
// Either can easily run past 70s. The generic timeout was aborting them
// client-side (surfacing as "Video generation took too long"/"failed") even
// though the server (given up to 300s via vercel.json) was still working.
const VIDEO_STATUS_FETCH_TIMEOUT_MS = 240000;
const VIDEO_GENERATE_FETCH_TIMEOUT_MS = 290000;
// ttsGenerate is the same class of exception: server-side it can chain Gemini
// TTS (up to TEXT_REQUEST_TIMEOUT_MS=180s), a Khmer verification re-transcribe,
// and an Edge-voice fallback, all before responding. The generic 70s timeout
// was aborting the client's wait while the server kept working toward a
// response the UI had already given up on -- sized close to the function's
// own 300s hard ceiling (vercel.json maxDuration) rather than the generic budget.
const TTS_FETCH_TIMEOUT_MS = 290000;
// Poll often enough that a completed provider job appears promptly in the UI.
// Three seconds is still conservative for the provider while avoiding the
// extra five-second-feeling pause that users saw after generation completed.
const VIDEO_STATUS_POLL_INTERVAL_MS = 3000;
const VIDEO_STATUS_MAX_POLLS = 80;
const PENDING_VIDEO_JOBS_KEY = 'aime_pending_video_jobs_v1';
const PENDING_VIDEO_STARTS_KEY = 'aime_pending_video_starts_v1';
const fetchAiWithTimeout = (body: unknown, timeoutMs: number = AI_FETCH_TIMEOUT_MS, idToken?: string) => {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  return fetch('/api/ai', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify(body),
    signal: controller.signal,
  }).finally(() => window.clearTimeout(timeoutId));
};

interface PendingVideoJob {
  fingerprint: string;
  userId: string;
  jobId: string;
  narrationAudioUrl?: string;
  narrationDuration?: number;
  outputDuration?: number;
  narrationFallbackReason?: string;
  imageFallbackReason?: string;
  expectedScript?: string;
  silentRequested?: boolean;
  resumeNarration?: { text: string; voice: string; languageHint: 'Khmer' | 'English'; performanceStyle: string; deliveryStyle?: VoiceDeliveryStyle; audioUrl?: string; duration?: number };
  aspectRatio?: VideoAspectRatio;
  createdAt: number;
}

const presenterImageFallbackNotice = (language: 'km' | 'en', reason = '') => {
  if (/uploaded image|without that image|identifiable person/i.test(reason)) {
    return language === 'km'
      ? 'សេវាវីដេអូមិនអាចប្រើរូបដែលបានផ្ទុកឡើង ព្រោះវាអាចមានមនុស្សពិត។ វីដេអូត្រូវបានបង្កើតតាមការពិពណ៌នាឈុត ដោយមិនប្រើរូបនោះ។ សូមពិនិត្យលទ្ធផលមុនផ្សព្វផ្សាយ។'
      : 'The provider could not use the uploaded image because it may show an identifiable person. The video was created from the scene description without that image. Review it before publishing.';
  }
  if (/original image was animated with Veo/i.test(reason)) {
    return language === 'km'
      ? 'រូបដើមបានបង្កើតជាវីដេអូដោយម៉ូដែលបម្រុង ហើយសំឡេងខ្មែរត្រូវបានបន្ថែមក្រោយមក។ សូមពិនិត្យវីដេអូ និងចលនាមាត់មុនផ្សព្វផ្សាយ។'
      : 'The original image was animated by an alternate model and Khmer audio was added afterward. Review the video and lip sync before publishing.';
  }
  return language === 'km'
    ? 'សេវាបានបដិសេធរូប presenter ដែលបង្កើតស្វ័យប្រវត្តិ។ វីដេអូបានបង្កើតពីការពិពណ៌នាឈុត ហើយបញ្ចូលសំឡេងខ្មែរក្រោយមក។ សូមពិនិត្យចលនាមាត់មុនផ្សព្វផ្សាយ។'
    : 'The provider rejected the generated presenter image. The clip was made from the scene description, then Khmer audio was added. Review lip sync before publishing.';
};

interface PendingVideoStart {
  fingerprint: string;
  userId: string;
  requestId: string;
  silentRequested?: boolean;
  resumeNarration?: PendingVideoJob['resumeNarration'];
  expectedScript?: string;
  aspectRatio?: VideoAspectRatio;
  createdAt: number;
}

const readPendingVideoJobs = (): PendingVideoJob[] => {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_VIDEO_JOBS_KEY) || '[]');
    return Array.isArray(value) ? value.filter((job) => job?.jobId && job?.fingerprint && job?.userId) : [];
  } catch {
    return [];
  }
};

const savePendingVideoJob = (job: PendingVideoJob) => {
  try {
    const recent = readPendingVideoJobs()
      .filter((item) => !(item.userId === job.userId && item.fingerprint === job.fingerprint))
      .filter((item) => Date.now() - Number(item.createdAt || 0) < 24 * 60 * 60 * 1000)
      .slice(-4);
    localStorage.setItem(PENDING_VIDEO_JOBS_KEY, JSON.stringify([...recent, job]));
  } catch (error) {
    // Private browsing/storage denial must not abandon a job that was already paid.
    console.warn('Could not persist resumable video job state:', error);
  }
};

const removePendingVideoJob = (userId: string, fingerprint: string) => {
  try {
    localStorage.setItem(PENDING_VIDEO_JOBS_KEY, JSON.stringify(
      readPendingVideoJobs().filter((item) => !(item.userId === userId && item.fingerprint === fingerprint)),
    ));
  } catch {
    // Best-effort cleanup only.
  }
};

const latestPendingVideoJob = (userId: string) => readPendingVideoJobs()
  .filter((job) => job.userId === userId)
  .sort((left, right) => right.createdAt - left.createdAt)[0] || null;

const readPendingVideoStarts = (): PendingVideoStart[] => {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_VIDEO_STARTS_KEY) || '[]');
    return Array.isArray(value) ? value.filter((item) => item?.requestId && item?.fingerprint && item?.userId
      && Date.now() - Number(item.createdAt || 0) < 24 * 60 * 60 * 1000) : [];
  } catch {
    return [];
  }
};

const latestPendingVideoStart = (userId: string) => readPendingVideoStarts()
  .filter((start) => start.userId === userId)
  .sort((left, right) => right.createdAt - left.createdAt)[0] || null;

const savePendingVideoStart = (start: PendingVideoStart) => {
  try {
    localStorage.setItem(PENDING_VIDEO_STARTS_KEY, JSON.stringify([
      ...readPendingVideoStarts().filter((item) => !(item.userId === start.userId && item.fingerprint === start.fingerprint)),
      start,
    ].slice(-5)));
  } catch (error) {
    console.warn('Could not persist video start recovery state:', error);
  }
};

const removePendingVideoStart = (userId: string, fingerprint: string) => {
  try {
    localStorage.setItem(PENDING_VIDEO_STARTS_KEY, JSON.stringify(
      readPendingVideoStarts().filter((item) => !(item.userId === userId && item.fingerprint === fingerprint)),
    ));
  } catch {
    // Best-effort cleanup only.
  }
};

const uploadMediaDirectly = async (mediaDataUrl: string, idToken: string, fileName: string): Promise<string> => {
  if (/^https:\/\//i.test(mediaDataUrl)) return mediaDataUrl;
  const signatureResponse = await fetch('/api/telegram/run-scheduled?action=sign-upload', {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  const signature = await signatureResponse.json().catch(() => ({}));
  if (!signatureResponse.ok || !signature.ok) throw new Error(signature.error || 'Could not prepare the final video upload.');
  const blob = await fetch(mediaDataUrl).then((response) => response.blob());
  if (blob.size > Number(signature.maxBytes || 48 * 1024 * 1024)) throw new Error('The generated media is too large to upload.');
  if (signature.provider === 'r2') {
    const signedResponse = await fetch('/api/telegram/run-scheduled?action=sign-upload', {
      method: 'POST', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, contentType: blob.type || (fileName.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4') }),
    });
    const signed = await signedResponse.json();
    if (!signedResponse.ok || !signed.ok) throw new Error(signed.error || 'Could not prepare R2 upload.');
    const response = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': signed.contentType }, body: blob });
    if (!response.ok) throw new Error(`R2 upload failed (HTTP ${response.status}).`);
    return String(signed.url);
  }
  const form = new FormData();
  form.set('file', new File([blob], fileName, { type: blob.type || (fileName.endsWith('.mp3') ? 'audio/mpeg' : fileName.endsWith('.wav') ? 'audio/wav' : 'video/mp4') }));
  form.set('fileName', fileName);
  form.set('publicKey', signature.publicKey);
  form.set('token', signature.token);
  form.set('expire', String(signature.expire));
  form.set('signature', signature.signature);
  form.set('folder', signature.folder);
  const uploadResponse = await fetch(signature.uploadUrl, { method: 'POST', body: form });
  const uploaded = await uploadResponse.json().catch(() => ({}));
  if (!uploadResponse.ok || !uploaded.url) {
    const fallback = await uploadCloudinaryFallback(
      new File([blob], fileName, { type: blob.type || 'video/mp4' }),
      idToken, uploadResponse.status,
      String(uploaded?.message || uploaded?.error?.message || ''),
    );
    if (fallback) return fallback;
    throw new Error(formatImageKitUploadError(uploaded?.message || uploaded?.error?.message || 'Could not upload the final video.', [signature.publicKey]));
  }
  return String(uploaded.url);
};

const uploadVideoDirectly = (videoDataUrl: string, idToken: string) =>
  uploadMediaDirectly(videoDataUrl, idToken, 'generated-video.mp4');

const measureNarrationDuration = async (audioUrl: string): Promise<number> => {
  const ffmpeg = await getFFmpeg();
  const { fetchFile } = await import('@ffmpeg/util');
  const input = 'narration_preflight_audio';
  const output = 'narration_preflight_duration.txt';
  try {
    await ffmpeg.writeFile(input, await fetchFile(audioUrl));
    const duration = await ffprobeDurationSeconds(ffmpeg, input, output);
    if (!duration) throw new Error('Could not measure narration length before starting the video.');
    return duration;
  } finally {
    await cleanupFfmpegFiles(ffmpeg, [input, output]);
  }
};

// The first image starts the scene; Seedance can use the others as references.
// Compress before JSON/base64 transport to stay under Vercel's request limit.
const MAX_VIDEO_IMAGES = 4;
const MAX_VIDEO_IMAGE_BASE64_CHARS = 3_000_000;
// A single user action stays within the eight-second provider cost cap.
const VIDEO_LENGTH_OPTIONS = [4, 6, 8, 16] as const;
const getVideoSegments = (duration: number): number[] => duration === 16
  ? [8, 8]
  : [VIDEO_LENGTH_OPTIONS.includes(duration as typeof VIDEO_LENGTH_OPTIONS[number]) ? duration : 8];

const FFMPEG_CORE_BASE_URL = 'https://unpkg.com/@ffmpeg/core@0.12.9/dist/esm';
let ffmpegLoadPromise: Promise<any> | null = null;

const getFFmpeg = async () => {
  if (!ffmpegLoadPromise) {
    ffmpegLoadPromise = (async () => {
      const { FFmpeg } = await import('@ffmpeg/ffmpeg');
      const { toBlobURL } = await import('@ffmpeg/util');
      const ffmpeg = new FFmpeg();
      await ffmpeg.load({
        coreURL: await toBlobURL(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.wasm`, 'application/wasm'),
      });
      return ffmpeg;
    })();
  }
  return ffmpegLoadPromise;
};

// deleteFile() (used throughout this file) only removes entries from ffmpeg.wasm's
// virtual filesystem — it does NOT shrink the underlying WASM linear memory, which
// emscripten only ever grows, never releases, for the lifetime of one loaded instance.
// Since getFFmpeg() reuses one singleton for the whole page session, memory from every
// past voice-over/logo/frame/concat operation this tab has ever done stays reserved.
// A multi-segment (16s/24s) video needs several full clips resident at once on top of
// that accumulated high-water mark, so it can fail from session bloat even though the
// same operation would succeed in a fresh tab. Terminating and letting getFFmpeg()
// re-create the instance is the only way to actually reclaim that memory.
const resetFFmpeg = async () => {
  if (!ffmpegLoadPromise) return;
  try {
    const ffmpeg = await ffmpegLoadPromise;
    ffmpeg.terminate();
  } catch {
    // ignore — instance may already be dead
  } finally {
    ffmpegLoadPromise = null;
  }
};

// ffmpeg.wasm's virtual filesystem (MEMFS) keeps every written/output file in memory
// until explicitly deleted, and getFFmpeg() reuses one singleton instance for the
// whole page session — without this, every clip/frame/audio file from every step of
// every video ever generated in the session stays resident, and a multi-segment
// (16s/24s) video adds several large files at once on top of that, easily exhausting
// the browser's WASM heap. Best-effort: a delete failing (e.g. file was never written
// on this path) must never mask the real error from the calling step.
const cleanupFfmpegFiles = async (ffmpeg: any, names: string[]) => {
  await Promise.all(names.map(async (name) => {
    try {
      await ffmpeg.deleteFile(name);
    } catch {
      // ignore — file may not exist on this path
    }
  }));
};

const GeneratedVideoPlayer: React.FC<{ src: string; language: 'km' | 'en'; aspectRatio: VideoAspectRatio; onDuration?: (seconds: number) => void }> = ({ src, language, aspectRatio, onDuration }) => {
  // Playback of the stored original does not consume a video transformation.
  // A transformed ImageKit URL can fail when its video allowance is exhausted
  // even though the uploaded MP4 is still present and downloadable.
  const normalizedSrc = getUntransformedImageKitVideoUrl(normalizeImageKitVideoUrl(src));
  const [playbackSrc, setPlaybackSrc] = useState(normalizedSrc);
  const [recovering, setRecovering] = useState(false);
  const [failed, setFailed] = useState(false);
  const [stalled, setStalled] = useState(false);
  const stallTimer = React.useRef<number | null>(null);

  const clearStallTimer = () => {
    if (stallTimer.current !== null) window.clearTimeout(stallTimer.current);
    stallTimer.current = null;
    setStalled(false);
  };

  React.useEffect(() => () => {
    if (stallTimer.current !== null) window.clearTimeout(stallTimer.current);
  }, []);

  React.useEffect(() => {
    clearStallTimer();
    setPlaybackSrc(getUntransformedImageKitVideoUrl(normalizeImageKitVideoUrl(src)));
    setRecovering(false);
    setFailed(false);
  }, [src]);

  const handlePlaybackError = () => {
    clearStallTimer();
    const originalSrc = getUntransformedImageKitVideoUrl(normalizedSrc);
    if (playbackSrc !== originalSrc) {
      // A transformation can be unavailable while ImageKit is preparing it, or
      // an old persisted URL may contain a transform that no longer works. The
      // original uploaded MP4 is still playable, so recover without showing a
      // collapsed 0:00 player.
      setRecovering(true);
      setPlaybackSrc(originalSrc);
      return;
    }
    setRecovering(false);
    setFailed(true);
  };

  const handleWaiting = () => {
    if (stallTimer.current !== null) return;
    stallTimer.current = window.setTimeout(() => {
      stallTimer.current = null;
      setStalled(true);
    }, 12000);
  };

  return (
    <div className={cn(
      'relative mx-auto w-full overflow-hidden rounded-3xl border border-brand-200 bg-black shadow-2xl',
      aspectRatio === '16:9' ? 'aspect-video max-w-4xl' : aspectRatio === '1:1' ? 'aspect-square max-w-2xl' : 'aspect-[9/16] max-w-sm',
    )}>
      <video
        key={playbackSrc}
        src={playbackSrc}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => { if (Number.isFinite(event.currentTarget.duration)) onDuration?.(event.currentTarget.duration); }}
        onCanPlay={() => { clearStallTimer(); setRecovering(false); setFailed(false); }}
        onPlaying={clearStallTimer}
        onWaiting={handleWaiting}
        onError={handlePlaybackError}
        className={cn('h-full w-full bg-black object-contain', failed && 'invisible')}
      />
      {recovering && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/70 text-white">
          <div className="flex items-center gap-2 rounded-full bg-black/60 px-4 py-2 text-sm font-bold">
            <Loader2 size={18} className="animate-spin" />
            {language === 'km' ? 'កំពុងបើកវីដេអូដើម…' : 'Loading original video…'}
          </div>
        </div>
      )}
      {stalled && !failed && (
        <a
          href={getUntransformedImageKitVideoUrl(normalizedSrc)}
          target="_blank"
          rel="noreferrer"
          className="absolute right-3 top-3 rounded-lg bg-black/80 px-3 py-2 text-xs font-bold text-white underline"
        >
          {language === 'km' ? 'បើកវីដេអូដើម' : 'Open original video'}
        </a>
      )}
      {failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950 px-6 text-center text-white">
          <VideoIcon size={36} className="text-brand-300" />
          <p className="text-sm font-bold">
            {language === 'km'
              ? 'វីដេអូមិនអាចបើកក្នុងកម្មវិធីចាក់នេះបានទេ។'
              : 'This video could not be opened in the player.'}
          </p>
          <a
            href={getUntransformedImageKitVideoUrl(normalizedSrc)}
            target="_blank"
            rel="noreferrer"
            className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-brand-700 hover:bg-brand-50"
          >
            {language === 'km' ? 'បើកវីដេអូដើម' : 'Open original video'}
          </a>
        </div>
      )}
    </div>
  );
};

const removeVideoAudio = async (videoUrl: string): Promise<string> => {
  const ffmpeg = await getFFmpeg();
  try {
    const { fetchFile } = await import('@ffmpeg/util');
    await ffmpeg.writeFile('silent_input.mp4', await fetchFile(videoUrl));
    let code = await ffmpeg.exec(['-y', '-i', 'silent_input.mp4', '-map', '0:v:0', '-c:v', 'copy', '-an', '-movflags', '+faststart', 'silent_output.mp4']);
    if (code !== 0) {
      // Some generated clips use a codec that cannot be stream-copied into an
      // MP4 container. Re-encode only on that compatibility path; the normal
      // copy path stays fast and lossless.
      await cleanupFfmpegFiles(ffmpeg, ['silent_output.mp4']);
      code = await ffmpeg.exec([
        '-y', '-i', 'silent_input.mp4', '-map', '0:v:0', '-an',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'silent_output.mp4',
      ]);
    }
    if (code !== 0) throw new Error('Could not remove video audio.');
    const data = await ffmpeg.readFile('silent_output.mp4');
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not finalize silent video.'));
      reader.readAsDataURL(new Blob([data.buffer], { type: 'video/mp4' }));
    });
  } finally {
    await cleanupFfmpegFiles(ffmpeg, ['silent_input.mp4', 'silent_output.mp4']);
  }
};

const applyVoiceOver = async (
  videoDataUrl: string,
  audioDataUrl: string,
  speed = 1,
  knownDurations?: { video: number; audio: number },
): Promise<string> => {
  const { fetchFile } = await import('@ffmpeg/util');
  const fetchMuxInput = async (source: string, name: string) => {
    if (source.startsWith('data:')) return fetchFile(source);
    const response = await fetch(source);
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || /^(?:text\/html|application\/json)/i.test(contentType)) {
      throw new Error(`${name} is unavailable (HTTP ${response.status}). The saved video job can be resumed after media delivery is restored.`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length) throw new Error(`${name} is empty. Resume the saved video job.`);
    return bytes;
  };
  let videoBytes: Uint8Array;
  let audioBytes: Uint8Array;
  try {
    [videoBytes, audioBytes] = await Promise.all([
      fetchMuxInput(videoDataUrl, 'Generated video'),
      fetchMuxInput(audioDataUrl, 'Narration audio'),
    ]);
  } catch (error) {
    if (error instanceof Error && /unavailable|is empty/.test(error.message)) throw error;
    throw new Error('The video is ready, but the browser could not download the clip or narration. Resume the saved job instead of generating a new video.');
  }
  // Use the server's measured durations when available. For older saved jobs,
  // probe the same downloaded files that ffmpeg will mux; browser media
  // metadata can remain pending forever for these generated clips.
  const validDuration = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
  const audioExt = audioDataUrl.startsWith('data:audio/wav') ? 'wav' : 'mp3';
  const ffmpeg = await getFFmpeg();
  let muxStarted = false;
  try {
    // Read videoBytes for duration before writeFile() gets anywhere near it,
    // AND hand writeFile a copy (.slice()) rather than videoBytes itself --
    // ffmpeg.wasm transfers (not copies) whatever buffer it's given, which
    // detaches the original. Belt and suspenders: the ordering alone was the
    // actual bug (DataView construction on an already-detached buffer broke
    // resuming any saved job old enough to need this probing fallback), but
    // only copying survives a future edit that reads videoBytes again later
    // in this function without having to remember why order matters here.
    let videoDuration = validDuration(knownDurations?.video) ? knownDurations.video : mp4DurationSeconds(videoBytes);
    let audioDuration = validDuration(knownDurations?.audio) ? knownDurations.audio : null;
    await ffmpeg.writeFile('vo_input.mp4', videoBytes.slice());
    await ffmpeg.writeFile(`vo_audio.${audioExt}`, audioBytes.slice());
    if (!validDuration(videoDuration)) {
      videoDuration = await ffprobeDurationSeconds(ffmpeg, 'vo_input.mp4', 'vo_video_duration.txt');
    }
    if (!validDuration(audioDuration)) {
      audioDuration = await ffprobeDurationSeconds(ffmpeg, `vo_audio.${audioExt}`, 'vo_audio_duration.txt');
    }
    if (!validDuration(videoDuration) || !validDuration(audioDuration)) {
      throw new Error('Could not measure the generated media duration. The paid video job is saved; resume it instead of generating a new one.');
    }
    if (audioDuration > videoDuration + 0.1) {
      throw new Error('សំឡេងវែងជាងវីដេអូ។ សូមបន្ថយអត្ថបទ ឬជ្រើសវីដេអូវែងជាងនេះ។');
    }
    muxStarted = true;
    // The TTS model has no reliable way to actually speak faster on request, so narration
    // is generated at a natural pace and sped up here instead via ffmpeg's atempo filter —
    // a real, predictable speed change that doesn't risk mangling pronunciation the way
    // asking the model to "talk fast" did. atempo only accepts 0.5-2.0 per instance, which
    // covers every speed this app requests.
    const safeSpeed = Number.isFinite(speed) ? Math.min(2, Math.max(0.5, speed)) : 1;
    const muxInputs = [
      '-y', '-i', 'vo_input.mp4',
      '-i', `vo_audio.${audioExt}`,
      '-map', '0:v:0',
      '-map', '1:a:0',
    ];
    const muxOutput = [
      '-filter:a', `atempo=${safeSpeed},apad`,
      '-c:a', 'aac',
      '-b:a', '160k',
      '-ar', '48000',
      '-disposition:a:0', 'default',
      '-shortest',
      '-movflags', '+faststart',
      'vo_output.mp4',
    ];
    let muxCode = await ffmpeg.exec([...muxInputs, '-c:v', 'copy', ...muxOutput]);
    if (muxCode !== 0) {
      // Generated clips can contain a video codec that MP4 cannot stream-copy.
      // Re-encode only on this compatibility path, keeping the ordinary path fast.
      await cleanupFfmpegFiles(ffmpeg, ['vo_output.mp4']);
      muxCode = await ffmpeg.exec([
        ...muxInputs, '-c:v', 'libx264', '-preset', 'ultrafast',
        '-crf', '23', '-pix_fmt', 'yuv420p', ...muxOutput,
      ]);
    }
    if (muxCode !== 0) throw new Error('Could not merge narration into the video.');
    const data = await ffmpeg.readFile('vo_output.mp4');
    const blob = new Blob([data.buffer], { type: 'video/mp4' });
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not finalize the voice-over video.'));
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    if (!muxStarted && error instanceof Error) throw error;
    console.error('Voice-over mux failed:', error);
    throw new Error('Could not merge narration into the video. Please resume the saved job.');
  } finally {
    await cleanupFfmpegFiles(ffmpeg, ['vo_input.mp4', `vo_audio.${audioExt}`, 'vo_output.mp4', 'vo_video_duration.txt', 'vo_audio_duration.txt']);
  }
};

const shiftVideoAudio = async (videoUrl: string, offsetMs: number): Promise<string> => {
  const { fetchFile } = await import('@ffmpeg/util');
  const ffmpeg = await getFFmpeg();
  try {
    const videoBytes = await fetchFile(getUntransformedImageKitVideoUrl(videoUrl));
    const videoDuration = mp4DurationSeconds(videoBytes);
    await ffmpeg.writeFile('sync_input.mp4', videoBytes);
    const code = await ffmpeg.exec([
      '-y', '-i', 'sync_input.mp4',
      '-map', '0:v:0', '-map', '0:a:0',
      '-c:v', 'copy', '-filter:a', audioShiftFilter(offsetMs),
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
      ...(videoDuration && videoDuration > 0 ? ['-t', videoDuration.toFixed(3)] : ['-shortest']),
      '-movflags', '+faststart', 'sync_output.mp4',
    ]);
    if (code !== 0) throw new Error('Could not adjust the video audio timing.');
    const data = await ffmpeg.readFile('sync_output.mp4');
    const blob = new Blob([data.buffer], { type: 'video/mp4' });
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not save the adjusted video.'));
      reader.readAsDataURL(blob);
    });
  } finally {
    await cleanupFfmpegFiles(ffmpeg, ['sync_input.mp4', 'sync_output.mp4']);
  }
};

const trimVideoAfterSpeech = async (videoUrl: string): Promise<{ videoDataUrl: string; duration: number }> => {
  const { fetchFile } = await import('@ffmpeg/util');
  const videoBytes = await fetchFile(getUntransformedImageKitVideoUrl(videoUrl));
  const ffmpeg = await getFFmpeg();
  try {
    let videoDuration = mp4DurationSeconds(videoBytes);
    await ffmpeg.writeFile('speech_trim_input.mp4', videoBytes.slice());
    if (!(videoDuration && videoDuration > 0)) {
      videoDuration = await ffprobeDurationSeconds(ffmpeg, 'speech_trim_input.mp4', 'speech_trim_duration.txt');
    }
    if (!(videoDuration && videoDuration > 0)) throw new Error('Could not measure video length.');
    const extractCode = await ffmpeg.exec([
      '-y', '-i', 'speech_trim_input.mp4', '-map', '0:a:0',
      '-ac', '1', '-ar', '24000', '-f', 's16le', 'speech_trim_audio.pcm',
    ]);
    if (extractCode !== 0) throw new Error('Could not read speech from this video.');
    const pcm = await ffmpeg.readFile('speech_trim_audio.pcm');
    if (typeof pcm === 'string') throw new Error('Could not inspect video speech.');
    const speechEnd = lastAudibleSpeechSecond(pcm);
    if (speechEnd === null) throw new Error('No audible speech was found in this video.');
    const cutAt = speechTailCutSecond(speechEnd, videoDuration);
    if (cutAt === null) throw new Error('There is no long silent ending to remove.');
    const code = await ffmpeg.exec([
      '-y', '-i', 'speech_trim_input.mp4', '-t', cutAt.toFixed(3),
      '-map', '0:v:0', '-map', '0:a:0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
      '-filter:a', `atrim=end=${cutAt.toFixed(3)},asetpts=PTS-STARTPTS`,
      '-c:a', 'aac', '-b:a', '160k',
      '-movflags', '+faststart', 'speech_trim_output.mp4',
    ]);
    if (code !== 0) throw new Error('Could not trim the video after speech.');
    const data = await ffmpeg.readFile('speech_trim_output.mp4');
    const blob = new Blob([data.buffer], { type: 'video/mp4' });
    const videoDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not save the trimmed video.'));
      reader.readAsDataURL(blob);
    });
    return { videoDataUrl, duration: cutAt };
  } finally {
    await cleanupFfmpegFiles(ffmpeg, [
      'speech_trim_input.mp4', 'speech_trim_audio.pcm', 'speech_trim_output.mp4', 'speech_trim_duration.txt',
    ]);
  }
};

const overlayLogoOnVideo = async (videoDataUrl: string, logoDataUrl: string): Promise<string> => {
  if (!logoDataUrl) return videoDataUrl;
  const ffmpeg = await getFFmpeg();
  try {
    const { fetchFile } = await import('@ffmpeg/util');
    await ffmpeg.writeFile('input.mp4', await fetchFile(videoDataUrl));
    await ffmpeg.writeFile('logo.jpg', await fetchFile(logoDataUrl));
    await ffmpeg.exec([
      '-i', 'input.mp4',
      '-i', 'logo.jpg',
      '-filter_complex', '[1:v]scale=205:-1[logo];[0:v][logo]overlay=x=main_w*0.04:y=main_h-overlay_h-main_h*0.04',
      // Overlaying forces a video re-encode (stream copy isn't possible with a filter),
      // and ffmpeg's default x264 preset is "medium" — noticeably slow in a single-threaded
      // WASM build. "ultrafast" trades some file size for a much faster encode, which matters
      // more here since this runs synchronously in the user's browser after every generation.
      '-preset', 'ultrafast',
      '-crf', '23',
      '-codec:a', 'copy',
      'output.mp4',
    ]);
    const data = await ffmpeg.readFile('output.mp4');
    const blob = new Blob([data.buffer], { type: 'video/mp4' });
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not finalize the watermarked video.'));
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    console.error('Logo overlay failed, using the original video:', error);
    return videoDataUrl;
  } finally {
    await cleanupFfmpegFiles(ffmpeg, ['input.mp4', 'logo.jpg', 'output.mp4']);
  }
};

// Grabs the last frame of a generated clip so it can be handed to the next
// segment's generation as a reference image, giving chained clips visual
// continuity instead of jump-cutting to an unrelated scene.
const extractLastFrame = async (videoUrl: string): Promise<{ base64: string; mimeType: string }> => {
  const ffmpeg = await getFFmpeg();
  try {
    const { fetchFile } = await import('@ffmpeg/util');
    await ffmpeg.writeFile('frame_source.mp4', await fetchFile(videoUrl));
    await ffmpeg.exec(['-sseof', '-1', '-i', 'frame_source.mp4', '-update', '1', '-q:v', '2', 'last_frame.jpg']);
    const data = await ffmpeg.readFile('last_frame.jpg');
    return { base64: uint8ArrayToBase64(data as Uint8Array), mimeType: 'image/jpeg' };
  } catch (error) {
    // ffmpeg.wasm can reject with a bare string or an object with no readable
    // .message (e.g. an out-of-memory abort) — normalize so the failure is
    // never silently mistaken for an OpenRouter API/credits problem upstream.
    console.error('extractLastFrame failed:', error);
    throw new Error('Could not prepare the next video segment (ran out of browser memory while chaining clips). Try a shorter total duration.');
  } finally {
    await cleanupFfmpegFiles(ffmpeg, ['frame_source.mp4', 'last_frame.jpg']);
  }
};

// Joins multiple generated clips (all the same resolution/codec, since they
// all came from the same Veo request settings) into one final video via
// ffmpeg's concat demuxer, which stream-copies instead of re-encoding.
const concatenateVideoClips = async (clipUrls: string[]): Promise<string> => {
  if (clipUrls.length <= 1) return clipUrls[0];
  const ffmpeg = await getFFmpeg();
  const fileNames = clipUrls.map((_, i) => `segment_${i}.mp4`);
  try {
    const { fetchFile } = await import('@ffmpeg/util');
    // Each clip is an independent ImageKit URL from a different segment of the
    // same generation -- fetch them concurrently instead of one full network
    // round trip at a time, then hand the already-downloaded bytes to ffmpeg
    // (a fast in-memory write, not worth parallelizing further).
    const clipBytes = await Promise.all(clipUrls.map((url) => fetchFile(url)));
    for (let i = 0; i < clipBytes.length; i += 1) {
      await ffmpeg.writeFile(fileNames[i], clipBytes[i]);
    }
    await ffmpeg.writeFile('concat_list.txt', fileNames.map((name) => `file '${name}'`).join('\n'));
    await ffmpeg.exec(['-f', 'concat', '-safe', '0', '-i', 'concat_list.txt', '-c', 'copy', 'concat_output.mp4']);
    const data = await ffmpeg.readFile('concat_output.mp4');
    const blob = new Blob([data.buffer], { type: 'video/mp4' });
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not merge the video segments.'));
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    // Same rationale as extractLastFrame: never let a raw, message-less
    // ffmpeg.wasm failure surface as a misleading "check your API key" error.
    console.error('concatenateVideoClips failed:', error);
    throw new Error('Could not merge the video segments (ran out of browser memory while combining clips). Try a shorter total duration.');
  } finally {
    await cleanupFfmpegFiles(ffmpeg, [...fileNames, 'concat_list.txt', 'concat_output.mp4']);
  }
};

const verifyClipSpeech = async (video: string, expected: string) => {
  const ffmpeg = await getFFmpeg();
  const { fetchFile } = await import('@ffmpeg/util');
  try {
    await ffmpeg.writeFile('speech_check.mp4', await fetchFile(video));
    const code = await ffmpeg.exec(['-i', 'speech_check.mp4', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', 'speech_check.wav']);
    if (code !== 0) throw new Error('Could not extract video speech.');
    const bytes = await ffmpeg.readFile('speech_check.wav');
    const response = await fetchAiWithTimeout({ action: 'verifyVideoSpeech', expected, audioBase64: uint8ArrayToBase64(bytes as Uint8Array) });
    const result = await response.json();
    if (!response.ok || !result.passed) throw new Error(result.error || 'សំឡេងក្នុងវីដេអូមិនទាន់ផ្ទៀងផ្ទាត់ថាត្រូវនឹងអត្ថបទខ្មែរ។ សូមសាកល្បងម្ដងទៀត។');
  } finally {
    await cleanupFfmpegFiles(ffmpeg, ['speech_check.mp4', 'speech_check.wav']);
  }
};

const pollPendingVideoJob = async (pending: PendingVideoJob, idToken: string) => {
  let networkFailures = 0;
  for (let attempt = 0; attempt < VIDEO_STATUS_MAX_POLLS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, VIDEO_STATUS_POLL_INTERVAL_MS));
    let statusResponse: Response;
    try {
      statusResponse = await fetchAiWithTimeout(
        { action: 'videoStatus', jobId: pending.jobId },
        VIDEO_STATUS_FETCH_TIMEOUT_MS,
        idToken,
      );
    } catch (error) {
      if ((error as Error)?.name === 'AbortError' || ++networkFailures >= 3) {
        throw new Error('Connection lost while checking the video. The job is saved; use Resume processing video instead of generating a new one.');
      }
      continue;
    }
    networkFailures = 0;
    const statusData = await statusResponse.json();
    if (!statusResponse.ok) {
      if (statusData.code === 'VIDEO_JOB_TERMINAL'
        || /failed|cancelled|expired|belongs to another/i.test(String(statusData.error || ''))) {
        removePendingVideoJob(pending.userId, pending.fingerprint);
      }
      throw new Error(statusData.error || 'Video generation failed.');
    }
    if (statusData.outputAspectRatio === '16:9' || statusData.outputAspectRatio === '9:16') {
      pending.aspectRatio = statusData.outputAspectRatio;
      savePendingVideoJob(pending);
    }
    if (statusData.videoUrl) {
      const playableVideoUrl = normalizeImageKitVideoUrl(statusData.videoUrl);
      if (!pending.narrationAudioUrl) {
        // expectedScript is only ever set when this job was originally a
        // Khmer-narrated request (see attemptGenerateVideoClip and
        // videoOptionsFromRecoveredStart). A narrated job reaching here with
        // no narrationAudioUrl means the recovery path (videoRecover's
        // video_jobs fallback, api/ai.js) returned an incomplete response
        // missing the narration fields -- not a silent request. The only
        // caller of this function that skips attemptGenerateVideoClip's own
        // "Missing original Khmer reference audio" guard is the "Resume
        // processing video" flow, which would otherwise silently deliver a
        // real paid clip with no audio and no indication anything was wrong.
        if (pending.expectedScript) throw new Error('Missing original Khmer reference audio. Use Resume processing video again, or contact support if this keeps happening.');
        return playableVideoUrl;
      }
      try {
        // Older narration uploads were accidentally given image-only ImageKit
        // transformations. Strip those parameters so already-paid resumable
        // jobs can still fetch and mux their original MP3.
        return await applyVoiceOver(
          getUntransformedImageKitVideoUrl(playableVideoUrl),
          getOriginalImageKitUrl(pending.narrationAudioUrl),
          1,
          pending.outputDuration && pending.narrationDuration
            ? { video: pending.outputDuration, audio: pending.narrationDuration }
            : undefined,
        );
      } catch (error) {
        // Preserve a preview of the already-paid clip without presenting it as
        // the finished narrated result. The saved job remains resumable.
        if (error instanceof Error) {
          (error as Error & { previewVideoUrl?: string }).previewVideoUrl = getUntransformedImageKitVideoUrl(playableVideoUrl);
        }
        throw error;
      }
    }
  }
  throw new Error('Video is still processing. Resume this same paid job again later; a new job will not be started.');
};

// Starts one Veo generation and polls until the clip is ready.
const recoverVideoStart = async (requestId: string, idToken: string) => {
  // The original server function can continue for up to five minutes after a
  // browser transport failure. Keep looking for its job id through that tail.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 3000));
    let response: Response;
    try {
      response = await fetchAiWithTimeout({ action: 'videoRecover', requestId }, AI_FETCH_TIMEOUT_MS, idToken);
    } catch {
      throw new Error('Connection lost while checking the video start. Wait a moment, then try Generate again to check this request.');
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 202) {
      if (data.status === 'not-found') {
        throw Object.assign(new Error('The video request did not reach the server. Press Generate again to retry the same request safely.'), { startNotReceived: true });
      }
      continue;
    }
    if (!response.ok) {
      const error = new Error(data.error || 'Could not check whether the video started.') as Error & { startInterrupted?: boolean };
      if (response.status === 409 && /interrupted|stopped before a job ID/i.test(error.message)) error.startInterrupted = true;
      throw error;
    }
    if (data.jobId) return data;
  }
  throw new Error('The video start is still processing. Try Generate again within a few minutes to check this request.');
};

const attemptGenerateVideoClip = async (
  prompt: string,
  images: { base64: string; mimeType: string }[],
  duration: number,
  aspectRatio: VideoAspectRatio,
  khmerSpeech?: { script: string; voiceGender: string; businessName?: string; performanceStyle?: string; deliveryStyle?: VoiceDeliveryStyle; allowScriptShortening?: boolean },
  productImageUrl?: string,
  idToken?: string,
  userId?: string,
  resumeOptions?: Pick<PendingVideoJob, 'silentRequested' | 'resumeNarration'>,
  onJobAccepted?: () => void,
): Promise<{ videoUrl: string; narrationFallbackReason?: string; imageFallbackReason?: string; pendingFingerprint: string; expectedScript?: string; outputAspectRatio: VideoAspectRatio }> => {
  if (!idToken || !userId) throw new Error('Sign in before generating a video.');
  const fingerprint = videoRequestFingerprint(prompt, images, duration, aspectRatio, khmerSpeech, resumeOptions, productImageUrl);
  let pending = readPendingVideoJobs().find((job) => job.userId === userId && job.fingerprint === fingerprint);
  // Each field is filled in independently, exactly once, the first time it
  // becomes known -- never overwritten afterward. These two fields used to be
  // updated together as a pair, so a later call that only newly supplied
  // resumeNarration could silently clobber an already-locked-in silentRequested
  // with this call's value, which is not necessarily the same job's answer.
  if (pending && resumeOptions) {
    let pendingChanged = false;
    if (pending.silentRequested === undefined && resumeOptions.silentRequested !== undefined) {
      pending.silentRequested = resumeOptions.silentRequested;
      pendingChanged = true;
    }
    if (!pending.resumeNarration && resumeOptions.resumeNarration) {
      pending.resumeNarration = resumeOptions.resumeNarration;
      pendingChanged = true;
    }
    if (pendingChanged) savePendingVideoJob(pending);
  }
  if (!pending) {
    const savedStart = readPendingVideoStarts().find((item) => item.userId === userId && item.fingerprint === fingerprint);
    const start: PendingVideoStart = savedStart || {
      fingerprint, userId, requestId: crypto.randomUUID(), createdAt: Date.now(),
      silentRequested: resumeOptions?.silentRequested,
      resumeNarration: resumeOptions?.resumeNarration,
      expectedScript: khmerSpeech?.script,
      aspectRatio,
    };
    if (!savedStart) savePendingVideoStart(start);
    else if ((!start.resumeNarration && resumeOptions?.resumeNarration)
      || (start.silentRequested === undefined && resumeOptions?.silentRequested !== undefined)
      || (!start.expectedScript && khmerSpeech?.script)) {
      if (!start.resumeNarration) start.resumeNarration = resumeOptions?.resumeNarration;
      if (start.silentRequested === undefined) start.silentRequested = resumeOptions?.silentRequested;
      if (!start.expectedScript) start.expectedScript = khmerSpeech?.script;
      start.aspectRatio ||= aspectRatio;
      savePendingVideoStart(start);
    }
    let data: any;
    if (savedStart) {
      try {
        data = await recoverVideoStart(start.requestId, idToken);
      } catch (error) {
        if ((error as Error & { startNotReceived?: boolean }).startNotReceived) {
          // Retry the exact same request ID. The server's atomic reservation
          // ensures that a delayed original submission cannot start a second
          // paid job if it eventually reaches the server.
          const response = await fetchAiWithTimeout({ action: 'videoGenerate', prompt, images, duration, aspectRatio, khmerSpeech, productImageUrl, requestId: start.requestId }, VIDEO_GENERATE_FETCH_TIMEOUT_MS, idToken);
          data = await response.json().catch(() => ({}));
          if (!response.ok) {
            if (data.code === 'VIDEO_START_NOT_SUBMITTED') {
              removePendingVideoStart(userId, fingerprint);
              throw new Error(data.error || 'No video job was started. Please try again.');
            }
            if (response.status >= 500) data = await recoverVideoStart(start.requestId, idToken);
            else throw new Error(data.error || 'Could not retry the video start.');
          }
          if (!data.jobId) data = await recoverVideoStart(start.requestId, idToken);
        } else {
          if ((error as Error & { startInterrupted?: boolean }).startInterrupted) removePendingVideoStart(userId, fingerprint);
          throw error;
        }
      }
    } else {
      let response: Response | undefined;
      try {
        response = await fetchAiWithTimeout({ action: 'videoGenerate', prompt, images, duration, aspectRatio, khmerSpeech, productImageUrl, requestId: start.requestId }, VIDEO_GENERATE_FETCH_TIMEOUT_MS, idToken);
      } catch {
        // The paid provider may have accepted the job even if the browser lost
        // the long start response. Query by request id rather than submit again.
        data = await recoverVideoStart(start.requestId, idToken);
      }
      if (response) {
        data = await response.json().catch(() => ({}));
        if (!response.ok) {
          if (data.code === 'VIDEO_START_NOT_SUBMITTED') {
            removePendingVideoStart(userId, fingerprint);
            throw new Error(data.error || 'No video job was started. Please try again.');
          }
          // Any 5xx after submission may mean the provider accepted a paid
          // job even when our API returned JSON. Recover its ID before a new
          // submission; only the server's explicit pre-submit code is safe.
          if (response.status >= 500) {
            data = await recoverVideoStart(start.requestId, idToken);
          } else {
            removePendingVideoStart(userId, fingerprint);
            throw new Error(data.error || 'Video generation failed.');
          }
        }
        if (!data.jobId) data = await recoverVideoStart(start.requestId, idToken);
      }
    }
    if (!data.jobId) throw new Error('Video provider did not return a job id.');
    pending = {
      fingerprint,
      userId,
      jobId: data.jobId,
      narrationAudioUrl: data.narrationAudioUrl || undefined,
      narrationDuration: Number(data.narrationDuration) || undefined,
      outputDuration: Number(data.outputDuration) || undefined,
      narrationFallbackReason: data.narrationFallbackReason || undefined,
      imageFallbackReason: data.imageFallbackReason || undefined,
      expectedScript: data.spokenScript || khmerSpeech?.script || undefined,
      silentRequested: start.silentRequested,
      resumeNarration: start.resumeNarration,
      aspectRatio: normalizeVideoAspectRatio(data.outputAspectRatio || aspectRatio),
      createdAt: Date.now(),
    };
    savePendingVideoJob(pending);
    removePendingVideoStart(userId, fingerprint);
  }
  if (khmerSpeech && !pending.narrationAudioUrl) throw new Error('Missing original Khmer reference audio.');
  onJobAccepted?.();
  return {
    videoUrl: await pollPendingVideoJob(pending, idToken),
    narrationFallbackReason: pending.narrationFallbackReason || undefined,
    imageFallbackReason: pending.imageFallbackReason || undefined,
    pendingFingerprint: fingerprint,
    expectedScript: pending.expectedScript || undefined,
    outputAspectRatio: normalizeVideoAspectRatio(pending.aspectRatio),
  };
};

// Do not automatically start a second paid job when polling or verification fails.
const generateVideoClip = attemptGenerateVideoClip;

interface VideoVoiceProps {
  automationRequest?: CreativeAutomationRequest | null;
  onAutomationConsumed?: (requestId: string) => void;
  onScheduleHandoff?: (request: ScheduleHandoffRequest) => void;
}

const VideoVoice: React.FC<VideoVoiceProps> = ({ automationRequest, onAutomationConsumed, onScheduleHandoff }) => {
  const { t, language } = useLanguage();
  const { user, isDemoMode } = useAuth();
  const { notify, ToastHost } = useToast();
  const [watermarking, setWatermarking] = useState(false);
  const [voiceOverEnabled, setVoiceOverEnabled] = useState(true);
  const [voiceOverText, setVoiceOverText] = useState('');
  const [addingVoiceOver, setAddingVoiceOver] = useState(false);
  const [activeTool, setActiveTool] = useState<ToolType>('video');
  const [videoPrompt, setVideoPrompt] = useState(DEFAULT_VIDEO_PROMPT);
  const [videoLanguage, setVideoLanguage] = useState<VideoNarrationLanguage>('Khmer');
  const [videoStyle, setVideoStyle] = useState<VideoStyle>('quick-demo');
  const [videoStyleTouched, setVideoStyleTouched] = useState(false);
  const [planFromPhoto, setPlanFromPhoto] = useState(true);
  const [photoPlanSummary, setPhotoPlanSummary] = useState('');
  const [voiceLanguage, setVoiceLanguage] = useState<'Khmer' | 'English'>('Khmer');
  const [generatedVoiceScript, setGeneratedVoiceScript] = useState('');
  const [voiceGender, setVoiceGender] = useState<VoiceGender>('Female');
  const [voicePersona, setVoicePersona] = useState<VoicePersona>('sreymom');
  const [voiceDeliveryStyle, setVoiceDeliveryStyle] = useState<VoiceDeliveryStyle>('conversational');
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedKhmerVoiceURI, setSelectedKhmerVoiceURI] = useState('');
  const [selectedEnglishVoiceURI, setSelectedEnglishVoiceURI] = useState('');
  const [loading, setLoading] = useState(false);
  const [generatedVideo, setGeneratedVideo] = useState<string | null>(null);
  const [generatedVideoHasSpeech, setGeneratedVideoHasSpeech] = useState(false);
  const [reviewNarrationScript, setReviewNarrationScript] = useState('');
  const [lipSyncSourceVideo, setLipSyncSourceVideo] = useState<string | null>(null);
  const [lipSyncOffsetMs, setLipSyncOffsetMs] = useState(0);
  const [lipSyncBusy, setLipSyncBusy] = useState(false);
  const [trimmingSpeechTail, setTrimmingSpeechTail] = useState(false);
  const [recoverableVideoUrl, setRecoverableVideoUrl] = useState<string | null>(null);
  const [videoNeedsReview, setVideoNeedsReview] = useState(false);
  const [performanceNeedsReview, setPerformanceNeedsReview] = useState(false);
  const [retainedClips, setRetainedClips] = useState<string[]>([]);
  const [videoVoiceQualityNotice, setVideoVoiceQualityNotice] = useState<string | null>(null);
  const [ttsText, setTtsText] = useState('');
  const [generatedAudio, setGeneratedAudio] = useState<string | null>(null);
  const [generatedAudioFormat, setGeneratedAudioFormat] = useState<'wav' | 'mp3'>('mp3');
  const [voiceFallbackMessage, setVoiceFallbackMessage] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [videoImages, setVideoImages] = useState<{ base64: string; mimeType: string }[]>([]);
  const [startingImageRejected, setStartingImageRejected] = useState(false);
  const [cropStartingImage, setCropStartingImage] = useState(false);
  const [businessProductImages, setBusinessProductImages] = useState<BusinessProductImage[]>([]);
  const [selectedProductImageId, setSelectedProductImageId] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState<number>(8);
  const [videoAspectRatio, setVideoAspectRatio] = useState<VideoAspectRatio>('16:9');
  const [generatedVideoAspectRatio, setGeneratedVideoAspectRatio] = useState<VideoAspectRatio>('16:9');
  const [captionPlatform, setCaptionPlatform] = useState<'TikTok' | 'YouTube'>('YouTube');
  const [segmentProgress, setSegmentProgress] = useState<{ current: number; total: number } | null>(null);
  const [mergingSegments, setMergingSegments] = useState(false);
  const [automationNotice, setAutomationNotice] = useState<string | null>(null);
  const [automationNoticeKind, setAutomationNoticeKind] = useState<'pending' | 'success' | 'error'>('pending');
  const [resumableVideoJob, setResumableVideoJob] = useState<PendingVideoJob | null>(null);
  const [recoverableVideoStart, setRecoverableVideoStart] = useState<PendingVideoStart | null>(null);
  const handledAutomationRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    setResumableVideoJob(user ? latestPendingVideoJob(user.uid) : null);
    setRecoverableVideoStart(user ? latestPendingVideoStart(user.uid) : null);
  }, [user]);

  // Populates the product-image picker only -- the actual generate request
  // re-reads business context fresh each time (see handleGenerateVideo) for
  // the same staleness guarantee every other field here already relies on.
  React.useEffect(() => {
    let cancelled = false;
    const loadProductImages = () => getLatestBusinessBranding(user, isDemoMode).then((branding) => {
      if (!cancelled) setBusinessProductImages(branding.productImages);
    });
    void loadProductImages();
    window.addEventListener('business-profile-updated', loadProductImages);
    return () => {
      cancelled = true;
      window.removeEventListener('business-profile-updated', loadProductImages);
    };
  }, [user, isDemoMode]);

  const videoHistory = useGenerationHistory(user, isDemoMode, 'video');
  const restoreVideoHistory = (entry: GenerationHistoryEntry) => {
    const payload = (entry.payload || {}) as Record<string, unknown>;
    if (typeof payload.prompt === 'string') setVideoPrompt(payload.prompt);
    if (payload.videoLanguage === 'Khmer' || payload.videoLanguage === 'English' || payload.videoLanguage === 'Both') setVideoLanguage(payload.videoLanguage);
    if (VIDEO_STYLES.some((style) => style.id === payload.videoStyle)) {
      setVideoStyle(payload.videoStyle as VideoStyle);
      setVideoStyleTouched(true);
    }
    if (typeof payload.voiceOverText === 'string') setVoiceOverText(payload.voiceOverText);
    if (payload.voiceGender === 'Male' || payload.voiceGender === 'Female') setVoiceGender(payload.voiceGender);
    if (payload.voicePersona === 'sreymom' || payload.voicePersona === 'piseth') setVoicePersona(payload.voicePersona);
    setVideoDuration(8);
    const restoredRatio = normalizeVideoAspectRatio(payload.videoAspectRatio);
    setVideoAspectRatio(restoredRatio);
    setGeneratedVideoAspectRatio(restoredRatio);
    setCaptionPlatform(restoredRatio === '9:16' ? 'TikTok' : 'YouTube');
    setActiveTool('video');
    setRecoverableVideoUrl(null);
    setTiktokPublishResult(null);
    setTiktokStatusError('');
    setVideoNeedsReview(false);
    setPerformanceNeedsReview(false);
    setVideoVoiceQualityNotice(null);
    setStartingImageRejected(false);
    setLipSyncSourceVideo(typeof payload.lipSyncSourceVideo === 'string' && /^https:\/\//.test(payload.lipSyncSourceVideo)
      ? payload.lipSyncSourceVideo : null);
    setLipSyncOffsetMs(typeof payload.lipSyncOffsetMs === 'number' && Math.abs(payload.lipSyncOffsetMs) <= 1000
      ? payload.lipSyncOffsetMs : 0);
    setGeneratedVideoHasSpeech(payload.hasSpeech === true || Boolean(String(payload.voiceOverText || '').trim()));
    if (entry.mediaUrl) setGeneratedVideo(normalizeImageKitVideoUrl(entry.mediaUrl));
  };
  const deleteVideoHistory = (id: string) => { void deleteGenerationHistory({ user, isDemoMode, type: 'video', id }); };

  const [aiCaption, setAiCaption] = useState('');
  const [captionLanguage, setCaptionLanguage] = useState<'Khmer' | 'English'>('Khmer');
  const [isGeneratingCaption, setIsGeneratingCaption] = useState(false);
  const captionProfileVersionRef = React.useRef(0);

  React.useEffect(() => {
    const clearPreviousProfileCaption = () => {
      captionProfileVersionRef.current += 1;
      setAiCaption('');
      setIsGeneratingCaption(false);
    };
    window.addEventListener('business-profile-updated', clearPreviousProfileCaption);
    return () => window.removeEventListener('business-profile-updated', clearPreviousProfileCaption);
  }, []);
  const [isPostingTikTok, setIsPostingTikTok] = useState(false);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [tiktokUser, setTiktokUser] = useState<any>(null);
  const [tiktokCreator, setTiktokCreator] = useState<TikTokCreatorInfo | null>(null);
  const [tiktokCreatorError, setTiktokCreatorError] = useState('');
  const [tiktokCreatorLoading, setTiktokCreatorLoading] = useState(false);
  const [tiktokCreatorRefresh, setTiktokCreatorRefresh] = useState(0);
  const [tiktokPrivacy, setTiktokPrivacy] = useState('');
  const [tiktokAllowComment, setTiktokAllowComment] = useState(false);
  const [tiktokAllowDuet, setTiktokAllowDuet] = useState(false);
  const [tiktokAllowStitch, setTiktokAllowStitch] = useState(false);
  const [tiktokCommercial, setTiktokCommercial] = useState(false);
  const [tiktokOwnBrand, setTiktokOwnBrand] = useState(false);
  const [tiktokBrandedContent, setTiktokBrandedContent] = useState(false);
  const [tiktokConsent, setTiktokConsent] = useState(false);
  const [tiktokVideoSeconds, setTiktokVideoSeconds] = useState<number | null>(null);
  const [tiktokPublishResult, setTiktokPublishResult] = useState<{ publishId: string; status: string; failReason: string | null } | null>(null);
  const [tiktokStatusError, setTiktokStatusError] = useState('');
  const [tiktokStatusRefresh, setTiktokStatusRefresh] = useState(0);

  React.useEffect(() => { setTiktokVideoSeconds(null); }, [generatedVideo]);

  React.useEffect(() => {
    setTiktokCreator(null);
    setTiktokCreatorError('');
    setTiktokPrivacy('');
    setTiktokConsent(false);
    if (!tiktokUser || !user) return;
    let cancelled = false;
    setTiktokCreatorLoading(true);
    void (async () => {
      try {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/tiktok/publish?action=creatorInfo', { headers: { Authorization: `Bearer ${idToken}` } });
        const data = await response.json();
        if (!response.ok || !data.creator) throw new Error(data.error?.code === 'scope_not_authorized'
          ? 'TikTok has not granted video.publish to this connection. Enable that scope in TikTok Developer Portal, then reconnect TikTok.'
          : data.error?.message || 'Could not load TikTok posting settings.');
        if (!cancelled) setTiktokCreator(data.creator);
      } catch (error: any) {
        if (!cancelled) setTiktokCreatorError(error?.message || 'Could not load TikTok posting settings.');
      } finally {
        if (!cancelled) setTiktokCreatorLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [tiktokUser?.open_id, user?.uid, tiktokCreatorRefresh]);

  const voicePersonas = {
    sreymom: {
      id: 'sreymom' as VoicePersona,
      gender: 'Female' as VoiceGender,
      name: 'ស្រីមុំ',
      englishName: 'Sreymom',
      description: language === 'km'
        ? 'សំឡេងស្រីកក់ក្ដៅ ស្និទ្ធស្នាល លឿនសមរម្យ សម្រាប់លក់ផលិតផល និងបកស្រាយ។'
        : 'Warm, friendly female voice with natural marketing energy.',
      openRouterVoice: 'nova',
      browserRate: 1.82,
      browserPitch: 1.08,
      style: 'Sreymom persona: real Cambodian female creator voice, warm, friendly and confident. Use a natural everyday social-video pace with complete Khmer consonants, vowels, syllables and word endings, at most one brief clause-boundary pause and spontaneous human intonation. Keep neighboring words distinct. Sound like a real person talking directly to a customer, never measured, breathy, robotic or like an announcer.',
    },
    piseth: {
      id: 'piseth' as VoicePersona,
      gender: 'Male' as VoiceGender,
      name: 'ពិសិដ្ឋ',
      englishName: 'Piseth',
      description: language === 'km'
        ? 'សំឡេងប្រុសជឿជាក់ ស្ងប់ និងច្បាស់ សម្រាប់ពន្យល់ ឬប្រកាសមាតិកា។'
        : 'Confident, calm male voice with clear creator-style delivery.',
      openRouterVoice: 'onyx',
      browserRate: 1.78,
      browserPitch: 0.9,
      style: 'Piseth persona: real Cambodian male creator voice, confident, warm and emotionally grounded. Use a natural everyday social-video pace with complete Khmer consonants, vowels, syllables and word endings, at most one brief clause-boundary pause and spontaneous human emphasis. Keep neighboring words distinct. Sound like a real person presenting useful advice, never measured, muffled, robotic or like an announcer.',
    },
  };

  // See the matching comment in PosterGen.tsx: VideoVoice also stays mounted for
  // the app's entire lifetime (App.tsx keeps it alive via CSS visibility across
  // tab switches), so a logo cached once at mount would go stale for the rest of
  // the session the moment the user saves a *new* logo in Business Profile.
  // Fetching fresh right before each watermark call keeps it always current.
  React.useEffect(() => {
    if (!('speechSynthesis' in window)) return;

    const loadBrowserVoices = () => {
      setBrowserVoices(window.speechSynthesis.getVoices());
    };

    loadBrowserVoices();
    window.speechSynthesis.onvoiceschanged = loadBrowserVoices;

    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    setTiktokUser(null);
    const refreshTikTokUser = async () => {
      if (!user) return;
      try {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/tiktok/me', { headers: { Authorization: `Bearer ${idToken}` } });
        const data = await response.json();
        if (!cancelled) setTiktokUser(response.ok && !data.error ? data : null);
      } catch (error) {
        if (!cancelled) setTiktokUser(null);
      }
    };
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'TIKTOK_AUTH_SUCCESS') {
        setIsAuthenticating(false);
        void refreshTikTokUser();
      }
    };
    window.addEventListener('message', handleMessage);
    void refreshTikTokUser();

    return () => { cancelled = true; window.removeEventListener('message', handleMessage); };
  }, [user?.uid]);

  const selectVideoPlatform = (platform: 'TikTok' | 'YouTube') => {
    if (captionPlatform !== platform) setAiCaption('');
    setCaptionPlatform(platform);
    setVideoAspectRatio(platform === 'YouTube' ? '16:9' : '9:16');
  };

  const generateCaptionForPlatform = async (platform: 'TikTok' | 'YouTube') => {
    if (!videoPrompt) return '';
    const profileVersion = captionProfileVersionRef.current;
    setCaptionPlatform(platform);
    setIsGeneratingCaption(true);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      const response = await fetchAiWithTimeout({
        action: 'videoCaption',
        prompt: videoPrompt,
        language: captionLanguage,
        platform,
        businessContext,
      });
      const data = await response.json();
      if (profileVersion !== captionProfileVersionRef.current) return '';
      if (!response.ok) throw new Error(data.error || 'Failed to generate caption.');
      const generatedCaption = String(data.text || '').trim();
      setAiCaption(generatedCaption);
      return generatedCaption;
    } catch (error) {
      if (profileVersion !== captionProfileVersionRef.current) return '';
      console.error("Caption error:", error);
      notify("Failed to generate caption.", 'error');
      return '';
    } finally {
      if (profileVersion === captionProfileVersionRef.current) setIsGeneratingCaption(false);
    }
  };

  const handleGenerateCaption = () => generateCaptionForPlatform(captionPlatform);

  const handlePrepareYouTubeVideo = async () => {
    if (generatedVideoAspectRatio !== '16:9') {
      // This action used to show an error while leaving the old portrait result
      // on screen, which made "Prepare YouTube 16:9" look like a broken format
      // converter. Make the action literal instead: select YouTube and start a
      // new paid generation with an explicit override, so an asynchronous React
      // state update can never leak the previous 9:16 choice into the request.
      selectVideoPlatform('YouTube');
      await handleGenerateVideo(undefined, undefined, undefined, undefined, '16:9');
      return;
    }
    if (videoNeedsReview || performanceNeedsReview) {
      handleScheduleThisVideo('YOUTUBE');
      return;
    }
    const existingCaption = captionPlatform === 'YouTube' ? aiCaption.trim() : '';
    if (!existingCaption && !videoPrompt.trim()) {
      notify(language === 'km'
        ? 'សូមសរសេរអត្ថបទសម្រាប់វីដេអូ ឬចំណងជើងផ្ទាល់ ដើម្បីរៀបចំសម្រាប់ YouTube។'
        : 'Add a video prompt or type a caption first so this can be prepared for YouTube.', 'error');
      return;
    }
    const youtubeCopy = existingCaption || await generateCaptionForPlatform('YouTube');
    if (youtubeCopy) handleScheduleThisVideo('YOUTUBE', youtubeCopy);
  };

  const handleTikTokAuth = async () => {
    if (isAuthenticating) {
      setIsAuthenticating(false);
      return;
    }
    const popup = window.open('about:blank', 'tiktokAuth', 'width=600,height=700');
    if (!popup) {
      notify(t('allowPopups'), 'error');
      return;
    }
    
    setIsAuthenticating(true);
    const timeout = setTimeout(() => setIsAuthenticating(false), 10000);

    try {
      if (!user) throw new Error('Sign in to connect TikTok.');
      const res = await fetch('/api/auth/tiktok', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const data = await res.json();
      if (data.url) {
        popup.location.href = data.url;
      } else {
        popup.close();
        notify("Failed to get auth URL", 'error');
        clearTimeout(timeout);
        setIsAuthenticating(false);
      }
    } catch (err) {
      popup.close();
      console.error("Auth error", err);
      notify(t('authError'), 'error');
      clearTimeout(timeout);
      setIsAuthenticating(false);
    }
  };

  const handlePostToTikTok = async (videoUrl: string) => {
    if (videoNeedsReview || performanceNeedsReview) return;
    if (tiktokPublishResult && tiktokPublishResult.status !== 'FAILED') return;
    if (!aiCaption) {
      notify("Please generate or write a caption first.", 'error');
      return;
    }
    if (!directPostReady) {
      notify('Choose TikTok privacy and consent after the account settings and video duration load.', 'error');
      return;
    }
    setIsPostingTikTok(true);
    try {
      const idToken = user ? await user.getIdToken().catch(() => null) : null;
      const res = await fetch('/api/tiktok/publish', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          videoUrl, title: aiCaption, mode: 'direct',
          directPostOptions: {
            privacyLevel: tiktokPrivacy,
            durationSeconds: tiktokVideoSeconds,
            allowComment: tiktokAllowComment,
            allowDuet: tiktokAllowDuet,
            allowStitch: tiktokAllowStitch,
            commercialDisclosure: tiktokCommercial,
            ownBrand: tiktokOwnBrand,
            brandedContent: tiktokBrandedContent,
            consent: tiktokConsent,
          },
        })
      });
      const data = await res.json();
      if (res.ok && data.mode === 'direct' && data.publishId) {
        setTiktokPublishResult({ publishId: data.publishId, status: 'PROCESSING_UPLOAD', failReason: null });
        setTiktokStatusError('');
        notify(data.message || t('postedToTiktok'), 'success');
      } else {
        throw Object.assign(new Error(data.error?.code === 'scope_not_authorized'
          ? 'TikTok has not granted video.publish to this connection. Reconnect TikTok after enabling that scope.'
          : res.ok ? 'TikTok did not confirm a Direct Post. Check TikTok before trying again.' : data.error?.message || 'Publishing failed'), {
          code: data.error?.code,
        });
      }
    } catch (error: any) {
      const auditHint = error?.code === 'unaudited_client_can_only_post_to_private_accounts'
          ? '\n\nTikTok requires the creator account itself to be private until this app passes audit. Choosing "Only me" for the video is not enough. Set the account to private in TikTok and try again.'
          : /integration guidelines|unaudited|private account/i.test(error.message || '')
            ? '\n\nTikTok rejected Direct Post under the current account or app restrictions.'
            : '';
      notify(`${t('postFailed')}: ${error.message}${auditHint}`, 'error');
    } finally {
      setIsPostingTikTok(false);
    }
  };

  React.useEffect(() => {
    const publishId = tiktokPublishResult?.publishId;
    if (!publishId || !user) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const idToken = await user.getIdToken();
        const response = await fetch(`/api/tiktok/publish?action=status&publishId=${encodeURIComponent(publishId)}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error?.message || 'Could not check TikTok post status.');
        if (cancelled) return;
        setTiktokPublishResult((current) => current?.publishId === publishId
          ? { ...current, status: data.status, failReason: data.failReason || null }
          : current);
        setTiktokStatusError('');
        if (['PUBLISH_COMPLETE', 'SEND_TO_USER_INBOX', 'FAILED'].includes(data.status)) return;
      } catch (error) {
        if (!cancelled) setTiktokStatusError(error instanceof Error ? error.message : 'Could not check TikTok post status.');
        return;
      }
      if (!cancelled && ++attempts < 18) timer = setTimeout(poll, 10_000);
    };
    timer = setTimeout(poll, 3_000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [tiktokPublishResult?.publishId, tiktokStatusRefresh, user?.uid]);

  const tiktokDisplayName = tiktokUser?.display_name || tiktokUser?.username || tiktokUser?.open_id || 'TikTok user';
  const directPostReady = Boolean(
    tiktokCreator && tiktokPrivacy && tiktokCreator.privacy_level_options.includes(tiktokPrivacy)
    && tiktokConsent && tiktokVideoSeconds && tiktokVideoSeconds > 0
    && (!tiktokCreator.max_video_post_duration_sec || tiktokVideoSeconds <= tiktokCreator.max_video_post_duration_sec)
    && (!tiktokCommercial || tiktokOwnBrand || tiktokBrandedContent)
    && !(tiktokBrandedContent && tiktokPrivacy === 'SELF_ONLY')
  );

  const handleOpenKeySelector = async () => {
    if (typeof window !== 'undefined' && (window as any).aistudio) {
      await (window as any).aistudio.openSelectKey();
      setNeedsApiKey(false);
    }
  };

  const handleResumeVideo = async () => {
    if (!user || (!resumableVideoJob && !recoverableVideoStart) || loading || audioLoading) return;
    setLoading(true);
    setGeneratedVideo(null);
    setTiktokPublishResult(null);
    setTiktokStatusError('');
    setGeneratedVideoHasSpeech(false);
    setLipSyncSourceVideo(null);
    setLipSyncOffsetMs(0);
    setRecoverableVideoUrl(null);
    setVideoNeedsReview(false);
    setRetainedClips([]);
    setVideoVoiceQualityNotice(null);
    try {
      const [idToken, businessContext] = await Promise.all([
        user.getIdToken(),
        getLatestBusinessBranding(user, isDemoMode),
        resetFFmpeg(),
      ]);
      let currentJob = resumableVideoJob;
      if (!currentJob && recoverableVideoStart) {
        let data: any;
        try {
          data = await recoverVideoStart(recoverableVideoStart.requestId, idToken);
        } catch (error) {
          if ((error as Error & { startInterrupted?: boolean }).startInterrupted) {
            removePendingVideoStart(user.uid, recoverableVideoStart.fingerprint);
            setRecoverableVideoStart(null);
          }
          throw error;
        }
        currentJob = {
          fingerprint: recoverableVideoStart.fingerprint,
          userId: user.uid,
          jobId: data.jobId,
          narrationAudioUrl: data.narrationAudioUrl || undefined,
          narrationDuration: Number(data.narrationDuration) || undefined,
          outputDuration: Number(data.outputDuration) || undefined,
          imageFallbackReason: data.imageFallbackReason || undefined,
          ...videoOptionsFromRecoveredStart(recoverableVideoStart, data),
          aspectRatio: normalizeVideoAspectRatio(data.outputAspectRatio || recoverableVideoStart.aspectRatio),
          createdAt: Date.now(),
        };
        savePendingVideoJob(currentJob);
        removePendingVideoStart(user.uid, recoverableVideoStart.fingerprint);
        setRecoverableVideoStart(null);
        setResumableVideoJob(currentJob);
      }
      if (!currentJob) throw new Error('No saved video job was found.');
      let video = await pollPendingVideoJob(currentJob, idToken);
      if (currentJob.resumeNarration) {
        const narration = currentJob.resumeNarration;
        let audioUrl = narration.audioUrl;
        if (!audioUrl) {
          // Jobs created before narration preflight have no saved audio URL.
          const ttsResponse = await fetchAiWithTimeout({
            action: 'ttsGenerate',
            input: narration.text,
            voice: narration.voice,
            languageHint: narration.languageHint,
            strictVoiceLanguage: true,
            performanceStyle: narration.performanceStyle,
            deliveryStyle: narration.deliveryStyle,
          }, TTS_FETCH_TIMEOUT_MS);
          const ttsData = await ttsResponse.json();
          if (!ttsResponse.ok || !ttsData.audioUrl) throw new Error(ttsData.error || 'Could not restore video narration.');
          audioUrl = ttsData.audioUrl;
        }
        video = await applyVoiceOver(video, audioUrl, 1,
          narration.duration && currentJob.outputDuration
            ? { audio: narration.duration, video: currentJob.outputDuration }
            : undefined);
      }
      let speechNeedsReview = false;
      if (currentJob.expectedScript) {
        try {
          await verifyClipSpeech(video, currentJob.expectedScript);
        } catch (verificationError) {
          console.warn('Resumed video speech needs manual review:', verificationError);
          speechNeedsReview = true;
        }
      }
      if (businessContext.logoDataUrl) {
        setWatermarking(true);
        try {
          video = await overlayLogoOnVideo(video, businessContext.logoDataUrl);
        } catch (watermarkError) {
          console.error('Logo watermark step failed for resumed video:', watermarkError);
        } finally {
          setWatermarking(false);
        }
      }
      if (currentJob.silentRequested) video = await removeVideoAudio(video);
      video = await uploadVideoDirectly(video, idToken);
      const resumedAspectRatio = normalizeVideoAspectRatio(currentJob.aspectRatio);
      setGeneratedVideoAspectRatio(resumedAspectRatio);
      setVideoAspectRatio(resumedAspectRatio);
      setCaptionPlatform(resumedAspectRatio === '16:9' ? 'YouTube' : 'TikTok');
      setGeneratedVideo(video);
      setGeneratedVideoHasSpeech(Boolean(currentJob.expectedScript || currentJob.resumeNarration));
      setReviewNarrationScript(currentJob.expectedScript || currentJob.resumeNarration?.text || '');
      setVideoNeedsReview(speechNeedsReview);
      setPerformanceNeedsReview(Boolean(currentJob.expectedScript));
      if (speechNeedsReview) {
        setVideoVoiceQualityNotice(language === 'km'
          ? 'វីដេអូបានបញ្ចប់ ប៉ុន្តែសំឡេងត្រូវការពិនិត្យដោយដៃមុនផ្សព្វផ្សាយ។'
          : 'The video completed, but its speech needs manual review before publishing.');
      }
      if (currentJob.imageFallbackReason) {
        setVideoVoiceQualityNotice((current) => [current, presenterImageFallbackNotice(language, currentJob.imageFallbackReason)].filter(Boolean).join(' '));
      }
      try {
        const narrationText = currentJob.expectedScript || currentJob.resumeNarration?.text || '';
        await saveGenerationHistory({
          user, isDemoMode, type: 'video',
          title: (narrationText || 'Recovered video').slice(0, 200),
          summary: narrationText || undefined,
          mediaUrl: video,
          mediaType: 'video',
          payload: {
            voiceOverText: narrationText,
            videoAspectRatio: resumedAspectRatio,
            ...(typeof currentJob.outputDuration === 'number' && Number.isFinite(currentJob.outputDuration) && currentJob.outputDuration > 0
              ? { videoDuration: currentJob.outputDuration }
              : {}),
            hasSpeech: Boolean(narrationText),
          },
        });
      } catch (historyError) {
        console.error('Could not save resumed video history:', historyError);
      }
      removePendingVideoJob(user.uid, currentJob.fingerprint);
      setResumableVideoJob(null);
      notify(language === 'km' ? 'បានបន្ត និងបញ្ចប់វីដេអូដោយជោគជ័យ។' : 'The existing video job was resumed and completed.', 'success');
    } catch (error: any) {
      if (typeof error?.previewVideoUrl === 'string') {
        setRecoverableVideoUrl(error.previewVideoUrl);
        setGeneratedVideoAspectRatio(normalizeVideoAspectRatio(resumableVideoJob?.aspectRatio));
      }
      notify(error?.message || 'Could not resume the video job.', 'error');
    } finally {
      setWatermarking(false);
      setLoading(false);
      setResumableVideoJob(latestPendingVideoJob(user.uid));
      setRecoverableVideoStart(latestPendingVideoStart(user.uid));
    }
  };

  const handleGenerateVideo = async (
    promptOverride?: string,
    languageOverride?: VideoNarrationLanguage,
    voiceOverTextOverride?: string,
    durationOverride?: number,
    aspectRatioOverride?: VideoAspectRatio,
    voiceGenderOverride?: VoiceGender,
    performanceStyleOverride?: string,
    allowScriptShorteningOverride?: boolean,
    narrationWantedOverride?: boolean,
  ) => {
    // A second call while one is already running would call resetFFmpeg() (which
    // terminates the shared ffmpeg.wasm singleton) out from under the first call's
    // still-in-flight exec/writeFile/readFile calls, corrupting or crashing it with
    // confusing low-level ffmpeg errors instead of just being a no-op.
    if (loading || audioLoading) return;
    const promptText = typeof promptOverride === 'string' ? promptOverride.trim() : videoPrompt.trim();
    const generationLanguage = languageOverride || videoLanguage;
    // An automated request can override the format selected in the generator.
    // Manual requests use the visible platform choice, including restored jobs.
    const generationAspectRatio: VideoAspectRatio = aspectRatioOverride || videoAspectRatio;
    const generationVoiceGender = voiceGenderOverride || voiceGender;
    const generationVoicePersona: VoicePersona = generationVoiceGender === 'Male' ? 'piseth' : 'sreymom';
    const generationDeliveryStyle: VoiceDeliveryStyle = voiceDeliveryStyle;
    const generationPerformanceStyle = performanceStyleOverride?.trim()
      || (voiceDeliveryStyle === 'news' ? NEWS_DELIVERY_DIRECTION : voicePersonas[generationVoicePersona].style);
    setVideoAspectRatio(generationAspectRatio);
    setCaptionPlatform(generationAspectRatio === '9:16' ? 'TikTok' : 'YouTube');
    setGeneratedVideoAspectRatio(generationAspectRatio);
    // An automation handoff carries its own narration choice. React has not
    // applied setVoiceOverEnabled() from the effect yet when this call begins.
    const narrationRequested = typeof narrationWantedOverride === 'boolean'
      ? narrationWantedOverride
      : typeof voiceOverTextOverride === 'string'
        ? Boolean(voiceOverTextOverride.trim())
        : voiceOverEnabled;
    let voiceOverContent = (typeof voiceOverTextOverride === 'string' ? voiceOverTextOverride : (narrationRequested ? voiceOverText : '')).trim();
    const requestedClipDuration = VIDEO_LENGTH_OPTIONS.includes(durationOverride as typeof VIDEO_LENGTH_OPTIONS[number]) ? durationOverride! : videoDuration;
    let generatedNarration = false;
    if (!promptText && !videoImages.length) return;
    if (videoImages.reduce((total, image) => total + image.base64.length, 0) > MAX_VIDEO_IMAGE_BASE64_CHARS) {
      notify(language === 'km'
        ? 'រូបទាំងអស់ធំពេកសម្រាប់ការបង្កើតវីដេអូមួយ។ សូមជ្រើសរូបតូចជាងនេះ ឬប្រើរូបតិចជាងមុន។'
        : 'These images are too large for one video request. Choose smaller images or use fewer photos.', 'error');
      return;
    }

    setLoading(true);
    setGeneratedVideo(null);
    setTiktokPublishResult(null);
    setTiktokStatusError('');
    setGeneratedVideoHasSpeech(false);
    setLipSyncSourceVideo(null);
    setLipSyncOffsetMs(0);
    setRecoverableVideoUrl(null);
    setVideoNeedsReview(false);
    setPerformanceNeedsReview(false);
    setRetainedClips([]);
    setVideoVoiceQualityNotice(null);
    setSegmentProgress(null);
    setStartingImageRejected(false);
    setMergingSegments(false);
    let usedKhmerVoiceFallback = false;
    let imageFallbackReason = '';
    let lastGeneratedClip: string | null = null;
    const clipUrls: string[] = [];
    const completedJobFingerprints: string[] = [];
    try {
      if (!user) throw new Error('Sign in before generating a video.');
      // Branding is a remote read while resetFFmpeg only prepares local browser
      // state, so doing both together shortens startup without changing output.
      const [businessContext, idToken] = await Promise.all([
        getLatestBusinessBranding(user, isDemoMode),
        user.getIdToken(),
        resetFFmpeg(),
      ]);
      const photoPlan: PhotoVideoPlan | null = videoImages.length && planFromPhoto
        ? await (async () => {
          const response = await fetchAiWithTimeout({ action: 'videoPhotoPlan', images: videoImages,
            brief: promptText === DEFAULT_VIDEO_PROMPT ? '' : promptText,
            duration: requestedClipDuration, voiceGender: generationVoiceGender,
            stylePreference: videoStyleTouched ? videoStyle : 'auto',
            businessContext: { businessName: businessContext.businessName, keyOffer: businessContext.keyOffer,
              businessDescription: businessContext.businessDescription, targetAudience: businessContext.targetAudience } }, AI_FETCH_TIMEOUT_MS, idToken);
          const data = await response.json().catch(() => ({}));
          if (!response.ok || !data.visualBrief || !data.narrationBrief) throw new Error(data.error || 'Could not plan a video from these photos.');
          return data as PhotoVideoPlan;
        })()
        : null;
      if (photoPlan) setPhotoPlanSummary(photoPlan.photoSummary);
      else setPhotoPlanSummary('');
      const enhancedVideoPromptPromise = photoPlan
        ? Promise.resolve(photoPlan.visualBrief)
        : expandCreativeBrief({
          brief: promptText, mode: 'video',
          look: VIDEO_STYLES.find((style) => style.id === videoStyle)?.direction || VIDEO_STYLES[0].direction,
          constraints: `If a person speaks, the only speaker is ${generationVoiceGender === 'Male' ? 'male' : 'female'}, matching the selected voice. Do not invent a spoken line or change the product.`,
          user, isDemoMode, businessContext,
          referenceImageDataUrl: videoImages[0] ? `data:${videoImages[0].mimeType};base64,${videoImages[0].base64}` : '',
        });
      // Resolved from this fresh read, not the mount-cached picker list, for
      // the same staleness guarantee every other business-context field here
      // already relies on. Automation-triggered calls never set
      // selectedProductImageId (see resolveAutomationProductImageUrl), so they
      // fall back to a text-match against the request's own prompt.
      const selectedProductImageUrl = selectedProductImageId
        ? businessContext.productImages.find((image) => image.id === selectedProductImageId)?.imageUrl
        : resolveAutomationProductImageUrl(promptText, businessContext.productImages);
      if (!voiceOverContent && narrationRequested && voiceOverTextOverride === undefined) {
        voiceOverContent = extractVideoDialogue(promptText).script;
      }
      if (narrationRequested && !voiceOverContent
        && (narrationWantedOverride === true || !wantsSilentVideo(promptText))) {
        const narrationVisual = photoPlan
          ? `${photoPlan.narrationBrief}\nVisible photo facts: ${photoPlan.photoSummary}\nVisual sequence: ${photoPlan.visualBrief}`
          : videoImages.length ? await enhancedVideoPromptPromise : promptText;
        const response = await fetchAiWithTimeout({ action: 'videoNarration', prompt: narrationVisual || 'Product introduction', duration: requestedClipDuration, language: generationLanguage, businessContext });
        const data = await response.json();
        if (!response.ok || !data.text) throw new Error(data.error || 'Could not prepare video narration.');
        voiceOverContent = data.text;
        generatedNarration = true;
        setVoiceOverText(data.text);
      }
      const silentRequested = !narrationRequested || (voiceOverTextOverride === undefined && wantsSilentVideo(promptText));
      if (silentRequested) voiceOverContent = '';
      if (!silentRequested && generationLanguage === 'Both'
        && (!/[\u1780-\u17ff]/u.test(voiceOverContent) || !/[A-Za-z]/u.test(voiceOverContent))) {
        throw new Error('For Both languages, write a short narration line containing Khmer and English before generating.');
      }
      // The scene-description language is independent of the spoken script.
      // Agent commands are often in English while requesting Khmer speech.
      const nativeKhmerSpeech = !silentRequested && /[\u1780-\u17ff]/u.test(voiceOverContent);
      const narrationPersona = voicePersonas[generationVoicePersona];
      const resumeNarration = voiceOverContent && !nativeKhmerSpeech
        ? {
          text: voiceOverContent,
          voice: narrationPersona.openRouterVoice,
          languageHint: 'English' as const,
          performanceStyle: generationDeliveryStyle === 'news' ? NEWS_DELIVERY_DIRECTION
            : `${narrationPersona.style} Read the exact provided text like you are speaking in a real conversation, not reading a script. Use human emotion, natural rhythm, clear consonants, natural pacing. Avoid robotic or AI narration.`,
          deliveryStyle: generationDeliveryStyle,
          audioUrl: undefined as string | undefined,
          duration: undefined as number | undefined,
        }
        : undefined;
      const audioDirection = nativeKhmerSpeech ? 'Khmer/Cambodian context. '
        : (voiceOverContent ? 'Visual footage only. No speech or dialogue; narration is added separately. ' : '');
      const chosenStyle = photoPlan && !videoStyleTouched ? photoPlan.styleId : videoStyle;
      const styleDirection = VIDEO_STYLES.find((style) => style.id === chosenStyle)?.direction || VIDEO_STYLES[0].direction;
      const illustratedVideo = /(?:cute polished 3D cartoon|modern flat vector illustration|បែបតុក្កតា 3D|បែបគំនូរវ៉ិចទ័រ)/i.test(promptText);
      const futuristicVideo = /futuristic|high.tech|hologra|cyberpunk|neon|sci.fi/i.test(promptText);
      const expandedVideoPrompt = await enhancedVideoPromptPromise;
      const videoBusinessFacts = [businessContext.businessCategory, businessContext.businessDescription, businessContext.keyOffer, businessContext.targetAudience].filter(Boolean).join('; ');
      const prompt = `${audioDirection}${expandedVideoPrompt || 'Create a realistic short marketing video from the uploaded reference image.'}\n${photoPlan ? `PHOTO-DIRECTED ACTIONS IN ORDER: ${photoPlan.sceneBeats.map((beat, index) => `${index + 1}. ${beat}`).join(' ')}\n` : ''}${videoImages.length ? 'UPLOADED PHOTO LOCK: Start from the first user photo. Keep its main product or subject, packaging, clothing, recognizable colors and setting consistent throughout. Animate the real subject with two or three plausible actions; do not replace it with a generic product, unrelated person or different location. Use later photos as supporting references when supplied. ' : ''}VIDEO STYLE: ${styleDirection} ${illustratedVideo ? 'Honor the selected illustrated look and use crisp transitions.' : futuristicVideo ? 'Use real people and spaces with cinematic dusk or night lighting, rich color, believable holographic effects, and quick purposeful transitions.' : 'Use photorealistic environments, balanced daylight, natural shadows, and quick purposeful transitions.'} The clip is ${requestedClipDuration} seconds. Preserve the exact subject, product, action, people, and setting requested above; the selected style changes presentation, not the brief. Start the main action in the first half-second. Show two or three distinct, relevant actions with brisk natural movement and a clear ${photoPlan ? 'subject' : 'product or subject'} reveal. ${photoPlan ? 'Use narration as an off-camera voice-over unless the already photographed person naturally matches the selected narrator; never add a new talking presenter or force mismatched lip-sync.' : `If a presenter speaks, show a ${generationVoiceGender === 'Male' ? 'male' : 'female'} presenter matching the chosen voice, with natural facial reactions that follow the meaning of each spoken clause.`} Time each gesture or task step to the related clause; keep the face engaged and the hands purposeful between phrases. Avoid slow camera pushes, held poses, repeated gestures and empty ending time.${businessContext.businessName ? `\nThis marketing asset represents ${businessContext.businessName}. Do not render its name as AI-generated text; the app applies the saved logo afterward.` : ''}${videoBusinessFacts ? `\nSaved business facts: ${videoBusinessFacts}. Use these only when relevant to the user's requested subject. Show the actual industry's work or offering; do not substitute a generic retail product or cafe.` : ''}`;
      const segments = getVideoSegments(requestedClipDuration);
      // Preserve manual speech exactly; the server measures the actual TTS
      // duration and rejects a line that cannot fit before a paid video job.
      const spokenSegments = nativeKhmerSpeech && voiceOverContent
        ? (segments.length === 1 ? [voiceOverContent] : splitKhmerScript(voiceOverContent, segments))
        : null;
      if (resumeNarration) {
        const fingerprint = videoRequestFingerprint(
          prompt, videoImages, segments[0], generationAspectRatio, undefined,
          { silentRequested, resumeNarration },
        );
        const savedNarration = readPendingVideoJobs().find((job) => job.userId === user.uid && job.fingerprint === fingerprint)?.resumeNarration
          || readPendingVideoStarts().find((start) => start.userId === user.uid && start.fingerprint === fingerprint)?.resumeNarration;
        if (savedNarration?.audioUrl && savedNarration.duration) {
          resumeNarration.audioUrl = savedNarration.audioUrl;
          resumeNarration.duration = savedNarration.duration;
        }
      }
      if (resumeNarration && !resumeNarration.audioUrl) {
        // Generate and measure the actual track before any paid video request.
        // A word-count estimate cannot reliably predict the TTS delivery time.
        const ttsResponse = await fetchAiWithTimeout({
          action: 'ttsGenerate',
          input: resumeNarration.text,
          voice: resumeNarration.voice,
          languageHint: resumeNarration.languageHint,
          strictVoiceLanguage: true,
          performanceStyle: resumeNarration.performanceStyle,
          deliveryStyle: resumeNarration.deliveryStyle,
        }, TTS_FETCH_TIMEOUT_MS);
        const ttsData = await ttsResponse.json().catch(() => ({}));
        if (!ttsResponse.ok || !ttsData.audioUrl) throw new Error(ttsData.error || 'Could not prepare video narration.');
        const narrationDuration = await measureNarrationDuration(ttsData.audioUrl);
        if (narrationDuration > requestedClipDuration + 0.1) {
          throw new Error(`Narration is ${narrationDuration.toFixed(1)} seconds, longer than the ${requestedClipDuration}-second video. Shorten the script before generating.`);
        }
        resumeNarration.duration = narrationDuration;
        resumeNarration.audioUrl = await uploadMediaDirectly(
          ttsData.audioUrl, idToken,
          /^data:audio\/(?:wav|x-wav)/i.test(ttsData.audioUrl) ? 'video-narration.wav' : 'video-narration.mp3',
        );
      }
      let referenceImages = videoImages;
      for (let i = 0; i < segments.length; i += 1) {
        setSegmentProgress(segments.length > 1 ? { current: i + 1, total: segments.length } : null);
        let segmentPrompt = prompt;
        if (i > 0) {
          referenceImages = [await extractLastFrame(clipUrls[i - 1])];
          // The reference image alone is a soft style hint, not a hard start-frame
          // constraint, so spell out the continuity requirement in the prompt too —
          // otherwise chained clips can jump-cut to an unrelated scene.
          segmentPrompt = `${prompt}\n\nThis is a direct continuation of the previous shot in the same video, picking up exactly where it left off. Keep the same subject, character appearance and outfit, location, lighting, and camera style throughout — do not cut to a different scene, restart the action, or change the setting.`;
        }
        if (segments.length > 1) {
          segmentPrompt += i === 0
            ? '\nSTORY BEAT 1 OF 2: This clip covers the first eight seconds. Begin the real task immediately. Show two distinct purposeful actions that demonstrate the problem, first step, or product use. Keep natural facial reactions and active hands. Save the result or final reveal for the next clip.'
            : '\nSTORY BEAT 2 OF 2: This clip covers the final eight seconds. Continue the unfinished action from the previous frame without restarting the introduction. Show the next step, then the visible result or product reveal. Use two further purposeful actions and end in motion, not a held pose.';
        }
        if (photoPlan?.sceneBeats.length) {
          const midpoint = Math.ceil(photoPlan.sceneBeats.length / segments.length);
          const beatStart = segments.length > 1 ? i * midpoint : 0;
          const beats = segments.length > 1 ? photoPlan.sceneBeats.slice(beatStart, beatStart + midpoint) : photoPlan.sceneBeats;
          segmentPrompt += `\nPHOTO ACTIONS FOR THIS CLIP ONLY: ${beats.join(' Then ')}. Do not repeat actions assigned to another clip.`;
        }
        if (silentRequested || (spokenSegments && !spokenSegments[i])) {
          segmentPrompt = nativeSpeechPrompt(segmentPrompt, '');
        }
        const generatedClip = await generateVideoClip(segmentPrompt, referenceImages, segments[i], generationAspectRatio,
          spokenSegments?.[i] ? {
            script: spokenSegments[i],
            voiceGender: generationVoiceGender,
            businessName: businessContext.businessName,
            performanceStyle: generationPerformanceStyle,
            deliveryStyle: generationDeliveryStyle,
            allowScriptShortening: allowScriptShorteningOverride === true || generatedNarration,
          } : undefined,
          spokenSegments?.[i] ? selectedProductImageUrl : undefined,
          idToken,
          user.uid,
          {
            silentRequested,
            resumeNarration,
          },
          typeof promptOverride === 'string' ? () => {
            setAutomationNoticeKind('pending');
            setAutomationNotice(language === 'km'
              ? 'ម៉ាស៊ីនបង្កើតវីដេអូបានទទួលសំណើ ហើយកំពុងដំណើរការ...'
              : 'The video provider accepted the job and is processing it...');
          } : undefined);
        if ((allowScriptShorteningOverride || generatedNarration) && generatedClip.expectedScript
          && generatedClip.expectedScript !== spokenSegments?.[i]) {
          if (spokenSegments) spokenSegments[i] = generatedClip.expectedScript;
          voiceOverContent = spokenSegments?.join('\n\n') || generatedClip.expectedScript;
          setVoiceOverText(voiceOverContent);
        }
        setGeneratedVideoAspectRatio(generatedClip.outputAspectRatio);
        let clip = generatedClip.videoUrl;
        // Keep the paid clip visible if a later, separate browser step fails.
        // The saved job can still be resumed without starting another render.
        lastGeneratedClip = clip;
        if (generatedClip.narrationFallbackReason) usedKhmerVoiceFallback = true;
        if (generatedClip.imageFallbackReason) imageFallbackReason = generatedClip.imageFallbackReason;
        // A fully silent result can be muted reliably by ImageKit after the
        // final upload. Only mixed spoken/silent segment videos still need a
        // per-segment browser edit before concatenation.
        if (!silentRequested && spokenSegments && !spokenSegments[i]) clip = await removeVideoAudio(clip);
        if (spokenSegments?.[i]) {
          try {
            await verifyClipSpeech(clip, generatedClip.expectedScript || spokenSegments[i]);
          } catch (error) {
            console.warn('Automatic speech verification needs manual review:', error);
            // Speech review is a publishing safeguard, not a failed generation.
            // This used to return immediately after showing the paid clip, so
            // the result never reached ImageKit or generation_history and
            // disappeared from History on refresh. Preserve it before stopping
            // the publish flow, even though the user must still review it.
            try {
              clip = await uploadVideoDirectly(clip, idToken);
            } catch (uploadError) {
              // The provider URL is still better than losing the completed
              // generation entirely; History can retain it for immediate
              // review even when the durable copy cannot be made yet.
              console.error('Could not make the review video URL durable:', uploadError);
            }
            setGeneratedVideo(clip);
            setGeneratedVideoHasSpeech(true);
            setRetainedClips([...clipUrls, clip]);
            setVideoNeedsReview(true);
            if (typeof promptOverride === 'string') {
              setAutomationNoticeKind('error');
              setAutomationNotice(language === 'km'
                ? 'វីដេអូបានបង្កើត ប៉ុន្តែសំឡេងត្រូវពិនិត្យមុនប្រើ។ សូមមើលវីដេអូខាងក្រោម។'
                : 'Video was generated, but its speech needs review. It has not been queued for Telegram or other platforms. Review the video below.');
            }
            setSegmentProgress(null);
            setVideoVoiceQualityNotice(language === 'km'
              ? 'មិនអាចផ្ទៀងផ្ទាត់សំឡេងបាន។ ឈុតដែលបានបង្កើតរក្សាទុកនៅខាងក្រោមសម្រាប់មើល ស្តាប់ និងទាញយក។ ការផ្សព្វផ្សាយត្រូវបានបិទ។ ការបង្កើតម្ដងទៀតអាចចំណាយបន្ថែម។'
              : 'Speech could not be verified. Generated clips are retained below for review and download. Publishing is disabled. Generating again may incur additional charges.');
            try {
              await saveGenerationHistory({
                user, isDemoMode, type: 'video',
                title: (promptText || voiceOverContent || 'Video').slice(0, 200),
                summary: voiceOverContent || undefined,
                mediaUrl: clip,
                mediaType: 'video',
                payload: {
                  prompt: promptText,
                  videoLanguage: generationLanguage,
                  voiceOverText: voiceOverContent,
                  voiceGender: generationVoiceGender,
                  voicePersona: generationVoicePersona,
                  videoDuration: requestedClipDuration,
                  videoAspectRatio: generationAspectRatio,
                  hasSpeech: true,
                  needsReview: true,
                },
              });
            } catch (historyError) {
              console.error('Failed to save review video history:', historyError);
              notify(language === 'km'
                ? 'វីដេអូបានបង្កើត ប៉ុន្តែមិនអាចរក្សាទុកក្នុង History បាន។ សូមកុំបិទទំព័រ ហើយទាញយកវីដេអូទុក។'
                : 'The video was created but could not be saved to History. Keep this page open and download the video.', 'error');
            }
            return;
          }
        }
        clipUrls.push(clip);
        lastGeneratedClip = clip;
        completedJobFingerprints.push(generatedClip.pendingFingerprint);
      }
      setSegmentProgress(null);

      let video: string;
      if (clipUrls.length > 1) {
        setMergingSegments(true);
        try {
          video = await concatenateVideoClips(clipUrls);
        } finally {
          setMergingSegments(false);
        }
        // Free the memory used to hold every raw segment + the merge output before
        // the (also memory-heavy) logo/voice-over post-processing steps run.
        await resetFFmpeg();
      } else {
        video = clipUrls[0];
      }

      const latestLogoDataUrl = businessContext.logoDataUrl;
      if (latestLogoDataUrl) {
        setWatermarking(true);
        try {
          // overlayLogoOnVideo's own try/catch only guards the ffmpeg exec/read
          // steps -- getFFmpeg() itself runs before that, so a WASM load failure
          // there throws uncaught here. Without this catch, an optional cosmetic
          // step failing would discard the whole successfully-generated video
          // (setGeneratedVideo below never runs) instead of falling back to the
          // unwatermarked result.
          video = await overlayLogoOnVideo(video, latestLogoDataUrl);
        } catch (watermarkError) {
          console.error('Logo watermark step failed, using the unwatermarked video:', watermarkError);
        } finally {
          setWatermarking(false);
        }
      }

      if (voiceOverContent && !nativeKhmerSpeech) {
        setAddingVoiceOver(true);
        try {
          if (!resumeNarration?.audioUrl) throw new Error('Prepared narration was not saved. Resume this video job.');
          // Mux the exact track measured before the paid render.
          video = await applyVoiceOver(video, resumeNarration.audioUrl, 1);
        } finally {
          setAddingVoiceOver(false);
        }
      }

      // Browser-side ffmpeg steps produce a large data URL. Upload it directly
      // to ImageKit with a short-lived signed form instead of routing it back
      // through Vercel's 4.5 MB function request limit.
      if (silentRequested) video = await removeVideoAudio(video);
      video = await uploadVideoDirectly(video, idToken);
      completedJobFingerprints.forEach((fingerprint) => removePendingVideoJob(user.uid, fingerprint));
      setGeneratedVideo(video);
      if (typeof promptOverride === 'string') {
        setAutomationNoticeKind('success');
        setAutomationNotice(language === 'km' ? 'វីដេអូបានបង្កើតរួច។ សូមពិនិត្យមើលខាងក្រោម។' : 'Video is ready. Review it below.');
      }
      setGeneratedVideoHasSpeech(Boolean(voiceOverContent) && !silentRequested);
      setReviewNarrationScript(voiceOverContent || '');
      // The final result is already a small hosted URL, so history persistence
      // never sends the full video through /api/ai again.
      try {
        // Do not finish the generation flow until its History record is
        // committed. A fire-and-forget write could be abandoned when the user
        // refreshed or navigated immediately after seeing the finished video.
        await saveGenerationHistory({
          user, isDemoMode, type: 'video',
          title: (promptText || voiceOverContent || 'Video').slice(0, 200),
          summary: voiceOverContent || undefined,
          mediaUrl: video,
          mediaType: 'video',
          payload: {
            prompt: promptText,
            videoLanguage: generationLanguage,
            voiceOverText: voiceOverContent,
            voiceGender: generationVoiceGender,
            voicePersona: generationVoicePersona,
            videoStyle,
            videoDuration: requestedClipDuration,
            videoAspectRatio: generationAspectRatio,
          },
        });
      } catch (historyError) {
        console.error('Failed to save video history:', historyError);
        notify(language === 'km'
          ? 'វីដេអូបានបង្កើត ប៉ុន្តែមិនអាចរក្សាទុកក្នុង History បាន។ សូមកុំបិទទំព័រ ហើយទាញយកវីដេអូទុក។'
          : 'The video was created but could not be saved to History. Keep this page open and download the video.', 'error');
      }
      if (spokenSegments) setPerformanceNeedsReview(true);
      if (spokenSegments) setVideoVoiceQualityNotice(usedKhmerVoiceFallback
        ? (language === 'km'
          ? 'សំឡេងធម្មជាតិកម្រិតខ្ពស់មិនអាចប្រើបាន ដូច្នេះវីដេអូនេះប្រើសំឡេងខ្មែរ Neural បម្រុង។ សូមស្តាប់ផ្ទៀងផ្ទាត់ពាក្យ និងពិនិត្យចលនាមាត់មុនផ្សព្វផ្សាយ។'
          : 'The expressive Khmer voice was unavailable, so this video uses the Khmer neural fallback. Listen to verify the words and review lip sync before publishing.')
        : (language === 'km'
          ? 'បានប្រើសំឡេងខ្មែរបែបធម្មជាតិ និងផ្ទៀងផ្ទាត់ពាក្យដោយស្វ័យប្រវត្តិ។ សូមមើល និងស្តាប់ ដើម្បីបញ្ជាក់អារម្មណ៍ ល្បឿន ចលនាមាត់ និងកាយវិការមុនផ្សព្វផ្សាយ។'
          : 'Expressive Khmer reference audio is attached and the words were checked automatically. Review emotion, pace, lip sync and gestures before publishing.'));
      if (imageFallbackReason) {
        setVideoVoiceQualityNotice((current) => [current, presenterImageFallbackNotice(language, imageFallbackReason)].filter(Boolean).join(' '));
      }
      return;
    } catch (error: any) {
      console.error(error);
      const previewVideoUrl = typeof error?.previewVideoUrl === 'string' ? error.previewVideoUrl : lastGeneratedClip;
      if (previewVideoUrl) setRecoverableVideoUrl(previewVideoUrl);
      if (clipUrls.length > 1) setRetainedClips([...clipUrls]);
      // ffmpeg.wasm and other browser-side steps can reject with something
      // that isn't a normal Error (a bare string, or an object with no usable
      // .message) — fall back to a neutral message instead of always blaming
      // the OpenRouter API key/credits, which is only sometimes the real cause.
      const errorMessage = error?.name === 'AbortError'
        ? (language === 'km' ? 'ការបង្កើតវីដេអូចំណាយពេលយូរពេក។ សូមសាកល្បងម្ដងទៀត។' : 'Video generation took too long. Please try again.')
        : typeof error?.message === 'string' && error.message.trim()
          ? error.message
          : typeof error === 'string' && error.trim()
            ? error
            : 'Video generation failed for an unknown reason. Please try again.';
      if (videoImages.length > 0 && /video providers? rejected .*image|input image.{0,120}may contain real person/i.test(errorMessage)) {
        setStartingImageRejected(true);
      }
      if (/OPEN_ROUTER_API_KEY|api key/i.test(errorMessage)) setNeedsApiKey(true);
      if (typeof promptOverride === 'string') {
        setAutomationNoticeKind('error');
        setAutomationNotice(language === 'km'
          ? `ការបង្កើតវីដេអូតាមបញ្ជាមិនបានបញ្ចប់៖ ${errorMessage}`
          : `Commanded video did not finish: ${errorMessage}`);
      }
      notify(errorMessage, 'error');
    } finally {
      setLoading(false);
      if (user) {
        setResumableVideoJob(latestPendingVideoJob(user.uid));
        setRecoverableVideoStart(latestPendingVideoStart(user.uid));
      }
    }
  };

  React.useEffect(() => {
    if (!automationRequest || automationRequest.kind !== 'video') return;
    if (handledAutomationRef.current === automationRequest.id) return;
    if (loading || audioLoading) return;

    const generationLanguage = automationRequest.language === 'km' ? 'Khmer' : 'English';
    const requestedVoiceOver = (automationRequest.voiceOverText || '').trim();
    const requestedDuration = VIDEO_LENGTH_OPTIONS.includes(automationRequest.duration as typeof VIDEO_LENGTH_OPTIONS[number])
      ? (automationRequest.duration as number)
      : 8;
    handledAutomationRef.current = automationRequest.id;
    setActiveTool('video');
    setVideoPrompt(automationRequest.prompt);
    setVideoLanguage(generationLanguage);
    setCaptionLanguage(generationLanguage);
    setVideoDuration(requestedDuration);
    setVoiceOverEnabled(automationRequest.voiceOverWanted ?? Boolean(requestedVoiceOver));
    setVoiceOverText(requestedVoiceOver);
    if (automationRequest.voiceGender) {
      setVoiceGender(automationRequest.voiceGender);
      setVoicePersona(automationRequest.voiceGender === 'Male' ? 'piseth' : 'sreymom');
    }
    const requestedAspectRatio = normalizeVideoAspectRatio(automationRequest.aspectRatio);
    setVideoAspectRatio(requestedAspectRatio);
    setCaptionPlatform(requestedAspectRatio === '16:9' ? 'YouTube' : 'TikTok');
    setAutomationNoticeKind('pending');
    setAutomationNotice(language === 'km' ? 'កំពុងរៀបចំសំណើវីដេអូ...' : 'Preparing the video request...');
    onAutomationConsumed?.(automationRequest.id);
    void handleGenerateVideo(automationRequest.prompt, generationLanguage, requestedVoiceOver, requestedDuration, requestedAspectRatio,
      automationRequest.voiceGender, automationRequest.performanceStyle, automationRequest.allowScriptShortening,
      automationRequest.voiceOverWanted);
  }, [automationRequest?.id, loading, audioLoading]);

  const handleGenerateAudio = async () => {
    if (loading || audioLoading) return;
    if (!ttsText) return;

    setAudioLoading(true);
    setGeneratedAudio(null);
    setGeneratedVoiceScript('');
    setVoiceFallbackMessage(null);
    try {
      const selectedPersona = voicePersonas[voicePersona];
      const response = await fetchAiWithTimeout({
        action: 'ttsGenerate',
        input: ttsText,
        voice: selectedPersona.openRouterVoice,
        languageHint: voiceLanguage,
        strictVoiceLanguage: true,
        performanceStyle: voiceDeliveryStyle === 'news' ? NEWS_DELIVERY_DIRECTION
          : `${selectedPersona.style} Read the exact provided text like you are speaking in a real conversation, not reading a script. Keep Khmer words Khmer and English words English. Use human emotion, natural rhythm, clear consonants, natural pacing, short pauses, and real creator-style intonation. Avoid robotic or AI narration.`,
        deliveryStyle: voiceDeliveryStyle,
      }, TTS_FETCH_TIMEOUT_MS);
      const data = await response.json();
      if (!response.ok || !data.audioUrl) throw new Error(data.error || 'Audio generation failed.');
      setGeneratedAudio(data.audioUrl);
      setGeneratedAudioFormat(data.format === 'wav' || data.audioUrl.startsWith('data:audio/wav') ? 'wav' : 'mp3');
      setGeneratedVoiceScript(String(data.spokenText || ttsText));
      if (data.verificationInconclusive) setVoiceFallbackMessage(language === 'km'
        ? 'បានបង្កើតសំឡេងធម្មជាតិហើយ ប៉ុន្តែមិនអាចផ្ទៀងផ្ទាត់ពាក្យនិយាយដោយស្វ័យប្រវត្តិបានទេ។ សូមស្តាប់ពិនិត្យមុនប្រើ។'
        : 'Natural voice was generated, but the spoken words could not be verified automatically. Listen before using it.');
      else if (data.fallbackReason) setVoiceFallbackMessage(data.provider === 'edge'
        ? (language === 'km'
          ? 'រឿងវែងនេះប្រើសំឡេងខ្មែរដើម្បីអានតាមអត្ថបទឱ្យត្រឹមត្រូវ។ សូមស្តាប់ពិនិត្យមុនផ្សព្វផ្សាយ។'
          : String(data.fallbackReason))
        : (language === 'km'
          ? 'សំឡេងដែលបានជ្រើសមិនអាចប្រើបាន ហើយប្រព័ន្ធបានប្រើសំឡេងជំនួស។ សូមស្តាប់ពិនិត្យមុនផ្សព្វផ្សាយ។'
          : String(data.fallbackReason)));
    } catch (error: any) {
      console.error(error);
      if (/OPEN_ROUTER_API_KEY|api key/i.test(error.message || '')) setNeedsApiKey(true);
      const rawMessage = error.message || '';
      const friendlyMessage = /model .*does not exist|no endpoints found|unsupported model/i.test(rawMessage)
        ? (language === 'km'
          ? 'ម៉ូដែលបង្កើតសំឡេងដែលបានកំណត់ក្នុង Vercel មិនត្រឹមត្រូវទេ។ សូមដាក់ OPEN_ROUTER_TTS_MODEL=openai/gpt-audio-mini ហើយ redeploy។'
          : 'The configured TTS model is not available. Set OPEN_ROUTER_TTS_MODEL=openai/gpt-audio-mini in Vercel and redeploy.')
        : rawMessage;
      if (voiceLanguage === 'Khmer' || /[\u1780-\u17FF]/.test(ttsText)) {
        if (friendlyMessage) {
          setVoiceFallbackMessage(friendlyMessage);
          return;
        }
        setVoiceFallbackMessage(language === 'km'
          ? 'Khmer cloud TTS មិនអាចបង្កើត MP3 បាននៅពេលនេះ។ App មិនអានជាសំឡេង English fallback ទេ ដើម្បីរក្សាការអានខ្មែរ។ សូមសាកល្បងម្តងទៀត។'
          : 'Khmer cloud TTS could not create an MP3 right now. The app did not use an English browser voice fallback, so Khmer pronunciation is preserved.');
        return;
      }
      if ('speechSynthesis' in window) {
        speakWithBrowserVoice();
        setVoiceFallbackMessage(language === 'km'
          ? 'សំឡេង Browser កំពុងដំណើរការ។ OpenRouter audio provider មិនអាចបង្កើតឯកសារ MP3 បាននៅពេលនេះ។'
          : 'Browser voice is active. The OpenRouter audio provider could not create an MP3 file right now.');
      } else {
        notify(friendlyMessage || 'Error generating audio. Please check your OpenRouter API key and credits.', 'error');
      }
    } finally {
      setAudioLoading(false);
    }
  };

  const speakWithBrowserVoice = (retryCount = 0) => {
    if (voiceLanguage === 'Khmer' || /[\u1780-\u17FF]/.test(ttsText) || !('speechSynthesis' in window) || !ttsText.trim()) return;
    window.speechSynthesis.cancel();
    const voices = browserVoices.length ? browserVoices : window.speechSynthesis.getVoices();
    if (!voices.length && retryCount < 5) {
      window.setTimeout(() => speakWithBrowserVoice(retryCount + 1), 250);
      return;
    }
    const segments = splitTextForSpeech(ttsText);
    const selectedPersona = voicePersonas[voicePersona];

    segments.forEach((segment) => {
      const utterance = new SpeechSynthesisUtterance(segment.text);
      const matchingVoice = findBrowserVoice(voices, segment.lang, selectedPersona.gender);
      utterance.lang = segment.lang;
      if (matchingVoice) utterance.voice = matchingVoice;
      utterance.rate = segment.lang === 'km-KH'
        ? Math.min(selectedPersona.browserRate + 0.08, 1.95)
        : Math.min(selectedPersona.browserRate + 0.12, 2);
      utterance.pitch = selectedPersona.browserPitch;
      window.speechSynthesis.speak(utterance);
    });
  };

  const stopBrowserVoice = () => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  const detectSpeechLanguage = (text: string): 'km-KH' | 'en-US' => (
    /[\u1780-\u17FF]/.test(text) ? 'km-KH' : 'en-US'
  );

  const findBrowserVoice = (
    voices: SpeechSynthesisVoice[],
    lang: 'km-KH' | 'en-US',
    gender: VoiceGender,
  ) => {
    const selectedVoiceURI = lang === 'km-KH' ? selectedKhmerVoiceURI : selectedEnglishVoiceURI;
    const selectedVoice = voices.find((voice) => voice.voiceURI === selectedVoiceURI);
    if (selectedVoice) return selectedVoice;

    const languageMatches = voices.filter((voice) => {
      const voiceLang = voice.lang.toLowerCase();
      const voiceName = voice.name.toLowerCase();
      if (lang === 'km-KH') {
        return voiceLang === 'km-kh'
          || voiceLang.startsWith('km')
          || voiceName.includes('khmer')
          || voiceName.includes('cambodian');
      }
      return voiceLang === 'en-us' || voiceLang.startsWith('en');
    });

    const femaleHints = ['female', 'woman', 'zira', 'susan', 'aria', 'jenny', 'samantha', 'victoria', 'zira'];
    const maleHints = ['male', 'man', 'david', 'mark', 'guy', 'george', 'daniel', 'alex'];
    const hints = gender === 'Male' ? maleHints : femaleHints;
    const genderMatch = languageMatches.find((voice) => (
      hints.some((hint) => voice.name.toLowerCase().includes(hint))
    ));

    return genderMatch || languageMatches[0] || null;
  };

  const splitTextForSpeech = (text: string) => {
    const tokens = text.match(/[\u1780-\u17FF]+|[A-Za-z0-9][A-Za-z0-9'._-]*|\s+|[^\sA-Za-z0-9\u1780-\u17FF]+/g) || [];
    const segments: Array<{ text: string; lang: 'km-KH' | 'en-US' }> = [];

    tokens.forEach((token) => {
      const lang = detectSpeechLanguage(token);
      const previous = segments[segments.length - 1];
      if (previous && previous.lang === lang) {
        previous.text += token;
      } else if (/^\s+$/.test(token) && previous) {
        previous.text += token;
      } else {
        segments.push({ text: token, lang });
      }
    });

    return segments.filter((segment) => segment.text.trim());
  };

  const handleScheduleThisVideo = (
    preferredPlatform: ScheduleHandoffRequest['preferredPlatform'] = 'TELEGRAM',
    captionOverride = '',
  ) => {
    if (videoNeedsReview || performanceNeedsReview) {
      notify(language === 'km'
        ? 'សូមមើល និងស្តាប់វីដេអូ រួចធីកប្រអប់បញ្ជាក់គុណភាពខាងលើសិន ទើបអាចកំណត់ពេលផុសបាន។'
        : 'Watch and listen to the video, then check the quality confirmation above before scheduling.', 'error');
      return;
    }
    if (!generatedVideo) return;
    // Telegram (and most platforms) reject captions over ~1024 characters, and the raw
    // generation prompt can easily run to several times that — cap the fallback so
    // scheduling never silently fails when the user hasn't written an AI caption yet.
    onScheduleHandoff?.({
      id: `${Date.now()}-video`,
      kind: 'video',
      mediaDataUrl: generatedVideo,
      mediaName: `idea2sale-video-${Date.now()}.mp4`,
      caption: captionOverride.trim() || aiCaption.trim() || videoPrompt.trim().slice(0, 900),
      preferredPlatform,
    });
  };

  const handleAdjustLipSync = async () => {
    if (!generatedVideo || !user || !lipSyncOffsetMs || loading) return;
    setLipSyncBusy(true);
    setLoading(true);
    try {
      // Always start from the unadjusted clip so trying several offsets does
      // not repeatedly discard the beginning or add silence to the same track.
      const source = lipSyncSourceVideo || generatedVideo;
      const adjusted = await shiftVideoAudio(source, lipSyncOffsetMs);
      const idToken = await user.getIdToken();
      const savedUrl = await uploadVideoDirectly(adjusted, idToken);
      setLipSyncSourceVideo(source);
      setGeneratedVideo(savedUrl);
      setPerformanceNeedsReview(true);
      setVideoVoiceQualityNotice(language === 'km'
        ? 'បានកែពេលចាប់ផ្ដើមសំឡេង។ សូមមើល និងស្តាប់វីដេអូទាំងមូលមុនផ្សព្វផ្សាយ។ ប្រសិនបើទម្រង់មាត់ខុសពាក្យ ការផ្លាស់ទីសំឡេងមិនអាចកែបានទេ។'
        : 'Audio timing adjusted. Watch the entire video before publishing. A timing shift cannot correct mouth shapes for different words.');
      void saveGenerationHistory({
        user, isDemoMode, type: 'video',
        title: `Adjusted video audio (${lipSyncOffsetMs > 0 ? '+' : ''}${lipSyncOffsetMs} ms)`,
        mediaUrl: savedUrl, mediaType: 'video',
        payload: {
          prompt: videoPrompt,
          voiceOverText,
          videoLanguage,
          videoAspectRatio: generatedVideoAspectRatio,
          hasSpeech: true,
          lipSyncSourceVideo: source,
          lipSyncOffsetMs,
        },
      }).catch((error) => console.error('Could not save adjusted video history:', error));
      notify(language === 'km' ? 'បានកែសំឡេងវីដេអូ។ សូមពិនិត្យម្ដងទៀត។' : 'Video audio timing adjusted. Please review it again.', 'success');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not adjust the video audio timing.', 'error');
    } finally {
      setLipSyncBusy(false);
      setLoading(false);
    }
  };

  const handleTrimAfterSpeech = async () => {
    if (!generatedVideo || !user || loading) return;
    setTrimmingSpeechTail(true);
    setLoading(true);
    try {
      const { videoDataUrl, duration } = await trimVideoAfterSpeech(generatedVideo);
      const savedUrl = await uploadVideoDirectly(videoDataUrl, await user.getIdToken());
      setGeneratedVideo(savedUrl);
      setLipSyncSourceVideo(null);
      setLipSyncOffsetMs(0);
      setPerformanceNeedsReview(true);
      setVideoVoiceQualityNotice(language === 'km'
        ? 'បានកាត់ចុងវីដេអូក្រោយសំឡេងចប់។ សូមមើល និងស្តាប់លទ្ធផលទាំងមូលមុនផ្សព្វផ្សាយ។'
        : 'The silent ending was removed. Watch and listen to the full result before publishing.');
      void saveGenerationHistory({
        user, isDemoMode, type: 'video',
        title: 'Video trimmed after speech', mediaUrl: savedUrl, mediaType: 'video',
        payload: {
          prompt: videoPrompt, voiceOverText, videoLanguage,
          videoDuration: duration, videoAspectRatio: generatedVideoAspectRatio,
          hasSpeech: true,
        },
      }).catch((error) => console.error('Could not save trimmed video history:', error));
      notify(language === 'km' ? 'បានកាត់ចុងវីដេអូ។ សូមពិនិត្យម្ដងទៀត។' : 'Silent ending removed. Please review the video again.', 'success');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not trim the video after speech.', 'error');
    } finally {
      setTrimmingSpeechTail(false);
      setLoading(false);
    }
  };

  const handleDownload = () => {
    if (activeTool === 'video' && generatedVideo) {
      const link = document.createElement('a');
      link.href = generatedVideo;
      link.download = `idea2sale-video-${Date.now()}.mp4`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } else if (activeTool === 'voice' && generatedAudio) {
      const audioExt = generatedAudioFormat;
      const link = document.createElement('a');
      link.href = generatedAudio;
      link.download = `idea2sale-audio-${Date.now()}.${audioExt}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } else if (activeTool === 'voice' && voiceFallbackMessage) {
      const hasMixedLanguageText = /[\u1780-\u17FF]/.test(ttsText) && /[A-Za-z]/.test(ttsText);
      const scriptBlob = new Blob([
        `Voice language: ${hasMixedLanguageText ? 'Auto Khmer + English' : voiceLanguage}\n\n${ttsText.trim() || 'No script text was provided.'}\n`,
      ], { type: 'text/plain;charset=utf-8' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(scriptBlob);
      link.download = `aime-browser-voice-script-${Date.now()}.txt`;
      document.body.appendChild(link);
      link.click();
      URL.revokeObjectURL(link.href);
      document.body.removeChild(link);
    }
  };

  const hasKhmerVoice = browserVoices.some((voice) => {
    const voiceLang = voice.lang.toLowerCase();
    const voiceName = voice.name.toLowerCase();
    return voiceLang === 'km-kh'
      || voiceLang.startsWith('km')
      || voiceName.includes('khmer')
      || voiceName.includes('cambodian');
  });
  const khmerVoices = browserVoices.filter((voice) => {
    const voiceLang = voice.lang.toLowerCase();
    const voiceName = voice.name.toLowerCase();
    return voiceLang === 'km-kh'
      || voiceLang.startsWith('km')
      || voiceName.includes('khmer')
      || voiceName.includes('cambodian');
  });
  const englishVoices = browserVoices.filter((voice) => voice.lang.toLowerCase().startsWith('en'));
  const estimatedKhmerSpeech = voiceOverEnabled && (voiceOverText.trim()
    ? /[\u1780-\u17ff]/u.test(voiceOverText)
    : videoLanguage !== 'English');
  // Production may override the standard Veo model with the other approved
  // budget model. The browser cannot read that server-only setting, so show
  // the bounded range rather than a precise-looking price for the wrong model.
  const estimatedVideoCost = estimatedKhmerSpeech
    ? `$${estimateVideoGenerationCostUsd({ duration: videoDuration, khmerSpeech: true }).toFixed(2)}`
    : `$${estimateVideoGenerationCostUsd({ duration: videoDuration }).toFixed(2)}–$${estimateVideoGenerationCostUsd({ duration: videoDuration, model: KHMER_VIDEO_MODEL }).toFixed(2)}`;
  // A live, approximate heads-up only -- the server always measures the real
  // TTS waveform before submitting a paid video (a character count cannot
  // reliably predict Khmer speech timing), but flagging an obviously too
  // short/long manual script while someone is still typing lets them fix it
  // before paying for narration the server would otherwise reject. The ~11
  // characters/second matches the 10-12.5 band createKhmerNarration itself
  // targets server-side (api/_khmerNarration.js).
  const manualScriptEstimatedSeconds = voiceOverEnabled && estimatedKhmerSpeech && voiceOverText.trim()
    ? [...voiceOverText.trim()].length / 11
    : null;
  const manualScriptFitWarning = manualScriptEstimatedSeconds == null ? null
    : manualScriptEstimatedSeconds < videoDuration - 1 ? 'short'
      : manualScriptEstimatedSeconds > videoDuration ? 'long'
        : null;

  const estimatedSegments = getVideoSegments(videoDuration);
  const costForSegments = (khmerSpeech: boolean, model?: string) => estimatedSegments.reduce(
    (total, seconds) => total + estimateVideoGenerationCostUsd({ duration: seconds, khmerSpeech, model }), 0,
  );
  const displayedVideoCost = videoDuration === 16
    ? estimatedKhmerSpeech
      ? `$${costForSegments(true).toFixed(2)}`
      : `$${costForSegments(false).toFixed(2)}–$${costForSegments(false, KHMER_VIDEO_MODEL).toFixed(2)}`
    : estimatedVideoCost;

  return (
    <div className="max-w-6xl mx-auto space-y-10">
      <ToastHost />
      {automationNotice && (
        <div role="status" className={`flex items-center gap-3 rounded-2xl border px-5 py-4 text-sm font-semibold ${automationNoticeKind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : automationNoticeKind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
          {automationNoticeKind === 'pending' ? <Loader2 size={18} className="shrink-0 animate-spin" /> : <Sparkles size={18} className="shrink-0" />}
          <span>{automationNotice}</span>
        </div>
      )}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <h2 className="text-4xl font-display font-bold text-brand-700 tracking-tight flex items-center gap-3">
            {t('videoVoiceTitle')}
            <VideoIcon className="text-brand-500" size={32} />
          </h2>
          <p className="text-slate-500 dark:text-slate-400 mt-1 text-lg">{t('videoVoiceSubtitle')}</p>
        </div>
        <div className="flex flex-col items-end gap-3">
          {needsApiKey && (
            <button
              onClick={handleOpenKeySelector}
              className="text-xs bg-crab-shell text-white px-6 py-3 rounded-full font-bold hover:bg-crab-shell/90 transition-all flex items-center gap-2 shadow-lg animate-bounce"
            >
              <Lock size={14} />
              {t('unlockPremiumAi')}
            </button>
          )}
          <button 
            onClick={handleTikTokAuth}
            disabled={isAuthenticating}
            className={cn(
              "flex items-center gap-2 px-5 py-2.5 bg-black text-white rounded-xl text-sm font-bold hover:bg-slate-900 transition-all shadow-lg active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed",
              isAuthenticating && "animate-pulse"
            )}
          >
            {isAuthenticating ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-white" xmlns="http://www.w3.org/2000/svg">
                <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.06 3.42-.01 6.83-.02 10.25-.17 4.14-4.23 7.25-8.26 6.5-3.94-.73-6.47-5.11-4.67-8.73 1.14-2.2 3.86-3.54 6.32-3.14.05 1.58 0 3.16 0 4.74-1.57-.14-3.29.35-4.23 1.71-.96 1.39-.64 3.55.75 4.53 1.38.97 3.56.64 4.53-.75.28-.38.39-.84.41-1.3.02-3.58 0-7.17.01-10.75 0-2.87 0-5.74 0-8.61z"/>
              </svg>
            )}
            {tiktokUser ? `Connected: ${tiktokDisplayName}` : (isAuthenticating ? t('connecting') : t('connectTiktok'))}
          </button>
        </div>
      </header>

      <BusinessPublishingContext user={user} isDemoMode={isDemoMode} account={tiktokDisplayName && tiktokUser ? tiktokDisplayName : undefined} />
      {activeTool === 'video' && (
        <HistoryPanel entries={videoHistory} onRestore={restoreVideoHistory} onDelete={deleteVideoHistory} />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-5 space-y-8">
          <div className="glass p-8 rounded-[2.5rem] space-y-6 relative overflow-hidden">
            <div className="flex flex-wrap gap-1.5 rounded-2xl border border-brand-200 bg-brand-100/50 p-1.5" role="group" aria-label={language === 'km' ? 'ជ្រើសរើសប្រភេទមាតិកា' : 'Choose what to create'}>
              {[
                { id: 'video', label: t('videoCreator'), icon: VideoIcon },
                { id: 'voice', label: t('aiVoice'), icon: Mic },
              ].map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => setActiveTool(tool.id as ToolType)}
                  aria-pressed={activeTool === tool.id}
                  className={cn(
                    'flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all whitespace-nowrap',
                    activeTool === tool.id
                      ? 'bg-white text-brand-700 shadow-md dark:bg-slate-800 dark:text-brand-400'
                      : 'text-brand-500 hover:text-brand-800'
                  )}
                >
                  <tool.icon size={18} />
                  {tool.label}
                </button>
              ))}
            </div>
            {activeTool === 'video' ? (
              <div className="space-y-6">
                <PromptBuilder mode="video" language={language} user={user} isDemoMode={isDemoMode} onPromptChange={(prompt) => setVideoPrompt(prompt)}
                  onGenerate={(prompt) => void handleGenerateVideo(prompt)} busy={loading || audioLoading} />
                <div className="space-y-3">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-brand-400">{language === 'km' ? 'ជ្រើសស្ទីលវីដេអូ' : 'Choose video style'}</p>
                  {videoImages.length > 0 && planFromPhoto && (
                    <button type="button" onClick={() => setVideoStyleTouched(false)} disabled={loading || audioLoading}
                      aria-pressed={!videoStyleTouched}
                      className={cn('rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-50',
                        !videoStyleTouched ? 'border-brand-500 bg-brand-100 text-brand-800' : 'border-brand-200 text-brand-700 dark:border-slate-600 dark:text-brand-300')}>
                      {language === 'km' ? 'AI ជ្រើសស្ទីលតាមរូប' : 'AI chooses from photo'}
                    </button>
                  )}
                  <div className="grid grid-cols-2 gap-2" role="group" aria-label={language === 'km' ? 'ជ្រើសស្ទីលវីដេអូ' : 'Choose video style'}>
                    {VIDEO_STYLES.map((style) => (
                      <button key={style.id} type="button" disabled={loading || audioLoading}
                        aria-pressed={(!videoImages.length || !planFromPhoto || videoStyleTouched) && videoStyle === style.id}
                        onClick={() => { setVideoStyle(style.id); setVideoStyleTouched(true); }}
                        className={cn('flex min-h-24 flex-col items-start justify-center gap-1 rounded-2xl border p-3 text-left transition-colors disabled:opacity-50',
                          (!videoImages.length || !planFromPhoto || videoStyleTouched) && videoStyle === style.id ? 'border-brand-500 bg-brand-100 text-brand-700 ring-2 ring-brand-500/30 dark:bg-brand-950/40 dark:text-brand-300' : 'border-brand-200 bg-brand-50 text-slate-700 hover:border-brand-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200')}>
                        <span className="text-xl" aria-hidden="true">{style.icon}</span>
                        <span className="text-sm font-bold">{language === 'km' ? style.labelKm : style.label}</span>
                        <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{language === 'km' ? style.summaryKm : style.summary}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold uppercase tracking-widest text-brand-400">
                    {language === 'km' ? 'សមាមាត្រវីដេអូ' : 'Aspect ratio'}
                  </label>
                  <div className="grid grid-cols-3 gap-2 rounded-2xl border border-brand-200 bg-brand-50 p-2 dark:border-slate-600 dark:bg-slate-800" role="group" aria-label={language === 'km' ? 'ជ្រើសសមាមាត្រវីដេអូ' : 'Choose aspect ratio'}>
                    {(['16:9', '9:16', '1:1'] as const).map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => {
                          setVideoAspectRatio(ratio);
                          setCaptionPlatform(ratio === '9:16' ? 'TikTok' : 'YouTube');
                          setAiCaption('');
                        }}
                        disabled={loading || audioLoading}
                        aria-pressed={videoAspectRatio === ratio}
                        className={cn(
                          'rounded-xl px-3 py-3 text-sm font-black transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                          videoAspectRatio === ratio
                            ? 'bg-white text-brand-700 shadow-sm dark:bg-slate-700 dark:text-brand-300'
                            : 'text-brand-500 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-700/70',
                        )}
                      >
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold uppercase tracking-widest text-brand-400">
                    {language === 'km' ? 'ភាសានិទាន' : 'Narration language'}
                  </label>
                  <div className="grid grid-cols-3 gap-2 rounded-2xl border border-brand-200 bg-brand-50 p-2 dark:border-slate-600 dark:bg-slate-800" role="group" aria-label={language === 'km' ? 'ជ្រើសភាសានិទាន' : 'Choose narration language'}>
                    {(['Khmer', 'English', 'Both'] as const).map((choice) => (
                      <button key={choice} type="button" onClick={() => setVideoLanguage(choice)} disabled={loading || audioLoading}
                        aria-pressed={videoLanguage === choice}
                        className={cn('rounded-xl px-2 py-3 text-sm font-semibold disabled:opacity-60', videoLanguage === choice
                          ? 'bg-white text-brand-700 shadow-sm dark:bg-slate-700 dark:text-brand-300'
                          : 'text-brand-500 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-700/70')}>
                        {choice}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('startingImageLabel')}</label>
                  {videoImages.length > 0 && (
                    <label className="flex items-center gap-3 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-semibold text-brand-800 dark:border-slate-600 dark:bg-slate-800 dark:text-brand-100">
                      <input type="checkbox" checked={planFromPhoto} onChange={(event) => setPlanFromPhoto(event.target.checked)} disabled={loading} />
                      <span>{language === 'km' ? 'ឲ្យ AI មើលរូប ហើយរៀបចំសកម្មភាព ស្ទីល និងគំនិតសំឡេង' : 'Let AI plan the actions, style and narration from my photos'}</span>
                    </label>
                  )}
                  {videoImages.length > 0 && planFromPhoto && !videoStyleTouched && (
                    <p className="text-xs text-brand-700 dark:text-brand-300">{language === 'km' ? 'AI នឹងជ្រើសស្ទីលដែលសមនឹងរូប។ ចុចស្ទីលខាងលើ បើអ្នកចង់កំណត់ដោយខ្លួនឯង។' : 'AI will choose a style that fits the photo. Select a style above to set it yourself.'}</p>
                  )}
                  {photoPlanSummary && videoImages.length > 0 && planFromPhoto && (
                    <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100">
                      {language === 'km' ? 'AI ឃើញក្នុងរូប៖ ' : 'AI saw in your photos: '}{photoPlanSummary}
                    </p>
                  )}
                  {videoImages.length > 0 && voiceOverEnabled && videoLanguage === 'Khmer' && !startingImageRejected && (
                    <p className="text-xs text-amber-800 dark:text-amber-200">
                      {language === 'km'
                        ? 'បើរូបនេះមានមុខមនុស្ស សេវាទីមួយអាចបដិសេធ ហើយកម្មវិធីនឹងសាកល្បងសេវាទីពីរដោយប្រើរូបដើម។ សំឡេងខ្មែរនឹងបញ្ចូលក្រោយបង្កើតវីដេអូ។'
                        : 'If this image has a real person’s face, the app may use an alternate video model with the original photo and add Khmer narration afterward.'}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-3">
                    {videoImages.map((image, index) => (
                      <div key={index} className="relative h-24 w-24 shrink-0">
                        <img
                          src={`data:${image.mimeType};base64,${image.base64}`}
                          alt="Preview"
                          className="h-full w-full object-cover rounded-xl"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setVideoImages((current) => current.filter((_, i) => i !== index));
                            setPhotoPlanSummary('');
                            setStartingImageRejected(false);
                            setCropStartingImage(false);
                          }}
                          aria-label={language === 'km' ? 'ដករូបភាពចាប់ផ្តើម' : 'Remove starting image'}
                          className="absolute -top-2 -right-2 flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/80 text-white text-xs font-bold hover:bg-red-500 transition-colors"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    {videoImages.length < MAX_VIDEO_IMAGES && (
                      <label className="flex h-24 w-24 shrink-0 flex-col items-center justify-center border-2 border-dashed border-brand-200 rounded-2xl bg-brand-50 hover:bg-brand-100 transition-all cursor-pointer">
                        <ImageIcon className="text-brand-300" size={28} />
                        <input
                          type="file"
                          accept="image/*,.avif,.gif,.bmp,.tif,.tiff,.heic,.heif"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            const files = Array.from(e.target.files || []);
                            e.target.value = '';
                            setStartingImageRejected(false);
                            setCropStartingImage(false);
                            setPhotoPlanSummary('');
                            readImagesIntoState(files, MAX_VIDEO_IMAGES, videoImages.length, setVideoImages, {
                              maxDimension: 960,
                              outputType: 'image/jpeg',
                              quality: 0.82,
                              onError: (file) => notify(language === 'km'
                                ? `មិនអាចបើករូប ${file.name} ក្នុង browser នេះបានទេ។ សូមជ្រើសរូបមួយផ្សេងទៀត។`
                                : `This browser could not open ${file.name}. Choose another image.`, 'error'),
                            });
                          }}
                        />
                      </label>
                    )}
                  </div>
                  {videoImages.length > 0 && !startingImageRejected && !cropStartingImage && (
                    <button type="button" onClick={() => setCropStartingImage(true)} disabled={loading}
                      className="rounded-lg border border-brand-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-50">
                      {language === 'km' ? 'កាត់រូបចាប់ផ្តើម' : 'Crop starting image'}
                    </button>
                  )}
                  {startingImageRejected && videoImages.length > 0 && (
                    <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
                      <p>{language === 'km'
                        ? 'សេវាវីដេអូបដិសេធរូបនេះ ព្រោះវាអាចមានមុខមនុស្សពិត។ សូមកាត់រូបឱ្យឃើញតែផលិតផល ឬប្រើរូបទេសភាពដែលគ្មានមុខមនុស្ស រួចបង្កើតម្ដងទៀត។ ការបង្កើតម្ដងទៀតអាចគិតថ្លៃបន្ថែម។'
                        : 'The video provider rejected this image because it may contain a real person’s face. Crop to the product or use a scene photo without visible faces, then generate again. A new attempt may incur another charge.'}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setVideoImages([]);
                          setPhotoPlanSummary('');
                          setStartingImageRejected(false);
                          setCropStartingImage(false);
                        }}
                        className="mt-2 rounded-lg border border-amber-500 px-3 py-1.5 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/50"
                      >
                        {language === 'km' ? 'ដករូបដែលជាប់បញ្ហា' : 'Remove rejected image'}
                      </button>
                      {!cropStartingImage && (
                        <button type="button" onClick={() => setCropStartingImage(true)}
                          className="ml-2 mt-2 rounded-lg border border-amber-500 px-3 py-1.5 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/50">
                          {language === 'km' ? 'កាត់យកតែផលិតផល' : 'Crop to product'}
                        </button>
                      )}
                    </div>
                  )}
                  {cropStartingImage && videoImages[0] && (
                    <StartingImageCrop image={videoImages[0]} aspectRatio={normalizeVideoAspectRatio(videoAspectRatio)} language={language}
                      onApply={(image) => {
                        setVideoImages([image]);
                        setPhotoPlanSummary('');
                        setStartingImageRejected(false);
                        setCropStartingImage(false);
                      }}
                      onCancel={() => setCropStartingImage(false)} />
                  )}
                </div>
                {businessProductImages.length > 0 && (
                  <div className="space-y-2">
                    <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                      {language === 'km' ? 'រូបភាពផលិតផល (ជាជម្រើស)' : 'Product Image (optional)'}
                    </label>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {language === 'km'
                        ? 'ជ្រើសរើសផលិតផលមួយពី profile ដើម្បីឲ្យវីដេអូបង្ហាញផលិតផលនេះពិតប្រាកដ (ប្រើបានតែពេលមានសំលេងខ្មែរ)។'
                        : 'Pick a saved product so the AI presenter shows this exact product (only applies to Khmer-narrated videos).'}
                    </p>
                    <div className="flex flex-wrap gap-3">
                      {businessProductImages.map((image) => (
                        <button
                          key={image.id}
                          type="button"
                          title={image.label}
                          onClick={() => setSelectedProductImageId((current) => (current === image.id ? null : image.id))}
                          className={cn(
                            'h-20 w-20 shrink-0 rounded-xl overflow-hidden border-2 transition-all',
                            selectedProductImageId === image.id ? 'border-brand-600 ring-2 ring-brand-500/30' : 'border-transparent hover:border-brand-200'
                          )}
                        >
                          <img src={image.imageUrl} alt={image.label || 'Product'} className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('sceneDescriptionLabel')}</label>
                  </div>
                  <textarea
                    value={videoPrompt}
                    onChange={(e) => setVideoPrompt(e.target.value)}
                    placeholder="Describe the subject, location, action, camera movement, lighting, and mood..."
                    className="w-full h-32 p-5 rounded-2xl bg-brand-50 border border-brand-200 outline-none transition-all resize-none shadow-inner dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('videoDurationLabel')}</label>
                  <div className="flex bg-brand-50 p-1 rounded-xl border border-brand-100">
                    {VIDEO_LENGTH_OPTIONS.map((seconds) => (
                      <button
                        key={seconds}
                        type="button"
                        onClick={() => setVideoDuration(seconds)}
                        className={cn(
                          'flex-1 px-3 py-2 rounded-lg text-xs font-black transition-all',
                          videoDuration === seconds
                            ? 'bg-white dark:bg-slate-800 text-brand-700 shadow-sm'
                            : 'text-brand-400 hover:text-brand-700'
                        )}
                      >
                        {seconds}s
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {language === 'km' ? `លទ្ធផលបច្ចុប្បន្ន៖ ${videoDuration} វិនាទី · 720p (មិនទាន់មាន 4K)` : `Current output: ${videoDuration} seconds · 720p (4K is not available yet)`}
                  </p>
                  {videoDuration === 16 && (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {language === 'km'
                        ? 'វីដេអូ ១៦ វិនាទីបង្កើតពីឈុត ៨ វិនាទីចំនួន ២ ហើយភ្ជាប់ជាវីដេអូមួយ។ ប្រើក្រេឌីតសម្រាប់ឈុតទាំងពីរ។'
                        : 'The 16-second video joins two 8-second scenes and uses credits for both scenes.'}
                    </p>
                  )}
                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    {language === 'km'
                      ? `${estimatedKhmerSpeech ? 'តម្លៃប៉ាន់ស្មាន' : 'ចន្លោះតម្លៃប៉ាន់ស្មាន'}៖ ${displayedVideoCost} · កម្រិតប៉ាន់ស្មាន $${MAX_VIDEO_GENERATION_COST_USD.toFixed(2)} ក្នុងមួយឈុត`
                      : `${estimatedKhmerSpeech ? 'Estimated cost' : 'Estimated cost range'}: ${displayedVideoCost} · Estimate limit $${MAX_VIDEO_GENERATION_COST_USD.toFixed(2)} per clip`}
                  </p>
                  {estimatedKhmerSpeech && (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {language === 'km'
                        ? 'ស្គ្រីប AI នឹងចាប់ផ្តើមពីចំណុចសំខាន់ភ្លាមៗ ហើយនិយាយឱ្យរហ័ស ច្បាស់ សមនឹងរយៈពេលវីដេអូដែលបានជ្រើស។'
                        : 'AI narration starts with the key point and fits the selected clip. Speech stays clear at a brisk pace.'}
                    </p>
                  )}
                </div>

                {/* Khmer Voice-over Section */}
                <div className="space-y-3 pt-4 border-t border-brand-100">
                  <button
                    type="button"
                    onClick={() => setVoiceOverEnabled(!voiceOverEnabled)}
                    className="w-full flex items-center justify-between"
                  >
                    <h4 className="text-sm font-bold text-brand-700 flex items-center gap-2">
                      <Mic size={16} className="text-brand-500" />
                      {t('voiceOverLabel')}
                    </h4>
                    <div className={cn(
                      "w-10 h-6 rounded-full transition-colors relative shrink-0",
                      voiceOverEnabled ? "bg-brand-600" : "bg-brand-100"
                    )}>
                      <div className={cn(
                        "absolute top-1 w-4 h-4 rounded-full bg-white transition-all",
                        voiceOverEnabled ? "left-5" : "left-1"
                      )} />
                    </div>
                  </button>
                  {voiceOverEnabled && (
                    <div className="space-y-3">
                      <textarea
                        value={voiceOverText}
                        onChange={(e) => setVoiceOverText(e.target.value)}
                        placeholder={t('voiceOverPlaceholder')}
                        className="w-full h-24 p-4 rounded-xl bg-brand-50 border border-brand-200 outline-none text-sm resize-none dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                      />
                      <p className={cn(
                        "text-xs",
                        manualScriptFitWarning ? "font-semibold text-amber-700 dark:text-amber-400" : "text-brand-400",
                      )}>
                        {manualScriptFitWarning === 'short'
                          ? (language === 'km'
                              ? `ពាក្យនិយាយមើលទៅខ្លីពេកសម្រាប់វីដេអូ ${videoDuration} វិនាទី (ប៉ាន់ស្មាន ~${manualScriptEstimatedSeconds!.toFixed(1)} វិនាទី)។ សូមបន្ថែមព័ត៌មាន ឬជ្រើសវីដេអូខ្លីជាងនេះ។`
                              : `This looks short for a ${videoDuration}-second video (~${manualScriptEstimatedSeconds!.toFixed(1)}s estimated). Add detail or choose a shorter video.`)
                          : manualScriptFitWarning === 'long'
                            ? (language === 'km'
                                ? `ពាក្យនិយាយមើលទៅវែងពេកសម្រាប់វីដេអូ ${videoDuration} វិនាទី (ប៉ាន់ស្មាន ~${manualScriptEstimatedSeconds!.toFixed(1)} វិនាទី)។ សូមកាត់បន្ថយ ឬជ្រើសវីដេអូវែងជាងនេះ។`
                                : `This looks long for a ${videoDuration}-second video (~${manualScriptEstimatedSeconds!.toFixed(1)}s estimated). Shorten it or choose a longer video.`)
                            : (language === 'km'
                                ? `សម្រាប់វីដេអូ ${videoDuration} វិនាទី សំឡេងគួរនិយាយប្រហែល ${videoDuration - 1} វិនាទី។ បើប្រយោគខ្លីពេក សូមបន្ថែមព័ត៌មាន ឬជ្រើសវីដេអូខ្លីជាងនេះ។`
                                : `For a ${videoDuration}-second video, narration should last about ${videoDuration - 1} seconds. Add detail to a short script or choose a shorter video.`)}
                      </p>
                      <div className="flex bg-brand-50 p-1 rounded-xl border border-brand-100 w-fit">
                        {[
                          { id: 'Female', label: language === 'km' ? 'សំឡេងស្រី' : 'Female' },
                          { id: 'Male', label: language === 'km' ? 'សំឡេងប្រុស' : 'Male' },
                        ].map((voice) => (
                          <button
                            key={voice.id}
                            type="button"
                            onClick={() => {
                              const nextGender = voice.id as VoiceGender;
                              setVoiceGender(nextGender);
                              setVoicePersona(nextGender === 'Male' ? 'piseth' : 'sreymom');
                            }}
                            className={cn(
                              "px-4 py-1.5 rounded-lg text-[10px] font-black transition-all",
                              voiceGender === voice.id ? "bg-white dark:bg-slate-800 text-brand-700 shadow-sm" : "text-brand-400 hover:text-brand-700"
                            )}
                          >
                            {voice.label}
                          </button>
                        ))}
                      </div>
                      <fieldset className="space-y-2">
                        <legend className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                          {language === 'km' ? 'របៀបនិយាយ' : 'Delivery style'}
                        </legend>
                        <div className="flex flex-wrap gap-2">
                          {(['news', 'conversational'] as const).map((style) => (
                            <button key={style} type="button" aria-pressed={voiceDeliveryStyle === style}
                              onClick={() => setVoiceDeliveryStyle(style)}
                              className={cn('rounded-lg border px-3 py-2 text-xs font-semibold', voiceDeliveryStyle === style
                                ? 'border-brand-500 bg-brand-600 text-white' : 'border-brand-200 bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-200')}>
                              {style === 'news' ? (language === 'km' ? 'ពន្យល់ព័ត៌មាន' : 'News explainer')
                                : (language === 'km' ? 'សន្ទនា' : 'Conversational')}
                            </button>
                          ))}
                        </div>
                      </fieldset>
                    </div>
                  )}
                </div>

                {/* AI Caption Generator Section */}
                <div className="space-y-4 pt-4 border-t border-brand-100">
                  <div className="flex flex-wrap justify-between items-center gap-3">
                    <h4 className="text-sm font-bold text-brand-700 flex items-center gap-2">
                      <Sparkles size={16} className="text-brand-500" />
                      {t('aiCaptionGenerator')}
                    </h4>
                    <div className="flex flex-wrap justify-end gap-2">
                      <div className="flex bg-brand-50 p-1 rounded-xl border border-brand-100">
                        {['Khmer', 'English'].map(lang => (
                          <button key={lang} onClick={() => setCaptionLanguage(lang as any)} className={cn("px-3 py-1 rounded-lg text-[10px] font-black", captionLanguage === lang ? "bg-white dark:bg-slate-800 text-brand-700 shadow-sm" : "text-brand-400")}>{lang}</button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <textarea 
                      value={aiCaption} 
                      onChange={(e) => setAiCaption(e.target.value)} 
                      placeholder={t('captionPlaceholderVideoVoice')}
                      className="w-full h-24 p-4 rounded-xl bg-brand-50/50 border border-brand-100 outline-none text-sm resize-none italic text-brand-600 dark:bg-slate-800/50 dark:border-slate-600 dark:text-brand-300"
                    />
                    <button 
                      onClick={handleGenerateCaption}
                      disabled={!videoPrompt || isGeneratingCaption}
                      className="w-full py-2.5 bg-brand-100 text-brand-700 rounded-xl text-xs font-bold hover:bg-brand-200 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {isGeneratingCaption ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      {t('generateCaptionBtn')}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('scriptTextLabel')}</label>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {language === 'km'
                      ? 'ជ្រើសភាសាសំឡេងខាងក្រោម។ បើជ្រើសខ្មែរ អត្ថបទអង់គ្លេសនឹងត្រូវបកប្រែជាខ្មែរមុនអាន។'
                      : 'Choose the spoken language below. Khmer voice translates English text to Khmer before speaking.'}
                  </p>
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                    {language === 'km' ? 'ភាសាសំឡេង' : 'Spoken language'}
                  </legend>
                  <div className="flex gap-2">
                    {(['Khmer', 'English'] as const).map((spokenLanguage) => (
                      <button key={spokenLanguage} type="button" aria-pressed={voiceLanguage === spokenLanguage}
                        onClick={() => setVoiceLanguage(spokenLanguage)}
                        className={cn('rounded-lg border px-4 py-2 text-sm font-semibold', voiceLanguage === spokenLanguage
                          ? 'border-brand-500 bg-brand-600 text-white' : 'border-brand-200 bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-200')}>
                        {spokenLanguage === 'Khmer' ? (language === 'km' ? 'ខ្មែរ' : 'Khmer') : (language === 'km' ? 'អង់គ្លេស' : 'English')}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <div className="flex justify-between items-end">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                    {language === 'km' ? 'ភេទសំឡេង' : 'Voice Type'}
                  </label>
                  <div className="flex bg-brand-50 p-1 rounded-xl border border-brand-100">
                    {[
                      { id: 'Female', label: language === 'km' ? 'សំឡេងស្រី' : 'Female' },
                      { id: 'Male', label: language === 'km' ? 'សំឡេងប្រុស' : 'Male' },
                    ].map(voice => (
                      <button
                        key={voice.id}
                        type="button"
                        onClick={() => {
                          const nextGender = voice.id as VoiceGender;
                          setVoiceGender(nextGender);
                          setVoicePersona(nextGender === 'Male' ? 'piseth' : 'sreymom');
                        }}
                        className={cn(
                          "px-4 py-1.5 rounded-lg text-[10px] font-black transition-all",
                          voiceGender === voice.id ? "bg-white dark:bg-slate-800 text-brand-700 shadow-sm" : "text-brand-400 hover:text-brand-700"
                        )}
                      >
                        {voice.label}
                      </button>
                    ))}
                  </div>
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                    {language === 'km' ? 'របៀបនិយាយ' : 'Delivery style'}
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {(['news', 'conversational'] as const).map((style) => (
                      <button key={style} type="button" aria-pressed={voiceDeliveryStyle === style}
                        onClick={() => setVoiceDeliveryStyle(style)}
                        className={cn('rounded-lg border px-3 py-2 text-xs font-semibold', voiceDeliveryStyle === style
                          ? 'border-brand-500 bg-brand-600 text-white' : 'border-brand-200 bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-200')}>
                        {style === 'news' ? (language === 'km' ? 'ពន្យល់ព័ត៌មាន' : 'News explainer')
                          : (language === 'km' ? 'សន្ទនា' : 'Conversational')}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {language === 'km' ? 'របៀបពន្យល់ព័ត៌មានប្រើល្បឿនមធ្យម និងផ្អាកតាមឃ្លាដូចវីដេអូយោង។' : 'News explainer uses a measured, human pace and short pauses between ideas, like the reference video.'}
                  </p>
                </fieldset>
                <div className="hidden">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                      {language === 'km' ? 'ជ្រើសសំឡេងមនុស្ស' : 'Human Voice Persona'}
                    </label>
                    <span className="rounded-full bg-emerald-50 px-3 py-1 text-[10px] font-black text-emerald-700 border border-emerald-100">
                      {language === 'km' ? 'សំឡេងធម្មជាតិ' : 'Natural voice'}
                    </span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {Object.values(voicePersonas).map((persona) => (
                      <button
                        key={persona.id}
                        type="button"
                        onClick={() => {
                          setVoicePersona(persona.id);
                          setVoiceGender(persona.gender);
                        }}
                        className={cn(
                          "text-left rounded-2xl border p-4 transition-all min-h-[116px]",
                          voicePersona === persona.id
                            ? "border-brand-400 bg-white dark:bg-slate-800 shadow-lg ring-2 ring-brand-100"
                            : "border-brand-100 bg-brand-50/70 hover:bg-white dark:hover:bg-slate-800 hover:border-brand-300"
                        )}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <p className="text-lg font-display font-black text-brand-700">{persona.name}</p>
                            <p className="text-[10px] font-bold uppercase tracking-widest text-brand-400">
                              {persona.gender === 'Female'
                                ? (language === 'km' ? 'សំឡេងស្រី' : 'Female voice')
                                : (language === 'km' ? 'សំឡេងប្រុស' : 'Male voice')}
                            </p>
                          </div>
                          <div className={cn(
                            "h-9 w-9 rounded-xl flex items-center justify-center",
                            voicePersona === persona.id ? "bg-brand-600 text-white" : "bg-white dark:bg-slate-800 text-brand-500"
                          )}>
                            <Mic size={18} />
                          </div>
                        </div>
                        <p className="mt-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{persona.description}</p>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="hidden">
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                      {language === 'km' ? 'សំឡេងខ្មែរ' : 'Khmer Voice'}
                    </span>
                    <select
                      value={selectedKhmerVoiceURI}
                      onChange={(event) => setSelectedKhmerVoiceURI(event.target.value)}
                      className="w-full rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700 outline-none dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                    >
                      <option value="">
                        {khmerVoices.length
                          ? (language === 'km' ? 'ជ្រើសដោយស្វ័យប្រវត្តិ' : 'Auto select')
                          : (language === 'km' ? 'មិនមាន Khmer voice ក្នុង browser' : 'No Khmer voice detected')}
                      </option>
                      {khmerVoices.map((voice) => (
                        <option key={voice.voiceURI} value={voice.voiceURI}>
                          {voice.name} ({voice.lang})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">
                      {language === 'km' ? 'សំឡេងអង់គ្លេស' : 'English Voice'}
                    </span>
                    <select
                      value={selectedEnglishVoiceURI}
                      onChange={(event) => setSelectedEnglishVoiceURI(event.target.value)}
                      className="w-full rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700 outline-none dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                    >
                      <option value="">{language === 'km' ? 'ជ្រើសដោយស្វ័យប្រវត្តិ' : 'Auto select'}</option>
                      {englishVoices.map((voice) => (
                        <option key={voice.voiceURI} value={voice.voiceURI}>
                          {voice.name} ({voice.lang})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <textarea value={ttsText} onChange={(e) => setTtsText(e.target.value)} className="w-full h-48 p-4 rounded-2xl bg-brand-50 border border-brand-200 outline-none transition-all resize-none dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100" />
                <p className="rounded-2xl border border-brand-100 bg-brand-50 px-4 py-3 text-xs font-semibold text-brand-700">
                  {voiceLanguage === 'Khmer'
                    ? (language === 'km' ? 'សំឡេងខ្មែរនឹងអានអត្ថបទជាភាសាខ្មែរ។ បើអត្ថបទមានអង់គ្លេស ប្រព័ន្ធនឹងបកប្រែមុន។' : 'Khmer voice reads a Khmer script. English words are translated before speech.')
                    : (language === 'km' ? 'សំឡេងអង់គ្លេសត្រូវការអត្ថបទអង់គ្លេស។' : 'English voice requires English text.')}
                </p>
                {false && ttsText && /[\u1780-\u17FF]/.test(ttsText) && !hasKhmerVoice && (
                  <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800">
                    {language === 'km'
                      ? 'Chrome/Windows របស់អ្នកមិនឃើញមាន Khmer voice ទេ។ ប្រសិនបើវានៅតែអានជាអង់គ្លេស សូមដំឡើង Khmer language/voice ក្នុង Windows Settings ឬប្រើ browser/device ដែលមាន Khmer TTS។'
                      : 'No Khmer browser voice was detected. If Khmer still reads with an English accent, install a Khmer language/voice in Windows Settings or use a browser/device with Khmer TTS.'}
                  </p>
                )}
              </div>
            )}
            {activeTool === 'video' && (resumableVideoJob || recoverableVideoStart) && (
              <button
                type="button"
                onClick={() => void handleResumeVideo()}
                disabled={loading || audioLoading}
                className="w-full border-2 border-brand-300 bg-brand-50 text-brand-700 font-bold py-4 rounded-2xl flex items-center justify-center gap-3 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
              >
                {loading ? <Loader2 className="animate-spin" /> : <RefreshCw size={20} />}
                <span>{language === 'km' ? 'បន្តវីដេអូដែលកំពុងដំណើរការ' : 'Resume processing video'}</span>
              </button>
            )}
            <button
              onClick={() => {
                if (activeTool === 'video') {
                  void handleGenerateVideo();
                } else {
                  void handleGenerateAudio();
                }
              }}
              disabled={loading || audioLoading}
              className="w-full bg-gradient-to-r from-brand-600 to-crab-shell text-white font-bold py-5 rounded-2xl flex items-center justify-center gap-3 shadow-xl disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {loading || audioLoading ? <Loader2 className="animate-spin" /> : <Sparkles size={22} />}
              <span className="text-lg">
                {loading || audioLoading
                  ? t('generating')
                  : activeTool === 'video'
                    ? (language === 'km'
                      ? `បង្កើតវីដេអូ ${videoAspectRatio}`
                      : `Generate ${videoAspectRatio} video`)
                    : t('generateWithAi')}
              </span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-7">
          <div className="glass p-8 rounded-[2.5rem] min-h-[600px] flex flex-col relative overflow-hidden">
            <div className="flex justify-between items-center mb-8">
              <h3 className="text-xl font-bold text-brand-700 flex items-center gap-2">
                <div className="w-2 h-6 bg-brand-500 rounded-full" />
                {t('aiGenerationResult')}
              </h3>
              {(generatedVideo || generatedAudio || voiceFallbackMessage) && (
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.94 }}
                  onClick={handleDownload}
                  className="p-3 bg-brand-50 text-brand-500 hover:bg-brand-100 rounded-xl transition-all border border-brand-200"
                >
                  <Download size={20} />
                </motion.button>
              )}
            </div>
            <div className="flex-1 flex flex-col items-center justify-center">
              {loading || audioLoading ? (
                <div className="text-center space-y-4">
                  <Loader2 className="w-12 h-12 animate-spin text-brand-600 mx-auto" />
                  <p className="text-brand-700 font-bold">
                    {trimmingSpeechTail
                      ? (language === 'km' ? 'កំពុងកាត់ចុងវីដេអូក្រោយសំឡេងចប់...' : 'Removing the silent video ending...')
                      : lipSyncBusy
                      ? (language === 'km' ? 'កំពុងតម្រឹមសំឡេងវីដេអូ...' : 'Adjusting video audio timing...')
                      : watermarking
                      ? t('addingLogo')
                      : addingVoiceOver
                        ? t('addingVoiceOver')
                        : mergingSegments
                          ? t('mergingSegments')
                          : segmentProgress
                            ? `${t('generatingSegmentPrefix')} ${segmentProgress.current} ${t('generatingSegmentJoiner')} ${segmentProgress.total}`
                            : t('craftingContent')}
                  </p>
                </div>
              ) : activeTool === 'video' && generatedVideo ? (
                <div className="w-full space-y-6">
                  <div className="mx-auto w-fit rounded-full border border-brand-200 bg-brand-50 px-4 py-2 text-xs font-black text-brand-700 dark:border-slate-600 dark:bg-slate-800 dark:text-brand-300">
                    {generatedVideoAspectRatio === '1:1'
                      ? (language === 'km' ? 'វីដេអូការ៉េ 1:1' : 'Square video · 1:1')
                      : generatedVideoAspectRatio === '16:9'
                      ? (language === 'km' ? 'វីដេអូ YouTube ផ្ដេក 16:9' : 'YouTube landscape video · 16:9')
                      : (language === 'km' ? 'វីដេអូ TikTok បញ្ឈរ 9:16' : 'TikTok portrait video · 9:16')}
                  </div>
                  {videoVoiceQualityNotice && (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm font-semibold text-amber-800">
                      {videoVoiceQualityNotice}
                    </div>
                  )}
                  {generatedVideoHasSpeech && <div className="rounded-2xl border border-slate-200 p-4 text-sm dark:border-slate-700">
                    <p className="font-semibold">Narration script for review</p>
                    <p className="mt-1 whitespace-pre-wrap">{reviewNarrationScript || voiceOverText || 'The saved video contains speech; review the audio in the player.'}</p>
                    <p className="mt-2 text-xs">Selected voice: {voiceGender}. Use the video player to preview its audio.</p>
                    {videoNeedsReview && <p className="mt-2 text-xs text-amber-700">Automatic verification did not pass. Listen to the full clip and compare it with the script before confirming publication. A new video generation may incur additional charges.</p>}
                  </div>}
                  {videoNeedsReview && retainedClips.length > 0 ? retainedClips.map((clip, index) => (
                    <div key={index} className="space-y-2">
                      <GeneratedVideoPlayer src={clip} language={language} aspectRatio={generatedVideoAspectRatio} />
                      <a href={clip} download={`review-clip-${index + 1}.mp4`} className="text-brand-700 underline">
                        {language === 'km' ? 'ទាញយកឈុត' : 'Download clip'} {index + 1}
                      </a>
                    </div>
                  )) : <GeneratedVideoPlayer src={generatedVideo} language={language} aspectRatio={generatedVideoAspectRatio} onDuration={setTiktokVideoSeconds} />}
                  {!videoNeedsReview && generatedVideoHasSpeech && (
                    <div className="rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                      <label htmlFor="video-audio-offset" className="block font-bold">
                        {language === 'km' ? 'តម្រឹមសំឡេងជាមួយមាត់' : 'Align audio with mouth movement'}
                        {' · '}{lipSyncOffsetMs > 0 ? '+' : ''}{lipSyncOffsetMs} ms
                      </label>
                      <input
                        id="video-audio-offset"
                        type="range"
                        min={-1000}
                        max={1000}
                        step={50}
                        value={lipSyncOffsetMs}
                        onChange={(event) => setLipSyncOffsetMs(Number(event.target.value))}
                        className="mt-3 w-full accent-amber-600"
                      />
                      <p className="mt-2 text-xs leading-relaxed">
                        {language === 'km'
                          ? 'លេខអវិជ្ជមានធ្វើឱ្យសំឡេងមកមុន; លេខវិជ្ជមានធ្វើឱ្យសំឡេងមកក្រោយ។ កែបានតែការខុសពេលថេរ មិនអាចកែទម្រង់មាត់ខុសពាក្យបានទេ។'
                          : 'Negative moves speech earlier; positive moves it later. This fixes a consistent timing offset, not incorrect mouth shapes.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleAdjustLipSync()}
                        disabled={!lipSyncOffsetMs || loading || !user}
                        className="mt-3 rounded-xl bg-brand-600 px-4 py-2 font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {language === 'km' ? 'កែ និងរក្សាវីដេអូថ្មី' : 'Apply and save corrected video'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTrimAfterSpeech()}
                        disabled={loading || !user}
                        className="ml-2 mt-3 rounded-xl border border-brand-300 px-4 py-2 font-bold text-brand-700 disabled:cursor-not-allowed disabled:opacity-50 dark:text-brand-300"
                      >
                        {language === 'km' ? 'កាត់ចុងក្រោយសំឡេងចប់' : 'Remove video after speech ends'}
                      </button>
                    </div>
                  )}
                  {(videoNeedsReview || performanceNeedsReview) && (
                    <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
                      <input
                        type="checkbox"
                        checked={false}
                        className="mt-0.5 h-5 w-5 shrink-0 accent-amber-600"
                        onChange={() => {
                          setVideoNeedsReview(false);
                          setPerformanceNeedsReview(false);
                        }}
                      />
                      <span>
                        {language === 'km'
                          ? 'ខ្ញុំបានមើល និងស្តាប់វីដេអូរួចហើយ។ ខ្ញុំយល់ព្រមថា សំឡេង ពាក្យ ចលនាមាត់ និងរូបភាពអាចផុសបាន។'
                          : 'I watched and listened to the video and confirm that its speech, lip sync and visuals are ready to publish.'}
                        <span className="mt-1 block text-xs font-bold text-amber-700">
                          {language === 'km'
                            ? 'ត្រូវធីកប្រអប់នេះ ដើម្បីបើកការកំណត់ពេលផុស។'
                            : 'Check this box to enable scheduling and publishing.'}
                        </span>
                      </span>
                    </label>
                  )}
                  {tiktokUser && (
                    <p className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                      {language === 'km'
                        ? 'ប៊ូតុង Post to TikTok ប្រើ Direct Post។ ជ្រើសអ្នកមើលវីដេអូ និងយល់ព្រមខាងក្រោម រួចចុចប៊ូតុងនេះម្ដង ដើម្បីផ្ញើទៅផ្សាយដោយមិនចាំបាច់បញ្ចប់នៅក្នុង TikTok។'
                        : 'Post to TikTok uses Direct Post. Choose visibility and consent below, then post here without finishing in the TikTok inbox.'}
                    </p>
                  )}
                  {tiktokUser && (
                    <div className="mb-3 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-slate-800">
                      {tiktokCreatorLoading && <p>Loading TikTok creator settings...</p>}
                      {tiktokCreatorError && <p role="alert" className="text-red-700">{tiktokCreatorError} Reconnect TikTok if video.publish was recently approved.</p>}
                      {tiktokCreator && (
                        <>
                          <p className="font-semibold">Posting to {tiktokCreator.creator_nickname || tiktokCreator.creator_username}</p>
                          <p className="text-xs">Choose a visibility option provided by TikTok for this account.</p>
                          <label className="block font-semibold" htmlFor="tiktok-privacy">Who can view this video?</label>
                          <select id="tiktok-privacy" value={tiktokPrivacy} onChange={(event) => setTiktokPrivacy(event.target.value)} className="w-full rounded-lg border bg-white p-2">
                            <option value="">Select visibility</option>
                            {tiktokCreator.privacy_level_options.map((option) => (
                              <option key={option} value={option} disabled={option === 'SELF_ONLY' && tiktokBrandedContent}>
                                {option === 'PUBLIC_TO_EVERYONE' ? 'Everyone' : option === 'MUTUAL_FOLLOW_FRIENDS' ? 'Friends' : option === 'FOLLOWER_OF_CREATOR' ? 'Followers' : 'Only me'}
                              </option>
                            ))}
                          </select>
                          {!tiktokCreator.privacy_level_options.includes('PUBLIC_TO_EVERYONE') && (
                            <div className="space-y-2 rounded-lg bg-white/70 p-3 text-xs">
                              <p>{tiktokCreator.privacy_level_options.includes('FOLLOWER_OF_CREATOR')
                                ? (language === 'km'
                                  ? 'គណនី TikTok នេះជា Private។ ដើម្បីឱ្យ Public បង្ហាញ សូមបិទ Private account ក្នុង TikTok: Profile → Menu → Settings and privacy → Privacy។'
                                  : 'This TikTok account is private. To make Public available, turn off Private account in TikTok: Profile → Menu → Settings and privacy → Privacy.')
                                : (language === 'km' ? 'TikTok មិនបានផ្តល់ជម្រើស Public សម្រាប់គណនីនេះទេ។' : 'TikTok has not offered Public for this account.')}</p>
                              <p>{language === 'km' ? 'ការផុសជា Public ត្រូវការឱ្យ TikTok អនុម័ត app នេះសម្រាប់ការផ្សាយសាធារណៈផងដែរ។' : 'Public posting also requires TikTok approval of this app.'}</p>
                              <button type="button" onClick={() => setTiktokCreatorRefresh((value) => value + 1)} className="inline-flex items-center gap-1.5 font-semibold text-brand-700 hover:underline">
                                <RefreshCw size={13} />{language === 'km' ? 'ពិនិត្យជម្រើសម្ដងទៀត' : 'Refresh options'}
                              </button>
                            </div>
                          )}
                          <p className="text-xs">Video: {tiktokVideoSeconds?.toFixed(1) || 'loading'}s · Account limit: {tiktokCreator.max_video_post_duration_sec || 'unknown'}s</p>
                          {([
                            ['Allow comments', tiktokAllowComment, setTiktokAllowComment, tiktokCreator.comment_disabled],
                            ['Allow Duet', tiktokAllowDuet, setTiktokAllowDuet, tiktokCreator.duet_disabled],
                            ['Allow Stitch', tiktokAllowStitch, setTiktokAllowStitch, tiktokCreator.stitch_disabled],
                          ] as const).map(([label, checked, setter, disabled]) => (
                            <label key={label} className="flex items-center gap-2"><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => setter(event.target.checked)} />{label}{disabled ? ' (disabled in TikTok)' : ''}</label>
                          ))}
                          <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokCommercial} onChange={(event) => { setTiktokCommercial(event.target.checked); setTiktokOwnBrand(false); setTiktokBrandedContent(false); }} />This video promotes a brand, product or service</label>
                          {tiktokCommercial && (
                            <div className="space-y-2 pl-5">
                              <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokOwnBrand} onChange={(event) => setTiktokOwnBrand(event.target.checked)} />Your brand (Promotional content)</label>
                              <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokBrandedContent} disabled={tiktokPrivacy === 'SELF_ONLY'} onChange={(event) => setTiktokBrandedContent(event.target.checked)} />Branded content (Paid partnership)</label>
                              {tiktokPrivacy === 'SELF_ONLY' && <p className="text-xs">Branded content cannot be private.</p>}
                            </div>
                          )}
                          <label className="flex items-start gap-2 border-t pt-3"><input type="checkbox" checked={tiktokConsent} onChange={(event) => setTiktokConsent(event.target.checked)} />By posting, you agree to TikTok&apos;s {tiktokBrandedContent ? 'Branded Content Policy and ' : ''}Music Usage Confirmation.</label>
                        </>
                      )}
                    </div>
                  )}
                  {tiktokPublishResult && (
                    <div className="mb-3 rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" aria-live="polite">
                      <p className="font-semibold">
                        {tiktokPublishResult.status === 'PUBLISH_COMPLETE'
                          ? 'TikTok confirmed this video was published.'
                          : tiktokPublishResult.status === 'SEND_TO_USER_INBOX'
                            ? 'TikTok returned an inbox draft instead of a published post. Open TikTok to finish this one.'
                            : tiktokPublishResult.status === 'FAILED'
                              ? `TikTok could not publish this video: ${tiktokPublishResult.failReason || 'Unknown reason'}`
                              : 'Direct Post submitted. TikTok is still processing it.'}
                      </p>
                      {tiktokStatusError && <p className="mt-2 text-red-700">{tiktokStatusError}</p>}
                      <button type="button" onClick={() => setTiktokStatusRefresh((value) => value + 1)} className="mt-2 font-semibold underline">
                        Check TikTok status
                      </button>
                    </div>
                  )}
                  <div className="flex flex-col gap-4 sm:flex-row">
                    {tiktokUser ? (
                      <button 
                        onClick={() => handlePostToTikTok(generatedVideo!)}
                        disabled={isPostingTikTok || videoNeedsReview || performanceNeedsReview || (tiktokPublishResult !== null && tiktokPublishResult.status !== 'FAILED')}
                        className="flex-1 bg-black text-white font-bold py-4 rounded-2xl flex items-center justify-center gap-3 shadow-xl hover:bg-slate-900 transition-all disabled:opacity-50"
                      >
                        {isPostingTikTok ? <Loader2 size={20} className="animate-spin" /> : (
                          <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" xmlns="http://www.w3.org/2000/svg">
                            <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.06 3.42-.01 6.83-.02 10.25-.17 4.14-4.23 7.25-8.26 6.5-3.94-.73-6.47-5.11-4.67-8.73 1.14-2.2 3.86-3.54 6.32-3.14.05 1.58 0 3.16 0 4.74-1.57-.14-3.29.35-4.23 1.71-.96 1.39-.64 3.55.75 4.53 1.38.97 3.56.64 4.53-.75.28-.38.39-.84.41-1.3.02-3.58 0-7.17.01-10.75 0-2.87 0-5.74 0-8.61z"/>
                          </svg>
                        )}
                        {t('postToTiktok')} {tiktokUser ? `(@${tiktokDisplayName})` : ''}
                      </button>
                    ) : (
                      <button 
                        onClick={handleTikTokAuth}
                        disabled={isAuthenticating}
                        className="flex-1 bg-brand-600 text-white font-bold py-4 rounded-2xl flex items-center justify-center gap-3 shadow-xl hover:bg-brand-700 transition-all disabled:opacity-50"
                      >
                        {isAuthenticating ? <Loader2 size={20} className="animate-spin" /> : (
                          <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" xmlns="http://www.w3.org/2000/svg">
                            <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.06 3.42-.01 6.83-.02 10.25-.17 4.14-4.23 7.25-8.26 6.5-3.94-.73-6.47-5.11-4.67-8.73 1.14-2.2 3.86-3.54 6.32-3.14.05 1.58 0 3.16 0 4.74-1.57-.14-3.29.35-4.23 1.71-.96 1.39-.64 3.55.75 4.53 1.38.97 3.56.64 4.53-.75.28-.38.39-.84.41-1.3.02-3.58 0-7.17.01-10.75 0-2.87 0-5.74 0-8.61z"/>
                          </svg>
                        )}
                        {t('connectTiktok')}
                      </button>
                    )}
                    <button
                      onClick={() => handleScheduleThisVideo('TELEGRAM')}
                      className={`flex items-center justify-center gap-2 rounded-2xl border px-5 py-4 font-bold transition-all ${videoNeedsReview || performanceNeedsReview
                        ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                        : 'border-brand-200 bg-brand-100 text-brand-700 hover:bg-brand-200'}`}
                      title={videoNeedsReview || performanceNeedsReview ? (language === 'km' ? 'សូមធីក Checkbox ពិនិត្យគុណភាពសិន' : 'Confirm the quality review checkbox first') : 'Schedule for later'}
                    >
                      <Calendar size={24} />
                      <span>{videoNeedsReview || performanceNeedsReview
                        ? (language === 'km' ? 'បញ្ជាក់គុណភាពសិន' : 'Confirm to schedule')
                        : t('scheduleBtn')}</span>
                    </button>
                    <button
                      onClick={handlePrepareYouTubeVideo}
                      disabled={isGeneratingCaption}
                      className="flex items-center justify-center gap-2 rounded-2xl bg-red-600 px-5 py-4 font-bold text-white shadow-xl transition-all hover:bg-red-700 disabled:opacity-50"
                      title={generatedVideoAspectRatio === '16:9'
                        ? (language === 'km' ? 'រៀបចំវីដេអូផ្ដេក 16:9 និងអត្ថបទសម្រាប់ YouTube' : 'Prepare this 16:9 landscape video and copy for YouTube')
                        : (language === 'km' ? 'បង្កើតវីដេអូថ្មីផ្ដេក 16:9 សម្រាប់ YouTube' : 'Generate a new 16:9 landscape video for YouTube')}
                    >
                      {isGeneratingCaption && captionPlatform === 'YouTube'
                        ? <Loader2 size={24} className="animate-spin" />
                        : <Youtube size={24} />}
                      <span>{generatedVideoAspectRatio === '16:9'
                        ? (language === 'km' ? 'រៀបចំ YouTube 16:9' : 'Prepare YouTube 16:9')
                        : (language === 'km' ? 'បង្កើតថ្មី YouTube ផ្ដេក 16:9' : 'Generate new YouTube 16:9')}</span>
                    </button>
                  </div>
                </div>
              ) : activeTool === 'video' && recoverableVideoUrl ? (
                <div className="w-full space-y-4">
                  <div className="rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm font-semibold text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
                    {language === 'km'
                      ? 'វីដេអូដែលបានបង្កើតត្រូវបានរក្សាទុក ប៉ុន្តែការបញ្ចប់សំឡេង ឬការផ្ទុកឡើងមិនទាន់រួច។ សូមចុច «បន្តវីដេអូដែលកំពុងដំណើរការ» ដើម្បីបញ្ចប់ការងារដដែល។'
                      : 'The generated clip is saved, but narration or upload did not finish. Use Resume processing video to complete the same job.'}
                  </div>
                  <GeneratedVideoPlayer src={recoverableVideoUrl} language={language} aspectRatio={generatedVideoAspectRatio} />
                  <a href={getUntransformedImageKitVideoUrl(recoverableVideoUrl)} download="original-video-preview.mp4" className="inline-block text-sm font-semibold text-brand-700 underline dark:text-brand-300">
                    {language === 'km' ? 'ទាញយកវីដេអូដើមសម្រាប់ពិនិត្យ' : 'Download original clip for review'}
                  </a>
                </div>
              ) : activeTool === 'voice' && (generatedAudio || voiceFallbackMessage) ? (
                <div className="text-center space-y-6">
                  <Volume2 size={64} className="text-brand-600 mx-auto" />
                  {generatedAudio ? (
                    <>
                      <audio src={generatedAudio} controls className="w-full" />
                      {generatedVoiceScript && generatedVoiceScript !== ttsText && <p className="rounded-xl bg-brand-50 p-3 text-left text-sm text-brand-800 dark:bg-slate-800 dark:text-brand-100">{language === 'km' ? 'អត្ថបទដែលបានអាន៖ ' : 'Spoken script: '}{generatedVoiceScript}</p>}
                      {voiceFallbackMessage && <p role="status" className="rounded-xl bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">{voiceFallbackMessage}</p>}
                    </>
                  ) : (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm font-semibold text-amber-800 space-y-4">
                      <p>{voiceFallbackMessage}</p>
                      <div className="flex flex-wrap justify-center gap-3">
                        <button type="button" onClick={() => void handleGenerateAudio()} disabled={audioLoading}
                          className="rounded-xl bg-brand-700 px-4 py-2 text-white hover:bg-brand-800 disabled:opacity-50 transition-all">
                          {language === 'km' ? 'បង្កើតសំឡេងម្ដងទៀត' : 'Retry audio generation'}
                        </button>
                        {voiceLanguage === 'English' && !/[\u1780-\u17FF]/.test(ttsText) && <button
                          type="button"
                          onClick={() => speakWithBrowserVoice()}
                          className="rounded-xl bg-brand-700 px-4 py-2 text-white hover:bg-brand-800 transition-all"
                        >
                          {language === 'km' ? 'ចាក់សំឡេងម្ដងទៀត' : 'Play again'}
                        </button>}
                        <button
                          type="button"
                          onClick={handleDownload}
                          className="rounded-xl border border-brand-300 bg-white dark:bg-slate-800 px-4 py-2 text-brand-700 hover:bg-brand-50 dark:hover:bg-slate-700 transition-all inline-flex items-center gap-2"
                        >
                          <Download size={16} />
                          {language === 'km' ? 'ទាញយកអត្ថបទសំឡេង' : 'Download script'}
                        </button>
                        {voiceLanguage === 'English' && <button
                          type="button"
                          onClick={stopBrowserVoice}
                          className="rounded-xl border border-amber-300 bg-white dark:bg-slate-800 px-4 py-2 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-slate-700 transition-all"
                        >
                          {language === 'km' ? 'បញ្ឈប់សំឡេង' : 'Stop voice'}
                        </button>}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center text-brand-300 space-y-4">
                  <Sparkles size={48} className="mx-auto" />
                  <p>{t('yourAiContentWillAppear')}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

    </div>
  );
};

export default VideoVoice;
