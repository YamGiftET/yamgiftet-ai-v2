(function (window) {
  "use strict";

  async function initializeSharedRemindersSmartData() {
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

      manager.register("shared-reminders", {
        autoStart: false,
        endpoints: [
          { path: "/api/shared-reminders", method: "GET" },
          { path: "/api/shared-reminders/:id/history", method: "GET" }
        ],
        refresh(context) {
          window.yamSharedRemindersSetContext(context);
          return window.yamSharedRemindersStart(context);
        },
        stop() {
          window.yamSharedRemindersSetContext(null);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("shared-reminders");
        window.yamSharedRemindersSetContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);

      if (revision !== authRevision) return;
      await manager.start("shared-reminders");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error =>
        console.error("Shared Reminders Smart Data initialization failed:", error)
      );
    });
  }

  initializeSharedRemindersSmartData().catch(error =>
    console.error("Shared Reminders Smart Data setup failed:", error)
  );
})(window);
