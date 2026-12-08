import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ admin: false, legacyUser: false, writes: [], validToken: true }));

vi.mock('../../api/_firebaseAdmin.js', () => ({
  default: {
    auth: () => ({
      verifyIdToken: async () => {
        if (!state.validToken) throw new Error('Invalid token');
        return { uid: 'account-1' };
      },
      getUser: async () => ({
        email: 'user@example.com', displayName: 'Example', photoURL: null,
        disabled: false, metadata: { creationTime: '2026-01-01T00:00:00Z' },
      }),
    }),
  },
  initFirebaseAdmin: () => ({
    collection: (name) => ({ doc: (uid) => ({ name, uid }) }),
    runTransaction: async (callback) => callback({
      get: async (ref) => ({ exists: ref.name === 'admins' ? state.admin : state.legacyUser }),
      set: (ref, data, options) => state.writes.push({ ref, data, options }),
      delete: (ref) => state.writes.push({ ref, deleted: true }),
    }),
  }),
}));

import { syncUserDirectory } from '../../api/_userDirectory.js';

const response = () => ({ code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
const request = (authorization) => ({ headers: { authorization } });

describe('Firestore user directory', () => {
  beforeEach(() => { state.admin = false; state.legacyUser = false; state.validToken = true; state.writes = []; });

  it('mirrors a signed-in regular account only into users', async () => {
    const res = response();
    await syncUserDirectory(request('Bearer valid-token'), res);
    expect(res.body).toEqual({ role: 'user' });
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].ref).toEqual({ name: 'users', uid: 'account-1' });
    expect(state.writes[0].data).toMatchObject({ uid: 'account-1', email: 'user@example.com' });
  });

  it('refreshes an admin record and removes a stale regular-user record', async () => {
    state.admin = true;
    state.legacyUser = true;
    const res = response();
    await syncUserDirectory(request('Bearer valid-token'), res);
    expect(res.body).toEqual({ role: 'admin' });
    expect(state.writes).toEqual([
      expect.objectContaining({ ref: { name: 'admins', uid: 'account-1' }, data: expect.objectContaining({ email: 'user@example.com' }) }),
      { ref: { name: 'users', uid: 'account-1' }, deleted: true },
    ]);
  });

  it('rejects missing or invalid sign-in tokens', async () => {
    const missing = response();
    await syncUserDirectory(request(''), missing);
    expect(missing.code).toBe(401);
    state.validToken = false;
    const invalid = response();
    await syncUserDirectory(request('Bearer invalid'), invalid);
    expect(invalid.code).toBe(401);
    expect(state.writes).toHaveLength(0);
  });
});
