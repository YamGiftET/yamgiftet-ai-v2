/* YamGiftET AI v2 — Firebase Cloud Messaging frontend */
(function () {
  "use strict";

  const VAPID_PUBLIC_KEY =
    "BC2uLUtZN5d1fnl9Qmt9aNuie4QNEdIOysHMzZU0wtesQBVwzhNi1mHbR2_36yEUpMwoY9c5gK1EZbSXeMm_yzc";

  const DEVICE_STORAGE_KEY = "yamgiftet.push.deviceId";
  const API = "/api/notifications/push";

  const button = document.getElementById("nhEnablePush");
  const status = document.getElementById("nhPushStatus");

  if (!button || !status) return;

  let messagingModule = null;
  let currentMessaging = null;
  let currentUserUid = null;
  let foregroundListenerInstalled = false;
  let authStateReady = false;
  let authenticatedUser = null;
  button.disabled = true;

  function installForegroundListener(sdk) {
    if (foregroundListenerInstalled) return;

    sdk.messagingSdk.onMessage(currentMessaging, payload => {
      window.dispatchEvent(new CustomEvent("yamForegroundPush", {
        detail: {
          title: payload.notification?.title || "",
          body: payload.notification?.body || "",
          data: payload.data || {}
        }
      }));
    });

    foregroundListenerInstalled = true;
  }

  function showStatus(message, error = false) {
    status.textContent = message;
    status.style.color = error ? "#b42332" : "#24734e";
  }

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_STORAGE_KEY);

    if (!id) {
      id = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : "yam-" + Date.now().toString(36) + "-" +
          Math.random().toString(36).slice(2) + "-" +
          Math.random().toString(36).slice(2);

      localStorage.setItem(DEVICE_STORAGE_KEY, id);
    }

    return id;
  }

  async function waitForFirebase() {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (window.yamFirebaseApp && window.yamFirebaseAuth) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    throw new Error("FIREBASE_NOT_READY");
  }

  async function loadMessaging() {
    if (messagingModule) return messagingModule;

    const [appSdk, messagingSdk] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/12.18.0/firebase-messaging.js")
    ]);

    if (!(await messagingSdk.isSupported())) {
      throw new Error("BROWSER_PUSH_NOT_SUPPORTED");
    }

    messagingModule = { appSdk, messagingSdk };
    return messagingModule;
  }

  async function getRegistration() {
    if (!("serviceWorker" in navigator)) {
      throw new Error("SERVICE_WORKER_NOT_SUPPORTED");
    }

    const registration = await navigator.serviceWorker.register(
      "./firebase-messaging-sw.js",
      { scope: "./" }
    );

    await navigator.serviceWorker.ready;
    return registration;
  }

  async function registerToken(token) {
    const response = await fetch(API + "/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: getDeviceId(),
        token
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.success === false) {
      throw new Error(data.message || data.error || "PUSH_REGISTRATION_FAILED");
    }

    return data;
  }

  async function enablePush() {
    if (!authStateReady || !authenticatedUser) {
      showStatus("የተጠቃሚ መለያ እስኪረጋገጥ ይጠብቁ።", true);
      return;
    }

    if (!("Notification" in window)) {
      showStatus("NOTIFICATION_API_NOT_SUPPORTED", true);
      return;
    }

    const requestedUid = authenticatedUser.uid;

    button.disabled = true;
    button.textContent = "⏳ እየተዘጋጀ ነው...";
    showStatus("የPush ማሳወቂያ እየተዘጋጀ ነው...");

    try {
      // Start permission request synchronously within the click handler.
      const permissionRequest = Notification.requestPermission();
      const permission = await permissionRequest;

      if (permission !== "granted") {
        throw new Error(
          permission === "denied"
            ? "NOTIFICATION_PERMISSION_DENIED"
            : "NOTIFICATION_PERMISSION_NOT_GRANTED"
        );
      }

      await waitForFirebase();

      if (window.yamFirebaseAuth.currentUser?.uid !== requestedUid) {
        throw new Error("AUTHENTICATION_CHANGED");
      }

      const sdk = await loadMessaging();
      const registration = await getRegistration();

      currentMessaging = sdk.messagingSdk.getMessaging(
        window.yamFirebaseApp
      );

      const token = await sdk.messagingSdk.getToken(currentMessaging, {
        vapidKey: VAPID_PUBLIC_KEY,
        serviceWorkerRegistration: registration
      });

      if (!token) throw new Error("FCM_TOKEN_NOT_AVAILABLE");

      if (window.yamFirebaseAuth.currentUser?.uid !== requestedUid) {
        throw new Error("AUTHENTICATION_CHANGED");
      }

      await registerToken(token);

      if (window.yamFirebaseAuth.currentUser?.uid !== requestedUid) {
        throw new Error("AUTHENTICATION_CHANGED");
      }

      currentUserUid = requestedUid;
      showStatus("✅ የPush ማሳወቂያ በዚህ መሣሪያ ተንቅቷል።");
      button.textContent = "✅ Push ተንቅቷል";

      installForegroundListener(sdk);
    } catch (error) {
      console.error("YamGiftET Push setup failed:", error);
      showStatus("Push ማንቃት አልተሳካም፦ " + error.message, true);
      button.textContent = "🔔 Push አንቃ";
    } finally {
      button.disabled = !authStateReady || !authenticatedUser;
    }
  }
  button.addEventListener("click", enablePush);

  // Refresh registration on later visits when permission was already granted.
  // No permission prompt is initiated automatically.
  (async function refreshExistingPermission() {
    try {
      await waitForFirebase();

      const user = window.yamFirebaseAuth.currentUser;
      if (!user || Notification.permission !== "granted") return;

      const sdk = await loadMessaging();
      const registration = await getRegistration();

      currentMessaging = sdk.messagingSdk.getMessaging(
        window.yamFirebaseApp
      );

      const token = await sdk.messagingSdk.getToken(currentMessaging, {
        vapidKey: VAPID_PUBLIC_KEY,
        serviceWorkerRegistration: registration
      });

      if (token) {
        await registerToken(token);
        currentUserUid = user.uid;
        button.textContent = "✅ Push ተንቅቷል";

        installForegroundListener(sdk);
      }
    } catch (error) {
      console.warn("YamGiftET Push refresh skipped:", error.message);
    }
  })();

  // notifications.html does not load auth.js; observe Firebase Auth directly.
  (async function watchFirebaseAuth() {
    try {
      await waitForFirebase();

      const auth = window.yamFirebaseAuth;
      const api = window.yamFirebaseAuthAPI;

      if (!api || typeof api.onAuthStateChanged !== "function") {
        throw new Error("FIREBASE_AUTH_LISTENER_UNAVAILABLE");
      }

      api.onAuthStateChanged(auth, user => {
        authenticatedUser = user || null;
        authStateReady = true;
        button.disabled = !authenticatedUser;

        const nextUid = user?.uid || null;

        if (currentUserUid && currentUserUid !== nextUid) {
          currentUserUid = null;
          button.textContent = "🔔 Push አንቃ";
          showStatus("መለያው ተቀይሯል። Push እንደገና ያንቁ።");
        }
      });
    } catch (error) {
      console.warn("Push auth-state listener unavailable:", error.message);
    }
  })();
})();
