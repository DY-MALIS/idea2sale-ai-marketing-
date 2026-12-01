// Mirror Firebase Authentication into separate Firestore users and admins
// collections. Dry run by default; pass --apply to write the planned changes.
import 'dotenv/config';
import admin, { initFirebaseAdmin } from '../api/_firebaseAdmin.js';

const db = initFirebaseAdmin();
const apply = process.argv.includes('--apply');

const authUsers = [];
let pageToken;
do {
  const page = await admin.auth().listUsers(1000, pageToken);
  authUsers.push(...page.users);
  pageToken = page.pageToken;
} while (pageToken);

const adminDocs = await db.collection('admins').get();
const adminIds = new Set(adminDocs.docs.map((doc) => doc.id));
const existingUsers = await db.collection('users').get();
const existingUserDocs = new Map(existingUsers.docs.map((doc) => [doc.id, doc.data()]));

let regularCount = 0;
let adminCount = 0;
let movedAdminCount = 0;
const writes = [];

for (const account of authUsers) {
  const identity = {
    uid: account.uid,
    email: account.email || null,
    displayName: account.displayName || null,
    photoURL: account.photoURL || null,
    disabled: account.disabled,
    createdAt: account.metadata.creationTime || null,
    updatedAt: new Date().toISOString(),
  };
  if (adminIds.has(account.uid)) {
    adminCount += 1;
    const legacy = existingUserDocs.get(account.uid);
    if (legacy) movedAdminCount += 1;
    writes.push({ kind: 'admin', uid: account.uid, identity, legacy });
  } else {
    regularCount += 1;
    writes.push({ kind: 'user', uid: account.uid, identity });
  }
}

console.log(JSON.stringify({
  project: process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID,
  database: process.env.FIREBASE_FIRESTORE_DATABASE_ID || process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '(default)',
  authAccounts: authUsers.length,
  regularUsers: regularCount,
  admins: adminCount,
  legacyAdminUserDocumentsToMove: movedAdminCount,
  mode: apply ? 'apply' : 'dry-run',
}));

if (apply) {
  // Each operation is batched with its paired delete so a migrated admin
  // cannot lose its old fields if the corresponding admin write fails.
  for (let index = 0; index < writes.length; index += 200) {
    const batch = db.batch();
    for (const item of writes.slice(index, index + 200)) {
      if (item.kind === 'admin') {
        batch.set(db.collection('admins').doc(item.uid), { ...item.legacy, ...item.identity }, { merge: true });
        if (item.legacy) batch.delete(db.collection('users').doc(item.uid));
      } else {
        batch.set(db.collection('users').doc(item.uid), item.identity, { merge: true });
      }
    }
    await batch.commit();
  }
  console.log('User directory backfill completed.');
}
