import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveOpenRouterTextModel, resolveOpenRouterImageModel, generateOpenRouterImage, generateOpenRouterText, generateOpenRouterWebSearch, normalizeForKhmerSpeech, redactSecrets, startOpenRouterVideo, pollOpenRouterVideo, transcribeAudioWithOpenRouter } from '../../api/_openrouter.js';

const originalEnv = { ...process.env };
const originalFetch = global.fetch;
afterEach(() => {
  process.env = { ...originalEnv };
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('completed video handoff', () => {
  it('returns the public content URL without downloading the video for remote storage', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'completed', unsigned_urls: ['https://storage.example.com/clip.mp4'], usage: { cost: 0.5 } }),
    });

    const result = await pollOpenRouterVideo({ jobId: 'job-123', preferRemoteUrl: true });

    expect(result).toMatchObject({ jobId: 'job-123', status: 'completed', contentUrl: 'https://storage.example.com/clip.mp4' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

it('marks an asynchronously failed video job as terminal even when the provider error is an object', async () => {
  process.env.OPEN_ROUTER_API_KEY = 'test-key';
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      status: 'failed',
      error: { code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: 'Input image rejected.' },
    }),
  });

  await expect(pollOpenRouterVideo({ jobId: 'job-123' })).rejects.toMatchObject({
    message: 'Input image rejected.',
    videoTerminal: true,
    providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
  });
});

// Regression coverage for the "stale model in Vercel env vars" problem this
// session ran into: OPEN_ROUTER_MODEL/OPEN_ROUTER_AGENT_MODEL can be set to an
// old model name directly in Vercel, outside this repo entirely -- these
// resolvers exist specifically to catch and upgrade that case automatically
// rather than silently keep using a retired model forever.
describe('resolveOpenRouterTextModel', () => {
  it('falls back to the default reasoning model when nothing is configured', () => {
    delete process.env.OPEN_ROUTER_AGENT_MODEL;
    delete process.env.OPEN_ROUTER_MODEL;
    expect(resolveOpenRouterTextModel()).toBe('openai/gpt-5.6-luna');
  });

  it('passes through an explicit non-legacy model unchanged', () => {
    expect(resolveOpenRouterTextModel('anthropic/claude-opus-5')).toBe('anthropic/claude-opus-5');
  });

  it('upgrades a legacy 4o-mini/5-mini model name to the current default', () => {
    expect(resolveOpenRouterTextModel('openai/gpt-4o-mini')).toBe('openai/gpt-5.6-luna');
    expect(resolveOpenRouterTextModel('openai/gpt-5-mini')).toBe('openai/gpt-5.6-luna');
    expect(resolveOpenRouterTextModel('gpt-5-mini')).toBe('openai/gpt-5.6-luna');
  });

  it('upgrades a legacy model coming from an env var, not just an explicit argument', () => {
    process.env.OPEN_ROUTER_MODEL = 'openai/gpt-4o-mini';
    expect(resolveOpenRouterTextModel()).toBe('openai/gpt-5.6-luna');
  });
});

describe('resolveOpenRouterImageModel', () => {
  it('falls back to the default image model when nothing is configured', () => {
    delete process.env.OPEN_ROUTER_IMAGE_MODEL;
    expect(resolveOpenRouterImageModel()).toBe('bytedance-seed/seedream-5-0-pro');
  });

  it('passes through an explicit model unchanged', () => {
    expect(resolveOpenRouterImageModel('some/other-image-model')).toBe('some/other-image-model');
  });
});

describe('normalizeForKhmerSpeech', () => {
  it('prepares mixed Khmer text, acronyms and numbers for clear native speech', () => {
    const normalized = normalizeForKhmerSpeech('  សាកល្បង  AI 24 ម៉ោង ។  ');
    expect(normalized).toMatch(/[\u1780-\u17ff]/u);
    expect(normalized).not.toMatch(/\bAI\b|\d/u);
    expect(normalized).not.toContain('  ');
    expect(normalized).not.toContain(' ។');
  });
});

