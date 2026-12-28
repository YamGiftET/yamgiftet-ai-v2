"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createCommunicationFeatureService
} = require("./communication-feature-service");

function makeHarness() {
    const store = new Map();
    const auditEvents = [];
    const readCounts = { total: 0 };

    function ref(path) {
        return {
            path,
            id: path.split("/").pop(),

            collection(name) {
                return collection(path + "/" + name);
            },

            async get() {
                readCounts.total++;
                const data = store.get(path);
                return {
                    id: this.id,
                    exists: Boolean(data),
                    data: () => data
                };
            }
        };
    }

    function collection(path) {
        return {
            async get() {
                readCounts.total++;
                const prefix = path + "/";
                const docs = [...store.entries()]
                    .filter(([key]) =>
                        key.startsWith(prefix) &&
                        !key.slice(prefix.length).includes("/")
                    )
                    .map(([key, data]) => ({
                        id: key.split("/").pop(),
                        data: () => data
                    }));
                return { docs };
            },
            doc(id) {
                const docId = id || "generated_" + Math.random().toString(36).slice(2);
                return ref(path + "/" + docId);
            },

            orderBy(field, direction) {
                assert.equal(field, "createdAt");
                assert.equal(direction, "desc");

                return {
                    limit(max) {
                        return {
                            async get() {
                                readCounts.total++;
                                const prefix = path + "/";
                                const docs = [...store.entries()]
                                    .filter(([key]) =>
                                        key.startsWith(prefix) &&
                                        !key.slice(prefix.length).includes("/")
                                    )
                                    .map(([key, data]) => ({
                                        id: key.split("/").pop(),
                                        ref: ref(key),
                                        data: () => data
                                    }))
                                    .sort((a, b) =>
                                        b.data().createdAt - a.data().createdAt
                                    )
                                    .slice(0, max);

                                return { docs };
                            }
                        };
                    }
                };
            }
        };
    }

    const database = {
        collection(name) {
            return collection(name);
        },

        async runTransaction(callback) {
            const writes = [];

            const transaction = {
                async get(documentRef) {
                    const data = store.get(documentRef.path);
                    return {
                        id: documentRef.id,
                        exists: Boolean(data),
                        data: () => data
                    };
                },

                create(documentRef, data) {
                    writes.push(["create", documentRef.path, data]);
                },

                set(documentRef, data) {
                    writes.push(["set", documentRef.path, data]);
                },

                delete(documentRef) {
                    writes.push(["delete", documentRef.path]);
                }
            };

            const result = await callback(transaction);

            for (const [operation, path, data] of writes) {
                if (operation === "delete") {
                    store.delete(path);
                } else if (operation === "create") {
                    if (store.has(path)) {
                        throw new Error("DOCUMENT_ALREADY_EXISTS");
                    }
                    store.set(path, data);
                } else {
                    store.set(path, data);
                }
            }

            return result;
        }
    };

    const audit = {
        writeInTransaction(_transaction, event) {
            auditEvents.push(event);
        }
    };

    const service = createCommunicationFeatureService({
        database,
        timestamp: { now: () => new Date("2026-12-23T10:00:00.000Z") },
        audit
    });

    function seedMessage(roomId, messageId, data = {}) {
        store.set(
            `communicationRooms/${roomId}/messages/${messageId}`,
            {
                text: "Hello Communication",
                senderUid: "owner-1",
                senderRole: "owner",
                createdAt: new Date("2026-12-23T09:00:00.000Z"),
                ...data
            }
        );
    }

    return { service, store, auditEvents, readCounts, seedMessage };
}

const owner = { uid: "owner-1", role: "owner" };
const manager = { uid: "manager-1", role: "manager" };

test("manager can add a reaction to an existing message", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_1");

    const result = await h.service.setReaction({
        actor: manager,
        roomId: "private",
        messageId: "message_1",
        emoji: "👍"
    });

    assert.equal(result.emoji, "👍");
    assert.equal(result.removed, false);
    assert.equal(h.store.has(
        "communicationRooms/private/messages/message_1/reactions/manager-1"
    ), true);
    assert.equal(h.auditEvents.length, 1);
});

