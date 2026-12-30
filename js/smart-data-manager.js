(function (window, document) {
    "use strict";

    if (window.YamSmartDataManager) {
        console.warn("[SmartDataManager] Already initialized.");
        return;
    }

    const VERSION = "1.1.0";
    const DEFAULT_CONCURRENCY = 4;
    const DEFAULT_TIMEOUT = 30000;

    const modules = new Map();
    const cache = new Map();
    const queue = [];
    const activeRequests = new Set();

    let pageActive = true;
    let userScope = "anonymous";
    let requestedUserScope = "anonymous";
    let userScopeChangeVersion = 0;
    let concurrency = DEFAULT_CONCURRENCY;
    let pumping = false;

    function makeAbortError() {
        return new DOMException("Request aborted.", "AbortError");
    }

    function normalizeMethod(method) {
        return String(method || "GET").toUpperCase();
    }

    function normalizePath(path) {
        return path.length > 1 ? path.replace(/\/+$/, "") : path;
    }

    function matchesPath(pattern, actual) {
        const expected = normalizePath(pattern).split("/");
        const received = normalizePath(actual).split("/");

        return expected.length === received.length &&
            expected.every((part, index) =>
                part.startsWith(":")
                    ? received[index].length > 0
                    : part === received[index]
            );
    }

    function validateEndpointList(endpoints) {
        if (!Array.isArray(endpoints) || !endpoints.length) {
            throw new TypeError("Every module must define allowed endpoints.");
        }

        return Object.freeze(endpoints.map(endpoint => {
            if (!endpoint || typeof endpoint.path !== "string") {
                throw new TypeError("Invalid endpoint definition.");
            }

            const method = normalizeMethod(endpoint.method);
            const path = endpoint.path;

            if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method) ||
                !path.startsWith("/api/") ||
                path.includes("//") ||
                /[\s?#]/.test(path) ||
                path.includes("..")) {
                throw new TypeError("Invalid allowed endpoint: " + path);
            }

            return Object.freeze({
                method,
                path: normalizePath(path)
            });
        }));
    }

    function isEndpointAllowed(entry, method, url) {
        let parsed;

        try {
            parsed = new URL(url, window.location.origin);
        } catch {
            return false;
        }

        if (parsed.origin !== window.location.origin ||
            !parsed.pathname.startsWith("/api/")) {
            return false;
        }

        return entry.endpoints.some(endpoint =>
            endpoint.method === method &&
            matchesPath(endpoint.path, parsed.pathname)
        );
    }

    function cacheKey(entry, key) {
        return userScope + ":" + entry.name + ":" + String(key);
    }

    function clearModuleCache(name) {
        const prefix = userScope + ":" + name + ":";

        for (const key of cache.keys()) {
            if (key.startsWith(prefix)) cache.delete(key);
        }
    }

    function pumpQueue() {
        if (pumping) return;
        pumping = true;

        try {
            while (activeRequests.size < concurrency && queue.length) {
                const task = queue.shift();

                if (task.signal && task.signal.aborted) {
                    task.reject(makeAbortError());
                    continue;
                }

                runTask(task);
            }
        } finally {
            pumping = false;
        }
    }

    function runTask(task) {
        const controller = new AbortController();
        let settled = false;
        let timeout;
        let abortFromParent;

        activeRequests.add(task);

        const finish = (error, response) => {
            if (settled) return;
            settled = true;

            clearTimeout(timeout);

            if (task.signal && abortFromParent) {
                task.signal.removeEventListener("abort", abortFromParent);
            }

            if (error) {
                task.reject(error);
            } else {
                task.resolve(response);
            }

            activeRequests.delete(task);
            pumpQueue();
        };

        abortFromParent = () => {
            controller.abort();
            finish(makeAbortError());
        };

        timeout = setTimeout(() => {
            controller.abort();
            finish(makeAbortError());
        }, task.timeout);

        if (task.signal) {
            if (task.signal.aborted) {
                abortFromParent();
                return;
            }

            task.signal.addEventListener("abort", abortFromParent, {
                once: true
            });
        }

        Promise.resolve()
            .then(() => {
                if (settled || controller.signal.aborted) {
                    throw makeAbortError();
                }

                return window.fetch(task.url, {
                    ...task.options,
                    method: task.method,
                    signal: controller.signal
                });
            })
            .then(response => {
                if (settled) return;

                if (controller.signal.aborted ||
                    (task.signal && task.signal.aborted)) {
                    finish(makeAbortError());
                    return;
                }

                finish(null, response);
            })
            .catch(error => {
                if (settled) return;

                if (controller.signal.aborted ||
                    (task.signal && task.signal.aborted)) {
                    finish(makeAbortError());
                } else {
                    finish(error);
                }
            });
    }

    function queuedFetch(entry, controller, url, options = {}) {
        if (!entry.active || entry.controller !== controller ||
            !controller || controller.signal.aborted) {
            return Promise.reject(makeAbortError());
        }

        const method = normalizeMethod(options.method);

        if (!isEndpointAllowed(entry, method, url)) {
            return Promise.reject(
                new Error("SMART_DATA_ENDPOINT_NOT_ALLOWED")
            );
        }

        const signal = controller.signal;

        return new Promise((resolve, reject) => {
            if (!entry.active || entry.controller !== controller ||
                signal.aborted) {
                reject(makeAbortError());
                return;
            }

            const task = {
                entry,
                controller,
                url,
                method,
                options,
                signal,
                timeout: Number(options.timeout) > 0
                    ? Number(options.timeout)
                    : DEFAULT_TIMEOUT,
                resolve,
                reject
            };

            queue.push(task);
            pumpQueue();
        });
    }

    function createContext(entry) {
        const controller = entry.controller;
        const signal = controller.signal;

        function isCurrentSession() {
            return entry.active &&
                entry.controller === controller &&
                !signal.aborted;
        }

        return Object.freeze({
            module: entry.name,
            signal,

            fetch(url, options = {}) {
                const requestOptions = { ...options };
                delete requestOptions.timeout;

                return queuedFetch(entry, controller, url, {
                    ...requestOptions,
                    timeout: options.timeout
                });
            },

            getCache(key) {
                if (!isCurrentSession()) return null;

                const record = cache.get(cacheKey(entry, key));
                return record ? record.value : null;
            },

            setCache(key, value) {
                if (!isCurrentSession()) return false;

                cache.set(cacheKey(entry, key), {
                    value,
                    updatedAt: Date.now()
                });

                return true;
            },

            clearCache(key) {
                if (!isCurrentSession()) return;

                if (key === undefined) {
                    clearModuleCache(entry.name);
                } else {
                    cache.delete(cacheKey(entry, key));
                }
            },

            addCleanup(cleanup) {
                if (typeof cleanup !== "function") {
                    throw new TypeError("Cleanup must be a function.");
                }

                if (!isCurrentSession()) {
                    return () => false;
                }

                entry.cleanups.add(cleanup);
                return () => entry.cleanups.delete(cleanup);
            },

            isActive() {
                return isCurrentSession();
            }
        });
    }

    async function refreshEntry(entry) {
        if (!pageActive || !entry.active ||
            !entry.controller || entry.controller.signal.aborted) {
            return false;
        }

        if (typeof entry.handlers.refresh !== "function") return false;
        if (entry.refreshing) return entry.refreshing;

        const controller = entry.controller;
        const context = createContext(entry);

        entry.refreshing = Promise.resolve()
            .then(() => entry.handlers.refresh(context))
            .then(result => {
                if (entry.controller === controller &&
                    !controller.signal.aborted &&
                    entry.active) {
                    entry.lastRefreshAt = Date.now();
                    return result;
                }

                return false;
            })
            .catch(error => {
                if (error && error.name !== "AbortError") {
                    console.error(
                        "[SmartDataManager] Refresh failed:",
                        entry.name,
                        error
                    );
                }
                return false;
            })
            .finally(() => {
                if (entry.controller === controller) {
                    entry.refreshing = null;
                }
            });

        return entry.refreshing;
    }

    async function startEntry(entry) {
        if (!pageActive || entry.active) return false;

        entry.active = true;
        const controller = new AbortController();
        entry.controller = controller;

        const context = createContext(entry);

        try {
            if (typeof entry.handlers.start === "function") {
                await entry.handlers.start(context);
            }

            if (entry.active && pageActive &&
                entry.controller === controller &&
                !controller.signal.aborted) {
                await refreshEntry(entry);
            }

            return true;
        } catch (error) {
            if (entry.controller === controller) {
                entry.active = false;
                controller.abort();
                entry.controller = null;
                entry.refreshing = null;

                for (const cleanup of entry.cleanups) {
                    try {
                        cleanup();
                    } catch (cleanupError) {
                        console.error(
                            "[SmartDataManager] Start cleanup failed:",
                            entry.name,
                            cleanupError
                        );
                    }
                }

                entry.cleanups.clear();
            }

            if (error && error.name !== "AbortError") {
                console.error(
                    "[SmartDataManager] Start failed:",
                    entry.name,
                    error
                );
            }
            return false;
        }
    }

    async function stopEntry(entry) {
        if (!entry.active) return false;

        const stoppingController = entry.controller;
        entry.active = false;

        if (stoppingController && !stoppingController.signal.aborted) {
            stoppingController.abort();
        }

        for (const task of queue.slice()) {
            if (task.entry === entry) {
                const index = queue.indexOf(task);
                if (index !== -1) queue.splice(index, 1);
                task.reject(makeAbortError());
            }
        }

        for (const cleanup of entry.cleanups) {
            try {
                cleanup();
            } catch (error) {
                console.error(
                    "[SmartDataManager] Cleanup failed:",
                    entry.name,
                    error
                );
            }
        }

        entry.cleanups.clear();

        if (typeof entry.handlers.stop === "function") {
            try {
                await entry.handlers.stop({
                    module: entry.name,
                    lastRefreshAt: entry.lastRefreshAt
                });
            } catch (error) {
                console.error(
                    "[SmartDataManager] Stop failed:",
                    entry.name,
                    error
                );
            }
        }

        if (entry.controller === stoppingController) {
            entry.controller = null;
            entry.refreshing = null;
        }

        return true;
    }

    function register(name, handlers = {}) {
        if (typeof name !== "string" ||
            !/^[a-z0-9-]+$/i.test(name)) {
            throw new TypeError("Invalid module name.");
        }

        if (modules.has(name)) {
            throw new Error("Module already registered: " + name);
        }

        if (!handlers || typeof handlers !== "object" ||
            typeof handlers.refresh !== "function") {
            throw new TypeError("A refresh handler is required.");
        }

        const endpoints = validateEndpointList(handlers.endpoints);

        for (const handlerName of ["start", "stop", "refresh"]) {
            if (handlers[handlerName] !== undefined &&
                typeof handlers[handlerName] !== "function") {
                throw new TypeError("Invalid handler: " + handlerName);
            }
        }

        if (handlers.autoStart !== undefined && typeof handlers.autoStart !== "boolean") {
            throw new TypeError("autoStart must be a boolean.");
        }

        const entry = {
            name,
            endpoints,
            handlers: Object.freeze({
                start: handlers.start,
                refresh: handlers.refresh,
                stop: handlers.stop
            }),
            desiredActive: handlers.autoStart !== false,
            active: false,
            controller: null,
            cleanups: new Set(),
            refreshing: null,
            lastRefreshAt: null
        };

        modules.set(name, entry);

        if (pageActive && entry.desiredActive) void startEntry(entry);

        return Object.freeze({
            start: () => {
                entry.desiredActive = true;
                return startEntry(entry);
            },
            refresh: () => refreshEntry(entry),
            stop: async () => {
                entry.desiredActive = false;
                return stopEntry(entry);
            },
            getState: () => getEntryState(entry),
            unregister: async () => {
                await stopEntry(entry);

                if (modules.get(name) === entry) {
                    modules.delete(name);
                    clearModuleCache(name);
                }
            }
        });
    }

    function getEntryState(entry) {
        return Object.freeze({
            name: entry.name,
            active: entry.active,
            refreshing: Boolean(entry.refreshing),
            lastRefreshAt: entry.lastRefreshAt
        });
    }

    async function stopAll() {
        pageActive = false;
        await Promise.all(
            Array.from(modules.values(), stopEntry)
        );
    }

    async function startAll() {
        if (pageActive) return false;

        pageActive = true;

        await Promise.all(
            Array.from(modules.values())
                .filter(entry => entry.desiredActive)
                .map(startEntry)
        );

        return true;
    }

    async function setUserScope(scope) {
        const nextScope = String(scope || "").trim() || "anonymous";
        const changeVersion = ++userScopeChangeVersion;

        requestedUserScope = nextScope;

        if (nextScope === userScope) return false;

        await Promise.all(
            Array.from(modules.values(), stopEntry)
        );

        if (changeVersion !== userScopeChangeVersion) {
            if (requestedUserScope === userScope && pageActive) {
                await Promise.all(
                    Array.from(modules.values())
                        .filter(entry => entry.desiredActive)
                        .map(startEntry)
                );
            }
            return false;
        }

        cache.clear();
        userScope = nextScope;

        if (pageActive) {
            await Promise.all(
                Array.from(modules.values())
                    .filter(entry => entry.desiredActive)
                    .map(startEntry)
            );
        }

        return changeVersion === userScopeChangeVersion;
    }

    window.addEventListener("pagehide", () => {
        void stopAll();
    });

    window.addEventListener("pageshow", event => {
        if (event.persisted) void startAll();
    });

    window.YamSmartDataManager = Object.freeze({
        version: VERSION,
        register,
        startAll,
        stopAll,
        setUserScope,

        start(name) {
            const entry = modules.get(name);
            if (!entry) return Promise.resolve(false);
            entry.desiredActive = true;
            return startEntry(entry);
        },

        stop(name) {
            const entry = modules.get(name);
            if (!entry) return Promise.resolve(false);
            entry.desiredActive = false;
            return stopEntry(entry);
        },

        configure(options = {}) {
            if (options.concurrency !== undefined) {
                const value = Number(options.concurrency);

                if (!Number.isInteger(value) || value < 1 || value > 10) {
                    throw new RangeError("Concurrency must be between 1 and 10.");
                }

                concurrency = value;
                pumpQueue();
            }
        },

        refresh(name) {
            const entry = modules.get(name);
            return entry
                ? refreshEntry(entry)
                : Promise.resolve(false);
        },

        getState(name) {
            const entry = modules.get(name);
            return entry ? getEntryState(entry) : null;
        },

        getRegisteredModules() {
            return Array.from(modules.keys());
        },

        getMetrics() {
            return Object.freeze({
                registeredModules: modules.size,
                activeModules: Array.from(modules.values())
                    .filter(entry => entry.active).length,
                queuedRequests: queue.length,
                activeRequests: activeRequests.size,
                cachedEntries: cache.size,
                concurrency
            });
        }
    });

    console.info(
        "[SmartDataManager] Engine initialized. Version:",
        VERSION
    );
})(window, document);
