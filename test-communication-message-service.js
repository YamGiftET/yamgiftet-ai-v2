"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    COLLECTION
} = require("./communication-constants");

const {
    MAX_PAGE_SIZE,
    createCommunicationMessageService
} = require("./communication-message-service");

function makeHarness(count = 125) {
    const documents = new Map();

    for (let i = 0; i < count; i++) {
        const id = `message_${String(i).padStart(3, "0")}`;
        documents.set(id, {
            text: `Message ${i}`,
            senderUid: "owner-1",
            senderRole: "owner",
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, i))
        });
    }

    const messagesRef = {
        doc(id) {
            return {
                id,
                async get() {
                    const data = documents.get(id);
                    return {
                        id,
                        exists: Boolean(data),
                        data: () => data
                    };
                }
            };
        },

        orderBy(field, direction) {
            assert.equal(field, "createdAt");
            assert.equal(direction, "desc");

            return buildQuery();
        }
    };

    function buildQuery(afterId = null, pageLimit = Infinity) {
        return {
            startAfter(snapshot) {
                return buildQuery(snapshot.id, pageLimit);
            },

            limit(value) {
                return buildQuery(afterId, value);
            },

            async get() {
                let docs = [...documents.entries()]
                    .map(([id, data]) => ({
                        id,
                        data: () => data
                    }))
                    .sort((a, b) =>
                        b.data().createdAt - a.data().createdAt
                    );

                if (afterId !== null) {
                    const index = docs.findIndex(doc => doc.id === afterId);
                    docs = docs.slice(index + 1);
                }

                return { docs: docs.slice(0, pageLimit) };
            }
        };
    }

    const database = {
        collection(name) {
            assert.equal(name, COLLECTION);

            return {
                doc(roomId) {
                    return {
                        id: roomId,
                        collection(name) {
                            assert.equal(name, "messages");
                            return messagesRef;
                        }
                    };
                }
            };
        },

        async runTransaction(callback) {
            return callback({});
        }
    };

    const service = createCommunicationMessageService({
        database,
        timestamp: { now: () => new Date() },
        audit: {
            writeInTransaction() {}
        }
    });

    return { service };
}


function makeSendHarness(seed = {}) {
    const store = new Map(Object.entries(seed));
    let nextId = 0;

    function makeRef(path) {
        return {
            path,
            id: path.split("/").pop(),
            collection(name) {
                return makeCollection(path + "/" + name);
            }
        };
    }

    function makeCollection(path) {
        return {
            doc(id) {
                return makeRef(path + "/" + (id || `new_message_${++nextId}`));
            }
        };
    }

    const database = {
        collection(name) {
            assert.equal(name, COLLECTION);
            return makeCollection(name);
        },
        async runTransaction(callback) {
            const writes = [];
            const transaction = {
                async get(ref) {
                    const data = store.get(ref.path);
                    return {
                        id: ref.id,
                        exists: Boolean(data),
                        data: () => data
                    };
                },
                create(ref, data) {
                    writes.push([ref.path, data, true]);
                }
            };

            const result = await callback(transaction);

            for (const [path, data, createOnly] of writes) {
                if (createOnly && store.has(path)) {
                    throw new Error("DOCUMENT_ALREADY_EXISTS");
                }
                store.set(path, data);
            }
            return result;
        }
    };

    const service = createCommunicationMessageService({
        database,
        timestamp: { now: () => new Date("2026-12-23T10:00:00.000Z") },
        audit: { writeInTransaction() {} }
    });

    return { service, store };
}

const actor = {
    uid: "owner-1",
    role: "owner"
};

test("pagination returns at most 50 messages and a next cursor", async () => {
    const { service } = makeHarness();

    const page = await service.listMessages({
        actor,
        roomId: "private"
    });

    assert.equal(page.messages.length, 50);
    assert.equal(page.hasMore, true);
    assert.equal(page.nextCursor, page.messages[49].id);
});

