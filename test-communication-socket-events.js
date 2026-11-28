"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const EventEmitter = require("node:events");

const {
    ROOM_PREFIX,
    createCommunicationSocketEvents
} = require("./communication-socket-events");

class FakeSocket extends EventEmitter {
    constructor(user) {
        super();
        this.data = { user };
        this.rooms = new Set();
        this.disconnected = false;
    }

    async join(room) {
        this.rooms.add(room);
    }

    async leave(room) {
        this.rooms.delete(room);
    }

    disconnect() {
        this.disconnected = true;
    }
}

function setup({ user, listRooms } = {}) {
    const io = new EventEmitter();

    createCommunicationSocketEvents({
        io,
        listRooms: listRooms || (async () => [
            { id: "private", type: "private" },
            { id: "sales", type: "shared" },
            { id: "custom_" + "a".repeat(64), type: "shared" }
        ])
    });

    const socket = new FakeSocket(
        user === undefined
            ? { uid: "owner-1", role: "owner" }
            : user
    );

    io.emit("connection", socket);

    return socket;
}

function request(socket, event, payload) {
    return new Promise(resolve => {
        socket.emit(event, payload, resolve);
    });
}

test("requires Socket.IO and room-list dependencies", () => {
    assert.throws(
        () => createCommunicationSocketEvents({ listRooms: async () => [] }),
        /COMMUNICATION_SOCKET_IO_REQUIRED/
    );

    assert.throws(
        () => createCommunicationSocketEvents({ io: new EventEmitter() }),
        /COMMUNICATION_ROOM_LIST_REQUIRED/
    );
});

test("rejects missing or unauthorized socket identity", () => {
    const missing = setup({ user: null });
    assert.equal(missing.disconnected, true);

    const employee = setup({
        user: { uid: "employee-1", role: "employee" }
    });
    assert.equal(employee.disconnected, true);

    const customer = setup({
        user: { uid: "customer-1", role: "customer" }
    });
    assert.equal(customer.disconnected, true);
});

test("Owner can join an existing default room", async () => {
    const socket = setup();

    const result = await request(
        socket,
        "communication:room:join",
        { roomId: "sales" }
    );

    assert.deepEqual(result, {
        success: true,
        roomId: "sales"
    });
    assert.equal(socket.rooms.has(ROOM_PREFIX + "sales"), true);
});

test("Manager can join the management-only private room", async () => {
    const socket = setup({
        user: { uid: "manager-1", role: "manager" }
    });

    const result = await request(
        socket,
        "communication:room:join",
        { roomId: "private" }
    );

    assert.equal(result.success, true);
    assert.equal(socket.rooms.has(ROOM_PREFIX + "private"), true);
});

test("allows joining an active custom room returned by room service", async () => {
    const customId = "custom_" + "b".repeat(64);
    const socket = setup({
        listRooms: async () => [{ id: customId, type: "shared" }]
    });

    const result = await request(
        socket,
        "communication:room:join",
        { roomId: customId }
    );

    assert.equal(result.success, true);
    assert.equal(socket.rooms.has(ROOM_PREFIX + customId), true);
});

test("rejects unknown and malformed room IDs", async () => {
    const socket = setup();

    const unknown = await request(
        socket,
        "communication:room:join",
        { roomId: "not-a-room" }
    );
    assert.equal(unknown.success, false);
    assert.equal(unknown.error, "COMMUNICATION_ROOM_NOT_FOUND");

    const malformed = await request(
        socket,
        "communication:room:join",
        { roomId: "x".repeat(101) }
    );
    assert.equal(malformed.success, false);
    assert.equal(malformed.error, "COMMUNICATION_ROOM_INVALID");

    assert.equal(socket.rooms.size, 0);
});

test("returns a controlled error when room lookup fails", async () => {
    const socket = setup({
        listRooms: async () => {
            throw new Error("database unavailable");
        }
    });

    const result = await request(
        socket,
        "communication:room:join",
        { roomId: "sales" }
    );

    assert.deepEqual(result, {
        success: false,
        error: "COMMUNICATION_ROOM_JOIN_FAILED"
    });
    assert.equal(socket.rooms.size, 0);
});

test("leaves the requested room", async () => {
    const socket = setup();
    socket.rooms.add(ROOM_PREFIX + "sales");

    const result = await request(
        socket,
        "communication:room:leave",
        { roomId: "sales" }
    );

    assert.deepEqual(result, {
        success: true,
        roomId: "sales"
    });
    assert.equal(socket.rooms.has(ROOM_PREFIX + "sales"), false);
});

test("rejects malformed leave requests", async () => {
    const socket = setup();

    const result = await request(
        socket,
        "communication:room:leave",
        { roomId: "" }
    );

    assert.equal(result.success, false);
    assert.equal(result.error, "COMMUNICATION_ROOM_INVALID");
});
