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
            listRooms: async () => [
                { id: "private", name: "Private Chat", type: "private" },
                { id: "sales", name: "Sales", type: "shared" }
            ],
            createRoom: async ({ actor, name }) => {
                if (!actor || actor.role !== "owner") {
                    throw new Error("COMMUNICATION_ROOM_OWNER_ONLY");
                }
                if (typeof name !== "string" || !name.trim() || name.trim().length > 50) {
                    throw new Error("COMMUNICATION_ROOM_NAME_INVALID");
                }
                return {
                    id: "test-room",
                    name: name.trim(),
                    type: "shared"
                };
            }
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

let router;
try {
    delete require.cache[routesPath];
    const { createCommunicationRoutes } = require("./communication-routes");
    router = createCommunicationRoutes();
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
    delete require.cache[servicePath];
}

async function requestApi({ role, method = "GET", path, body } = {}) {
    const app = express();
    app.use(express.json());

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
            `http://127.0.0.1:${address.port}${path}`,
            {
                method,
                headers: { "content-type": "application/json" },
                body: body === undefined ? undefined : JSON.stringify(body)
            }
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

for (const role of ["owner", "manager"]) {
    test(`${role} can list Communication rooms`, async () => {
        const result = await requestApi({
            role,
            path: "/api/communication/rooms"
        });

        assert.equal(result.status, 200);
        assert.equal(result.body.success, true);
        assert.equal(result.body.rooms.length, 2);
        assert.equal(result.body.rooms[0].id, "private");
    });
}

test("Owner can create a Communication room", async () => {
    const result = await requestApi({
        role: "owner",
        method: "POST",
        path: "/api/communication/rooms",
        body: { name: "  Test Room  " }
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.success, true);
    assert.equal(result.body.room.name, "Test Room");
});

test("Manager cannot create a Communication room", async () => {
    const result = await requestApi({
        role: "manager",
        method: "POST",
        path: "/api/communication/rooms",
        body: { name: "Test Room" }
    });

    assert.equal(result.status, 403);
    assert.equal(result.body.error, "COMMUNICATION_ROOM_OWNER_ONLY");
});

test("Invalid room name returns 400", async () => {
    const result = await requestApi({
        role: "owner",
        method: "POST",
        path: "/api/communication/rooms",
        body: { name: "   " }
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_ROOM_NAME_INVALID");
});
