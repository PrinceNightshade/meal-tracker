// firebase.js — Auth + Firestore sync

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, reauthenticateWithPopup, signOut, onAuthStateChanged }
  from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFirestore, doc, getDoc, setDoc, collection, getDocs }
  from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { DEFAULT_GOALS, markDirty, clearDirty, isDirty, getDirty } from './store.js';
import { logError } from './errorlog.js';

const firebaseConfig = {
  apiKey: 'AIzaSyA3xKNq1RpiH_ALRFceNxBdwV1VxLVseYE',
  authDomain: 'meal-tracker-f3bea.firebaseapp.com',
  projectId: 'meal-tracker-f3bea',
  storageBucket: 'meal-tracker-f3bea.firebasestorage.app',
  messagingSenderId: '823103948352',
  appId: '1:823103948352:web:ad6f5f3d792ad14dd041a5',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let currentUser = null;

// ── Auth ──

export function getCurrentUser() {
  return currentUser;
}

export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  try {
    // Popup works in browser and iOS 16.4+ standalone PWAs.
    // signInWithRedirect is NOT used — it breaks on iOS Safari due to
    // storage partitioning (ITP), producing a "missing initial state" error.
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked') {
      // Popup was blocked by the browser — surface a clear message rather
      // than falling back to redirect (which fails on iOS Safari).
      throw Object.assign(new Error('Please allow popups for this site, then try again.'), { code: 'auth/popup-blocked' });
    } else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      throw e;
    }
  }
}

// Fresh Firebase ID token for authenticating calls to our Cloud Functions
// (e.g. aiFoodLookup). Null when signed out.
export async function getIdToken() {
  if (!currentUser) return null;
  return currentUser.getIdToken();
}

export async function signOutUser() {
  await signOut(auth);
}

export const DELETE_ENDPOINT = 'https://us-central1-meal-tracker-f3bea.cloudfunctions.net/deleteAccount';

// Permanently delete the account and all its synced data. Asks for a fresh
// Google sign-in first (the server insists on one); the server does the erasing
// and takes the user id from that sign-in. Throws with a message safe to show.
export async function deleteAccount() {
  const user = currentUser;
  if (!user) throw new Error('Sign in first.');
  const provider = new GoogleAuthProvider();
  if (user.email) provider.setCustomParameters({ login_hint: user.email });
  try {
    await reauthenticateWithPopup(user, provider);
  } catch (e) {
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') {
      throw Object.assign(new Error('Cancelled. Nothing was deleted.'), { code: 'cancelled' });
    }
    if (e.code === 'auth/user-mismatch') throw new Error('That was a different Google account. Nothing was deleted.');
    if (e.code === 'auth/popup-blocked') throw new Error('Please allow popups for this site, then try again.');
    logError('delete account sign-in', e);
    throw new Error('Sign-in did not work. Nothing was deleted.');
  }
  const token = await user.getIdToken(true);
  let res;
  try {
    res = await fetch(DELETE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ confirm: 'DELETE' }),
    });
  } catch (e) {
    logError('delete account', e);
    throw new Error('Could not reach the server, so we can\u2019t tell whether it finished. Check your connection and try again.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    logError('delete account', new Error(`HTTP ${res.status}`));
    throw new Error((data && data.message) || 'Something went wrong. Please try again.');
  }
  currentUser = null; // nothing may sync back up after this
  await signOut(auth).catch(() => {});
}

export function onUserChange(callback) {
  return onAuthStateChanged(auth, user => {
    currentUser = user;
    callback(user);
  });
}

// ── Firestore paths ──

function userDoc(path) {
  return doc(db, 'users', currentUser.uid, ...path.split('/'));
}

// ── Pull from Firestore → localStorage ──

