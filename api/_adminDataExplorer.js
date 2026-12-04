import admin, { initFirebaseAdmin } from './_firebaseAdmin.js';

// New or unknown collections stay count-only until reviewed for credentials.
const PREVIEWABLE_COLLECTIONS = new Set([
  'admins', 'users', 'agent_conversations', 'audit_logs', 'business_profiles',
  'content_plan_items', 'facebook_scan_leads', 'generation_history',
  'reply_rules', 'saved_leads', 'scheduled_posts', 'telegram_channel_engagement',
  'telegram_leads', 'telegram_messages', 'tiktok_posts', 'video_jobs',
]);
const SECRET_FIELD = /token|secret|password|credential|authorization|cookie|private.?key|api.?key|session/i;

const previewValue = (value, depth = 0) => {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (url.search) return `${url.origin}${url.pathname}?[redacted]`;
      } catch { /* Keep a shortened non-URL string. */ }
    }
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  if (depth >= 3) return '[nested data]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => previewValue(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [
      key,
      SECRET_FIELD.test(key) ? '[redacted]' : previewValue(item, depth + 1),
    ]));
  }
  return String(value);
};

export const adminDataExplorer = async (req, res) => {
  try {
    res.setHeader?.('Cache-Control', 'no-store');
    const authorization = String(req.headers?.authorization || '');
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Admin sign-in required.' });
    let decoded;
    try { decoded = await admin.auth().verifyIdToken(token, true); }
    catch { return res.status(401).json({ error: 'Sign in again.' }); }
    const db = initFirebaseAdmin();
    const adminDoc = await db.collection('admins').doc(decoded.uid).get();
    if (!adminDoc.exists) return res.status(403).json({ error: 'Admin access required.' });

    const collection = String(req.query?.collection || '');
    if (!collection) {
      const refs = await db.listCollections();
      const collections = await Promise.all(refs.map(async (ref) => ({
        name: ref.id,
        count: (await ref.count().get()).data().count || 0,
        previewable: PREVIEWABLE_COLLECTIONS.has(ref.id),
      })));
      return res.status(200).json({ collections: collections.sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (!PREVIEWABLE_COLLECTIONS.has(collection)) return res.status(403).json({ error: 'This collection is count-only.' });

    const cursor = String(req.query?.cursor || '');
    if (cursor.length > 1500 || cursor.includes('/')) return res.status(400).json({ error: 'Invalid page cursor.' });
    const ref = db.collection(collection);
    let query = ref.orderBy(admin.firestore.FieldPath.documentId()).limit(26);
    if (cursor) {
      const previous = await ref.doc(cursor).get();
      if (!previous.exists) return res.status(400).json({ error: 'Invalid page cursor.' });
      query = query.startAfter(previous);
    }
    const snapshot = await query.get();
    const visible = snapshot.docs.slice(0, 25);
    return res.status(200).json({
      collection,
      rows: visible.map((doc) => ({ id: doc.id, data: previewValue(doc.data()) })),
      nextCursor: snapshot.docs.length > 25 ? visible.at(-1)?.id || null : null,
    });
  } catch (error) {
    console.error('Admin data explorer failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not load app data.' });
  }
};

export { previewValue, PREVIEWABLE_COLLECTIONS };