// Regression coverage for the "app used to generate images, then a model swap
// broke it" scenario this session ran into: if the current default image
// model fails or returns no image data, one retry against the previously-
// stable model must happen automatically rather than the whole generation
// just failing.
describe('generateOpenRouterImage fallback', () => {
  const jsonResponse = (body, ok = true) => ({
    ok,
    json: async () => body,
  });

  it('returns the primary model image when the first call succeeds', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    global.fetch = fetchMock;

    const result = await generateOpenRouterImage({ prompt: 'a cat' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.imageUrl).toBe('data:image/png;base64,AAAA');
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.prompt).toContain('a cat');
    expect(request.prompt).toContain('FINAL IMAGE QUALITY STANDARD');
    expect(request.prompt).toContain('intentional framing');
    expect(request.prompt).toContain('Never draw a poster frame');
  });

  it('keeps an explicitly requested illustration style and aspect ratio', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    global.fetch = fetchMock;
    await generateOpenRouterImage({ prompt: 'A flat vector illustration of a Cambodian classroom', aspectRatio: '9:16' });
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.prompt).toContain('A flat vector illustration of a Cambodian classroom');
    expect(request.prompt).toContain('A requested illustration stays illustrated');
    expect(request.aspect_ratio).toBe('9:16');
  });

  it('sends an uploaded photo as an image editing reference', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    global.fetch = fetchMock;
    const photo = 'data:image/jpeg;base64,AAAA';
    await generateOpenRouterImage({ prompt: 'Polish the product photo', referenceImages: [photo] });
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.input_references).toEqual([{ type: 'image_url', image_url: { url: photo } }]);
  });

  it('retries with the fallback model when the primary model errors', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'model unavailable' } }, false))
      .mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: 'BBBB' }] }));
    global.fetch = fetchMock;

    const result = await generateOpenRouterImage({ prompt: 'a dog', model: 'some/broken-model' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondCallBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(secondCallBody.model).toBe('bytedance-seed/seedream-4.5');
    expect(result.imageUrl).toBe('data:image/png;base64,BBBB');
  });

  it('does not try another image model when OpenRouter credits are insufficient', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 402,
      json: async () => ({ error: { message: 'Insufficient credits.' } }),
    });
    global.fetch = fetchMock;

    await expect(generateOpenRouterImage({ prompt: 'a presenter' })).rejects.toThrow('Insufficient credits.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries with the fallback model when the primary model returns no image data', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: [{}] }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: 'CCCC' }] }));
    global.fetch = fetchMock;

    const result = await generateOpenRouterImage({ prompt: 'a bird' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.imageUrl).toBe('data:image/png;base64,CCCC');
  });

  it('still throws (after trying both models) when the fallback also fails', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: { message: 'all models down' } }, false));
    global.fetch = fetchMock;

    await expect(generateOpenRouterImage({ prompt: 'a fish' })).rejects.toThrow('all models down');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a second time when the primary model already is the fallback model', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: { message: 'down' } }, false));
    global.fetch = fetchMock;

    await expect(generateOpenRouterImage({ prompt: 'a fish', model: 'bytedance-seed/seedream-4.5' })).rejects.toThrow('down');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('applies the transcription timeout across retries rather than restarting it for each model', async () => {
  process.env.OPEN_ROUTER_API_KEY = 'test-key';
  const fetchMock = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true, json: async () => ({ text: 'song 2 100 400 200' }) };
  });
  global.fetch = fetchMock;

  const transcript = await transcribeAudioWithOpenRouter({
    audioBase64: 'AAAA', languageHint: 'Khmer', timeoutMs: 10,
  });

  expect(transcript).toBe('song 2 100 400 200');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

describe('OpenRouter text token budgets', () => {
  const jsonResponse = (body) => ({ ok: true, json: async () => body });

  it('bounds ordinary text requests when the caller omits maxTokens', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    global.fetch = fetchMock;

    await generateOpenRouterText({ prompt: 'Make a short plan.' });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.max_tokens).toBe(16000);
  });

  it('uses a bounded budget for web-search requests', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{}' } }] }));
    global.fetch = fetchMock;

    await generateOpenRouterWebSearch({ prompt: 'Find local businesses.' });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.max_tokens).toBe(12000);
    expect(requestBody.reasoning).toEqual({ effort: 'medium' });
  });

  it('preserves a smaller explicit caller budget', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    global.fetch = fetchMock;

    await generateOpenRouterText({ prompt: 'Return JSON.', maxTokens: 6000, reasoningEffort: 'medium' });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.max_tokens).toBe(6000);
    expect(requestBody.reasoning).toEqual({ effort: 'medium' });
  });
});

