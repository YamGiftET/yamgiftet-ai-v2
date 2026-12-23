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
let createCommunicationRoutes;
try {
    delete require.cache[routesPath];
    ({ createCommunicationRoutes } = require("./communication-routes"));
    router = createCommunicationRoutes({
        adminAuth: {
            listUsers: async () => ({
                users: [{
                    uid: "trusted-manager",
                    customClaims: { role: "manager" },
                    disabled: false
                }]
            })
        },
        ownerUid: "trusted-owner"
    });
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
    delete require.cache[servicePath];
}

async function requestCommunication(
    role,
    path,
    { method = "GET", body, uid = "test-user", router: activeRouter = router } = {}
) {
    const app = express();
    app.use(express.json());

    app.use((req, res, next) => {
        if (role !== undefined) req.user = { uid, role };
        next();
    });

    app.use("/api", activeRouter);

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

async function requestSession(
    role,
    uid = role === "owner"
        ? "trusted-owner"
        : role === "manager"
            ? "trusted-manager"
            : "test-user"
) {
    return requestCommunication(role, "/api/communication/session", { uid });
}

test("Owner can access Communication session", async () => {
    const result = await requestSession("owner");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
        success: true,
        uid: "trusted-owner",
        role: "owner",
        peerUid: "trusted-manager"
    });
});

test("Manager can access Communication session", async () => {
    const result = await requestSession("manager");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
        success: true,
        uid: "trusted-manager",
        role: "manager",
        peerUid: "trusted-owner"
    });
});

