// Client for Google's Gemini Live realtime voice API: one open WebSocket where
// the model listens, reasons, and speaks continuously, instead of this app's
// usual record -> stop -> transcribe -> generate-text -> synthesize-speech
// round trip. The browser connects directly to Google (not through this app's
// server) using a short-lived ephemeral token minted by api/_geminiLive.js, so
// mic audio streams out and reply audio streams back with no per-turn HTTP
// request at all.
// Google's own server-side voice-activity detection decides when the user
// started/stopped talking, so unlike the rest of this app's voice flow there is
// no local silence-timeout logic here: audio just streams continuously while
// the session is open.

const GEMINI_LIVE_WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const MIC_SAMPLE_RATE = 16000;
const PLAYBACK_SAMPLE_RATE = 24000;
// At a typical 48 kHz native capture rate this is about 21 ms of microphone
// audio per callback, so the server can detect the end of speech promptly.
const MIC_BUFFER_FRAMES = 1024;
// Keep the model's own voice and the room echo out of the next question.
const PLAYBACK_ECHO_TAIL_SECONDS = 0.35;
// Allow a brief window for an incoming transcript to identify an app-handled
// command, without holding an ordinary spoken reply until generation finishes.
const REPLY_COMMAND_GRACE_MS = 300;
// Gemini sends inputTranscription independently of turnComplete, with no
// guaranteed ordering. Give the final transcript a short chance to arrive
// before deciding that a completed voice turn had no app command.
const TRANSCRIPT_SETTLE_MS = 150;
const LATE_TRANSCRIPT_WAIT_MS = 1200;
// A brief pause inside a Khmer question must not become a separate turn.
// KhmerMeet uses about 1.1 seconds; keep the same natural turn boundary here.
const END_OF_SPEECH_SILENCE_MS = 1100;

export interface GeminiLiveHandlers {
  onWebsiteLookup?: (url: string) => Promise<unknown>;
  onFacebookLookup?: () => Promise<unknown>;
  onOpen?: () => void;
  onAudioStart?: () => void;
  onInterrupted?: () => void;
  onTurnComplete?: () => void;
  onPlaybackComplete?: () => void;
  // Gemini's own transcript of what the user just said, delivered once a
  // spoken turn finishes. This audio-to-audio connection never produces text
  // otherwise, so callers that need to react to what was actually said (e.g.
  // detecting a "create a video" request) have nothing else to go on.
  // Return true when the app handled the turn itself and model speech must
  // remain silent (for example, a document generation command).
  onUserTurnText?: (text: string) => boolean | void;
  onUserTranscription?: (text: string) => boolean;
  onError?: (error: Error) => void;
  onClose?: () => void;
  // Google periodically hands out a resumption handle once sessionResumption
  // is enabled in the setup message -- callers should keep the latest one so
  // a later reconnect (see onGoAway) can resume with full context instead of
  // starting the model over with no memory of the call so far.
  onSessionHandle?: (handle: string) => void;
  // Without session compression, Google caps an audio-only Live session at
  // about 15 minutes and sends this notice shortly before force-closing the
  // connection -- the caller's chance to open a fresh connection (with the
  // latest resumption handle) before that happens, instead of only finding
  // out once onClose fires and falling back to the slow non-Live pipeline.
  // When this fires, onClose/onError are suppressed for this connection's
  // own eventual close, since the caller is already handling it.
  onGoAway?: () => void;
}

export interface GeminiLiveSession {
  close: () => void;
  stopTalking: () => void;
}

export interface GeminiLiveSetup {
  voiceName?: string;
  systemInstruction?: string;
  // A handle from a previous connection's onSessionHandle -- resumes that
  // session's context instead of starting a blank one. Omit to start fresh.
  resumeHandle?: string;
}

