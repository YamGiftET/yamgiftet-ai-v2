(function (window) {
  "use strict";

  async function initializeDashboardSmartData() {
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

    manager.register("dashboard-summary", {
      autoStart: false,
      endpoints: [
        { path: "/api/orders", method: "GET" },
        { path: "/api/delivered-orders", method: "GET" },
        { path: "/api/order-history", method: "GET" },
        { path: "/api/finance/reports", method: "GET" }
      ],
      async refresh(context) {
        const dashboard = window.dashboard;

        if (
          !dashboard ||
          dashboard.overviewAllowed !== true ||
          dashboard.overviewActive !== true
        ) {
          return false;
        }

        const tasks = [dashboard.loadOrders(context)];

        if (typeof window.yamDashboardLoadReports === "function") {
          tasks.push(window.yamDashboardLoadReports(context));
        }

        await Promise.all(tasks);
        return true;
      }
    });

    let authRevision = 0;
    let resolveAuthReady;
    const authReady = new Promise(resolve => {
      resolveAuthReady = resolve;
    });

    api.onAuthStateChanged(auth, async user => {
      const revision = ++authRevision;

      try {
        if (!user) {
          await manager.stop("dashboard-summary");
          await manager.setUserScope("anonymous");
          if (revision === authRevision) resolveAuthReady(false);
          return;
        }

        await manager.setUserScope(user.uid);
        if (revision === authRevision) resolveAuthReady(true);
      } catch (error) {
        console.error("Dashboard Smart Data Auth Error:", error);
        if (revision === authRevision) resolveAuthReady(false);
      }
    });

    return authReady;
  }

  window.yamDashboardSmartDataReady = initializeDashboardSmartData()
    .catch(error => {
      console.error("Dashboard Smart Data Initialization Error:", error);
      return false;
    });
})(window);
