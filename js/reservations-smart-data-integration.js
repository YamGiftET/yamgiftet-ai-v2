(function (window) {
  "use strict";

  async function initializeReservationsSmartData() {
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

      manager.register("reservations", {
        autoStart: false,
        endpoints: [
          { path: "/api/stock-reservations/health", method: "GET" },
          { path: "/api/raw-materials", method: "GET" },
          { path: "/api/resale-products", method: "GET" },
          { path: "/api/gift-packages", method: "GET" },
          { path: "/api/self-products", method: "GET" },
          { path: "/api/stock-reservations", method: "GET" },
          { path: "/api/stock-reservations/availability", method: "GET" },
          { path: "/api/stock-reservations/:id/handovers", method: "GET" },
          { path: "/api/stock-reservations/:id/events", method: "GET" },
          { path: "/api/stock-reservations/recover", method: "GET" }
        ],
        refresh(context) {
          return window.yamReservationsStart(context);
        },
        stop() {
          window.yamReservationsSetContext(null);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("reservations");
        window.yamReservationsSetContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);

      if (revision !== authRevision) return;
      await manager.start("reservations");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error =>
        console.error("Reservations Smart Data initialization failed:", error)
      );
    });
  }

  initializeReservationsSmartData().catch(error =>
    console.error("Reservations Smart Data setup failed:", error)
  );
})(window);
