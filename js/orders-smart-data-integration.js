(function (window) {
  "use strict";

  async function initializeOrdersSmartData() {
    const manager = window.YamSmartDataManager;

    if (!manager) {
      throw new Error("Smart Data Manager is unavailable.");
    }

    await import("./firebase.js");

    const auth = window.yamFirebaseAuth;
    const api = window.yamFirebaseAuthAPI;

    if (!auth || !api || typeof api.onAuthStateChanged !== "function") {
      throw new Error("Firebase browser authentication is unavailable.");
    }

    let registered = false;
    let authRevision = 0;

    function registerOrdersModules() {
      if (registered) return;

      manager.register("orders-list", {
        autoStart: false,
        endpoints: [
          { path: "/api/orders", method: "GET" },
          { path: "/api/order-history", method: "GET" },
          { path: "/api/delivered-orders", method: "GET" },
          { path: "/api/universal-trash", method: "GET" }
        ],
        refresh: function (context) {
          return window.yamOrdersListLoad(context);
        }
      });

      manager.register("orders-form", {
        autoStart: false,
        endpoints: [
          { path: "/api/orders/linked-customers", method: "GET" },
          { path: "/api/self-products", method: "GET" }
        ],
        refresh: function (context) {
          return window.yamOrdersFormLoad(context);
        }
      });

      registered = true;
      console.info("[OrdersSmartData] Orders modules registered.");
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        if (registered) {
          await Promise.all([
            manager.stop("orders-list"),
            manager.stop("orders-form")
          ]);
        }
        return;
      }

      await manager.setUserScope(user.uid);
      if (revision !== authRevision) return;

      registerOrdersModules();

      await manager.start("orders-list");
      if (revision !== authRevision) return;

      await manager.start("orders-form");
      if (revision !== authRevision) return;

      console.info("[OrdersSmartData] Orders modules started for authenticated user.");
    }

    api.onAuthStateChanged(auth, function (user) {
      handleAuthState(user).catch(function (error) {
        console.error("[OrdersSmartData] Authentication lifecycle failed:", error);
      });
    });
  }

  initializeOrdersSmartData().catch(function (error) {
    console.error("[OrdersSmartData] Initialization failed:", error);
  });
})(window);
