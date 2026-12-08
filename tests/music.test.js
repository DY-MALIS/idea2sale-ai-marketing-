import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ allowed: true, uploaded: null }));

vi.mock('../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken: async (token) => ({ uid: token }) }) },
  initFirebaseAdmin: () => ({}),
}));
vi.mock('../api/_rateLimit.js', () => ({
  checkRateLimit: async () => ({ allowed: state.allowed, retryAfterSeconds: 60 }),
  getClientIp: () => '127.0.0.1',
}));
vi.mock('../api/_imagekitUpload.js', () => ({
  uploadMediaDataUrl: async (input) => {
    state.uploaded = input;
    return { mediaUrl: 'https://media.example/song.mp3' };
  },
}));

import handler from '../api/_music.js';

const response = () => ({
  code: 200, body: null, headers: {},
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
  setHeader(key, value) { this.headers[key] = value; },
});
const request = (action, body = {}, uid = 'owner-a') => ({ method: 'POST', body: { action, ...body }, headers: { authorization: `Bearer ${uid}` } });
const streamReply = (frames) => ({ ok: true, body: new ReadableStream({
  start(controller) {
    for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
    controller.close();
  },
}) });

describe('AI song API through OpenRouter', () => {
  const oldKey = process.env.OPEN_ROUTER_API_KEY;
  const oldAlternateKey = process.env.OPENROUTER_API_KEY;
  beforeEach(() => { state.allowed = true; state.uploaded = null; process.env.OPEN_ROUTER_API_KEY = 'test-key'; delete process.env.OPENROUTER_API_KEY; });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (oldKey === undefined) delete process.env.OPEN_ROUTER_API_KEY; else process.env.OPEN_ROUTER_API_KEY = oldKey;
    if (oldAlternateKey === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = oldAlternateKey;
  });

  it('streams and saves a song after checking the quota', async () => {
    const audio = Buffer.from('test mp3 audio').toString('base64');
    const fetchMock = vi.fn().mockResolvedValue(streamReply([
      `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: audio.slice(0, 8) } } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: audio.slice(8) } } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]));
    vi.stubGlobal('fetch', fetchMock);

    const res = response();
    await handler(request('musicStart', { prompt: 'Sad Khmer pop song', lyrics: '[Verse]\nHello world' }), res);
    expect(res.code).toBe(200);
    expect(res.body).toEqual({ status: 'COMPLETED', audioUrl: 'https://media.example/song.mp3' });
    expect(state.uploaded.mediaDataUrl).toBe(`data:audio/mpeg;base64,${audio}`);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer test-key');
    expect(JSON.parse(options.body)).toMatchObject({ model: 'google/lyria-3-pro-preview', stream: true, modalities: ['text', 'audio'], audio: { format: 'mp3' } });
    expect(JSON.parse(options.body).messages[0].content).toContain('[Verse]\nHello world');
  });

  it('does not start paid work without configuration or when quota is exhausted', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.OPEN_ROUTER_API_KEY;
    const missingKey = response();
    await handler(request('musicStart', { prompt: 'Happy Khmer pop song' }), missingKey);
    expect(missingKey.code).toBe(503);
    expect(missingKey.body.error).toContain('OPEN_ROUTER_API_KEY');

    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    state.allowed = false;
    const limited = response();
    await handler(request('musicStart', { prompt: 'Happy Khmer pop song' }), limited);
    expect(limited.code).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not reveal provider errors or save an incomplete stream', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 402 }));
    const credits = response();
    await handler(request('musicStart', { prompt: 'Happy Khmer pop song' }), credits);
    expect(credits.code).toBe(502);
    expect(credits.body.error).toContain('credits');
    expect(state.uploaded).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamReply(['data: {"choices":[]}\n\n'])));
    const incomplete = response();
    await handler(request('musicStart', { prompt: 'Happy Khmer pop song' }), incomplete);
    expect(incomplete.code).toBe(502);
    expect(state.uploaded).toBeNull();
    vi.restoreAllMocks();
  });
});
