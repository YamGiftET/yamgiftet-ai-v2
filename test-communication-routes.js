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
    if (parent && parent.filename === routesPath &&
        request === "./communication-message-service") {
        return {
            sendMessage: async ({ actor, roomId, text }) => ({
                id: "test-message",
                roomId,
                roomName: "Private",
                text,
                attachment: null,
                senderUid: actor.uid,
                senderRole: actor.role,
                createdAt: new Date("2026-01-01T00:00:00.000Z")
            }),
            listMessages: async () => ({
                messages: [],
                hasMore: false,
                nextCursor: null
            }),
            MAX_PAGE_SIZE: 50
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

async function requestCommunication(
    role,
    path,
    { method = "GET", body, uid = "test-user" } = {}
) {
    const app = express();
    app.use(express.json());

    app.use((req, res, next) => {
        if (role !== undefined) req.user = { uid, role };
        next();
    });

    app.use("/api", router);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    try {
        const address = server.address();
        const options = { method, headers: {} };

        if (body !== undefined) {
            options.headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }

        const response = await fetch(
            `http://127.0.0.1:${address.port}${path}`,
            options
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

async function requestSession(role, uid = "test-user") {
    return requestCommunication(role, "/api/communication/session", { uid });
}

test("Owner can access Communication session", async () => {
    const result = await requestSession("owner");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { success: true, uid: "test-user", role: "owner" });
});

test("Manager can access Communication session", async () => {
    const result = await requestSession("manager");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { success: true, uid: "test-user", role: "manager" });
});

test("Communication session returns the authenticated UID", async () => {
    const result = await requestSession("owner", "verified-owner-uid");
    assert.equal(result.status, 200);
    assert.equal(result.body.uid, "verified-owner-uid");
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


test("Owner can load a Communication room message page", async () => {
    const result = await requestCommunication(
        "owner",
        "/api/communication/rooms/private/messages?limit=10"
    );

    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
        success: true,
        messages: [],
        hasMore: false,
        nextCursor: null
    });
});

test("Invalid message page limit is rejected", async () => {
    const result = await requestCommunication(
        "owner",
        "/api/communication/rooms/private/messages?limit=0"
    );

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_MESSAGE_LIMIT_INVALID");
});

test("Manager can send a Communication text message", async () => {
    const result = await requestCommunication(
        "manager",
        "/api/communication/rooms/private/messages",
        {
            method: "POST",
            body: { text: "Test message" }
        }
    );

    assert.equal(result.status, 201);
    assert.equal(result.body.success, true);
    assert.deepEqual(result.body.message, {
        id: "test-message",
        roomId: "private",
        roomName: "Private",
        text: "Test message",
        attachment: null,
        senderUid: "test-user",
        senderRole: "manager",
        createdAt: "2026-01-01T00:00:00.000Z"
    });
});

for (const role of ["employee", "customer"]) {
    test(`${role} is denied Communication message GET and POST`, async () => {
        const getResult = await requestCommunication(
            role,
            "/api/communication/rooms/private/messages"
        );

        assert.equal(getResult.status, 403);
        assert.equal(getResult.body.error, "COMMUNICATION_ACCESS_DENIED");

        const postResult = await requestCommunication(
            role,
            "/api/communication/rooms/private/messages",
            {
                method: "POST",
                body: { text: "Must be denied" }
            }
        );

        assert.equal(postResult.status, 403);
        assert.equal(postResult.body.error, "COMMUNICATION_ACCESS_DENIED");
    });
}
