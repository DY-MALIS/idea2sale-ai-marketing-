import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { verifyIdToken, getAutomationAccessToken, recordTikTokPostSync, isImageKitMediaUrl, uploadMediaDataUrl, claimManualPublish } = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  getAutomationAccessToken: vi.fn(),
  recordTikTokPostSync: vi.fn(),
  isImageKitMediaUrl: vi.fn(),
  uploadMediaDataUrl: vi.fn(),
  claimManualPublish: vi.fn(),
}));

vi.mock('../../../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken }) },
  initFirebaseAdmin: () => ({}),
}));
vi.mock('../../../api/_tiktok.js', () => ({ getAutomationAccessToken, recordTikTokPostSync }));
vi.mock('../../../api/_audit.js', () => ({ logAudit: vi.fn() }));
vi.mock('../../../api/_imagekitUpload.js', () => ({ isImageKitMediaUrl, uploadMediaDataUrl }));
vi.mock('../../../api/_manualPublishClaim.js', () => ({ claimManualPublish, completeManualPublish: vi.fn() }));

const handler = (await import('../../../api/tiktok/publish-photo.js')).default;
const response = () => ({
  statusCode: 200,
  headers: {},
  setHeader(name, value) { this.headers[name] = value; },
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
  send(body) { this.body = body; return this; },
});

beforeEach(() => {
  verifyIdToken.mockResolvedValue({ uid: 'owner-1' });
  getAutomationAccessToken.mockResolvedValue('saved-token');
  isImageKitMediaUrl.mockReturnValue(false);
  claimManualPublish.mockResolvedValue({ delete: vi.fn() });
  vi.stubEnv('TIKTOK_POST_MODE', 'inbox');
});

it('serves a signed photo from the app domain without redirecting TikTok to the media host', async () => {
  vi.stubEnv('APP_URL', 'https://aime.example.com');
  vi.stubEnv('TIKTOK_CLIENT_SECRET', 'test-secret');
  isImageKitMediaUrl.mockReturnValue(true);
  uploadMediaDataUrl.mockResolvedValue({ mediaUrl: 'https://cdn.example.com/photo.jpg' });
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { publish_id: 'photo-3' }, error: { code: 'ok' } }) })
    .mockResolvedValueOnce({ ok: true, headers: new Headers({ 'content-type': 'image/jpeg', 'content-length': '3' }), arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer });
  vi.stubGlobal('fetch', fetchMock);
  const post = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer firebase-token' },
    body: { imageDataUrl: 'data:image/jpeg;base64,AQID', title: 'Poster', mode: 'inbox' } }, post);
  expect(post.statusCode).toBe(200);
  const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
  const url = new URL(payload.source_info.photo_images[0]);
  expect(url.origin).toBe('https://aime.example.com');
  expect(url.pathname).toBe('/api/tiktok/publish-photo');

  const get = response();
  await handler({ method: 'GET', query: Object.fromEntries(url.searchParams) }, get);
  expect(get.statusCode).toBe(200);
  expect(get.headers['Content-Type']).toBe('image/jpeg');
  expect(get.body).toEqual(Buffer.from([1, 2, 3]));
  expect(fetchMock.mock.calls[1][0]).toBe('https://cdn.example.com/photo.jpg');
  expect(fetchMock.mock.calls[1][1].redirect).toBe('error');
});

it('rejects a changed or expired public photo URL before fetching media', async () => {
  vi.stubEnv('TIKTOK_CLIENT_SECRET', 'test-secret');
  isImageKitMediaUrl.mockReturnValue(true);
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({ method: 'GET', query: {
    media: 'https://cdn.example.com/photo.jpg', expires: String(Date.now() + 30_000), signature: '0'.repeat(64),
  } }, res);
  expect(res.statusCode).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('lets the creator choose direct photo posting even when the default is draft', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { privacy_level_options: ['SELF_ONLY'], comment_disabled: false }, error: { code: 'ok' } }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { publish_id: 'photo-4' }, error: { code: 'ok' } }) });
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer firebase-token' }, body: {
    imageUrl: 'https://verified.example.com/photo.jpg', title: 'Poster', mode: 'direct',
    directPostOptions: { privacyLevel: 'SELF_ONLY', consent: true },
  } }, res);
  expect(res.statusCode).toBe(200);
  const payload = JSON.parse(fetchMock.mock.calls[1][1].body);
  expect(payload.post_mode).toBe('DIRECT_POST');
  expect(res.body.mode).toBe('direct');
});

it('releases a rejected photo so the owner can retry after verifying the domain', async () => {
  vi.stubEnv('APP_URL', 'https://aime.example.com');
  const claim = { delete: vi.fn().mockResolvedValue(undefined) };
  claimManualPublish.mockResolvedValue(claim);
  const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 403,
    json: async () => ({ error: { code: 'url_ownership_unverified', message: 'Unverified URL' } }) });
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer firebase-token' }, body: {
    imageUrl: 'https://verified.example.com/photo.jpg', title: 'Poster', mode: 'inbox',
  } }, res);
  expect(res.statusCode).toBe(403);
  expect(res.body.error.message).toContain('aime.example.com');
  expect(claim.delete).toHaveBeenCalledOnce();
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('publishes a photo using the saved owner connection without TikTok cookies', async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: { publish_id: 'photo-1' }, error: { code: 'ok' } }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({
    method: 'POST', headers: { authorization: 'Bearer firebase-token' },
    body: { imageUrl: 'https://cdn.example.com/photo.png', title: 'Poster' },
  }, res);
  expect(res.statusCode).toBe(200);
  expect(getAutomationAccessToken).toHaveBeenCalledWith({}, 'owner-1');
  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer saved-token');
  expect(res.body.publishId).toBe('photo-1');
});

it('does not publish when the signed-in owner has no saved connection', async () => {
  getAutomationAccessToken.mockResolvedValue(null);
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer firebase-token' }, body: {} }, res);
  expect(res.statusCode).toBe(401);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('requires creator-selected disclosure and consent before direct photo posting', async () => {
  vi.stubEnv('TIKTOK_POST_MODE', 'direct');
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ data: { privacy_level_options: ['SELF_ONLY'], comment_disabled: false }, error: { code: 'ok' } }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer firebase-token' },
    body: { imageUrl: 'https://cdn.example.com/photo.png', title: 'Poster' } }, res);
  expect(res.statusCode).toBe(400);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('uses the user-selected commercial label for a direct photo post', async () => {
  vi.stubEnv('TIKTOK_POST_MODE', 'direct');
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { privacy_level_options: ['SELF_ONLY'], comment_disabled: false }, error: { code: 'ok' } }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { publish_id: 'photo-2' }, error: { code: 'ok' } }) });
  vi.stubGlobal('fetch', fetchMock);
  const res = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer firebase-token' },
    body: { imageUrl: 'https://cdn.example.com/photo.png', title: 'Poster', directPostOptions: {
      privacyLevel: 'SELF_ONLY', allowComment: true, commercialDisclosure: false,
      ownBrand: false, brandedContent: false, consent: true,
    } } }, res);
  expect(res.statusCode).toBe(200);
  const payload = JSON.parse(fetchMock.mock.calls[1][1].body);
  expect(payload.post_info).toMatchObject({ privacy_level: 'SELF_ONLY', brand_organic_toggle: false, brand_content_toggle: false });
  expect(payload.is_aigc).toBe(true);
});
