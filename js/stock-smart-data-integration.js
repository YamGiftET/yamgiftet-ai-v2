(function (window) {
  "use strict";

  async function initializeStockSmartData() {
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

      manager.register("stock", {
        autoStart: false,
        endpoints: [
          { path: "/api/raw-materials", method: "GET" },
          { path: "/api/self-products", method: "GET" },
          { path: "/api/stock-movements", method: "GET" }
        ],
        refresh(context) {
          window.yamStockSetContext(context);
          return window.yamStockModule15.load(context);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("stock");
        window.yamStockSetContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);

      if (revision !== authRevision) return;
      await manager.start("stock");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error =>
        console.error("Stock Smart Data initialization failed:", error)
      );
    });
  }

  initializeStockSmartData().catch(error =>
    console.error("Stock Smart Data setup failed:", error)
  );
})(window);
