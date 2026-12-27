"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./communication-routes");

const calls = {
    list: [],
    send: [],
    notifications: [],
    listPinned: [],
    setPinned: [],
    searchMessages: []
};
let pinnedMessages = [{
    id: "message-pinned",
    roomId: "sales",
    text: "Pinned test",
    pinnedByUid: "test-user",
    pinnedByRole: "owner"
}];
let listBehavior = async () => ({
    messages: [],
    hasMore: false,
    nextCursor: null
});
let sendBehavior = async () => ({
    id: "message-1",
    roomId: "sales",
    roomName: "Sales",
    text: "Hello",
    senderUid: "test-user",
    senderRole: "owner",
    createdAt: new Date("2026-01-01T00:00:00.000Z")
});

const originalLoad = Module._load;

Module._load = function(request, parent, isMain) {
    if (parent && parent.filename === routesPath) {
        if (request === "./communication-service") {
            return {
                listRooms: async () => [],
                createRoom: async () => ({ id: "test-room" })
            };
        }

        if (request === "./communication-message-service") {
            return {
                MAX_PAGE_SIZE: 50,
                listMessages: async args => {
                    calls.list.push(args);
                    return listBehavior(args);
                },
                sendMessage: async args => {
                    calls.send.push(args);
                    return sendBehavior(args);
                }
            };
        }
    }

    return originalLoad.call(this, request, parent, isMain);
};

let router;

try {
    delete require.cache[routesPath];
    const { createCommunicationRoutes } = require("./communication-routes");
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
        ownerUid: "trusted-owner",
        notificationEngine: {
            createForRecipients: async args => {
                calls.notifications.push(args);
                return [];
            }
        },
        featureService: {
            searchMessages: async args => {
                calls.searchMessages.push(args);
                if (typeof args.query !== "string" ||
                    args.query.trim().length < 2 ||
                    args.query.trim().length > 100) {
                    throw new Error("COMMUNICATION_SEARCH_QUERY_INVALID");
                }
                if (!Number.isInteger(args.limit) ||
                    args.limit < 1 || args.limit > 50) {
                    throw new Error("COMMUNICATION_SEARCH_LIMIT_INVALID");
                }
                return {
                    messages: [{
                        id: "search-hit",
                        roomId: args.roomId,
                        text: "Search result test",
                        senderUid: "test-user",
                        senderRole: args.actor.role,
                        createdAt: new Date("2026-01-01T00:00:00.000Z")
                    }],
                    scanned: 10,
                    scanLimit: 200,
                    hasMoreToScan: false
                };
            },
            listPinned: async args => {
                calls.listPinned.push(args);
                return { messages: pinnedMessages };
            },
            setPinned: async args => {
                calls.setPinned.push(args);
                if (typeof args.pinned !== "boolean") {
                    throw new Error("COMMUNICATION_PIN_STATE_INVALID");
                }
                return {
                    messageId: args.messageId,
                    pinned: args.pinned
                };
            }
        }
    });
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
}

