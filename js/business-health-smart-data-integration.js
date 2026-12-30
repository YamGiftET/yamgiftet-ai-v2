(function (window) {
  "use strict";

  async function initializeBusinessHealthSmartData() {
    const manager = window.YamSmartDataManager;
    if (!manager) {
      throw new Error("Smart Data Manager is unavailable.");
    }

    await import("./firebase.js");

    const auth = window.yamFirebaseAuth;
    const api = window.yamFirebaseAuthAPI;

    if (!auth || !api || typeof api.onAuthStateChanged !== "function") {
      throw new Error("Firebase authentication is unavailable.");
    }

    let registered = false;
    let authRevision = 0;

    function registerModule() {
      if (registered) return;

      manager.register("business-health", {
        autoStart: false,
        endpoints: [
          { path: "/api/finance/summary", method: "GET" },
          { path: "/api/orders", method: "GET" },
          { path: "/api/raw-materials", method: "GET" },
          { path: "/api/self-products", method: "GET" }
        ],
        refresh(context) {
          return window.yamGiftBusinessHealth.start(context);
        },
        stop() {
          window.yamGiftBusinessHealth.setContext(null);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("business-health");
        window.yamGiftBusinessHealth.setContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);

      if (revision !== authRevision) return;
      await manager.start("business-health");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error => {
        console.error("Business Health Smart Data Error:", error);
      });
    });
  }

  initializeBusinessHealthSmartData().catch(error => {
    console.error("Business Health Smart Data Initialization Error:", error);
  });
})(window);
