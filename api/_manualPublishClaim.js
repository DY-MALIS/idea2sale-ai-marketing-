import { createHash } from 'node:crypto';

const CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function claimManualPublish(db, userId, platform, media) {
  if (!db || !userId || !platform || !media) throw new Error('A signed-in owner and media are required to publish.');
  const id = createHash('sha256').update(JSON.stringify([userId, platform, media])).digest('hex');
  const ref = db.collection('manual_publish_claims').doc(id);
  const now = Date.now();
  const claim = { userId, platform, status: 'SENDING', claimedAtMs: now };
  try {
    await ref.create(claim);
    return ref;
  } catch (error) {
    if (error?.code !== 6 && error?.code !== 'already-exists' && error?.code !== 'ALREADY_EXISTS') throw error;
  }
  const reclaimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const previous = snap.data();
    if (!snap.exists || previous?.userId !== userId || now - Number(previous.claimedAtMs || 0) < CLAIM_WINDOW_MS) return false;
    tx.set(ref, claim);
    return true;
  });
  if (reclaimed) return ref;
  throw Object.assign(new Error('This media was already sent or is still publishing. Check the destination before trying again.'), {
    status: 409, code: 'duplicate_manual_publish',
  });
}

export async function completeManualPublish(ref, result) {
  if (ref) await ref.update({ status: 'SENT', result, completedAtMs: Date.now() });
}
