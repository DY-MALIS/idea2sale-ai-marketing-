// One-off CLI to create/remove an admins/{uid} Firestore document, so granting
// admin (needed for the Telegram CRM/inbox and deleting tiktok_posts) does not
// require hand-editing Firestore in the Firebase console.
//
// Usage:
//   node scripts/grant-admin.js someone@example.com
//   node scripts/grant-admin.js <firebase-uid>
//   node scripts/grant-admin.js someone@example.com --revoke
//   node scripts/grant-admin.js someone@example.com --exclusive
//
// Needs the same server-side Firebase Admin credentials as the Vercel
// functions: FIREBASE_PROJECT_ID (+ FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY,
// or Application Default Credentials) in .env or the environment.

import dotenv from 'dotenv';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';

dotenv.config();

const initFirebaseAdmin = () => {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const databaseId = process.env.FIREBASE_FIRESTORE_DATABASE_ID || process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID;

  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID is not configured (check .env).');
  }

  const app = clientEmail && privateKey
    ? admin.initializeApp({ credential: admin.credential.cert({ projectId, clientEmail, privateKey }), projectId })
    : admin.initializeApp({ projectId });

  return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
};

const main = async () => {
  const args = process.argv.slice(2).filter((a) => !['--revoke', '--exclusive'].includes(a));
  const revoke = process.argv.includes('--revoke');
  const exclusive = process.argv.includes('--exclusive');
  const identifier = args[0];

  if (!identifier) {
    console.error('Usage: node scripts/grant-admin.js <email-or-uid> [--revoke|--exclusive]');
    process.exit(1);
  }

  if (revoke && exclusive) {
    throw new Error('--revoke and --exclusive cannot be used together.');
  }

  const db = initFirebaseAdmin();
  const uid = identifier.includes('@')
    ? (await admin.auth().getUserByEmail(identifier)).uid
    : identifier;
  const account = await admin.auth().getUser(uid);
  const identity = {
    uid,
    email: account.email || null,
    displayName: account.displayName || null,
    photoURL: account.photoURL || null,
    disabled: account.disabled,
    createdAt: account.metadata.creationTime || null,
    updatedAt: new Date().toISOString(),
  };

  const ref = db.collection('admins').doc(uid);
  const userRef = db.collection('users').doc(uid);

  if (revoke) {
    const priorAdmin = await ref.get();
    const batch = db.batch();
    batch.set(userRef, { ...(priorAdmin.data()?.plan ? { plan: priorAdmin.data().plan } : {}), ...identity }, { merge: true });
    batch.delete(ref);
    await batch.commit();
    console.log(`Removed admin rights for uid ${uid} (${identifier}).`);
  } else {
    const priorUser = await userRef.get();
    const batch = db.batch();
    batch.set(ref, { ...(priorUser.exists ? priorUser.data() : {}), ...identity, grantedAt: new Date().toISOString(), grantedVia: 'scripts/grant-admin.js' }, { merge: true });
    if (priorUser.exists) batch.delete(userRef);
    await batch.commit();
    console.log(`Granted admin rights to uid ${uid} (${identifier}).`);

    if (exclusive) {
      const admins = await db.collection('admins').get();
      const otherAdmins = admins.docs.filter((doc) => doc.id !== uid);
      for (let index = 0; index < otherAdmins.length; index += 200) {
        const batch = db.batch();
        for (const doc of otherAdmins.slice(index, index + 200)) {
          const otherAccount = await admin.auth().getUser(doc.id);
          batch.set(db.collection('users').doc(doc.id), {
            uid: doc.id,
            email: otherAccount.email || null,
            displayName: otherAccount.displayName || null,
            photoURL: otherAccount.photoURL || null,
            disabled: otherAccount.disabled,
            createdAt: otherAccount.metadata.creationTime || null,
            updatedAt: new Date().toISOString(),
            ...(doc.data()?.plan ? { plan: doc.data().plan } : {}),
          }, { merge: true });
          batch.delete(doc.ref);
        }
        await batch.commit();
      }
      console.log(`Removed admin rights from ${otherAdmins.length} other account(s).`);
    }
  }

  process.exit(0);
};

main().catch((error) => {
  console.error('grant-admin failed:', error?.message || error);
  process.exit(1);
});
