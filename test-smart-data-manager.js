"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(
    "js/smart-data-manager.js",
    "utf8"
);

function createEngine(fetchImpl) {
    const listeners = {};
    const window = {
        location: { origin: "https://yamgiftet.test" },
        fetch: fetchImpl || (async () => ({
            ok: true,
            json: async () => ({ success: true })
        })),
        addEventListener(name, callback) {
            listeners[name] = callback;
        }
    };

    const context = {
        window,
        document: {},
        URL,
        AbortController,
        DOMException,
        setTimeout,
        clearTimeout,
        console: {
            info() {},
            warn() {},
            error() {}
        }
    };

    vm.runInNewContext(source, context);

    return {
        manager: window.YamSmartDataManager,
        listeners
    };
}

function wait(ms = 20) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function endpoints() {
    return [
        { method: "GET", path: "/api/test-items" },
        { method: "POST", path: "/api/test-items" }
    ];
}

test("engine initializes with the expected version", () => {
    const { manager } = createEngine();

    assert.equal(manager.version, "1.1.0");
    assert.equal(manager.getRegisteredModules().length, 0);
});

test("module automatically refreshes once after registration", async () => {
    const { manager } = createEngine();
    let refreshCount = 0;

    manager.register("test-module", {
        endpoints: endpoints(),
        async refresh() {
            refreshCount++;
        }
    });

    await wait();

    assert.equal(refreshCount, 1);
    assert.equal(manager.getState("test-module").active, true);
});

test("manual refresh runs the refresh handler again", async () => {
    const { manager } = createEngine();
    let refreshCount = 0;

    manager.register("manual-refresh-test", {
        endpoints: endpoints(),
        async refresh() {
            refreshCount++;
        }
    });

    await wait();
    assert.equal(refreshCount, 1);

    await manager.refresh("manual-refresh-test");

    assert.equal(refreshCount, 2);
});

test("duplicate module registration is rejected", () => {
    const { manager } = createEngine();

    const handlers = {
        endpoints: endpoints(),
        refresh() {}
    };

    manager.register("duplicate-test", handlers);

    assert.throws(
        () => manager.register("duplicate-test", handlers),
        /Module already registered/
    );
});

test("registration rejects missing or invalid endpoint policies", () => {
    const { manager } = createEngine();

    assert.throws(
        () => manager.register("missing-endpoints", {
            refresh() {}
        }),
        /allowed endpoints/
    );

    assert.throws(
        () => manager.register("invalid-endpoint", {
            endpoints: [
                { method: "GET", path: "/private/data" }
            ],
            refresh() {}
        }),
        /Invalid allowed endpoint/
    );
});

test("unapproved endpoints are blocked before fetch", async () => {
    let fetchCount = 0;

    const { manager } = createEngine(async () => {
        fetchCount++;
        return { ok: true };
    });

    let requestError;

    manager.register("endpoint-test", {
        endpoints: endpoints(),
        async refresh(context) {
            try {
                await context.fetch("/api/not-allowed");
            } catch (error) {
                requestError = error;
            }
        }
    });

    await wait();

    assert.equal(fetchCount, 0);
    assert.equal(
        requestError && requestError.message,
        "SMART_DATA_ENDPOINT_NOT_ALLOWED"
    );
});

test("approved endpoint requests use the configured fetch method", async () => {
    let capturedRequest;

    const { manager } = createEngine(async (url, options) => {
        capturedRequest = { url, options };
        return { ok: true };
    });

    manager.register("approved-request-test", {
        endpoints: endpoints(),
        async refresh(context) {
            await context.fetch("/api/test-items", {
                method: "GET"
            });
        }
    });

    await wait();

    assert.equal(capturedRequest.url, "/api/test-items");
    assert.equal(capturedRequest.options.method, "GET");
    assert.ok(capturedRequest.options.signal);
});

test("module cache is isolated by user scope", async () => {
    const { manager } = createEngine();
    const observedValues = [];

    manager.register("cache-test", {
        endpoints: endpoints(),
        async refresh(context) {
            let value = context.getCache("items");

            if (value === null) {
                value = observedValues.length === 0
                    ? "user-one-data"
                    : "user-two-data";

                context.setCache("items", value);
            }

            observedValues.push(value);
        }
    });

    await wait();
    assert.equal(observedValues[0], "user-one-data");

    await manager.setUserScope("another-user");
    await wait();

    assert.equal(observedValues[1], "user-two-data");
    assert.notEqual(observedValues[1], observedValues[0]);
});

test("stopping a module prevents future manual refresh", async () => {
    const { manager } = createEngine();
    let refreshCount = 0;

    const registration = manager.register("stop-test", {
        endpoints: endpoints(),
        async refresh() {
            refreshCount++;
        }
    });

    await wait();
    assert.equal(refreshCount, 1);

    await registration.stop();

    assert.equal(manager.getState("stop-test").active, false);
    assert.equal(await registration.refresh(), false);
    assert.equal(refreshCount, 1);
});

