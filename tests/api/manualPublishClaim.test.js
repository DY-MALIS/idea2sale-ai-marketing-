import { expect, it } from 'vitest';
import { claimManualPublish, completeManualPublish } from '../../api/_manualPublishClaim.js';

const fakeDb = () => {
  const rows = new Map();
  const db = {
    collection: () => ({ doc: (id) => ({
      async create(data) {
        if (rows.has(id)) throw Object.assign(new Error('exists'), { code: 6 });
        rows.set(id, data);
      },
      async get() { return { exists: rows.has(id), data: () => rows.get(id) }; },
      async update(patch) { rows.set(id, { ...rows.get(id), ...patch }); },
    }) }),
    runTransaction: async (fn) => fn({
      get: (ref) => ref.get(),
      set: (ref, data) => ref.update(data),
    }),
  };
  return { db, rows };
};

it('atomically blocks a repeated manual media publish, including after success', async () => {
  const { db } = fakeDb();
  const first = await claimManualPublish(db, 'owner', 'TIKTOK_VIDEO', 'https://example.com/video.mp4');
  await expect(claimManualPublish(db, 'owner', 'TIKTOK_VIDEO', 'https://example.com/video.mp4'))
    .rejects.toMatchObject({ status: 409, code: 'duplicate_manual_publish' });
  await completeManualPublish(first, { publishId: 'p1' });
  await expect(claimManualPublish(db, 'owner', 'TIKTOK_VIDEO', 'https://example.com/video.mp4'))
    .rejects.toMatchObject({ status: 409 });
  await expect(claimManualPublish(db, 'other-owner', 'TIKTOK_VIDEO', 'https://example.com/video.mp4')).resolves.toBeTruthy();
});