const WEBSITE_TOOL = {
  functionDeclarations: [{
    name: 'read_public_website',
    description: 'Read a public website or LinkedIn page to answer a question about its current contents. Use when the user provides a link or asks about the saved business website or LinkedIn link. Pass the saved LinkedIn URL explicitly when checking LinkedIn. The result includes same-site links; read a relevant linked page when the home page is insufficient. Do not claim to have checked a page if this tool returns an error.',
    parameters: {
      type: 'OBJECT',
      properties: { url: { type: 'STRING', description: 'Public http or https page URL. Omit to read the saved business website.' } },
    },
  }, {
    name: 'read_connected_facebook_page',
    description: 'Read the Facebook Page link saved in this signed-in account\'s Business Profile, or its connected Page if no link is saved. A public link may provide limited content; recent posts require a matching connected Page. This does not access private messages or follower/customer identities. If unreadable, explain in Khmer that Facebook may require login and the Page can be connected in Social Automation.',
    parameters: { type: 'OBJECT', properties: {} },
  }],
};

const floatTo16BitPcm = (input: Float32Array): Int16Array => {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i]));
    output[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output;
};

const createMicDownsampler = (inputSampleRate: number) => {
  if (inputSampleRate === MIC_SAMPLE_RATE) return (input: Float32Array) => input;
  // Phones and desktops don't agree on a native mic sample rate (44100 and
  // 48000 are both common), so this always has real downsampling to do.
  // Picking every Nth sample with no filtering lets content above the new
  // Nyquist frequency fold back in as aliasing noise -- heard as a muffled,
  // slightly broken voice and read by Gemini's transcriber as a worse signal
  // than the mic actually captured. A one-pole low-pass ahead of the
  // decimation removes that content first so every device's audio reaches
  // Gemini at consistent quality rather than only the ones whose native rate
  // happens to downsample cleanly.
  const cutoffHz = MIC_SAMPLE_RATE / 2;
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / inputSampleRate;
  const alpha = dt / (rc + dt);
  const ratio = inputSampleRate / MIC_SAMPLE_RATE;
  let previous = 0;
  let initialized = false;
  let inputIndex = 0;
  let nextOutputAt = 0;
  return (input: Float32Array): Float32Array => {
    const output = new Float32Array(Math.ceil(input.length / ratio) + 1);
    let outputLength = 0;
    for (const sample of input) {
      if (!initialized) { previous = sample; initialized = true; }
      previous += alpha * (sample - previous);
      if (inputIndex >= nextOutputAt) {
        output[outputLength++] = previous;
        nextOutputAt += ratio;
      }
      inputIndex += 1;
    }
    return output.subarray(0, outputLength);
  };
};

const int16ArrayToBase64 = (samples: Int16Array): string => {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const base64ToInt16Array = (base64: string): Int16Array => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
};

// Schedules each incoming PCM chunk to start exactly when the previous one
// ends, so streamed audio plays back gaplessly instead of as separate clips
// with silence between them.
class StreamingPcmPlayer {
  private context: AudioContext;
  private nextStartTime = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  private onFirstAudio?: () => void;
  private hasStartedPlaying = false;
  private turnComplete = false;
  private onPlaybackComplete?: () => void;
  private micResumeAt = 0;

  constructor(context: AudioContext, onFirstAudio?: () => void, onPlaybackComplete?: () => void) {
    this.context = context;
    this.onFirstAudio = onFirstAudio;
    this.onPlaybackComplete = onPlaybackComplete;
  }

  enqueue(pcm16: Int16Array) {
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i += 1) float32[i] = pcm16[i] / 0x8000;
    const buffer = this.context.createBuffer(1, float32.length, PLAYBACK_SAMPLE_RATE);
    buffer.copyToChannel(float32, 0);

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    const startAt = Math.max(this.context.currentTime, this.nextStartTime);
    source.start(startAt);
    this.nextStartTime = startAt + buffer.duration;
    this.micResumeAt = Math.max(this.micResumeAt, this.nextStartTime + PLAYBACK_ECHO_TAIL_SECONDS);
    this.activeSources.push(source);
    source.onended = () => {
      this.activeSources = this.activeSources.filter((node) => node !== source);
      this.finishTurnIfDrained();
    };
    if (!this.hasStartedPlaying) {
      this.hasStartedPlaying = true;
      this.onFirstAudio?.();
    }
  }

  markTurnComplete() {
    this.turnComplete = true;
    this.finishTurnIfDrained();
  }

  canSendMicrophone() {
    return this.activeSources.length === 0 && this.context.currentTime >= this.micResumeAt;
  }

  private finishTurnIfDrained() {
    if (!this.turnComplete || this.activeSources.length) return;
    this.turnComplete = false;
    this.hasStartedPlaying = false;
    this.nextStartTime = this.context.currentTime;
    this.onPlaybackComplete?.();
  }

  // Gemini's own turn-detection told us the user started talking over the
  // reply -- stop whatever's still queued immediately rather than talking
  // over them for another few seconds of already-scheduled audio.
  stopAll() {
    this.activeSources.forEach((source) => {
      try { source.stop(); } catch { /* already stopped/ended */ }
    });
    this.activeSources = [];
    this.nextStartTime = this.context.currentTime;
    this.hasStartedPlaying = false;
    this.turnComplete = false;
    this.micResumeAt = this.context.currentTime;
  }
}