async function requestRoute({
    role = "owner",
    method = "GET",
    path,
    body,
    io
}) {
    const app = express();
    app.use(express.json());

    if (io) app.set("io", io);
    app.use((req, res, next) => {
        if (role !== null) {
            req.user = {
                uid: role === "owner"
                    ? "trusted-owner"
                    : role === "manager"
                        ? "trusted-manager"
                        : "test-user",
                role
            };
        }
        next();
    });
    app.use("/api", router);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    try {
        const address = server.address();
        const response = await fetch(
            `http://127.0.0.1:${address.port}/api${path}`,
            {
                method,
                headers: body === undefined
                    ? {}
                    : { "content-type": "application/json" },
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

test("Owner can list a message page", async () => {
    calls.list.length = 0;

    const result = await requestRoute({
        role: "owner",
        path: "/communication/rooms/sales/messages"
    });

    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
        success: true,
        messages: [],
        hasMore: false,
        nextCursor: null
    });
    assert.equal(calls.list[0].limit, 50);
});

test("Manager can list messages with pagination cursor", async () => {
    calls.list.length = 0;

    const result = await requestRoute({
        role: "manager",
        path: "/communication/rooms/sales/messages?limit=25&before=cursor-1"
    });

    assert.equal(result.status, 200);
    assert.equal(calls.list[0].limit, 25);
    assert.equal(calls.list[0].before, "cursor-1");
    assert.equal(calls.list[0].actor.role, "manager");
});

test("Employee and Customer cannot list messages", async t => {
    for (const role of ["employee", "customer"]) {
        await t.test(role, async () => {
            const result = await requestRoute({
                role,
                path: "/communication/rooms/sales/messages"
            });

            assert.equal(result.status, 403);
            assert.equal(result.body.error, "COMMUNICATION_ACCESS_DENIED");
        });
    }
});

test("Missing role cannot list messages", async () => {
    const result = await requestRoute({
        role: null,
        path: "/communication/rooms/sales/messages"
    });

    assert.equal(result.status, 403);
});

test("Invalid page limits are rejected", async t => {
    for (const limit of ["0", "-1", "1.5", "1e2", "51", "abc"]) {
        await t.test(limit, async () => {
            const result = await requestRoute({
                path: `/communication/rooms/sales/messages?limit=${encodeURIComponent(limit)}`
            });

            assert.equal(result.status, 400);
            assert.equal(
                result.body.error,
                "COMMUNICATION_MESSAGE_LIMIT_INVALID"
            );
        });
    }
});

test("Unknown room error maps to 404", async () => {
    listBehavior = async () => {
        throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
    };

    const result = await requestRoute({
        path: "/communication/rooms/missing/messages"
    });

    assert.equal(result.status, 404);
    assert.equal(result.body.error, "COMMUNICATION_ROOM_NOT_FOUND");

    listBehavior = async () => ({
        messages: [],
        hasMore: false,
        nextCursor: null
    });
});

test("Owner can send a message", async () => {
    calls.send.length = 0;

    const result = await requestRoute({
        role: "owner",
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Hello" }
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.success, true);
    assert.equal(result.body.message.text, "Hello");
    assert.equal(
        result.body.message.createdAt,
        "2026-01-01T00:00:00.000Z"
    );
    assert.equal(calls.send[0].text, "Hello");
});

test("Manager can send a message", async () => {
    calls.send.length = 0;

    const result = await requestRoute({
        role: "manager",
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Manager message" }
    });

    assert.equal(result.status, 201);
    assert.equal(calls.send[0].actor.role, "manager");
});

test("Owner message creates a push notification for Manager", async () => {
    calls.notifications.length = 0;

    const result = await requestRoute({
        role: "owner",
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Owner notification test" }
    });

    assert.equal(result.status, 201);
    assert.equal(calls.notifications.length, 1);
    assert.deepEqual(calls.notifications[0].recipientUids, [
        "trusted-owner",
        "trusted-manager"
    ]);
    assert.equal(calls.notifications[0].excludeUid, "trusted-owner");
    assert.equal(calls.notifications[0].type, "communication");
    assert.equal(calls.notifications[0].title, "አዲስ መልዕክት");
});

test("Manager message creates a push notification for Owner", async () => {
    calls.notifications.length = 0;

    const result = await requestRoute({
        role: "manager",
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Manager notification test" }
    });

    assert.equal(result.status, 201);
    assert.equal(calls.notifications.length, 1);
    assert.deepEqual(calls.notifications[0].recipientUids, [
        "trusted-owner",
        "trusted-manager"
    ]);
    assert.equal(calls.notifications[0].excludeUid, "trusted-manager");
    assert.equal(calls.notifications[0].type, "communication");
});


test("Owner message is broadcast only to its room after persistence", async () => {
    const emissions = [];
    const io = {
        to(room) {
            return {
                emit(event, payload) {
                    emissions.push({ room, event, payload });
                }
            };
        }
    };

    const result = await requestRoute({
        role: "owner",
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Hello" },
        io
    });

    assert.equal(result.status, 201);
    assert.equal(emissions.length, 1);
    assert.equal(emissions[0].room, "communication:room:sales");
    assert.equal(emissions[0].event, "communication:message:new");
    assert.equal(emissions[0].payload.text, "Hello");
    assert.equal(emissions[0].payload.createdAt, "2026-01-01T00:00:00.000Z");
});

test("Manager message is broadcast to the same room event", async () => {
    const emissions = [];
    const previousBehavior = sendBehavior;

    sendBehavior = async args => ({
        id: "message-manager",
        roomId: args.roomId,
        roomName: "Sales",
        text: args.text,
        senderUid: args.actor.uid,
        senderRole: args.actor.role,
        createdAt: new Date("2026-01-01T00:00:00.000Z")
    });

    const io = {
        to(room) {
            return {
                emit(event, payload) {
                    emissions.push({ room, event, payload });
                }
            };
        }
    };

    const result = await requestRoute({
        role: "manager",
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Manager message" },
        io
    });

    assert.equal(result.status, 201);
    assert.equal(emissions.length, 1);
    assert.equal(emissions[0].room, "communication:room:sales");
    assert.equal(emissions[0].payload.senderRole, "manager");
    assert.equal(emissions[0].payload.senderUid, "trusted-manager");

    sendBehavior = previousBehavior;
});

test("Socket broadcast failure does not fail the REST message response", async () => {
    const io = {
        to() {
            return {
                emit() {
                    throw new Error("SOCKET_OFFLINE");
                }
            };
        }
    };

    const result = await requestRoute({
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "Still saved" },
        io
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.success, true);
});

test("Failed message persistence does not emit a socket event", async () => {
    let emitted = false;
    const previousBehavior = sendBehavior;

    sendBehavior = async () => {
        throw new Error("DATABASE_WRITE_FAILED");
    };

    try {
        const io = {
            to() {
                return {
                    emit() {
                        emitted = true;
                    }
                };
            }
        };

        const result = await requestRoute({
            method: "POST",
            path: "/communication/rooms/sales/messages",
            body: { text: "Should not broadcast" },
            io
        });

        assert.equal(result.status, 500);
        assert.equal(emitted, false);
    } finally {
        sendBehavior = previousBehavior;
    }
});

test("Employee and Customer cannot send messages", async t => {
    for (const role of ["employee", "customer"]) {
        await t.test(role, async () => {
            const result = await requestRoute({
                role,
                method: "POST",
                path: "/communication/rooms/sales/messages",
                body: { text: "Not allowed" }
            });

            assert.equal(result.status, 403);
            assert.equal(result.body.error, "COMMUNICATION_ACCESS_DENIED");
        });
    }
});

test("Invalid message error maps to 400", async () => {
    sendBehavior = async () => {
        throw new Error("COMMUNICATION_MESSAGE_INVALID");
    };

    const result = await requestRoute({
        method: "POST",
        path: "/communication/rooms/sales/messages",
        body: { text: "" }
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_MESSAGE_INVALID");

    sendBehavior = async () => ({
        id: "message-1",
        roomId: "sales",
        roomName: "Sales",
        text: "Hello",
        senderUid: "test-user",
        senderRole: "owner",
        createdAt: new Date("2026-01-01T00:00:00.000Z")
    });
});


test("Owner can search messages in a room", async () => {
    calls.searchMessages.length = 0;
    const result = await requestRoute({
        role: "owner",
        path: "/communication/rooms/sales/search?q=gift&limit=15"
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.messages[0].id, "search-hit");
    assert.equal(calls.searchMessages[0].actor.role, "owner");
    assert.equal(calls.searchMessages[0].roomId, "sales");
    assert.equal(calls.searchMessages[0].query, "gift");
    assert.equal(calls.searchMessages[0].limit, 15);
});

test("Manager can search messages", async () => {
    const result = await requestRoute({
        role: "manager",
        path: "/communication/rooms/sales/search?q=order"
    });

    assert.equal(result.status, 200);
    assert.equal(calls.searchMessages.at(-1).actor.role, "manager");
    assert.equal(calls.searchMessages.at(-1).limit, 20);
});

test("Invalid search query maps to HTTP 400", async () => {
    const result = await requestRoute({
        role: "owner",
        path: "/communication/rooms/sales/search?q=x"
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_SEARCH_QUERY_INVALID");
});

test("Invalid search limit maps to HTTP 400", async () => {
    const result = await requestRoute({
        role: "owner",
        path: "/communication/rooms/sales/search?q=gift&limit=51"
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_SEARCH_LIMIT_INVALID");
});

test("Employee and Customer cannot search messages", async t => {
    for (const role of ["employee", "customer"]) {
        await t.test(role, async () => {
            const result = await requestRoute({
                role,
                path: "/communication/rooms/sales/search?q=gift"
            });
            assert.equal(result.status, 403);
            assert.equal(result.body.error, "COMMUNICATION_ACCESS_DENIED");
        });
    }
});

test("Owner can list pinned messages", async () => {
    calls.listPinned.length = 0;
    const result = await requestRoute({
        role: "owner",
        path: "/communication/rooms/sales/pins"
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.messages[0].id, "message-pinned");
    assert.equal(calls.listPinned[0].roomId, "sales");
    assert.equal(calls.listPinned[0].actor.role, "owner");
});

test("Manager can list pinned messages", async () => {
    const result = await requestRoute({
        role: "manager",
        path: "/communication/rooms/sales/pins"
    });

    assert.equal(result.status, 200);
    assert.equal(calls.listPinned.at(-1).actor.role, "manager");
});

test("Owner can pin a message and broadcast updated pins to its room", async () => {
    calls.setPinned.length = 0;
    const emissions = [];
    const io = {
        to(room) {
            return {
                emit(event, payload) {
                    emissions.push({ room, event, payload });
                }
            };
        }
    };

    const result = await requestRoute({
        role: "owner",
        method: "POST",
        path: "/communication/rooms/sales/messages/message-1/pin",
        body: { pinned: true },
        io
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.deepEqual(result.body.pin, {
        messageId: "message-1",
        pinned: true
    });
    assert.equal(calls.setPinned[0].actor.role, "owner");
    assert.equal(calls.setPinned[0].roomId, "sales");
    assert.equal(calls.setPinned[0].messageId, "message-1");
    assert.equal(emissions.length, 1);
    assert.equal(emissions[0].room, "communication:room:sales");
    assert.equal(emissions[0].event, "communication:message:pins");
    assert.deepEqual(emissions[0].payload.pins, pinnedMessages);
});

test("Manager can unpin a message", async () => {
    const result = await requestRoute({
        role: "manager",
        method: "POST",
        path: "/communication/rooms/sales/messages/message-1/pin",
        body: { pinned: false }
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.pin.pinned, false);
    assert.equal(calls.setPinned.at(-1).actor.role, "manager");
    assert.equal(calls.setPinned.at(-1).pinned, false);
});

test("Invalid pin state maps to HTTP 400", async () => {
    const result = await requestRoute({
        role: "owner",
        method: "POST",
        path: "/communication/rooms/sales/messages/message-1/pin",
        body: { pinned: "yes" }
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "COMMUNICATION_PIN_STATE_INVALID");
});

test("Employee and Customer cannot list or update pins", async t => {
    for (const role of ["employee", "customer"]) {
        await t.test(role, async () => {
            const list = await requestRoute({
                role,
                path: "/communication/rooms/sales/pins"
            });
            const update = await requestRoute({
                role,
                method: "POST",
                path: "/communication/rooms/sales/messages/message-1/pin",
                body: { pinned: true }
            });

            assert.equal(list.status, 403);
            assert.equal(update.status, 403);
            assert.equal(list.body.error, "COMMUNICATION_ACCESS_DENIED");
            assert.equal(update.body.error, "COMMUNICATION_ACCESS_DENIED");
        });
    }
});
