/* YamGiftET AI v2 — Firebase Cloud Messaging Service Worker */

/*
 * Register notificationclick before loading Firebase Messaging.
 * This prevents Firebase from replacing our click handler.
 */
self.addEventListener("notificationclick", event => {
  event.notification.close();

  const basePath = new URL("./", self.location.href).pathname;
  const fcmPayload = event.notification?.data?.FCM_MSG;
  const requestedRoute =
    fcmPayload?.data?.route ||
    event.notification?.data?.route ||
    "notifications.html";

  let target;

  try {
    target = new URL(requestedRoute, self.location.origin);

    if (
      target.origin !== self.location.origin ||
      !target.pathname.startsWith(basePath)
    ) {
      target = new URL("notifications.html", self.location.href);
    }
  } catch (_) {
    target = new URL("notifications.html", self.location.href);
  }

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    });

    for (const client of windows) {
      try {
        const clientUrl = new URL(client.url);

        // Only reuse a window belonging to this YamGiftET app scope.
        if (
          clientUrl.origin === self.location.origin &&
          clientUrl.pathname.startsWith(basePath)
        ) {
          await client.navigate(target.href);
          return client.focus();
        }
      } catch (_) {
        // Ignore an invalid or unavailable client and check the next one.
      }
    }

    return self.clients.openWindow(target.href);
  })());
});

importScripts(
  "https://www.gstatic.com/firebasejs/12.18.0/firebase-app-compat.js"
);
importScripts(
  "https://www.gstatic.com/firebasejs/12.18.0/firebase-messaging-compat.js"
);

firebase.initializeApp({
  apiKey: "AIzaSyDugcciJH3n7GubfklX3CTL4LLoKSKJN-Q",
  authDomain: "yam-gift-ai.firebaseapp.com",
  projectId: "yam-gift-ai",
  storageBucket: "yam-gift-ai.firebasestorage.app",
  messagingSenderId: "98812921529",
  appId: "1:98812921529:web:9a9bd4b8abff7cc9a73d68",
  measurementId: "G-GL7BWSL1EE"
});

const messaging = firebase.messaging();

/*
 * FCM notification payloads are displayed automatically in background.
 * Do not display another notification here; that would create duplicates.
 */
