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
