/* YamGiftET AI v2 — Central Firebase Authentication Guard */
(function () {
  "use strict";

  const path = window.location.pathname;

  if (path.endsWith("/login.html")) return;

  const originalFetch = window.fetch.bind(window);
  const renderOrigin = "https://yamgiftet-ai-v2-backend.onrender.com";

  function routeApiInput(input) {
    try {
      const isRequest = input instanceof Request;
      const isUrl = input instanceof URL;
      const rawUrl = isRequest ? input.url : (isUrl ? input.href : input);
      const url = new URL(rawUrl, window.location.href);
      const apiPath =
        url.pathname === "/api" || url.pathname.startsWith("/api/");

      if (url.origin !== window.location.origin || !apiPath) {
        return input;
      }

      url.href = renderOrigin + url.pathname + url.search + url.hash;
      return isRequest ? new Request(url.href, input) : (isUrl ? url : url.href);
    } catch (_) {
      return input;
    }
  }

  function protectedApi(input) {
    try {
      const rawUrl = input instanceof Request ? input.url : input;
      const url = new URL(rawUrl, window.location.href);

      const trustedOrigin =
        url.origin === window.location.origin ||
        url.origin === renderOrigin;

      const apiPath =
        url.pathname === "/api" ||
        url.pathname.startsWith("/api/");

      const publicPath =
        url.pathname === "/api/health";

      return trustedOrigin && apiPath && !publicPath;
    } catch (_) {
      return false;
    }
  }

  const sessionReady = import("./firebase.js").then(function () {
    const auth = window.yamFirebaseAuth;
    const api = window.yamFirebaseAuthAPI;

    if (!auth || !api || typeof api.onAuthStateChanged !== "function") {
      throw new Error("Firebase Authentication initialization failed");
    }

    window.yamAuth = window.yamAuth || {
      auth: auth,
      signIn: api.signIn,
      signUp: api.signUp,
      signOut: api.signOut,
      onAuthStateChanged: api.onAuthStateChanged
    };

    return new Promise(function (resolve, reject) {
      let unsubscribe = null;

      unsubscribe = api.onAuthStateChanged(
        auth,
        function (user) {
          if (unsubscribe) unsubscribe();
          resolve({ auth: auth, api: api, user: user || null });
        },
        reject
      );
    });
  });

  window.fetch = async function (input, init) {
    const routedInput = routeApiInput(input);

    if (!protectedApi(routedInput)) {
      return originalFetch(routedInput, init);
    }

    const session = await sessionReady;

    if (!session.user) {
      throw new Error("Authentication required");
    }

    const token = await session.user.getIdToken();

    const existingHeaders =
      init && init.headers
        ? init.headers
        : (routedInput instanceof Request ? routedInput.headers : undefined);

    const headers = new Headers(existingHeaders);
    headers.set("Authorization", "Bearer " + token);

    return originalFetch(routedInput, {
      ...(init || {}),
      headers: headers
    });
  };

  sessionReady.then(async function (session) {
    if (!session.user) {
      window.location.replace("login.html");
      return;
    }

    // Staff Dashboard is restricted to a backend-verified staff role.
    if (path.endsWith("/dashboard.html")) {
      try {
        const token = await session.user.getIdToken(true);
        const response = await originalFetch(
          renderOrigin + "/api/security/dashboard-access",
          {
            method: "GET",
            headers: {
              "Accept": "application/json",
              "Authorization": "Bearer " + token
            },
            cache: "no-store"
          }
        );

        if (!response.ok) throw new Error("DASHBOARD_ROLE_CHECK_FAILED");

        const data = await response.json();
        if (
          !data ||
          data.success !== true ||
          !["owner", "manager", "employee"].includes(data.role)
        ) {
          throw new Error("STAFF_ROLE_REQUIRED");
        }
      } catch (error) {
        console.error("YamGiftET Dashboard role verification failed:", error);
        try {
          await session.api.signOut(session.auth);
        } finally {
          window.location.replace("login.html");
        }
        return;
      }
    }

    console.log("YamGiftET Firebase session verified:", session.user.uid);

    let lastActivity = Date.now();
    let locking = false;

    ["click", "keydown", "touchstart", "scroll"].forEach(function (event) {
      document.addEventListener(event, function () {
        lastActivity = Date.now();
      }, { passive: true });
    });

    window.setInterval(async function () {
      if (locking || Date.now() - lastActivity < 16 * 60 * 60 * 1000) return;

      locking = true;

      try {
        await session.api.signOut(session.auth);
      } finally {
        window.location.replace("login.html");
      }
    }, 30000);
  }).catch(function (error) {
    console.error("YamGiftET authentication initialization failed:", error);
    window.location.replace("login.html");
  });
})();