export async function pullFromCloud(store) {
  if (!currentUser) return;
  try {
    const [profileSnap, goalsSnap, weightSnap, favSnap, myFoodsSnap, diagSnap, glucoseSnap] = await Promise.all([
      getDoc(userDoc('data/profile')),
      getDoc(userDoc('data/goals')),
      getDoc(userDoc('data/weight')),
      getDoc(userDoc('data/favorites')),
      getDoc(userDoc('data/myfoods')),
      getDoc(userDoc('data/diag')),
      getDoc(userDoc('data/glucose')),
    ]);

    // A doc with an unconfirmed local change (see "Unsynced-change tracking" in
    // store.js) is NOT replaced by the cloud copy — it's re-pushed below instead.
    if (profileSnap.exists() && !isDirty('profile')) store.saveProfile(profileSnap.data());
    // Merge cloud goals with defaults to fill in any missing fields (e.g., addedSugars)
    if (goalsSnap.exists() && !isDirty('goals')) {
      const cloudGoals = goalsSnap.data();
      store.saveGoals({ ...DEFAULT_GOALS, ...cloudGoals });
    }
    if (weightSnap.exists() && !isDirty('weight')) {
      store.replaceWeight(weightSnap.data());
    }
    if (favSnap.exists() && !isDirty('favorites')) {
      const { items } = favSnap.data();
      if (items) store.replaceFavorites(items);
    }
    // Blood sugar readings (GDM mode). Same doc the gdm-tracker fork wrote.
    if (glucoseSnap.exists() && !isDirty('glucose')) {
      const { items } = glucoseSnap.data();
      if (items) store.replaceGlucoseReadings(items);
    }
    if (myFoodsSnap.exists() && !isDirty('myfoods')) {
      const { items } = myFoodsSnap.data();
      if (items) store.replaceMyFoods(items);
    }
    // Diagnostic visibility log — stored under a separate key so a review on
    // another device never collides with that device's own live mt_vis_log.
    // Remove after the usage analysis reviews the July–Oct visibility history.
    if (diagSnap.exists()) {
      try {
        localStorage.setItem('mt_vis_log_cloud', JSON.stringify(diagSnap.data().log || []));
      } catch { /* quota — ignore */ }
    }

    // Pull days
    const daysSnap = await getDocs(collection(db, 'users', currentUser.uid, 'days'));
    const cloudDays = {};
    daysSnap.forEach(d => { cloudDays[d.id] = d.data(); });
    const daysToPush = store.mergeCloudDays(cloudDays);

    // Re-send whatever never reached the server last time.
    daysToPush.forEach(date => pushDay(date, store.getDay(date)));
    const dirty = getDirty();
    if ('profile' in dirty) pushProfile(store.getProfile());
    if ('goals' in dirty) pushGoals(store.getGoals());
    if ('weight' in dirty) pushWeight(store.getAllWeightEntries());
    if ('favorites' in dirty) pushFavorites(store.getFavorites());
    if ('myfoods' in dirty) pushMyFoods(store.getMyFoods());
    if ('glucose' in dirty) pushGlucose(store.getGlucoseReadings());
  } catch (e) {
    console.warn('Cloud pull failed:', e);
    logError('pull from cloud', e);
  }
}

// ── Push localStorage → Firestore (fire & forget) ──

// Shared failure handler: keep the console warning AND record it in the
// always-on error log (fixed context label only — never user data).
function pushFailed(label, e) {
  console.warn(`Push ${label} failed:`, e);
  logError(`push ${label}`, e);
}

// Every push marks its key dirty first and clears the mark only when the
// server confirms that exact write. Signed out, the mark simply stays, so the
// change goes up at the next sign-in.
function trackedPush(key, label, makeRef, data) {
  const token = markDirty(key);
  if (!currentUser) return;
  setDoc(makeRef(), data)
    .then(() => clearDirty(key, token))
    .catch(e => pushFailed(label, e));
}

export function pushProfile(data) {
  trackedPush('profile', 'profile', () => userDoc('data/profile'), data);
}

export function pushGoals(data) {
  trackedPush('goals', 'goals', () => userDoc('data/goals'), data);
}

export function pushWeight(allEntries) {
  trackedPush('weight', 'weight', () => userDoc('data/weight'), allEntries);
}

export function pushFavorites(items) {
  trackedPush('favorites', 'favorites', () => userDoc('data/favorites'), { items });
}

export function pushMyFoods(items) {
  trackedPush('myfoods', 'myfoods', () => userDoc('data/myfoods'), { items });
}

export function pushGlucose(items) {
  trackedPush('glucose', 'glucose', () => userDoc('data/glucose'), { items });
}

export function pushDay(date, dayData) {
  trackedPush(`day:${date}`, 'day', () => doc(db, 'users', currentUser.uid, 'days', date), dayData);
}

// Usage events (opt-in) and the error log (always on) live in their own
// subcollections under the user's own doc, one doc per device so phone and
// laptop never overwrite each other. Both resolve to true/false (false = signed
// out or failed) so usage.js / errorlog.js know whether to keep buffering.
// These deliberately do NOT call logError: a failing error-sync that logged
// itself would feed its own buffer and retry forever.
export function pushUsageDay(docId, data) {
  if (!currentUser) return Promise.resolve(false);
  return setDoc(doc(db, 'users', currentUser.uid, 'usage', docId), data)
    .then(() => true)
    .catch(e => { console.warn('Push usage failed:', e); return false; });
}

export function pushErrors(deviceId, data) {
  if (!currentUser) return Promise.resolve(false);
  return setDoc(doc(db, 'users', currentUser.uid, 'errors', deviceId), data)
    .then(() => true)
    .catch(e => { console.warn('Push errors failed:', e); return false; });
}
