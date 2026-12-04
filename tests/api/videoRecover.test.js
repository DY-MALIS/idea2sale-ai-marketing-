import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  checkRateLimit: vi.fn(),
  get: vi.fn(),
  getStart: vi.fn(),
  createStart: vi.fn(),
  setStart: vi.fn(),
  deleteStart: vi.fn(),
  set: vi.fn(),
  getJob: vi.fn(),
  startVideo: vi.fn(),
  pollVideo: vi.fn(),
  text: vi.fn(),
  startKhmerVideoJob: vi.fn(),
}));

vi.mock('../../api/_openrouter.js', async (importOriginal) => ({
  ...(await importOriginal()),
  startOpenRouterVideo: mocks.startVideo,
  pollOpenRouterVideo: mocks.pollVideo,
  generateOpenRouterText: mocks.text,
}));
vi.mock('../../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken: mocks.verifyIdToken }) },
  initFirebaseAdmin: () => ({
    collection: (name) => name === 'video_starts' ? ({
      doc: () => ({ get: mocks.getStart, create: mocks.createStart, set: mocks.setStart, delete: mocks.deleteStart }),
    }) : ({
      where: () => ({ limit: () => ({ get: mocks.get }) }),
      doc: () => ({ set: mocks.set, get: mocks.getJob }),
    }),
  }),
}));
vi.mock('../../api/_rateLimit.js', () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: () => '127.0.0.1',
}));
vi.mock('../../api/_khmerVideo.js', () => ({ startKhmerVideoJob: mocks.startKhmerVideoJob }));
vi.mock('../../api/_videoReferenceImage.js', () => ({ ensureVideoImageDataUrl: async (source) => source }));
vi.mock('../../api/telegram/run-scheduled.js', () => ({ uploadMediaDataUrl: vi.fn() }));
const credit = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('../../api/_videoCredit.js', () => ({ assertVideoCreditAvailable: credit.check }));

import handler from '../../api/ai.js';

