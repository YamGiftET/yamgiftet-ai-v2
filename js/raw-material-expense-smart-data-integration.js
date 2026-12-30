(function (window) {
    "use strict";

    async function initializeRawExpenseSmartData() {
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

            manager.register("raw-material-expense", {
                autoStart: false,
                endpoints: [
                    { path: "/api/raw-materials", method: "GET" },
                    { path: "/api/raw-materials/:id/purchases", method: "GET" },
                    { path: "/api/expenses", method: "GET" },
                    { path: "/api/finance/summary", method: "GET" },
                    { path: "/api/finance/history", method: "GET" },
                    { path: "/api/suppliers", method: "GET" }
                ],
                refresh(context) {
                    return window.yamRawExpenseStart(context);
                },
                stop() {
                    window.yamRawExpenseSetContext(null);
                }
            });

            registered = true;
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;

            if (!user) {
                await manager.stop("raw-material-expense");
                window.yamRawExpenseSetContext(null);
                return;
            }

            registerModule();
            await manager.setUserScope(user.uid);

            if (revision !== authRevision) return;

            await manager.start("raw-material-expense");
        }

        api.onAuthStateChanged(auth, user => {
            handleAuthState(user).catch(error =>
                console.error("Raw Material Expense Smart Data initialization failed:", error)
            );
        });
    }

    initializeRawExpenseSmartData().catch(error =>
        console.error("Raw Material Expense Smart Data setup failed:", error)
    );
})(window);