describe('OpenRouter video audio', () => {
  it.each(['9:16', '16:9'])('requests video-only Veo at 720p for %s, matching the displayed cost estimate', async (aspectRatio) => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    delete process.env.OPEN_ROUTER_VIDEO_MODEL;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'video-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    const job = await startOpenRouterVideo({ prompt: 'Silent product shot', duration: 8, aspectRatio });
    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody).toMatchObject({ model: 'google/veo-3.1-lite', resolution: '720p', generate_audio: false, duration: 8, aspect_ratio: aspectRatio });
    expect(job.estimatedCost).toBe(0.29);
  });

  it('rejects an audio-only Seedance request before contacting the provider', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'audio-only-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    await expect(startOpenRouterVideo({
      prompt: 'Cambodian presenter speaks to camera',
      model: 'bytedance/seedance-2.0-mini',
      duration: 4,
      khmerSpeech: true,
      referenceUrls: [],
      audioReferenceUrls: ['https://example.com/narration.mp3'],
      generateAudio: false,
    })).rejects.toThrow('requires a presenter image');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves the provider status and code for a rejected reference image', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: {
        code: 'InputImageSensitiveContentDetected.PrivacyInformation',
        message: 'Input image may contain a real person.',
      } }),
    });

    await expect(startOpenRouterVideo({
      prompt: 'A presenter speaking', duration: 4,
      model: 'bytedance/seedance-2.0-mini',
      referenceUrls: ['https://example.com/presenter.jpg'],
      audioReferenceUrls: ['https://example.com/narration.mp3'],
    })).rejects.toMatchObject({
      statusCode: 400,
      providerCode: 'InputImageSensitiveContentDetected.PrivacyInformation',
    });
  });

  it('requests an audible output when Seedance receives narration audio', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'video-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    await startOpenRouterVideo({
      prompt: 'Cambodian presenter speaking at normal speed',
      model: 'bytedance/seedance-2.0-mini',
      duration: 4,
      aspectRatio: '9:16',
      khmerSpeech: true,
      referenceUrls: ['https://example.com/presenter.jpg'],
      audioReferenceUrls: ['https://example.com/narration.mp3'],
    });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.generate_audio).toBe(true);
    expect(requestBody.aspect_ratio).toBe('9:16');
    expect(requestBody.frame_images).toBeUndefined();
    expect(requestBody.input_references).toEqual(expect.arrayContaining([
      { type: 'image_url', image_url: { url: 'https://example.com/presenter.jpg' } },
      { type: 'audio_url', audio_url: { url: 'https://example.com/narration.mp3' } },
    ]));
  });

  it('sends a presenter photo and a product photo together as two input_references entries', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'video-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    await startOpenRouterVideo({
      prompt: 'Presenter showcasing a real product',
      model: 'bytedance/seedance-2.0-mini',
      duration: 4,
      khmerSpeech: true,
      referenceUrls: ['https://example.com/presenter.jpg', 'https://example.com/product.jpg'],
      audioReferenceUrls: ['https://example.com/narration.mp3'],
    });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.frame_images).toBeUndefined();
    expect(requestBody.input_references).toEqual([
      { type: 'image_url', image_url: { url: 'https://example.com/presenter.jpg' } },
      { type: 'image_url', image_url: { url: 'https://example.com/product.jpg' } },
      { type: 'audio_url', audio_url: { url: 'https://example.com/narration.mp3' } },
    ]);
  });

  it('routes multiple uploaded photos through Seedance in one video request', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'multi-image-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    await startOpenRouterVideo({
      prompt: 'Show all selected products',
      duration: 8,
      images: [1, 2, 3].map((index) => ({ mimeType: 'image/png', base64: `image${index}` })),
    });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.model).toBe('bytedance/seedance-2.0-mini');
    expect(requestBody.frame_images).toBeUndefined();
    expect(requestBody.generate_audio).toBe(false);
    expect(requestBody.input_references).toEqual([1, 2, 3].map((index) => ({
      type: 'image_url', image_url: { url: `data:image/png;base64,image${index}` },
    })));
  });

  it('keeps Seedance output silent when there is no narration reference', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'video-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    await startOpenRouterVideo({
      prompt: 'Silent product shot',
      model: 'bytedance/seedance-2.0-mini',
      duration: 4,
      referenceUrls: ['https://example.com/product.jpg'],
    });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.generate_audio).toBe(false);
    expect(requestBody.aspect_ratio).toBe('9:16');
  });

  it('uses narration for lip motion without generating provider audio when requested', async () => {
    process.env.OPEN_ROUTER_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'video-job', status: 'pending' }),
    });
    global.fetch = fetchMock;

    await startOpenRouterVideo({
      prompt: 'Cambodian presenter speaking at normal speed',
      model: 'bytedance/seedance-2.0-mini',
      duration: 4,
      khmerSpeech: true,
      referenceUrls: ['https://example.com/presenter.jpg'],
      audioReferenceUrls: ['https://example.com/narration.mp3'],
      generateAudio: false,
    });

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestBody.generate_audio).toBe(false);
    expect(requestBody.frame_images).toBeUndefined();
    expect(requestBody.input_references).toEqual(expect.arrayContaining([
      { type: 'image_url', image_url: { url: 'https://example.com/presenter.jpg' } },
      { type: 'audio_url', audio_url: { url: 'https://example.com/narration.mp3' } },
    ]));
  });
});

