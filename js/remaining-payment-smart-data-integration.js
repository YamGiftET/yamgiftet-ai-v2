(function (window) {
  "use strict";

  async function initializeRemainingPaymentSmartData() {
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

      manager.register("remaining-payment", {
        autoStart: false,
        endpoints: [
          { path: "/api/orders", method: "GET" },
          { path: "/api/order-history", method: "GET" },
          { path: "/api/delivered-orders", method: "GET" },
          { path: "/api/orders/:id/payments", method: "GET" }
        ],
        refresh(context) {
          window.yamRemainingPaymentSetContext(context);
          return window.yamRemainingPaymentLoad(context);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("remaining-payment");
        window.yamRemainingPaymentSetContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);

      if (revision !== authRevision) return;
      await manager.start("remaining-payment");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error =>
        console.error("Remaining Payment Smart Data initialization failed:", error)
      );
    });
  }

  initializeRemainingPaymentSmartData().catch(error =>
    console.error("Remaining Payment Smart Data setup failed:", error)
  );
})(window);
