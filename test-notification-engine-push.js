"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createNotificationEngine
} = require("./notification-engine");

function makeEngine(sendPush) {
    const notificationRecords = new Map();

    const db = {
        collection(name) {
            return {
                doc(id) {
                    return {
                        async get() {
                            if (name === "userNotificationSettings") {
                                return {
                                    exists: false,
                                    data: () => ({})
                                };
                            }

                            const record = notificationRecords.get(id);
                            return {
                                exists: Boolean(record),
                                data: () => record
                            };
                        },
                        async create(record) {
                            if (notificationRecords.has(id)) {
                                const error = new Error("already exists");
                                error.code = "already-exists";
                                throw error;
                            }
                            notificationRecords.set(id, record);
                        }
                    };
                }
            };
        }
    };

    return createNotificationEngine({
        db,
        sendPush,
        serverTimestamp: () => new Date("2026-01-01T00:00:00.000Z")
    });
}

const notification = {
    recipientUid: "recipient-1",
    type: "communication",
    title: "New message",
    body: "A new message arrived",
    idempotencyKey: "test-message-1"
};

test("Push is reported successful only when at least one device receives it", async () => {
    const engine = makeEngine(async () => ({
        sent: 1,
        failed: 0,
        removed: 0,
        skipped: null
    }));

    const result = await engine.createNotification(notification);

    assert.equal(result.created, true);
    assert.equal(result.pushSent, true);
    assert.equal(result.pushSkippedReason, null);
});

test("Zero delivered devices is not reported as successful push", async () => {
    const engine = makeEngine(async () => ({
        sent: 0,
        failed: 0,
        removed: 0,
        skipped: "NO_REGISTERED_DEVICES"
    }));

    const result = await engine.createNotification(notification);

    assert.equal(result.created, true);
    assert.equal(result.pushSent, false);
    assert.equal(result.pushSkippedReason, "NO_REGISTERED_DEVICES");
});

test("Push result without a delivered count is not reported as successful", async () => {
    const engine = makeEngine(async () => undefined);

    const result = await engine.createNotification(notification);

    assert.equal(result.created, true);
    assert.equal(result.pushSent, false);
    assert.equal(result.pushSkippedReason, "NO_PUSH_DELIVERED");
});

test("Push failure does not undo the saved notification", async () => {
    const engine = makeEngine(async () => {
        throw new Error("FCM test failure");
    });

    const result = await engine.createNotification(notification);

    assert.equal(result.created, true);
    assert.equal(result.pushSent, false);
    assert.equal(result.pushSkippedReason, "PUSH_FAILED");
});