test("Communication session returns the authenticated UID", async () => {
    const result = await requestSession("owner", "trusted-owner");
    assert.equal(result.status, 200);
    assert.equal(result.body.uid, "trusted-owner");
    assert.equal(result.body.peerUid, "trusted-manager");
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


test("Owner can read Private Chat message history", async () => {
    const result = await requestCommunication(
        "owner",
        "/api/communication/rooms/private/messages?limit=10"
    );

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
});

test("Private Chat validates an invalid page limit normally", async () => {
    const result = await requestCommunication(
        "owner",
        "/api/communication/rooms/private/messages?limit=0"
    );

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_MESSAGE_LIMIT_INVALID");
});

test("Manager can send a message to Private Chat", async () => {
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
    assert.equal(result.body.message.text, "Test message");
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


function makeTestRouter(listUsers, ownerUid = "trusted-owner", featureService) {
    return createCommunicationRoutes({
        adminAuth: { listUsers },
        ownerUid,
        featureService
    });
}

async function requestSessionWithRouter(role, uid, testRouter) {
    return requestCommunication(
        role,
        "/api/communication/session",
        { uid, router: testRouter }
    );
}

test("No active Manager fails closed", async () => {
    const testRouter = makeTestRouter(async () => ({ users: [] }));
    const result = await requestSessionWithRouter(
        "owner", "trusted-owner", testRouter
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "COMMUNICATION_PRIVATE_PEER_UNAVAILABLE");
});

test("Multiple active Managers fail closed", async () => {
    const testRouter = makeTestRouter(async () => ({
        users: [
            { uid: "manager-one", customClaims: { role: "manager" }, disabled: false },
            { uid: "manager-two", customClaims: { role: "manager" }, disabled: false }
        ]
    }));
    const result = await requestSessionWithRouter(
        "owner", "trusted-owner", testRouter
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "COMMUNICATION_PRIVATE_PEER_UNAVAILABLE");
});

test("Disabled Manager is ignored", async () => {
    const testRouter = makeTestRouter(async () => ({
        users: [
            { uid: "disabled-manager", customClaims: { role: "manager" }, disabled: true }
        ]
    }));
    const result = await requestSessionWithRouter(
        "owner", "trusted-owner", testRouter
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "COMMUNICATION_PRIVATE_PEER_UNAVAILABLE");
});

test("Firebase listUsers failure fails closed", async () => {
    const testRouter = makeTestRouter(async () => {
        throw new Error("Firebase unavailable");
    });
    const result = await requestSessionWithRouter(
        "owner", "trusted-owner", testRouter
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "COMMUNICATION_PRIVATE_PEER_UNAVAILABLE");
});

test("Missing configured Owner UID fails closed", async () => {
    const testRouter = makeTestRouter(
        async () => ({ users: [] }),
        ""
    );
    const result = await requestSessionWithRouter(
        "owner", "trusted-owner", testRouter
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "COMMUNICATION_PRIVATE_IDENTITY_UNAVAILABLE");
});

test("Untrusted Owner UID is denied", async () => {
    const testRouter = makeTestRouter(async () => ({
        users: [{
            uid: "trusted-manager",
            customClaims: { role: "manager" },
            disabled: false
        }]
    }));
    const result = await requestSessionWithRouter(
        "owner", "wrong-owner", testRouter
    );
    assert.equal(result.status, 403);
    assert.equal(result.body.error, "COMMUNICATION_PRIVATE_IDENTITY_NOT_ALLOWED");
});


test("Owner can mark a message as read and receive receipt list", async () => {
    const calls = [];
    const featureService = {
        markRead: async args => {
            calls.push(["markRead", args]);
            return { messageId: "message-1", alreadyRead: false };
        },
        listReadReceipts: async args => {
            calls.push(["listReadReceipts", args]);
            return {
                messageId: "message-1",
                receipts: [{
                    uid: "trusted-owner",
                    role: "owner",
                    readAt: "2026-12-23T10:00:00.000Z"
                }]
            };
        }
    };

    const testRouter = makeTestRouter(
        async () => ({ users: [] }),
        "trusted-owner",
        featureService
    );

    const result = await requestCommunication(
        "owner",
        "/api/communication/rooms/sales/messages/message-1/read",
        { method: "POST", uid: "trusted-owner", router: testRouter }
    );

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.messageId, "message-1");
    assert.equal(result.body.alreadyRead, false);
    assert.equal(result.body.receipts.length, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], "markRead");
    assert.equal(calls[1][0], "listReadReceipts");
});

test("Manager can list message read receipts", async () => {
    const featureService = {
        listReadReceipts: async args => ({
            messageId: args.messageId,
            receipts: [{
                uid: "trusted-manager",
                role: "manager",
                readAt: "2026-12-23T10:00:00.000Z"
            }]
        })
    };

    const testRouter = makeTestRouter(
        async () => ({ users: [] }),
        "trusted-owner",
        featureService
    );

    const result = await requestCommunication(
        "manager",
        "/api/communication/rooms/sales/messages/message-1/read-receipts",
        { method: "GET", uid: "trusted-manager", router: testRouter }
    );

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.messageId, "message-1");
    assert.equal(result.body.receipts[0].uid, "trusted-manager");
});

for (const role of ["employee", "customer"]) {
    test(`${role} cannot mark messages as read or view read receipts`, async () => {
        let serviceCalled = false;
        const featureService = {
            markRead: async () => {
                serviceCalled = true;
                throw new Error("Service must not be called");
            },
            listReadReceipts: async () => {
                serviceCalled = true;
                throw new Error("Service must not be called");
            }
        };

        const testRouter = makeTestRouter(
            async () => ({ users: [] }),
            "trusted-owner",
            featureService
        );

        const postResult = await requestCommunication(
            role,
            "/api/communication/rooms/sales/messages/message-1/read",
            { method: "POST", router: testRouter }
        );
        const getResult = await requestCommunication(
            role,
            "/api/communication/rooms/sales/messages/message-1/read-receipts",
            { method: "GET", router: testRouter }
        );

        assert.equal(postResult.status, 403);
        assert.equal(postResult.body.error, "COMMUNICATION_ACCESS_DENIED");
        assert.equal(getResult.status, 403);
        assert.equal(getResult.body.error, "COMMUNICATION_ACCESS_DENIED");
        assert.equal(serviceCalled, false);
    });
}