export async function connectGeminiLive(
  ephemeralToken: string,
  model: string,
  // Must be created (and, on iOS, resumed) synchronously inside the button's
  // own onClick -- an AudioContext built later from an async chain starts
  // "suspended" on iOS Safari and never produces sound, the same restriction
  // worked around for plain <audio> playback elsewhere in AIAgent.tsx.
  playbackContext: AudioContext,
  handlers: GeminiLiveHandlers = {},
  setupConfig: GeminiLiveSetup = {},
  signal?: AbortSignal,
): Promise<GeminiLiveSession> {
  if (signal?.aborted) throw new DOMException('Live Voice was stopped.', 'AbortError');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  } });
  if (signal?.aborted) {
    stream.getTracks().forEach((track) => track.stop());
    throw new DOMException('Live Voice was stopped.', 'AbortError');
  }
  const player = new StreamingPcmPlayer(playbackContext, handlers.onAudioStart, handlers.onPlaybackComplete);

  // Reuse the context created and resumed in the button click. A fresh context
  // after the async token/microphone requests can remain suspended on iOS.
  const captureContext = playbackContext;
  const downsampleMic = createMicDownsampler(captureContext.sampleRate);
  const source = captureContext.createMediaStreamSource(stream);
  // ScriptProcessorNode is deprecated but supported in the browsers this
  // interface targets. Send each short PCM chunk as it arrives; batching
  // several callbacks behind a timer adds avoidable latency to every turn.
  const processor = captureContext.createScriptProcessor(MIC_BUFFER_FRAMES, 1, 1);
  let closed = false;
  let ready = false;
  let goneAway = false;
  let turnCompletionTimer: number | undefined;

  const socket = new WebSocket(`${GEMINI_LIVE_WS_URL}?access_token=${encodeURIComponent(ephemeralToken)}`);
  let settleConnect: ((session: GeminiLiveSession) => void) | null = null;
  let rejectConnect: ((error: Error) => void) | null = null;
  const connected = new Promise<GeminiLiveSession>((resolve, reject) => {
    settleConnect = resolve;
    rejectConnect = reject;
  });
  const readyTimeout = window.setTimeout(() => {
    if (!ready) fail(new Error('Gemini Live did not become ready in time.'));
  }, 15000);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', onAbort);
    clearTimeout(readyTimeout);
    clearTimeout(replyGateTimer);
    clearTimeout(turnCompletionTimer);
    player.stopAll();
    processor.disconnect();
    source.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    void playbackContext.close().catch(() => {});
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
  };
  const fail = (error: Error) => {
    if (closed) return;
    if (!ready) rejectConnect?.(error);
    cleanup();
    // Before setup completes the rejected connect promise reports the error.
    // Calling onError too would start the backup voice path twice.
    if (ready && !goneAway) handlers.onError?.(error);
  };
  const onAbort = () => {
    if (!ready) rejectConnect?.(new DOMException('Live Voice was stopped.', 'AbortError'));
    cleanup();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (!ready || socket.readyState !== WebSocket.OPEN) return;
    if (!player.canSendMicrophone()) return;
    const downsampled = downsampleMic(event.inputBuffer.getChannelData(0));
    const pcm16 = floatTo16BitPcm(downsampled);
    socket.send(JSON.stringify({
      realtimeInput: {
        audio: { mimeType: `audio/pcm;rate=${MIC_SAMPLE_RATE}`, data: int16ArrayToBase64(pcm16) },
      },
    }));
  };
  source.connect(processor);
  processor.connect(captureContext.destination);

  socket.onopen = () => {
    socket.send(JSON.stringify({
      setup: {
        model: model.startsWith('models/') ? model : `models/${model}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          ...(setupConfig.voiceName ? {
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: setupConfig.voiceName } } },
          } : {}),
        },
        ...(setupConfig.systemInstruction ? {
          systemInstruction: { parts: [{ text: setupConfig.systemInstruction }] },
        } : {}),
        tools: [WEBSITE_TOOL],
        // Google transcribes the user's own mic audio for us -- the only way
        // this app ever learns what was said on this audio-only connection,
        // used to detect spoken "create a video/plan" requests mid-call.
        inputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
            silenceDurationMs: END_OF_SPEECH_SILENCE_MS,
          },
        },
        // Requesting this (even empty) makes Google start sending the
        // sessionResumptionUpdate messages a later reconnect needs -- see
        // onGoAway above. A handle from a prior connection resumes that
        // session's context instead of starting over blank.
        sessionResumption: setupConfig.resumeHandle ? { handle: setupConfig.resumeHandle } : {},
      },
    }));
  };

  let inputTranscriptBuffer = '';
  let suppressReplyAudio = false;
  // Diagnostic only: how long after the user's speech was last transcribed
  // the first byte of reply audio shows up. This is almost entirely Google's
  // own VAD-plus-generation time, not something this client controls, but it
  // tells us whether END_OF_SPEECH_SILENCE_MS actually moved the needle.
  let lastTranscriptAt = 0;
  let latencyLoggedForTurn = false;
  // The model may send audio before the input transcript. Give command turns a
  // short chance to be recognized, then play ordinary replies as they stream.
  const gateReplyAudio = Boolean(handlers.onUserTurnText);
  let pendingReplyAudio: Int16Array[] = [];
  let replyGateTimer: number | undefined;
  let replyAudioReleased = false;
  let turnCompletePending = false;
  let userStoppedReply = false;
  const clearReplyGate = () => {
    clearTimeout(replyGateTimer);
    replyGateTimer = undefined;
  };
  const releaseReplyAudio = () => {
    clearReplyGate();
    if (suppressReplyAudio || userStoppedReply || closed) return;
    replyAudioReleased = true;
    pendingReplyAudio.forEach((audio) => player.enqueue(audio));
    pendingReplyAudio = [];
  };
  const finishCompletedTurn = () => {
    clearTimeout(turnCompletionTimer);
    turnCompletionTimer = undefined;
    if (!turnCompletePending || closed) return;
    turnCompletePending = false;
    clearReplyGate();
    const spoken = inputTranscriptBuffer.trim();
    inputTranscriptBuffer = '';
    const handledByApp = spoken ? handlers.onUserTurnText?.(spoken) === true : false;
    if (handledByApp) player.stopAll();
    else releaseReplyAudio();
    pendingReplyAudio = [];
    player.markTurnComplete();
    suppressReplyAudio = false;
    userStoppedReply = false;
    replyAudioReleased = false;
    lastTranscriptAt = 0;
    latencyLoggedForTurn = false;
  };
  const scheduleCompletedTurn = (delayMs: number) => {
    clearTimeout(turnCompletionTimer);
    turnCompletionTimer = window.setTimeout(finishCompletedTurn, delayMs);
  };

  socket.onmessage = (event) => {
    void (async () => {
      try {
        const raw = typeof event.data === 'string' ? event.data : await (event.data as Blob).text();
        const message = JSON.parse(raw);
        if (message?.setupComplete && !ready) {
          ready = true;
          clearTimeout(readyTimeout);
          settleConnect?.({
            close: cleanup,
            stopTalking: () => {
              userStoppedReply = true;
              pendingReplyAudio = [];
              clearReplyGate();
              player.stopAll();
              handlers.onInterrupted?.();
            },
          });
          handlers.onOpen?.();
        }
        if (message?.error) {
          fail(new Error(message.error.message || 'Gemini Live returned an error.'));
          return;
        }
        if (Array.isArray(message?.toolCall?.functionCalls)) {
          const functionResponses = await Promise.all(message.toolCall.functionCalls.map(async (call: { id?: string; name?: string; args?: { url?: string } }) => {
            let response: unknown;
            try {
              if (call.name === 'read_public_website' && handlers.onWebsiteLookup) {
                response = await handlers.onWebsiteLookup(String(call.args?.url || ''));
              } else if (call.name === 'read_connected_facebook_page' && handlers.onFacebookLookup) {
                response = await handlers.onFacebookLookup();
              } else {
                throw new Error('This data source is unavailable.');
              }
            } catch (error) {
              response = { error: error instanceof Error ? error.message : 'Could not read this website.' };
            }
            return { name: call.name || 'read_public_website', ...(call.id ? { id: call.id } : {}), response };
          }));
          if (!closed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ toolResponse: { functionResponses } }));
          return;
        }
        const newHandle = message?.sessionResumptionUpdate?.newHandle;
        if (typeof newHandle === 'string' && newHandle) handlers.onSessionHandle?.(newHandle);
        if (message?.goAway) {
          // The server will force-close this connection shortly (timeLeft) --
          // let the caller reconnect proactively with the latest handle.
          // Suppress this connection's own onClose/onError once it does
          // close, since the caller is already on it and a duplicate
          // fallback/error report would just be noise.
          goneAway = true;
          handlers.onGoAway?.();
          return;
        }
        const modelTurn = message?.serverContent?.modelTurn;
        const transcriptChunk = message?.serverContent?.inputTranscription?.text;
        if (typeof transcriptChunk === 'string' && transcriptChunk) {
          inputTranscriptBuffer += transcriptChunk;
          lastTranscriptAt = performance.now();
          if (turnCompletePending) scheduleCompletedTurn(TRANSCRIPT_SETTLE_MS);
          if (handlers.onUserTranscription?.(inputTranscriptBuffer)) {
            suppressReplyAudio = true;
            pendingReplyAudio = [];
            clearReplyGate();
            player.stopAll();
          } else if (pendingReplyAudio.length && turnCompletePending) {
            // The completed turn has its transcript and is an ordinary
            // question. Play buffered audio without waiting out the gate.
            releaseReplyAudio();
          }
        }
        const parts: Array<{ inlineData?: { mimeType?: string; data?: string } }> = modelTurn?.parts || [];
        for (const part of parts) {
          const inline = part?.inlineData;
          if (!suppressReplyAudio && !userStoppedReply && inline?.data && /^audio\//.test(inline.mimeType || '')) {
            if (!latencyLoggedForTurn && lastTranscriptAt) {
              latencyLoggedForTurn = true;
              console.debug('[geminiLive] time from last transcript to first reply audio (ms):', Math.round(performance.now() - lastTranscriptAt));
            }
            const audio = base64ToInt16Array(inline.data);
            if (gateReplyAudio && !replyAudioReleased) {
              pendingReplyAudio.push(audio);
              if (replyGateTimer === undefined) replyGateTimer = window.setTimeout(releaseReplyAudio, REPLY_COMMAND_GRACE_MS);
            } else player.enqueue(audio);
          }
        }
        if (message?.serverContent?.interrupted) {
          clearReplyGate();
          pendingReplyAudio = [];
          replyAudioReleased = false;
          latencyLoggedForTurn = false;
          player.stopAll();
          handlers.onInterrupted?.();
        }
        if (message?.serverContent?.turnComplete) {
          handlers.onTurnComplete?.();
          turnCompletePending = true;
          scheduleCompletedTurn(inputTranscriptBuffer.trim() ? TRANSCRIPT_SETTLE_MS : LATE_TRANSCRIPT_WAIT_MS);
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Failed to parse Gemini Live message.'));
      }
    })();
  };

  socket.onerror = () => {
    fail(new Error('Gemini Live connection failed.'));
  };

  socket.onclose = (event) => {
    const code = event?.code ?? 1006;
    const reason = event?.reason || `WebSocket closed with code ${code}.`;
    if (!ready) rejectConnect?.(new Error(`Gemini Live closed before it was ready: ${reason}`));
    if (closed) return;
    cleanup();
    if (ready && !goneAway) {
      if (code !== 1000) handlers.onError?.(new Error(`Gemini Live disconnected: ${reason}`));
      else handlers.onClose?.();
    }
  };

  return connected;
}
