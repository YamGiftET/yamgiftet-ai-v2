"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const servicePath = require.resolve("./communication-service");
const originalLoad = Module._load;

let serviceExports;
try {
    Module._load = function(request, parent, isMain) {
        if (parent && parent.filename === servicePath && request === "./firebase") {
            return {
                db: {
                    collection() { return {}; },
                    runTransaction() { return Promise.resolve(); }
                },
                Timestamp: { now: () => new Date("2026-11-26T10:00:00.000Z") }
            };
        }

        if (parent && parent.filename === servicePath && request === "./activity-audit") {
            return {
                createActivityAudit: () => ({
                    writeInTransaction() {}
                })
            };
        }

        return originalLoad.call(this, request, parent, isMain);
    };

    serviceExports = require("./communication-service");
} finally {
    Module._load = originalLoad;
}

const {
    COLLECTION,
    DEFAULT_ROOMS,
    createCommunicationService,
    normalizeRoomName
} = serviceExports;

function makeHarness(seed = {}) {
    const documents = new Map(Object.entries(seed));
    const auditEvents = [];
    let collectionReads = 0;
    const timestampValue = new Date("2026-11-26T10:00:00.000Z");

    const database = {
        collection(name) {
            assert.equal(name, COLLECTION);

            return {
                doc(id) {
                    return { id, collection: name };
                },
                async get() {
                    collectionReads += 1;
                    return {
                        docs: [...documents.entries()].map(([id, data]) => ({
                            id,
                            data: () => data
                        }))
                    };
                }
            };
        },

        async runTransaction(callback) {
            const writes = [];
            const transaction = {
                async get(ref) {
                    return {
                        exists: documents.has(ref.id),
                        data: () => documents.get(ref.id)
                    };
                },
                create(ref, data) {
                    writes.push({ type: "create", ref, data });
                },
                set(ref, data) {
                    writes.push({ type: "set", ref, data });
                }
            };

            const result = await callback(transaction);

            for (const write of writes) {
                if (write.type === "create") {
                    if (documents.has(write.ref.id)) {
                        throw new Error("MOCK_DOCUMENT_ALREADY_EXISTS");
                    }
                    documents.set(write.ref.id, write.data);
                } else {
                    documents.set(
                        `audit_${documents.size}`,
                        write.data
                    );
                }
            }

            return result;
        }
    };

    const audit = {
        writeInTransaction(transaction, event) {
            auditEvents.push(event);
            transaction.set(
                { id: `audit_${auditEvents.length}` },
                event
            );
        }
    };

    const service = createCommunicationService({
        database,
        timestamp: { now: () => timestampValue },
        audit
    });

    return {
        service,
        documents,
        auditEvents,
        timestampValue,
        getCollectionReads: () => collectionReads
    };
}

test("exports and seven default rooms are available", () => {
    assert.equal(typeof createCommunicationService, "function");
    assert.equal(DEFAULT_ROOMS.length, 7);
    assert.equal(DEFAULT_ROOMS[0].type, "private");
});

test("normalizes room names", () => {
    assert.equal(normalizeRoomName("  Test   Room  "), "Test Room");
    assert.equal(normalizeRoomName("ＡＢＣ"), "ABC");
});

test("rejects invalid room names", () => {
    for (const value of ["", "   ", null, 123, "x".repeat(51)]) {
        assert.throws(
            () => normalizeRoomName(value),
            { message: "COMMUNICATION_ROOM_NAME_INVALID" }
        );
    }
});

test("lists defaults and only active shared custom rooms", async () => {
    const { service } = makeHarness({
        active: {
            name: "Custom Room",
            type: "shared",
            status: "active"
        },
        inactive: {
            name: "Inactive Room",
            type: "shared",
            status: "inactive"
        },
        privateRoom: {
            name: "Private Extra",
            type: "private",
            status: "active"
        },
        malformed: {
            name: 123,
            type: "shared",
            status: "active"
        }
    });

    const rooms = await service.listRooms();

    assert.equal(rooms.length, 8);
    assert.ok(rooms.some(room => room.name === "Custom Room"));
    assert.ok(!rooms.some(room => room.name === "Inactive Room"));
    assert.ok(!rooms.some(room => room.name === "Private Extra"));
});

test("owner creates a normalized shared room and audit event", async () => {
    const { service, documents, auditEvents, timestampValue } =
        makeHarness();

    const room = await service.createRoom({
        actor: { uid: "owner-1", role: "owner" },
        name: "  New   Room  "
    });

    assert.equal(room.name, "New Room");
    assert.equal(room.type, "shared");
    assert.equal(room.createdAt, timestampValue);

    const stored = documents.get(room.id);
    assert.equal(stored.name, "New Room");
    assert.equal(stored.status, "active");
    assert.equal(stored.createdByUid, "owner-1");

    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].eventType, "communication.room.create");
    assert.equal(auditEvents[0].recordId, room.id);
});

test("only owner can create a room", async () => {
    const { service } = makeHarness();

    for (const actor of [
        { uid: "manager-1", role: "manager" },
        { uid: "employee-1", role: "employee" },
        { uid: "customer-1", role: "customer" },
        null
    ]) {
        await assert.rejects(
            service.createRoom({ actor, name: "Another Room" }),
            { message: "COMMUNICATION_ROOM_OWNER_ONLY" }
        );
    }
});

test("rejects duplicate default room names", async () => {
    const { service, auditEvents } = makeHarness();

    await assert.rejects(
        service.createRoom({
            actor: { uid: "owner-1", role: "owner" },
            name: "  SALES "
        }),
        { message: "COMMUNICATION_ROOM_ALREADY_EXISTS" }
    );

    assert.equal(auditEvents.length, 0);
});

test("rejects an existing custom room without another audit event", async () => {
    const { service, auditEvents } = makeHarness();

    const first = await service.createRoom({
        actor: { uid: "owner-1", role: "owner" },
        name: "Projects"
    });

    await assert.rejects(
        service.createRoom({
            actor: { uid: "owner-1", role: "owner" },
            name: " Projects "
        }),
        { message: "COMMUNICATION_ROOM_ALREADY_EXISTS" }
    );

    assert.equal(auditEvents.length, 1);
    assert.equal(first.name, "Projects");
});


test("room list cache avoids repeated Firestore reads", async () => {
    const { service, getCollectionReads } = makeHarness({
        active: {
            name: "Cached Room",
            type: "shared",
            status: "active"
        }
    });

    const first = await service.listRooms();
    assert.equal(getCollectionReads(), 1);

    const second = await service.listRooms();
    assert.equal(getCollectionReads(), 1);
    assert.deepEqual(second, first);

    second[0].name = "Mutated Room";
    const third = await service.listRooms();

    assert.equal(getCollectionReads(), 1);
    assert.notEqual(third[0].name, "Mutated Room");
});

test("creating a room invalidates the room list cache", async () => {
    const { service, getCollectionReads } = makeHarness();

    const before = await service.listRooms();
    assert.equal(getCollectionReads(), 1);
    assert.ok(!before.some(room => room.name === "Cache Invalidation Room"));

    await service.createRoom({
        actor: { uid: "owner-1", role: "owner" },
        name: "Cache Invalidation Room"
    });

    const after = await service.listRooms();

    assert.equal(getCollectionReads(), 2);
    assert.ok(after.some(room => room.name === "Cache Invalidation Room"));
});