test("cursor pagination retrieves older messages without duplicates", async () => {
    const { service } = makeHarness();

    const first = await service.listMessages({
        actor,
        roomId: "private"
    });

    const second = await service.listMessages({
        actor,
        roomId: "private",
        before: first.nextCursor
    });

    const third = await service.listMessages({
        actor,
        roomId: "private",
        before: second.nextCursor
    });

    assert.equal(second.messages.length, 50);
    assert.equal(second.hasMore, true);

    assert.equal(third.messages.length, 25);
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, null);

    const allIds = [
        ...first.messages,
        ...second.messages,
        ...third.messages
    ].map(message => message.id);

    assert.equal(new Set(allIds).size, 125);
});

test("rejects an unknown cursor", async () => {
    const { service } = makeHarness();

    await assert.rejects(
        service.listMessages({
            actor,
            roomId: "private",
            before: "unknown_message"
        }),
        { message: "COMMUNICATION_MESSAGE_CURSOR_INVALID" }
    );
});

test("rejects a malformed cursor", async () => {
    const { service } = makeHarness();

    await assert.rejects(
        service.listMessages({
            actor,
            roomId: "private",
            before: "invalid/cursor"
        }),
        { message: "COMMUNICATION_MESSAGE_CURSOR_INVALID" }
    );
});

test("rejects page limits above 50", async () => {
    const { service } = makeHarness();

    await assert.rejects(
        service.listMessages({
            actor,
            roomId: "private",
            limit: MAX_PAGE_SIZE + 1
        }),
        { message: "COMMUNICATION_MESSAGE_LIMIT_INVALID" }
    );
});


test("sendMessage saves a server-created reply snapshot", async () => {
    const targetPath = `${COLLECTION}/sales/messages/original_1`;
    const { service, store } = makeSendHarness({
        [targetPath]: {
            text: "Original message",
            senderUid: "manager-1",
            senderRole: "manager",
            createdAt: new Date("2026-12-23T09:00:00.000Z")
        }
    });

    const sent = await service.sendMessage({
        actor,
        roomId: "sales",
        text: "My reply",
        replyTo: "original_1"
    });

    assert.deepEqual(sent.replyTo, {
        messageId: "original_1",
        text: "Original message",
        senderUid: "manager-1",
        senderRole: "manager"
    });

    const saved = store.get(`${COLLECTION}/sales/messages/${sent.id}`);
    assert.deepEqual(saved.replyTo, sent.replyTo);
});

test("sendMessage rejects a reply target that does not exist", async () => {
    const { service } = makeSendHarness();

    await assert.rejects(
        service.sendMessage({
            actor,
            roomId: "sales",
            text: "Reply",
            replyTo: "missing_message"
        }),
        { message: "COMMUNICATION_REPLY_TARGET_NOT_FOUND" }
    );
});

test("sendMessage cannot reply to a message in another room", async () => {
    const { service, store } = makeSendHarness({
        [`${COLLECTION}/stock/messages/stock_message`]: {
            text: "Stock room message",
            senderUid: "manager-1",
            senderRole: "manager"
        }
    });

    await assert.rejects(
        service.sendMessage({
            actor,
            roomId: "sales",
            text: "Cross-room reply",
            replyTo: "stock_message"
        }),
        { message: "COMMUNICATION_REPLY_TARGET_NOT_FOUND" }
    );

    assert.equal(store.has(`${COLLECTION}/sales/messages/new_message_1`), false);
});

test("sendMessage rejects a malformed reply target ID", async () => {
    const { service } = makeSendHarness();

    await assert.rejects(
        service.sendMessage({
            actor,
            roomId: "sales",
            text: "Reply",
            replyTo: "invalid/message"
        }),
        { message: "COMMUNICATION_REPLY_INVALID" }
    );
});

test("sendMessage without reply remains compatible", async () => {
    const { service, store } = makeSendHarness();

    const sent = await service.sendMessage({
        actor,
        roomId: "sales",
        text: "Normal message"
    });

    assert.equal(sent.text, "Normal message");
    assert.equal(sent.replyTo, null);

    const saved = store.get(`${COLLECTION}/sales/messages/${sent.id}`);
    assert.equal(saved.replyTo, undefined);
});
