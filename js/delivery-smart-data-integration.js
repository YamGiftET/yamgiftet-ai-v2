(function (window) {
    "use strict";

    async function initializeDeliverySmartData() {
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

        function registerDeliveryModule() {
            if (registered) return;

            manager.register("delivery", {
                autoStart: false,
                endpoints: [
                    { path: "/api/orders", method: "GET" },
                    { path: "/api/delivered-orders", method: "GET" }
                ],
                refresh: function (context) {
                    return window.yamDeliveryLoad(context);
                }
            });

            registered = true;
            console.info("[DeliverySmartData] Delivery module registered.");
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;

            if (!user) {
                if (registered) {
                    await manager.stop("delivery");
                }
                return;
            }

            await manager.setUserScope(user.uid);
            if (revision !== authRevision) return;

            registerDeliveryModule();

            await manager.start("delivery");
            if (revision !== authRevision) return;

            console.info("[DeliverySmartData] Delivery module started.");
        }

        api.onAuthStateChanged(auth, function (user) {
            handleAuthState(user).catch(function (error) {
                console.error("[DeliverySmartData] Authentication lifecycle failed:", error);
            });
        });
    }

    initializeDeliverySmartData().catch(function (error) {
        console.error("[DeliverySmartData] Initialization failed:", error);
    });
})(window);
