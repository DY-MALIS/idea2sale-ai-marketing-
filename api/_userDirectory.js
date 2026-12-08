import admin, { initFirebaseAdmin } from './_firebaseAdmin.js';

export const syncUserDirectory = async (req, res) => {
  try {
    const db = initFirebaseAdmin();
    const authorization = String(req.headers.authorization || '');
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Sign-in required.' });
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(token, true);
    } catch {
      return res.status(401).json({ error: 'Sign in again.' });
    }
    const account = await admin.auth().getUser(decoded.uid);
    const identity = {
      uid: decoded.uid,
      email: account.email || null,
      displayName: account.displayName || null,
      photoURL: account.photoURL || null,
      disabled: account.disabled,
      createdAt: account.metadata.creationTime || null,
      updatedAt: new Date().toISOString(),
    };
    const role = await db.runTransaction(async (transaction) => {
      const adminDoc = await transaction.get(db.collection('admins').doc(decoded.uid));
      if (adminDoc.exists) {
        const userRef = db.collection('users').doc(decoded.uid);
        const legacyUserDoc = await transaction.get(userRef);
        transaction.set(db.collection('admins').doc(decoded.uid), identity, { merge: true });
        if (legacyUserDoc.exists) transaction.delete(userRef);
        return 'admin';
      }
      transaction.set(db.collection('users').doc(decoded.uid), identity, { merge: true });
      return 'user';
    });
    return res.status(200).json({ role });
  } catch (error) {
    console.error('User directory sync failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not synchronize user data.' });
  }
};
