// Account deletion logic, kept apart from index.js so it can be tested with fakes.

const RECENT_SIGN_IN_S = 5 * 60;

/** True when the token's actual sign-in (not just its refresh) is minutes old. */
function isRecentSignIn(token, nowMs = Date.now()) {
  const at = token && token.auth_time;
  if (typeof at !== 'number') return false;
  const age = nowMs / 1000 - at;
  return age >= -60 && age <= RECENT_SIGN_IN_S;
}

/**
 * Erase everything stored for one user, then the sign-in itself. The sign-in goes
 * last: if erasing data fails, the user can still sign in and try again.
 * The shared AI answer cache holds no user ids, so there is nothing to remove there.
 */
async function deleteAccountData({ db, auth, uid }) {
  if (typeof uid !== 'string' || !uid || uid.includes('/')) throw new Error('bad uid');
  await db.recursiveDelete(db.collection('users').doc(uid));
  await db.collection('aiQuota').doc(uid).delete();
  await auth.deleteUser(uid);
}

module.exports = { RECENT_SIGN_IN_S, isRecentSignIn, deleteAccountData };
