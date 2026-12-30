(function (window) {
    "use strict";

    async function initializeSuppliersSmartData() {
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

        let registered = false;
        let authRevision = 0;

        function registerModule() {
            if (registered) return;

            manager.register("suppliers", {
                autoStart: false,
                endpoints: [
                    { path: "/api/suppliers", method: "GET" },
                    { path: "/api/raw-materials", method: "GET" },
                    { path: "/api/suppliers/:id/purchases", method: "GET" },
                    { path: "/api/suppliers/:id/payments", method: "GET" }
                ],
                refresh(context) {
                    window.yamSupplierSetContext(context);
                    return window.yamSupplierLoad(context);
                },
                stop() {
                    window.yamSupplierSetContext(null);
                }
            });

            registered = true;
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;

            if (!user) {
                manager.stop("suppliers");
                window.yamSupplierSetContext(null);
                return;
            }

            registerModule();
            await manager.setUserScope(user.uid);

            if (revision !== authRevision) return;

            await manager.start("suppliers");
        }

        api.onAuthStateChanged(auth, user => {
            handleAuthState(user).catch(error => {
                console.error("Suppliers Smart Data initialization failed:", error);
            });
        });
    }

    initializeSuppliersSmartData().catch(error => {
        console.error("Suppliers Smart Data setup failed:", error);
    });
})(window);
