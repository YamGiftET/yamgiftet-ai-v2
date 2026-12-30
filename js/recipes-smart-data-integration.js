(function (window) {
  "use strict";

  async function initializeRecipesSmartData() {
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

      manager.register("recipes", {
        autoStart: false,
        endpoints: [
          { path: "/api/self-products", method: "GET" },
          { path: "/api/raw-materials", method: "GET" },
          { path: "/api/recipes", method: "GET" }
        ],
        refresh(context) {
          window.yamRecipesSetContext(context);
          return window.yamRecipesLoad(context);
        }
      });

      registered = true;
    }

    async function handleAuthState(user) {
      const revision = ++authRevision;

      if (!user) {
        manager.stop("recipes");
        window.yamRecipesSetContext(null);
        return;
      }

      registerModule();
      await manager.setUserScope(user.uid);
      if (revision !== authRevision) return;

      await manager.start("recipes");
    }

    api.onAuthStateChanged(auth, user => {
      handleAuthState(user).catch(error => {
        console.error("Recipes Smart Data initialization failed:", error);
      });
    });
  }

  initializeRecipesSmartData().catch(error => {
    console.error("Recipes Smart Data setup failed:", error);
  });
})(window);
