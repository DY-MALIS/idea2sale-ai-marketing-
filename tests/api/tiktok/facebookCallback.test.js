import { afterEach, expect, it, vi } from 'vitest';

const facebook = vi.hoisted(() => ({
  owner: vi.fn(() => 'owner-1'),
  exchange: vi.fn(),
  save: vi.fn(),
}));
vi.mock('../../../api/_facebook.js', () => ({
  readFacebookOAuthOwner: facebook.owner,
  exchangeFacebookCode: facebook.exchange,
  saveFacebookPages: facebook.save,
  facebookRedirectUri: () => 'https://example.com/api/tiktok/callback?provider=facebook',
}));
vi.mock('../../../api/_firebaseAdmin.js', () => ({ initFirebaseAdmin: () => ({}) }));

import handler from '../../../api/tiktok/callback.js';

const response = () => ({
  headers: {},
  statusCode: 200,
  setHeader(key, value) { this.headers[key] = value; },
  status(code) { this.statusCode = code; return this; },
  send(body) { this.body = body; return this; },
});

afterEach(() => vi.resetAllMocks());

it('reports denied Facebook access to the parent window', async () => {
  const res = response();
  await handler({ query: { provider: 'facebook', error: 'access_denied' } }, res);
  expect(res.body).toContain('FACEBOOK_AUTH_ERROR');
  expect(res.body).toContain('Facebook did not grant access');
  expect(res.body).toContain('https://example.com');
  expect(facebook.exchange).not.toHaveBeenCalled();
});

it('reports an empty Page selection instead of leaving the app disconnected silently', async () => {
  facebook.exchange.mockResolvedValue([]);
  const res = response();
  await handler({ query: { provider: 'facebook', code: 'code' } }, res);
  expect(res.body).toContain('FACEBOOK_AUTH_ERROR');
  expect(res.body).toContain('No Facebook Page');
  expect(facebook.save).not.toHaveBeenCalled();
});