test("pagehide stops modules and persisted pageshow restarts them", async () => {
    const { manager, listeners } = createEngine();
    let refreshCount = 0;

    manager.register("page-lifecycle-test", {
        endpoints: endpoints(),
        async refresh() {
            refreshCount++;
        }
    });

    await wait();
    assert.equal(refreshCount, 1);

    await listeners.pagehide();
    assert.equal(manager.getState("page-lifecycle-test").active, false);

    await listeners.pageshow({ persisted: true });
    await wait();

    assert.equal(refreshCount, 2);
    assert.equal(manager.getState("page-lifecycle-test").active, true);
});

test("metrics report registered modules and request limits", async () => {
    const { manager } = createEngine();

    manager.register("metrics-test", {
        endpoints: endpoints(),
        async refresh() {}
    });

    await wait();

    const metrics = manager.getMetrics();

    assert.equal(metrics.registeredModules, 1);
    assert.equal(metrics.activeModules, 1);
    assert.equal(metrics.concurrency, 4);
});

test("concurrency configuration rejects invalid values", () => {
    const { manager } = createEngine();

    assert.throws(
        () => manager.configure({ concurrency: 0 }),
        /Concurrency must be between 1 and 10/
    );

    assert.throws(
        () => manager.configure({ concurrency: 11 }),
        /Concurrency must be between 1 and 10/
    );
});

test("stopping a module prevents an aborted fetch from continuing its refresh", async () => {
    let resolveFetch;
    let capturedSignal;
    let continuedAfterFetch = false;

    const { manager } = createEngine((url, options) => {
        capturedSignal = options.signal;
        return new Promise(resolve => {
            resolveFetch = resolve;
        });
    });

    const registration = manager.register("abort-race-test", {
        endpoints: endpoints(),
        async refresh(context) {
            await context.fetch("/api/test-items");
            continuedAfterFetch = true;
            context.setCache("late-result", "stale");
        }
    });

    await wait();
    assert.ok(resolveFetch);
    assert.ok(capturedSignal);
    assert.equal(capturedSignal.aborted, false);

    await registration.stop();

    assert.equal(capturedSignal.aborted, true);

    resolveFetch({ ok: true });
    await wait();

    assert.equal(
        continuedAfterFetch,
        false,
        "refresh continued after its module was stopped"
    );
});

test("restarting during an asynchronous stop preserves the new module session", async () => {
    let finishStop;
    let refreshCount = 0;

    const { manager } = createEngine();

    const registration = manager.register("stop-restart-race-test", {
        endpoints: endpoints(),
        async refresh() {
            refreshCount++;
        },
        async stop() {
            await new Promise(resolve => {
                finishStop = resolve;
            });
        }
    });

    await wait();
    assert.equal(refreshCount, 1);

    const stopping = manager.stopAll();

    await wait();
    assert.equal(typeof finishStop, "function");

    const starting = manager.startAll();

    finishStop();

    await Promise.all([stopping, starting]);
    await wait();

    assert.equal(
        manager.getState("stop-restart-race-test").active,
        true
    );
    assert.equal(
        refreshCount,
        2,
        "new module session did not refresh exactly once"
    );
});

test("an outdated asynchronous start cannot refresh a newer module session", async () => {
    let finishFirstStart;
    let firstStartEntered;
    let startCount = 0;
    let refreshCount = 0;

    const firstStarted = new Promise(resolve => {
        firstStartEntered = resolve;
    });

    const { manager } = createEngine();

    manager.register("start-restart-race-test", {
        endpoints: endpoints(),
        async start() {
            startCount++;

            if (startCount === 1) {
                firstStartEntered();
                await new Promise(resolve => {
                    finishFirstStart = resolve;
                });
            }
        },
        async refresh() {
            refreshCount++;
        }
    });

    await firstStarted;

    await manager.stopAll();
    await manager.startAll();
    await wait();

    assert.equal(refreshCount, 1);

    finishFirstStart();
    await wait();

    assert.equal(
        refreshCount,
        1,
        "outdated start triggered an extra refresh in the new session"
    );

    assert.equal(
        manager.getState("start-restart-race-test").active,
        true
    );
});

