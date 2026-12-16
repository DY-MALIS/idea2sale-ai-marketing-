import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectGeminiLive } from '../../src/lib/geminiLiveClient';
import { isAgentDocumentCommand } from '../../src/lib/agentDocument';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Gemini Live browser connection', () => {
  it('waits for setup and streams microphone PCM through the constrained audio endpoint', async () => {
    vi.useFakeTimers();
    const sent: any[] = [];
    let socket: any;
    let processor: any;
    const sources: any[] = [];
    const onAudioStart = vi.fn();
    const onPlaybackComplete = vi.fn();
    const onWebsiteLookup = vi.fn().mockResolvedValue({ url: 'https://example.com/', text: 'Opening hours: 9–5' });
    const track = { stop: vi.fn() };
    const FakeWebSocket = class {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      url: string;
      constructor(url: string) { this.url = url; socket = this; }
      send(value: string) { sent.push(JSON.parse(value)); }
      close() { this.readyState = 3; }
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) } });
    vi.stubGlobal('window', { setInterval, setTimeout });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const playbackContext = {
      sampleRate: 24000,
      currentTime: 0,
      destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: vi.fn(() => (processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null })),
      createBuffer: () => ({ duration: 0.1, copyToChannel: vi.fn() }),
      createBufferSource: () => {
        const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
        sources.push(source);
        return source;
      },
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext;

    const pending = connectGeminiLive('ephemeral-token', 'gemini-3.8-live', playbackContext, { onAudioStart, onPlaybackComplete, onWebsiteLookup }, {
      voiceName: 'Aoede', systemInstruction: 'Speak Khmer for Khmer input.',
    });
    await vi.waitFor(() => expect(socket).toBeDefined());
    expect(socket.url).toContain('v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=ephemeral-token');
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    expect(sent[0]).toEqual({ setup: {
      model: 'models/gemini-3.8-live',
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } },
      },
      systemInstruction: { parts: [{ text: 'Speak Khmer for Khmer input.' }] },
      tools: [{ functionDeclarations: [{
        name: 'read_public_website',
        description: expect.any(String),
        parameters: { type: 'OBJECT', properties: { url: { type: 'STRING', description: expect.any(String) } } },
      }, {
        name: 'read_connected_facebook_page',
        description: expect.any(String),
        parameters: { type: 'OBJECT', properties: {} },
      }] }],
      inputAudioTranscription: {},
      realtimeInputConfig: {
        automaticActivityDetection: { endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', silenceDurationMs: 1100 },
      },
      sessionResumption: {},
    } });

    processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.5) } });
    vi.advanceTimersByTime(200);
    expect(sent).toHaveLength(1);
    socket.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
    const session = await pending;
    socket.onmessage({ data: JSON.stringify({ toolCall: { functionCalls: [{ name: 'read_public_website', id: 'lookup-1', args: { url: 'https://example.com/' } }] } }) });
    await vi.waitFor(() => expect(sent).toContainEqual({ toolResponse: { functionResponses: [{ name: 'read_public_website', id: 'lookup-1', response: { url: 'https://example.com/', text: 'Opening hours: 9–5' } }] } }));
    expect(onWebsiteLookup).toHaveBeenCalledWith('https://example.com/');
    onWebsiteLookup.mockRejectedValueOnce(new Error('Page requires sign in.'));
    socket.onmessage({ data: JSON.stringify({ toolCall: { functionCalls: [{ name: 'read_public_website', id: 'lookup-2', args: { url: 'https://example.com/private' } }] } }) });
    await vi.waitFor(() => expect(sent).toContainEqual({ toolResponse: { functionResponses: [{ name: 'read_public_website', id: 'lookup-2', response: { error: 'Page requires sign in.' } }] } }));
    expect((playbackContext.createScriptProcessor as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(1024, 1, 1);
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.5) } });
    expect(sent[3].realtimeInput.audio).toMatchObject({ mimeType: 'audio/pcm;rate=16000', data: expect.any(String) });
    expect(sent[3].realtimeInput).not.toHaveProperty('mediaChunks');
    const audioData = Buffer.from(new Int16Array([100, -100]).buffer).toString('base64');
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    await Promise.resolve();
    expect(onAudioStart).toHaveBeenCalledOnce();
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.25) } });
    expect(sent).toHaveLength(4); // The speaker's own voice must not enter the microphone stream.
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    expect(onPlaybackComplete).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1200);
    sources[0].onended();
    expect(onPlaybackComplete).toHaveBeenCalledOnce();
    (playbackContext as any).currentTime = 0.2;
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.25) } });
    expect(sent).toHaveLength(4); // Wait for the room echo after playback.
    (playbackContext as any).currentTime = 0.46;
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.25) } });
    expect(sent[4].realtimeInput.audio).toMatchObject({ mimeType: 'audio/pcm;rate=16000', data: expect.any(String) });
    const streamedSamples = [sent[3], sent[4]].reduce((count, message) => (
      count + Buffer.from(message.realtimeInput.audio.data, 'base64').byteLength / 2
    ), 0);
    expect(streamedSamples).toBe(1365);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    await Promise.resolve();
    expect(onAudioStart).toHaveBeenCalledTimes(2);
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(1200);
    sources[1].onended();
    expect(onPlaybackComplete).toHaveBeenCalledTimes(2);
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    await Promise.resolve();
    session.stopTalking();
    expect(sources[2].stop).toHaveBeenCalledOnce();
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    await Promise.resolve();
    expect(sources).toHaveLength(3); // Ignore the rest of the interrupted answer.
    session.close();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('delivers the accumulated user transcript once per completed turn', async () => {
    vi.useFakeTimers();
    let socket: any;
    const FakeWebSocket = class {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      url: string;
      constructor(url: string) { this.url = url; socket = this; }
      send() {}
      close() { this.readyState = 3; }
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } });
    vi.stubGlobal('window', { setInterval, setTimeout });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const createBufferSource = vi.fn(() => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }));
    const playbackContext = {
      sampleRate: 16000,
      currentTime: 0,
      destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
      createBuffer: () => ({ duration: 0.1, copyToChannel: vi.fn() }),
      createBufferSource,
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext;

    const onUserTurnText = vi.fn((text: string) => isAgentDocumentCommand(text));
    const pending = connectGeminiLive('ephemeral-token', 'gemini-3.8-live', playbackContext, {
      onUserTurnText,
      onUserTranscription: isAgentDocumentCommand,
    });
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    socket.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
    await pending;

    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'create a ' } } }) });
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'video for me' } } }) });
    await Promise.resolve();
    expect(onUserTurnText).not.toHaveBeenCalled();
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(onUserTurnText).toHaveBeenCalledExactlyOnceWith('create a video for me');

    // A turn with no speech (just silence/VAD) must not re-fire with stale text.
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(1200);
    expect(onUserTurnText).toHaveBeenCalledOnce();

    // Gemini can finish the turn before its final transcription chunk arrives.
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'create a ' } } }) });
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'video of coffee' } } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(onUserTurnText).toHaveBeenLastCalledWith('create a video of coffee');
    expect(onUserTurnText).toHaveBeenCalledTimes(2);

    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'បង្កើតវីដេអូអំពីកាហ្វេ' } } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(onUserTurnText).toHaveBeenLastCalledWith('បង្កើតវីដេអូអំពីកាហ្វេ');

    const audioData = Buffer.from(new Int16Array([100, -100]).buffer).toString('base64');
    // Gemini can begin its spoken reply before the user's final transcript arrives.
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    await Promise.resolve();
    expect(createBufferSource).not.toHaveBeenCalled();
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'សូមបង្កើត plan សម្រាប់មួយខែ' } } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(300);
    expect(createBufferSource).not.toHaveBeenCalled();
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(onUserTurnText).toHaveBeenLastCalledWith('សូមបង្កើត plan សម្រាប់មួយខែ');
    expect(createBufferSource).not.toHaveBeenCalled();

    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'hello' } } }) });
    await Promise.resolve();
    expect(createBufferSource).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(createBufferSource).toHaveBeenCalledOnce();
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(onUserTurnText).toHaveBeenLastCalledWith('hello');
    expect(createBufferSource).toHaveBeenCalledOnce();

    // A late command transcript must still cut off any reply that started
    // after the short grace period.
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(300);
    expect(createBufferSource).toHaveBeenCalledTimes(2);
    const lateCommandSource = createBufferSource.mock.results[1].value;
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'សូមបង្កើត plan សម្រាប់មួយខែ' } } }) });
    await Promise.resolve();
    expect(lateCommandSource.stop).toHaveBeenCalledOnce();
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(createBufferSource).toHaveBeenCalledTimes(2);
  });

  it('delivers a Content Plan command whose final transcript arrives after turnComplete', async () => {
    vi.useFakeTimers();
    let socket: any;
    const FakeWebSocket = class {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() { socket = this; }
      send() {}
      close() { this.readyState = 3; }
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } });
    vi.stubGlobal('window', { setInterval, setTimeout });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const playbackContext = {
      sampleRate: 16000, currentTime: 0, destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
      createBuffer: () => ({ duration: 0.1, copyToChannel: vi.fn() }),
      createBufferSource: () => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext;
    const onUserTurnText = vi.fn((text: string) => isAgentDocumentCommand(text));
    const pending = connectGeminiLive('ephemeral-token', 'gemini-3.8-live', playbackContext, { onUserTurnText, onUserTranscription: isAgentDocumentCommand });
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    socket.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
    const session = await pending;

    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(500);
    expect(onUserTurnText).not.toHaveBeenCalled();
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'សូមបង្កើត Content ' } } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(100);
    socket.onmessage({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'Plan ៧ ថ្ងៃជា Excel' } } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(150);
    expect(onUserTurnText).toHaveBeenCalledExactlyOnceWith('សូមបង្កើត Content Plan ៧ ថ្ងៃជា Excel');
    session.close();
  });

  it('plays the reply instead of killing the call when a turn has audio but no transcript', async () => {
    vi.useFakeTimers();
    let socket: any;
    const FakeWebSocket = class {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      url: string;
      constructor(url: string) { this.url = url; socket = this; }
      send() {}
      close() { this.readyState = 3; }
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } });
    vi.stubGlobal('window', { setInterval, setTimeout });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const createBufferSource = vi.fn(() => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }));
    const playbackContext = {
      sampleRate: 16000,
      currentTime: 0,
      destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
      createBuffer: () => ({ duration: 0.1, copyToChannel: vi.fn() }),
      createBufferSource,
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext;

    const onUserTurnText = vi.fn((text: string) => isAgentDocumentCommand(text));
    const onError = vi.fn();
    const onClose = vi.fn();
    const pending = connectGeminiLive('ephemeral-token', 'gemini-3.8-live', playbackContext, { onUserTurnText, onError, onClose });
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    socket.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
    await pending;

    // No inputTranscription event arrives for this turn (a brief utterance,
    // a transcription hiccup) but the model still produced a spoken reply.
    const audioData = Buffer.from(new Int16Array([100, -100]).buffer).toString('base64');
    socket.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioData } }] } } }) });
    socket.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
    await Promise.resolve();
    vi.advanceTimersByTime(1200);

    // The held audio plays and the call stays open -- it must not be treated
    // as a fatal connection error that forces a fallback to the slow,
    // turn-based voice path.
    expect(createBufferSource).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
  });

  it('tracks the latest session resumption handle and sends a given one back when reconnecting', async () => {
    vi.useFakeTimers();
    const sent: any[] = [];
    let socket: any;
    const FakeWebSocket = class {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() { socket = this; }
      send(value: string) { sent.push(JSON.parse(value)); }
      close() { this.readyState = 3; }
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } });
    vi.stubGlobal('window', { setInterval, setTimeout });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const playbackContext = {
      sampleRate: 16000, currentTime: 0, destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
      createBuffer: () => ({ duration: 0.1, copyToChannel: vi.fn() }),
      createBufferSource: () => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext;

    const onSessionHandle = vi.fn();
    const pending = connectGeminiLive('ephemeral-token', 'gemini-3.8-live', playbackContext, { onSessionHandle }, { resumeHandle: 'prior-handle' });
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    expect(sent[0].setup.sessionResumption).toEqual({ handle: 'prior-handle' });
    socket.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
    const session = await pending;

    socket.onmessage({ data: JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: 'fresh-handle' } }) });
    await Promise.resolve();
    expect(onSessionHandle).toHaveBeenCalledExactlyOnceWith('fresh-handle');
    session.close();
  });

  it('lets the caller reconnect on goAway instead of treating it as an error or a dropped call', async () => {
    vi.useFakeTimers();
    let socket: any;
    const FakeWebSocket = class {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() { socket = this; }
      send() {}
      close() { this.readyState = 3; }
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } });
    vi.stubGlobal('window', { setInterval, setTimeout });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const playbackContext = {
      sampleRate: 16000, currentTime: 0, destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
      createBuffer: () => ({ duration: 0.1, copyToChannel: vi.fn() }),
      createBufferSource: () => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext;

    const onGoAway = vi.fn();
    const onError = vi.fn();
    const onClose = vi.fn();
    const pending = connectGeminiLive('ephemeral-token', 'gemini-3.8-live', playbackContext, { onGoAway, onError, onClose });
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    socket.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
    await pending;

    socket.onmessage({ data: JSON.stringify({ goAway: { timeLeft: '10s' } }) });
    await Promise.resolve();
    expect(onGoAway).toHaveBeenCalledOnce();

    // The server force-closes shortly after its own goAway warning -- this
    // connection's close must not also fire onClose/onError, since the
    // caller is already reconnecting and a second fallback/report would
    // just be noise about an expected, already-handled event.
    socket.onclose();
    expect(onClose).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
