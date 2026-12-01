import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../api/_firebaseAdmin.js', () => ({
  default: { auth: () => ({ verifyIdToken: async () => ({ uid: 'admin-1' }) }), firestore: { FieldPath: { documentId: () => '__name__' } } },
  initFirebaseAdmin: () => ({
    collection: (name) => ({
      doc: (id) => ({ name, id, get: async () => ({ exists: state.isAdmin }) }),
    }),
    listCollections: async () => [
      { id: 'users', count: () => ({ get: async () => ({ data: () => ({ count: 42 }) }) }) },
      { id: 'facebook_automation_tokens', count: () => ({ get: async () => ({ data: () => ({ count: 1 }) }) }) },
    ],
  }),
}));

import { adminDataExplorer, previewValue } from '../../api/_adminDataExplorer.js';

const response = () => ({ code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
const request = (collection = '') => ({ headers: { authorization: 'Bearer valid' }, query: { collection } });

describe('admin app data explorer', () => {
  beforeEach(() => { state.isAdmin = true; });

  it('redacts credentials and signed URL query strings in nested previews', () => {
    expect(previewValue({ accessToken: 'secret', nested: { apiKey: 'secret', url: 'https://example.com/file?token=secret' } })).toEqual({
      accessToken: '[redacted]', nested: { apiKey: '[redacted]', url: 'https://example.com/file?[redacted]' },
    });
  });

  it('shows collection counts but blocks credential documents', async () => {
    const overview = response();
    await adminDataExplorer(request(), overview);
    expect(overview.body.collections).toEqual([
      { name: 'facebook_automation_tokens', count: 1, previewable: false },
      { name: 'users', count: 42, previewable: true },
    ]);
    const secret = response();
    await adminDataExplorer(request('facebook_automation_tokens'), secret);
    expect(secret.code).toBe(403);
  });

  it('blocks non-admin accounts before listing data', async () => {
    state.isAdmin = false;
    const res = response();
    await adminDataExplorer(request(), res);
    expect(res.code).toBe(403);
  });
});