test("a timed-out fetch releases its concurrency slot even if fetch ignores abort", async () => {
    let firstResolve;
    let firstSignal;
    let secondStarted = false;

    const { manager } = createEngine((url, options) => {
        if (url.endsWith("/first")) {
            firstSignal = options.signal;
            return new Promise(resolve => {
                firstResolve = resolve;
            });
        }

        secondStarted = true;
        return Promise.resolve({ ok: true });
    });

    manager.configure({ concurrency: 1 });

    manager.register("timeout-slot-release-test", {
        endpoints: [
            { method: "GET", path: "/api/first" },
            { method: "GET", path: "/api/second" }
        ],
        async refresh(context) {
            const first = context.fetch("/api/first", { timeout: 40 })
                .catch(() => null);
            const second = context.fetch("/api/second");

            await Promise.all([first, second]);
        }
    });

    await wait(100);

    assert.equal(firstSignal.aborted, true);
    assert.equal(
        secondStarted,
        true,
        "second request remained blocked by a fetch that ignored abort"
    );

    if (firstResolve) firstResolve({ ok: true });
    await wait();
});

test("request queue never exceeds the configured concurrency limit", async () => {
    let active = 0;
    let maximumActive = 0;
    const resolvers = [];
    const startedUrls = [];
    let notifyThirdStarted;

    const thirdStarted = new Promise(resolve => {
        notifyThirdStarted = resolve;
    });

    const { manager } = createEngine(url => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        startedUrls.push(url);

        if (startedUrls.length === 3) notifyThirdStarted();

        return new Promise(resolve => {
            resolvers.push(() => {
                active--;
                resolve({ ok: true });
            });
        });
    });

    manager.configure({ concurrency: 2 });

    manager.register("concurrency-limit-test", {
        endpoints: [
            { method: "GET", path: "/api/one" },
            { method: "GET", path: "/api/two" },
            { method: "GET", path: "/api/three" }
        ],
        async refresh(context) {
            await Promise.all([
                context.fetch("/api/one"),
                context.fetch("/api/two"),
                context.fetch("/api/three")
            ]);
        }
    });

    await wait();

    assert.equal(startedUrls.length, 2);
    assert.equal(active, 2);
    assert.equal(maximumActive, 2);

    resolvers[0]();
    await thirdStarted;

    assert.equal(startedUrls.length, 3);
    assert.equal(maximumActive, 2);

    resolvers[1]();
    resolvers[2]();

    await wait();

    assert.equal(active, 0);
    assert.equal(maximumActive, 2);
});

test("an old unregister cannot remove a newly registered module with the same name", async () => {
    let releaseStop;
    let notifyStopEntered;

    const stopEntered = new Promise(resolve => {
        notifyStopEntered = resolve;
    });

    const stopGate = new Promise(resolve => {
        releaseStop = resolve;
    });

    const { manager } = createEngine();

    const oldRegistration = manager.register("unregister-race-test", {
        endpoints: endpoints(),
        async refresh() {},
        async stop() {
            notifyStopEntered();
            await stopGate;
        }
    });

    await wait();

    const firstUnregister = oldRegistration.unregister();
    await stopEntered;

    await oldRegistration.unregister();

    const newRegistration = manager.register("unregister-race-test", {
        endpoints: endpoints(),
        async refresh() {}
    });

    releaseStop();
    await firstUnregister;
    await wait();

    assert.ok(
        manager.getState("unregister-race-test"),
        "the old unregister removed the newly registered module"
    );

    assert.equal(
        manager.getState("unregister-race-test").active,
        true
    );

    await newRegistration.stop();
});

test("a failed asynchronous start leaves the module inactive", async () => {
    const { manager } = createEngine();

    manager.register("start-failure-test", {
        endpoints: endpoints(),
        async start() {
            throw new Error("START_FAILED");
        },
        async refresh() {}
    });

    await wait();

    const state = manager.getState("start-failure-test");

    assert.ok(state);
    assert.equal(state.active, false);
});

test("the latest concurrent user scope change wins", async () => {
    let releaseStop;
    let notifyStopEntered;

    const stopEntered = new Promise(resolve => {
        notifyStopEntered = resolve;
    });

    const stopGate = new Promise(resolve => {
        releaseStop = resolve;
    });

    const { manager } = createEngine();

    manager.register("concurrent-scope-test", {
        endpoints: endpoints(),
        async refresh() {},
        async stop() {
            notifyStopEntered();
            await stopGate;
        }
    });

    await wait();

    const firstChange = manager.setUserScope("user-A");
    await stopEntered;

    const secondChange = manager.setUserScope("user-B");
    await secondChange;

    releaseStop();
    await firstChange;

    const repeatedLatestScope = await manager.setUserScope("user-B");

    assert.equal(
        repeatedLatestScope,
        false,
        "the earlier scope change overwrote the latest requested scope"
    );
});

