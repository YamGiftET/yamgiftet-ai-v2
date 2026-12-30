(function (window) {
    "use strict";

    async function initializeCustomersSmartData() {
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

        function registerCustomersModule() {
            if (registered) return;

            manager.register("customers", {
                autoStart: false,
                endpoints: [
                    { path: "/api/orders", method: "GET" },
                    { path: "/api/delivered-orders", method: "GET" },
                    { path: "/api/order-history", method: "GET" },
                    { path: "/api/contacts", method: "GET" },
                    { path: "/api/appointments", method: "GET" },
                    { path: "/api/contacts/:id/recordings", method: "GET" },
                    { path: "/api/orders/:id/payments", method: "GET" }
                ],
                refresh: function (context) {
                    window.yamCustomerSmartDataContext = context;
                    return window.yamCustomerLoad(context);
                },
                stop: function () {
                    window.yamCustomerSmartDataContext = null;
                }
            });

            registered = true;
            console.info("[CustomersSmartData] Customers module registered.");
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;

            if (!user) {
                if (registered) {
                    await manager.stop("customers");
                }
                window.yamCustomerSmartDataContext = null;
                return;
            }

            await manager.setUserScope(user.uid);
            if (revision !== authRevision) return;

            registerCustomersModule();

            await manager.start("customers");
            if (revision !== authRevision) return;

            console.info("[CustomersSmartData] Customers module started for authenticated user.");
        }

        api.onAuthStateChanged(auth, function (user) {
            handleAuthState(user).catch(function (error) {
                console.error("[CustomersSmartData] Authentication lifecycle failed:", error);
            });
        });
    }

    initializeCustomersSmartData().catch(function (error) {
        console.error("[CustomersSmartData] Initialization failed:", error);
    });
})(window);
