"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./communication-routes");
const servicePath = require.resolve("./communication-service");
const originalLoad = Module._load;

Module._load = function(request, parent, isMain) {
    if (parent && parent.filename === routesPath &&
        request === "./communication-service") {
        return {
            listRooms: async () => [],
            createRoom: async () => ({ id: "test-room" })
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

let router;
try {
    delete require.cache[routesPath];
    router = require("./communication-routes");
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
    delete require.cache[servicePath];
}

async function requestSession(role) {
    const app = express();

    app.use((req, res, next) => {
        if (role !== undefined) req.user = { uid: "test-user", role };
        next();
    });

    app.use("/api", router);

    const server = http.createServer(app);

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    try {
        const address = server.address();
        const response = await fetch(
            `http://127.0.0.1:${address.port}/api/communication/session`
        );
        return {
            status: response.status,
            body: await response.json()
        };
    } finally {
        await new Promise((resolve, reject) =>
            server.close(error => error ? reject(error) : resolve())
        );
    }
}

test("Owner can access Communication session", async () => {
    const result = await requestSession("owner");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { success: true, role: "owner" });
});

test("Manager can access Communication session", async () => {
    const result = await requestSession("manager");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { success: true, role: "manager" });
});

for (const role of ["employee", "customer"]) {
    test(`${role} is denied Communication session`, async () => {
        const result = await requestSession(role);
        assert.equal(result.status, 403);
        assert.deepEqual(result.body, {
            success: false,
            error: "COMMUNICATION_ACCESS_DENIED"
        });
    });
}

test("Missing role is denied Communication session", async () => {
    const result = await requestSession(undefined);
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, {
        success: false,
        error: "COMMUNICATION_ACCESS_DENIED"
    });
});
