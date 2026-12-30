(function (window) {
    "use strict";

    async function initializeFinanceSmartData() {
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
            manager.register("finance", {
                autoStart: false,
                endpoints: [
                    { path: "/api/finance/summary", method: "GET" },
                    { path: "/api/finance/history", method: "GET" }
                ],
                refresh(context) {
                    return window.yamGiftFinance.start(context);
                },
                stop() {
                    window.yamGiftFinance.setContext(null);
                }
            });
            registered = true;
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;
            if (!user) {
                manager.stop("finance");
                window.yamGiftFinance.setContext(null);
                return;
            }
            registerModule();
            await manager.setUserScope(user.uid);
            if (revision !== authRevision) return;
            await manager.start("finance");
        }

        api.onAuthStateChanged(auth, user => {
            handleAuthState(user).catch(error => {
                console.error("Finance Smart Data Error:", error);
            });
        });
    }

    initializeFinanceSmartData().catch(error => {
        console.error("Finance Smart Data Initialization Error:", error);
    });
})(window);
