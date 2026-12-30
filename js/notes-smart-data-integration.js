(function (window) {
    "use strict";

    async function initializeNotesSmartData() {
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

            manager.register("notes", {
                autoStart: false,
                endpoints: [
                    { path: "/api/notes", method: "GET" }
                ],
                refresh(context) {
                    return window.yamNotes.start(context);
                },
                stop() {
                    window.yamNotes.setContext(null);
                }
            });

            registered = true;
        }

        async function handleAuthState(user) {
            const revision = ++authRevision;

            if (!user) {
                manager.stop("notes");
                window.yamNotes.setContext(null);
                return;
            }

            registerModule();
            await manager.setUserScope(user.uid);

            if (revision !== authRevision) return;
            await manager.start("notes");
        }

        api.onAuthStateChanged(auth, user => {
            handleAuthState(user).catch(error => {
                console.error("Notes Smart Data Error:", error);
            });
        });
    }

    initializeNotesSmartData().catch(error => {
        console.error("Notes Smart Data Initialization Error:", error);
    });
})(window);
