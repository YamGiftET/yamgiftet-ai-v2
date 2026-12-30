(function (window) {
  "use strict";

  async function initializeAppointmentsSmartData() {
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

    function registerAppointmentsModule() {
      if (registered) return;

      manager.register("appointments", {
        autoStart: false,
        endpoints: [
          { path: "/api/appointments", method: "GET" },
          { path: "/api/orders", method: "GET" },
          { path: "/api/appointments/history", method: "GET" }
        ],
        refresh: async function (context) {
          await Promise.all([
            window.yamAppointmentsLoad(context),
            window.yamAppointmentOrdersLoad(context),
            window.yamAppointmentHistoryLoad(context)
          ]);

          if (context.isActive()) {
            await window.yamAppointmentsRender({ skipLoad: true });
          }
        }
      });

      registered = true;
      console.info("[AppointmentsSmartData] Module registered.");
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        if (registered) {
          await manager.stop("appointments");
        }
        return;
      }

      await manager.setUserScope(user.uid);
      if (revision !== authRevision) return;

      registerAppointmentsModule();

      await manager.start("appointments");
      if (revision !== authRevision) return;

      console.info(
        "[AppointmentsSmartData] Module started for authenticated user."
      );
    }

    api.onAuthStateChanged(auth, function (user) {
      handleAuthState(user).catch(function (error) {
        console.error(
          "[AppointmentsSmartData] Authentication lifecycle failed:",
          error
        );
      });
    });
  }

  initializeAppointmentsSmartData().catch(function (error) {
    console.error(
      "[AppointmentsSmartData] Initialization failed:",
      error
    );
  });
})(window);
