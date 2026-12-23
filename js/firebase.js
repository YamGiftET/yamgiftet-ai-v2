/* =========================================================
   YamGiftET AI v2 — Firebase Web SDK
   Persistent Firebase + Email/Password Authentication
   ========================================================= */

import { initializeApp } from
  "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithCustomToken,
  signOut
} from
  "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDugcciJH3n7GubfklX3CTL4LLoKSKJN-Q",
  authDomain: "yam-gift-ai.firebaseapp.com",
  projectId: "yam-gift-ai",
  storageBucket: "yam-gift-ai.firebasestorage.app",
  messagingSenderId: "98812921529",
  appId: "1:98812921529:web:9a9bd4b8abff7cc9a73d68",
  measurementId: "G-GL7BWSL1EE"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

window.yamFirebaseConfig = firebaseConfig;
window.yamFirebaseApp = app;
window.yamFirebaseAuth = auth;

// Best-effort removal of this browser's push device before an auth
// transition. The backend derives the UID from the Firebase ID token.
async function cleanupCurrentPushDevice(authInstance) {
  try {
    const user = authInstance && authInstance.currentUser;
    if (!user || !window.localStorage) return;

    const deviceId = window.localStorage.getItem(
      "yamgiftet.push.deviceId"
    );
    if (!deviceId) return;

    const token = await user.getIdToken();
    const response = await fetch(
      "https://yamgiftet-ai-v2-backend.onrender.com/api/notifications/push/device/" +
        encodeURIComponent(deviceId),
      {
        method: "DELETE",
        headers: {
          "Accept": "application/json",
          "Authorization": "Bearer " + token
        },
        cache: "no-store"
      }
    );

    if (!response.ok) {
      console.warn(
        "Push device cleanup was not confirmed:",
        response.status
      );
    }
  } catch (error) {
    // Push cleanup must never block login or logout.
    console.warn(
      "Push device cleanup skipped:",
      error && error.message ? error.message : "UNKNOWN_ERROR"
    );
  }
}

async function signInWithCleanup(authInstance, email, password) {
  await cleanupCurrentPushDevice(authInstance);
  return signInWithEmailAndPassword(authInstance, email, password);
}

async function signUpWithCleanup(authInstance, email, password) {
  await cleanupCurrentPushDevice(authInstance);
  return createUserWithEmailAndPassword(authInstance, email, password);
}

async function signInWithCustomTokenCleanup(authInstance, token) {
  await cleanupCurrentPushDevice(authInstance);
  return signInWithCustomToken(authInstance, token);
}

async function signOutWithCleanup(authInstance) {
  await cleanupCurrentPushDevice(authInstance);
  return signOut(authInstance);
}

window.yamFirebaseAuthAPI = {
  signIn: signInWithCleanup,
  signUp: signUpWithCleanup,
  signInWithCustomToken: signInWithCustomTokenCleanup,
  signOut: signOutWithCleanup,
  onAuthStateChanged
};

console.log("✅ YamGiftET Firebase SDK initialized");
console.log("📦 Firebase Project:", firebaseConfig.projectId);
console.log("🔐 Firebase Authentication ready");