test("selecting the same reaction removes it", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_1");

    await h.service.setReaction({
        actor: manager,
        roomId: "private",
        messageId: "message_1",
        emoji: "❤️"
    });

    const result = await h.service.setReaction({
        actor: manager,
        roomId: "private",
        messageId: "message_1",
        emoji: "❤️"
    });

    assert.equal(result.removed, true);
    assert.equal(result.emoji, null);
    assert.equal(h.store.has(
        "communicationRooms/private/messages/message_1/reactions/manager-1"
    ), false);
});

test("rejects unsupported reactions", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_1");

    await assert.rejects(
        h.service.setReaction({
            actor: manager,
            roomId: "private",
            messageId: "message_1",
            emoji: "💣"
        }),
        { message: "COMMUNICATION_REACTION_INVALID" }
    );
});

test("pins and unpins an existing message", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_1");

    const pinned = await h.service.setPinned({
        actor: owner,
        roomId: "private",
        messageId: "message_1",
        pinned: true
    });

    assert.equal(pinned.pinned, true);
    assert.equal(h.store.has(
        "communicationRooms/private/pinnedMessages/message_1"
    ), true);

    const unpinned = await h.service.setPinned({
        actor: owner,
        roomId: "private",
        messageId: "message_1",
        pinned: false
    });

    assert.equal(unpinned.pinned, false);
    assert.equal(h.store.has(
        "communicationRooms/private/pinnedMessages/message_1"
    ), false);
});

test("lists pinned messages with their message and pin metadata", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_1", {
        text: "Pinned announcement"
    });

    await h.service.setPinned({
        actor: owner,
        roomId: "private",
        messageId: "message_1",
        pinned: true
    });

    const result = await h.service.listPinned({
        actor: manager,
        roomId: "private"
    });

    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].id, "message_1");
    assert.equal(result.messages[0].roomId, "private");
    assert.equal(result.messages[0].text, "Pinned announcement");
    assert.equal(result.messages[0].senderUid, "owner-1");
    assert.equal(result.messages[0].senderRole, "owner");
    assert.equal(
        result.messages[0].pinnedAt,
        "2026-12-23T10:00:00.000Z"
    );
    assert.equal(result.messages[0].pinnedByUid, "owner-1");
    assert.equal(result.messages[0].pinnedByRole, "owner");
});

test("records a read receipt only once", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_1");

    const first = await h.service.markRead({
        actor: manager,
        roomId: "private",
        messageId: "message_1"
    });

    const second = await h.service.markRead({
        actor: manager,
        roomId: "private",
        messageId: "message_1"
    });

    assert.equal(first.alreadyRead, false);
    assert.equal(second.alreadyRead, true);
    assert.equal(h.auditEvents.length, 1);
});

test("search returns matching messages in a room", async () => {
    const h = makeHarness();

    h.seedMessage("private", "message_1", {
        text: "Hello from the gift shop"
    });
    h.seedMessage("private", "message_2", {
        text: "Order is ready"
    });

    const result = await h.service.searchMessages({
        actor: owner,
        roomId: "private",
        query: "GIFT"
    });

    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].id, "message_1");
    assert.equal(result.scanned, 2);
});

test("rejects unauthorized actors", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.service.setPinned({
            actor: { uid: "customer-1", role: "customer" },
            roomId: "private",
            messageId: "message_1"
        }),
        { message: "COMMUNICATION_ACCESS_DENIED" }
    );
});

test("rejects missing messages", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.service.markRead({
            actor: manager,
            roomId: "private",
            messageId: "missing_message"
        }),
        { message: "COMMUNICATION_MESSAGE_NOT_FOUND" }
    );
});

test("rejects invalid search query and limit", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.service.searchMessages({
            actor: owner,
            roomId: "private",
            query: "a"
        }),
        { message: "COMMUNICATION_SEARCH_QUERY_INVALID" }
    );

    await assert.rejects(
        h.service.searchMessages({
            actor: owner,
            roomId: "private",
            query: "hello",
            limit: 100
        }),
        { message: "COMMUNICATION_SEARCH_LIMIT_INVALID" }
    );
});


test("lists reaction totals and identifies the current user's reaction", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_reactions");

    h.store.set(
        "communicationRooms/private/messages/message_reactions/reactions/manager-1",
        { uid: "manager-1", role: "manager", emoji: "👍" }
    );
    h.store.set(
        "communicationRooms/private/messages/message_reactions/reactions/owner-1",
        { uid: "owner-1", role: "owner", emoji: "👍" }
    );
    h.store.set(
        "communicationRooms/private/messages/message_reactions/reactions/other-1",
        { uid: "other-1", role: "manager", emoji: "❤️" }
    );

    const result = await h.service.listReactions({
        actor: manager,
        roomId: "private",
        messageId: "message_reactions"
    });

    assert.equal(result.messageId, "message_reactions");
    assert.deepEqual(result.reactions, [
        { emoji: "👍", count: 2, reactedByMe: true },
        { emoji: "❤️", count: 1, reactedByMe: false }
    ]);
});

