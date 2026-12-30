(function (window) {
  "use strict";

  async function initializeProductionSmartData() {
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

      manager.register("production", {
        autoStart: false,
        endpoints: [
          { path: "/api/self-products", method: "GET" },
          { path: "/api/recipes", method: "GET" },
          { path: "/api/raw-materials", method: "GET" },
          { path: "/api/orders", method: "GET" },
          { path: "/api/productions", method: "GET" }
        ],
        refresh(context) {
          window.yamProductionSetContext(context);
          return window.yamProductionLoad(context);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("production");
        window.yamProductionSetContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);
      if (revision !== authRevision) return;

      await manager.start("production");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error => {
        console.error("Production Smart Data initialization failed:", error);
      });
    });
  }

  initializeProductionSmartData().catch(error => {
    console.error("Production Smart Data setup failed:", error);
  });
})(window);
