(function (window) {
  "use strict";

  async function initializeGiftPackagesSmartData() {
    const manager = window.YamSmartDataManager;
    if (!manager) throw new Error("Smart Data Manager is unavailable.");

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

      manager.register("gift-packages", {
        autoStart: false,
        endpoints: [
          { path: "/api/gift-package-catalog", method: "GET" },
          { path: "/api/gift-package-history", method: "GET" },
          { path: "/api/gift-package-assembly-history", method: "GET" },
          { path: "/api/resale-products", method: "GET" },
          { path: "/api/self-products", method: "GET" }
        ],
        refresh(context) {
          return window.yamGiftPackagesLoad(context);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("gift-packages");
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);
      if (revision !== authRevision) return;

      await manager.start("gift-packages");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error => {
        console.error("Gift Packages Smart Data initialization failed:", error);
      });
    });
  }

  initializeGiftPackagesSmartData().catch(error => {
    console.error("Gift Packages Smart Data setup failed:", error);
  });
})(window);