test("reaction listing rejects a missing message", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.service.listReactions({
            actor: manager,
            roomId: "private",
            messageId: "missing_message"
        }),
        { message: "COMMUNICATION_MESSAGE_NOT_FOUND" }
    );
});


test("lists read receipts for an existing message", async () => {
    const h = makeHarness();
    h.seedMessage("private", "message_read");

    h.store.set(
        "communicationRooms/private/messages/message_read/readReceipts/manager-1",
        {
            uid: "manager-1",
            role: "manager",
            readAt: new Date("2026-12-23T10:00:00.000Z")
        }
    );

    const result = await h.service.listReadReceipts({
        actor: owner,
        roomId: "private",
        messageId: "message_read"
    });

    assert.equal(result.messageId, "message_read");
    assert.deepEqual(result.receipts, [{
        uid: "manager-1",
        role: "manager",
        readAt: "2026-12-23T10:00:00.000Z"
    }]);
});

test("read receipt listing rejects a missing message", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.service.listReadReceipts({
            actor: manager,
            roomId: "private",
            messageId: "missing_message"
        }),
        { message: "COMMUNICATION_MESSAGE_NOT_FOUND" }
    );
});


test("counts only unread messages from other users in default and active shared rooms", async () => {
    const h = makeHarness();
    const customRoomId = "custom_" + "a".repeat(64);

    // Unread message from the owner: must count for the manager.
    h.seedMessage("private", "unread_from_owner");

    // A manager's own message must not count for that manager.
    h.seedMessage("private", "own_message", {
        senderUid: "manager-1",
        senderRole: "manager"
    });

    // A message with an existing manager read receipt must not count.
    h.seedMessage("private", "already_read");
    h.store.set(
        "communicationRooms/private/messages/already_read/readReceipts/manager-1",
        {
            uid: "manager-1",
            role: "manager",
            readAt: new Date("2026-12-23T10:00:00.000Z")
        }
    );

    // An active shared room is included.
    h.store.set(`communicationRooms/${customRoomId}`, {
        type: "shared",
        status: "active",
        name: "Active shared room"
    });
    h.seedMessage(customRoomId, "shared_unread");

    // Inactive shared rooms must not be included.
    const inactiveRoomId = "custom_" + "b".repeat(64);
    h.store.set(`communicationRooms/${inactiveRoomId}`, {
        type: "shared",
        status: "inactive",
        name: "Inactive shared room"
    });
    h.seedMessage(inactiveRoomId, "inactive_unread");

    const result = await h.service.countUnreadMessages({
        actor: manager
    });

    assert.equal(result.count, 2);
    assert.equal(result.scanLimitPerRoom, 50);
});


test("unread count cache avoids repeated Firestore reads", async () => {
    const h = makeHarness();
    h.seedMessage("private", "unread_for_manager");

    const first = await h.service.countUnreadMessages({ actor: manager });
    const readsAfterFirst = h.readCounts.total;
    const second = await h.service.countUnreadMessages({ actor: manager });

    assert.equal(first.count, 1);
    assert.equal(second.count, 1);
    assert.equal(second.cached, true);
    assert.equal(h.readCounts.total, readsAfterFirst);
});

test("markRead invalidates the unread count cache", async () => {
    const h = makeHarness();
    h.seedMessage("private", "unread_for_manager");

    const before = await h.service.countUnreadMessages({ actor: manager });
    assert.equal(before.count, 1);

    await h.service.markRead({
        actor: manager,
        roomId: "private",
        messageId: "unread_for_manager"
    });

    const after = await h.service.countUnreadMessages({ actor: manager });

    assert.equal(after.count, 0);
    assert.equal(after.cached, undefined);
});

test("unread count rejects unauthorized actors", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.service.countUnreadMessages({
            actor: { uid: "employee-1", role: "employee" }
        }),
        { message: "COMMUNICATION_ACCESS_DENIED" }
    );
});
