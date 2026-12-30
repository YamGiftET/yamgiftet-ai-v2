(function (window) {
    "use strict";

    async function initializeSelfProductsSmartData() {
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

            manager.register("self-products", {
                autoStart: false,
                endpoints: [
                    { path: "/api/self-products", method: "GET" },
                    { path: "/api/self-products/:id", method: "GET" },
                    { path: "/api/self-products/:id/sales", method: "GET" }
                ],
                refresh(context) {
                    window.yamSelfProductsSetContext(context);
                    return window.yamSelfProductsLoad(context);
                },
                stop() {
                    window.yamSelfProductsSetContext(null);
                }
            });

            registered = true;
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;

            if (!user) {
                manager.stop("self-products");
                window.yamSelfProductsSetContext(null);
                return;
            }

            registerModule();
            await manager.setUserScope(user.uid);
            if (revision !== authRevision) return;

            await manager.start("self-products");
        }

        api.onAuthStateChanged(auth, user => {
            handleAuthState(user).catch(error => {
                console.error("Self Products Smart Data initialization failed:", error);
            });
        });
    }

    initializeSelfProductsSmartData().catch(error => {
        console.error("Self Products Smart Data setup failed:", error);
    });
})(window);