test("requesting the current scope during a pending change keeps modules active", async () => {
    let releaseStop;
    let notifyStopEntered;

    const stopEntered = new Promise(resolve => {
        notifyStopEntered = resolve;
    });

    const stopGate = new Promise(resolve => {
        releaseStop = resolve;
    });

    const { manager } = createEngine();

    manager.register("scope-revert-test", {
        endpoints: endpoints(),
        async refresh() {},
        async stop() {
            notifyStopEntered();
            await stopGate;
        }
    });

    await wait();

    const pendingChange = manager.setUserScope("user-A");
    await stopEntered;

    await manager.setUserScope("anonymous");

    releaseStop();
    await pendingChange;
    await wait();

    assert.equal(
        manager.getState("scope-revert-test").active,
        true
    );
});

test("a newer scope change wins during stale scope recovery", async () => {
    let releaseStop;
    let notifyStopEntered;
    let releaseRecoveryStart;
    let notifyRecoveryStart;

    const stopEntered = new Promise(resolve => {
        notifyStopEntered = resolve;
    });

    const stopGate = new Promise(resolve => {
        releaseStop = resolve;
    });

    const recoveryStartEntered = new Promise(resolve => {
        notifyRecoveryStart = resolve;
    });

    const recoveryStartGate = new Promise(resolve => {
        releaseRecoveryStart = resolve;
    });

    let startCount = 0;

    const { manager } = createEngine();

    manager.register("scope-recovery-race-test", {
        endpoints: endpoints(),

        async start() {
            startCount++;

            if (startCount === 2) {
                notifyRecoveryStart();
                await recoveryStartGate;
            }
        },

        async refresh() {},

        async stop() {
            notifyStopEntered();
            await stopGate;
        }
    });

    await wait();

    const firstChange = manager.setUserScope("user-A");
    await stopEntered;

    await manager.setUserScope("anonymous");

    releaseStop();

    await recoveryStartEntered;

    const newerChange = manager.setUserScope("user-B");

    releaseRecoveryStart();

    await firstChange;
    await newerChange;
    await wait();

    assert.equal(
        manager.getState("scope-recovery-race-test").active,
        true
    );

    const repeatedScope = await manager.setUserScope("user-B");

    assert.equal(repeatedScope, false);
});

test("a stale session context cannot fetch through a newer module session", async () => {
    let oldContext;
    let fetchCount = 0;

    const { manager } = createEngine(async () => {
        fetchCount++;
        return { ok: true };
    });

    manager.register("stale-context-fetch-test", {
        endpoints: endpoints(),

        async refresh(context) {
            if (!oldContext) oldContext = context;
        }
    });

    await wait();

    assert.ok(oldContext);
    assert.equal(fetchCount, 0);

    await manager.stopAll();
    await manager.startAll();
    await wait();

    await assert.rejects(
        oldContext.fetch("/api/test-items"),
        { name: "AbortError" }
    );

    assert.equal(
        fetchCount,
        0,
        "stale context unexpectedly reached fetch"
    );
});

test("a stale session context cannot clear newer session cache", async () => {
    let oldContext;
    let newContext;

    const { manager } = createEngine();

    manager.register("stale-context-cache-test", {
        endpoints: endpoints(),

        async refresh(context) {
            if (!oldContext) {
                oldContext = context;
            } else {
                newContext = context;
                context.setCache("shared", "new-session-value");
            }
        }
    });

    await wait();

    await manager.stopAll();
    await manager.startAll();
    await wait();

    assert.equal(newContext.getCache("shared"), "new-session-value");

    oldContext.clearCache("shared");

    assert.equal(
        newContext.getCache("shared"),
        "new-session-value",
        "stale context cleared the newer session cache"
    );
});

test("a stale session context cannot register cleanup in a newer session", async () => {
    let oldContext;
    let cleanupCount = 0;

    const { manager } = createEngine();

    manager.register("stale-context-cleanup-test", {
        endpoints: endpoints(),

        async refresh(context) {
            if (!oldContext) oldContext = context;
        }
    });

    await wait();

    await manager.stopAll();
    await manager.startAll();
    await wait();

    oldContext.addCleanup(() => {
        cleanupCount++;
    });

    await manager.stopAll();

    assert.equal(
        cleanupCount,
        0,
        "stale context registered cleanup in the newer session"
    );
});

test("unregister clears module cache before a same-name re-registration", async () => {
    const { manager } = createEngine();
    let firstContext;
    let secondContext;

    const first = manager.register("unregister-cache-test", {
        endpoints: endpoints(),
        async refresh(context) {
            firstContext = context;
            context.setCache("items", "old-session-data");
        }
    });

    await wait();

    assert.equal(firstContext.getCache("items"), "old-session-data");

    await first.unregister();

    const second = manager.register("unregister-cache-test", {
        endpoints: endpoints(),
        async refresh(context) {
            secondContext = context;
        }
    });

    await wait();

    assert.equal(
        secondContext.getCache("items"),
        null,
        "re-registered module inherited old cache"
    );

    await second.unregister();
});