// Regression coverage for a real incident this session: a secret pasted into
// the wrong Vercel env var (an API key value landing in a model-name field)
// made OpenRouter echo it back verbatim in an error message ("X is not a
// valid model ID"), which the app then displayed to a user and persisted into
// their AI Agent chat history in Firestore. redactSecrets is the guard
// against this ever leaking a real secret again, regardless of which env var
// it ends up in.
describe('redactSecrets', () => {
  it('redacts an OpenRouter-style key embedded in a longer message', () => {
    // Deliberately short/fake -- just long enough (16+ hex chars) to exercise
    // our own pattern without being anywhere near a real 64-char OpenRouter
    // key's length/shape (GitHub's push-protection secret scanner flags
    // anything matching that exact real shape, fake value or not).
    const fakeKeyFragment = 'sk-or-v1-' + '0123456789abcdef'.repeat(2);
    const message = `${fakeKeyFragment} is not a valid model ID`;
    expect(redactSecrets(message)).toBe('[redacted] is not a valid model ID');
  });

  it('redacts a Google API key (AIza...) style token', () => {
    // Deliberately fake -- matches the AIza<35 chars> shape, not a real key.
    expect(redactSecrets('key AIzaFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE rejected')).toBe('key [redacted] rejected');
  });

  it('redacts a Telegram-bot-token-shaped value', () => {
    // Deliberately fake -- matches the <digits>:<token> shape, not a real bot token.
    expect(redactSecrets('token 1234567890:FAKE-TOKEN-NOT-REAL-aaaaaaaaaaaaaaaaaaaa invalid')).toBe('token [redacted] invalid');
  });

  it('redacts any other long opaque token as a fallback', () => {
    const longToken = 'a'.repeat(45);
    expect(redactSecrets(`bad value ${longToken} here`)).toBe('bad value [redacted] here');
  });

  it('redacts a shorter API key echoed in an invalid_api_key error', () => {
    const fakeKey = 'shortFakeKey12345';
    const result = redactSecrets(`Invalid api_key ${fakeKey}`);

    expect(result).toBe('[redacted]');
    expect(result).not.toContain(fakeKey);
  });

  it('leaves ordinary error text with no secret-shaped substring untouched', () => {
    expect(redactSecrets('Model not found. Please try again.')).toBe('Model not found. Please try again.');
  });

  it('treats missing/nullish input as an empty string', () => {
    expect(redactSecrets(undefined)).toBe('');
    expect(redactSecrets(null)).toBe('');
  });
});