const responseRecorder = () => ({
  statusCode: 200,
  body: undefined,
  setHeader() {},
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

describe('video start recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.verifyIdToken.mockResolvedValue({ uid: 'owner-1' });
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.getStart.mockResolvedValue({ exists: false });
    mocks.createStart.mockResolvedValue(undefined);
    mocks.setStart.mockResolvedValue(undefined);
    mocks.deleteStart.mockResolvedValue(undefined);
    mocks.set.mockResolvedValue(undefined);
    mocks.getJob.mockResolvedValue({ exists: true, data: () => ({ userId: 'owner-1' }) });
    mocks.get.mockResolvedValue({ docs: [] });
  });

  it('returns the original paid job only to its owner', async () => {
    mocks.get.mockResolvedValue({ docs: [
      { data: () => ({ userId: 'other-user', jobId: 'other-job' }) },
      { data: () => ({ userId: 'owner-1', jobId: 'my-job', startResponse: { jobId: 'my-job', narrationAudioUrl: 'https://example.com/audio.mp3' } }) },
    ] });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: { action: 'videoRecover', requestId: '12345678-1234-1234-1234-123456789abc' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ jobId: 'my-job', narrationAudioUrl: 'https://example.com/audio.mp3' });
  });

  it('keeps the same request pending while the server prepares the video', async () => {
    mocks.getStart.mockResolvedValue({ exists: true, data: () => ({
      userId: 'owner-1', startedAt: { toMillis: () => Date.now() },
    }) });
    mocks.get.mockResolvedValue({ docs: [] });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: { action: 'videoRecover', requestId: '12345678-1234-1234-1234-123456789abc' } }, res);
    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ status: 'starting' });
  });

  it('identifies a request that never reached the server so its ID can be resubmitted safely', async () => {
    mocks.get.mockResolvedValue({ docs: [] });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoRecover', requestId: '12345678-1234-1234-1234-123456789abc',
    } }, res);
    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ status: 'not-found' });
  });

  it('stores the start response before returning a paid job id', async () => {
    mocks.startVideo.mockResolvedValue({ jobId: 'paid-job' });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A short video of a training room', duration: 4, aspectRatio: '16:9',
    } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.jobId).toBe('paid-job');
    expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'owner-1',
      jobId: 'paid-job',
      requestId: '12345678-1234-1234-1234-123456789abc',
      startResponse: expect.objectContaining({ jobId: 'paid-job' }),
    }), { merge: true });
    expect(mocks.createStart).toHaveBeenCalledWith(expect.objectContaining({ status: 'PREPARING', userId: 'owner-1' }));
    expect(mocks.setStart).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'paid-job', status: 'PROCESSING' }), { merge: true });
  });

  it('creates a description-only video when a real-person starting image is rejected', async () => {
    mocks.startVideo
      .mockRejectedValueOnce(Object.assign(
        new Error("HTTP 400: The request failed because the input image 'content[1]' may contain real person."),
        { statusCode: 400 },
      ))
      .mockResolvedValueOnce({ jobId: 'fallback-job' });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A short training video', duration: 4, aspectRatio: '16:9',
      images: [{ mimeType: 'image/png', base64: 'AAAA' }],
    } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ jobId: 'fallback-job', imageFallbackReason: expect.stringMatching(/without that image/i) });
    expect(mocks.startVideo).toHaveBeenCalledTimes(2);
    expect(mocks.startVideo.mock.calls[0][0].images).toHaveLength(1);
    expect(mocks.startVideo.mock.calls[1][0].images).toEqual([]);
    expect(mocks.startVideo.mock.calls[1][0].prompt).toContain('written description only');
  });

  it('clears a provider-rejected start so a retry cannot get stranded', async () => {
    mocks.startVideo.mockRejectedValue(Object.assign(new Error('HTTP 400: provider image rejection'), {
      statusCode: 400,
      providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
    }));
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A short video of a training room', duration: 4, aspectRatio: '16:9',
    } }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/different starting image/i);
    expect(res.body.error).not.toContain('HTTP 400');
    expect(mocks.deleteStart).toHaveBeenCalledTimes(1);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it('explains a message-only real-person image rejection and clears its start', async () => {
    mocks.startVideo.mockRejectedValue(Object.assign(
      new Error("HTTP 400: The request failed because the input image 'content[1]' may contain real person."),
      { statusCode: 400 },
    ));
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A short video of a training room', duration: 4, aspectRatio: '16:9',
    } }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/crop to the product|different starting image/i);
    expect(res.body.error).not.toContain('HTTP 400');
    expect(mocks.deleteStart).toHaveBeenCalledTimes(1);
  });

  it('reports depleted provider credit before a paid video start', async () => {
    credit.check.mockRejectedValue(Object.assign(new Error('OpenRouter credits are exhausted.'), { statusCode: 402 }));
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A short training video', duration: 4, aspectRatio: '16:9',
    } }, res);
    expect(res.statusCode).toBe(402);
    expect(res.body).toMatchObject({ code: 'VIDEO_START_NOT_SUBMITTED', error: 'OpenRouter credits are exhausted.' });
    expect(mocks.startVideo).not.toHaveBeenCalled();
    expect(mocks.deleteStart).toHaveBeenCalledTimes(1);
  });

  it('clears a failed preflight before any paid video submission', async () => {
    mocks.startKhmerVideoJob.mockRejectedValue(new Error('Khmer narration unavailable'));
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A Cambodian presenter', duration: 4, aspectRatio: '9:16',
      khmerSpeech: { script: 'សួស្តី', voiceGender: 'Female' },
    } }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ code: 'VIDEO_START_NOT_SUBMITTED', error: 'Khmer narration unavailable' });
    expect(mocks.deleteStart).toHaveBeenCalledTimes(1);
    expect(mocks.startVideo).not.toHaveBeenCalled();
  });

  it('retains an ambiguous provider failure after video submission', async () => {
    mocks.startVideo.mockRejectedValue(Object.assign(new Error('Provider temporarily unavailable'), { statusCode: 503 }));
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
      prompt: 'A training room', duration: 4, aspectRatio: '16:9',
    } }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBeUndefined();
    expect(mocks.deleteStart).not.toHaveBeenCalled();
  });

  it('reports a terminal failed video job with an actionable image error', async () => {
    mocks.pollVideo.mockRejectedValue(Object.assign(new Error('upstream error object'), {
      videoTerminal: true,
      providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
    }));
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoStatus', jobId: 'paid-job',
    } }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ code: 'VIDEO_JOB_TERMINAL' });
    expect(res.body.error).toMatch(/different starting image/i);
  });

  it('does not start a second paid job for the same request while the first is preparing', async () => {
    mocks.createStart.mockRejectedValue(Object.assign(new Error('exists'), { code: 6 }));
    const request = {
      method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
        action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
        prompt: 'A short video of a training room', duration: 4, aspectRatio: '16:9',
      },
    };
    // Capture the request hash from the successful reservation shape.
    const first = responseRecorder();
    mocks.startVideo.mockResolvedValue({ jobId: 'paid-job' });
    mocks.createStart.mockResolvedValueOnce(undefined);
    await handler(request, first);
    const reservation = mocks.createStart.mock.calls[0][0];
    mocks.getStart.mockResolvedValue({ exists: true, data: () => reservation });
    mocks.startVideo.mockClear();
    const second = responseRecorder();
    await handler(request, second);
    expect(second.statusCode).toBe(202);
    expect(second.body).toEqual({ status: 'starting' });
    expect(mocks.startVideo).not.toHaveBeenCalled();
  });

  it('returns the first paid job when the same start request is repeated', async () => {
    const request = {
      method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
        action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
        prompt: 'A short video of a training room', duration: 4, aspectRatio: '16:9',
      },
    };
    mocks.startVideo.mockResolvedValue({ jobId: 'paid-job' });
    const first = responseRecorder();
    await handler(request, first);
    const reservation = mocks.createStart.mock.calls[0][0];
    mocks.createStart.mockRejectedValue(Object.assign(new Error('exists'), { code: 6 }));
    mocks.getStart.mockResolvedValue({ exists: true, data: () => ({
      ...reservation, startResponse: first.body,
    }) });
    mocks.startVideo.mockClear();
    const second = responseRecorder();
    await handler(request, second);

    expect(second.statusCode).toBe(200);
    expect(second.body.jobId).toBe('paid-job');
    expect(mocks.startVideo).not.toHaveBeenCalled();
  });

  it('returns an interrupted start clearly without silently submitting another paid job', async () => {
    mocks.getStart.mockResolvedValue({ exists: true, data: () => ({
      userId: 'owner-1', startedAt: { toMillis: () => Date.now() - 11 * 60 * 1000 },
    }) });
    mocks.get.mockResolvedValue({ docs: [] });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoRecover', requestId: '12345678-1234-1234-1234-123456789abc',
    } }, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/avoid a duplicate charge/i);
    expect(mocks.startVideo).not.toHaveBeenCalled();
  });

  it('finds an accepted paid job even when the start record missed its response', async () => {
    const request = {
      method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
        action: 'videoGenerate', requestId: '12345678-1234-1234-1234-123456789abc',
        prompt: 'A training room', duration: 4, aspectRatio: '16:9',
      },
    };
    mocks.startVideo.mockResolvedValue({ jobId: 'paid-job' });
    await handler(request, responseRecorder());
    const reservation = mocks.createStart.mock.calls[0][0];
    mocks.createStart.mockRejectedValue(Object.assign(new Error('exists'), { code: 6 }));
    mocks.getStart.mockResolvedValue({ exists: true, data: () => reservation });
    mocks.get.mockResolvedValue({ docs: [{ data: () => ({ userId: 'owner-1', jobId: 'paid-job', startResponse: { jobId: 'paid-job' } }) }] });
    mocks.startVideo.mockClear();
    const second = responseRecorder();
    await handler(request, second);
    expect(second.statusCode).toBe(200);
    expect(second.body.jobId).toBe('paid-job');
    expect(mocks.startVideo).not.toHaveBeenCalled();
  });

  it('stops reporting a timed-out Vercel invocation as still starting', async () => {
    mocks.getStart.mockResolvedValue({ exists: true, data: () => ({
      userId: 'owner-1', startedAt: { toMillis: () => Date.now() - 6 * 60 * 1000 },
    }) });
    const res = responseRecorder();
    await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {
      action: 'videoRecover', requestId: '12345678-1234-1234-1234-123456789abc',
    } }, res);
    expect(res.statusCode).toBe(409);
    expect(mocks.startVideo).not.toHaveBeenCalled();
  });

  it('prepares English narration for a prompt written in English', async () => {
    mocks.text.mockResolvedValue('See how our practical training saves time.');
    const res = responseRecorder();
    await handler({ method: 'POST', headers: {}, body: {
      action: 'videoNarration', prompt: 'An instructor demonstrating an AI workflow', duration: 8, language: 'English',
    } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.text).toBe('See how our practical training saves time.');
    expect(mocks.text).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining('17-19 spoken words') }));
  });
});
