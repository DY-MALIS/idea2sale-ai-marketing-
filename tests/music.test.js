import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ docs: new Map(), allowed: true }));

vi.mock('../api/_firebaseAdmin.js', () => ({
  default: {
    auth: () => ({ verifyIdToken: async (token) => ({ uid: token }) }),
    firestore: { FieldValue: { serverTimestamp: () => 'now' } },
  },
  initFirebaseAdmin: () => ({
    collection: () => ({
      doc: (id) => ({
        set: async (data) => { state.docs.set(id, data); },
        get: async () => ({
          exists: state.docs.has(id),
          data: () => state.docs.get(id),
          ref: { update: async (data) => state.docs.set(id, { ...state.docs.get(id), ...data }) },
        }),
      }),
    }),
  }),
}));
vi.mock('../api/_rateLimit.js', () => ({
  checkRateLimit: async () => ({ allowed: state.allowed, retryAfterSeconds: 60 }),
  getClientIp: () => '127.0.0.1',
}));

import handler from '../api/music.js';

const response = () => {
  const res = { code: 200, body: null, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, setHeader(key, value) { this.headers[key] = value; } };
  return res;
};
const request = (action, body = {}, uid = 'owner-a') => ({ method: 'POST', body: { action, ...body }, headers: { authorization: `Bearer ${uid}` } });
const falReply = (body) => ({ ok: true, json: async () => body });
const requestId = '019a1b2c-3d4e-7f80-9a1b-2c3d4e5f6a7b';

describe('AI song API', () => {
  const oldKey = process.env.FAL_KEY;
  beforeEach(() => { state.docs.clear(); state.allowed = true; process.env.FAL_KEY = 'test-key'; });
  afterEach(() => { vi.unstubAllGlobals(); if (oldKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = oldKey; });

  it('submits a paid song, checks ownership, and returns completed audio', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(falReply({ request_id: requestId, status_url: `https://queue.fal.run/fal-ai/minimax-music/requests/${requestId}/status`, response_url: `https://queue.fal.run/fal-ai/minimax-music/requests/${requestId}` }))
      .mockResolvedValueOnce(falReply({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(falReply({ audio: { url: 'https://v3b.fal.media/song.mp3' } }));
    vi.stubGlobal('fetch', fetchMock);

    const started = response();
    await handler(request('start', { prompt: 'Happy Khmer pop song', lyrics: '[Verse]\nHello world' }), started);
    expect(started.code).toBe(202);
    expect(started.body.requestId).toBe(requestId);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ is_instrumental: false, lyrics_optimizer: false });

    const denied = response();
    await handler(request('status', { requestId }, 'owner-b'), denied);
    expect(denied.code).toBe(404);

    const completed = response();
    await handler(request('status', { requestId }), completed);
    expect(completed.body).toEqual({ status: 'COMPLETED', audioUrl: 'https://v3b.fal.media/song.mp3' });
  });

  it('never starts paid work without configuration or when the quota is exhausted', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.FAL_KEY;
    const missingKey = response();
    await handler(request('start', { prompt: 'Happy Khmer pop song' }), missingKey);
    expect(missingKey.code).toBe(503);

    process.env.FAL_KEY = 'test-key';
    state.allowed = false;
    const limited = response();
    await handler(request('start', { prompt: 'Happy Khmer pop song' }), limited);
    expect(limited.code).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
