"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createNotificationPushService,
  PUSH_TOKEN_COLLECTION
} = require("./notification-push-service");

function makeHarness(options = {}) {
  const users = new Map();
  const calls = [];

  function userDocs(uid) {
    if (!users.has(uid)) users.set(uid, new Map());
    return users.get(uid);
  }

  function makeRef(uid, id) {
    const docs = userDocs(uid);

    return {
      id,
      async get() {
        return {
          id,
          exists: docs.has(id),
          data: () => docs.get(id)
        };
      },
      async set(data, settings = {}) {
        docs.set(
          id,
          settings.merge
            ? { ...(docs.get(id) || {}), ...structuredClone(data) }
            : structuredClone(data)
        );
      },
      async delete() {
        docs.delete(id);
      }
    };
  }

  const db = {
    collection(name) {
      assert.equal(name, PUSH_TOKEN_COLLECTION);

      return {
        doc(uid) {
          return {
            collection(subcollection) {
              assert.equal(subcollection, "devices");

              return {
                doc(id) {
                  return makeRef(uid, id);
                },
                async get() {
                  const docs = userDocs(uid);
                  const entries = [...docs.entries()];

                  return {
                    docs: entries.map(([id, data]) => ({
                      id,
                      ref: makeRef(uid, id),
                      data: () => data
                    })),
                    size: entries.length,
                    empty: entries.length === 0
                  };
                }
              };
            }
          };
        }
      };
    }
  };

  const messaging = {
    async sendEachForMulticast(payload) {
      calls.push(payload);

      if (options.sendError) throw options.sendError;

      if (options.responseFactory) {
        return options.responseFactory(payload, calls.length);
      }

      return {
        responses: payload.tokens.map(() => ({ success: true }))
      };
    }
  };

  const service = createNotificationPushService({
    db,
    messaging,
    serverTimestamp: () => "TEST_TIMESTAMP"
  });

  return { service, users, calls };
}

function notification(overrides = {}) {
  return {
    id: "notification-001",
    title: "New message",
    body: "You received a new message",
    route: "/yamgiftet-ai-v2/notifications.html",
    type: "communication",
    ...overrides
  };
}

test("registers a device without returning or exposing its token", async () => {
  const { service, users } = makeHarness();

  const result = await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "  secret-fcm-token  "
  });

  assert.deepEqual(result, { registered: true });

  const saved = users.get("user-a").get("device_12345678");
  assert.equal(saved.token, "secret-fcm-token");
  assert.equal(saved.platform, "web");
  assert.equal(saved.createdAt, "TEST_TIMESTAMP");
  assert.equal(saved.updatedAt, "TEST_TIMESTAMP");

  assert.equal(JSON.stringify(result).includes("secret-fcm-token"), false);
});

test("updates a device without replacing its original createdAt", async () => {
  const { service, users } = makeHarness();

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "old-token"
  });

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "new-token"
  });

  const saved = users.get("user-a").get("device_12345678");
  assert.equal(saved.token, "new-token");
  assert.equal(saved.createdAt, "TEST_TIMESTAMP");
});

test("rejects invalid registration input", async () => {
  const { service } = makeHarness();

  await assert.rejects(
    service.registerDevice({ deviceId: "device_12345678", token: "x" }),
    /PUSH_UID_REQUIRED/
  );

  await assert.rejects(
    service.registerDevice({
      uid: "user-a",
      deviceId: "bad",
      token: "x"
    }),
    /PUSH_DEVICE_ID_INVALID/
  );

  await assert.rejects(
    service.registerDevice({
      uid: "user-a",
      deviceId: "device_12345678",
      token: " "
    }),
    /PUSH_TOKEN_INVALID/
  );

  await assert.rejects(
    service.registerDevice({
      uid: "user-a",
      deviceId: "device_12345678",
      token: "x".repeat(8193)
    }),
    /PUSH_TOKEN_INVALID/
  );
});

test("device tokens are isolated between users", async () => {
  const { service, calls } = makeHarness();

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_aaaaaaaa",
    token: "token-a"
  });

  await service.registerDevice({
    uid: "user-b",
    deviceId: "device_bbbbbbbb",
    token: "token-b"
  });

  await service.sendToUser({
    uid: "user-a",
    notification: notification()
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].tokens, ["token-a"]);
});

test("removes one device without affecting another device", async () => {
  const { service, users } = makeHarness();

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_aaaaaaaa",
    token: "token-a"
  });

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_bbbbbbbb",
    token: "token-b"
  });

  const result = await service.removeDevice({
    uid: "user-a",
    deviceId: "device_aaaaaaaa"
  });

  assert.deepEqual(result, { removed: true });
  assert.equal(users.get("user-a").has("device_aaaaaaaa"), false);
  assert.equal(users.get("user-a").has("device_bbbbbbbb"), true);

  assert.deepEqual(
    await service.removeDevice({
      uid: "user-a",
      deviceId: "device_aaaaaaaa"
    }),
    { removed: false }
  );
});

test("removes all devices belonging only to the requested user", async () => {
  const { service, users } = makeHarness();

  for (const id of ["device_aaaaaaaa", "device_bbbbbbbb"]) {
    await service.registerDevice({
      uid: "user-a",
      deviceId: id,
      token: id
    });
  }

  await service.registerDevice({
    uid: "user-b",
    deviceId: "device_cccccccc",
    token: "token-c"
  });

  const result = await service.removeAllDevices({ uid: "user-a" });

  assert.deepEqual(result, { removed: 2 });
  assert.equal(users.get("user-a").size, 0);
  assert.equal(users.get("user-b").size, 1);
});

test("returns a skipped result when user has no registered devices", async () => {
  const { service } = makeHarness();

  const result = await service.sendToUser({
    uid: "user-a",
    notification: notification()
  });

  assert.deepEqual(result, {
    sent: 0,
    failed: 0,
    removed: 0,
    skipped: "NO_REGISTERED_DEVICES"
  });
});

test("sends notification and expected safe routing data", async () => {
  const { service, calls } = makeHarness();

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "token-a"
  });

  const result = await service.sendToUser({
    uid: "user-a",
    notification: notification()
  });

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 0);
  assert.equal(calls.length, 1);

  assert.deepEqual(calls[0].notification, {
    title: "New message",
    body: "You received a new message"
  });

  assert.deepEqual(calls[0].data, {
    notificationId: "notification-001",
    route: "/yamgiftet-ai-v2/notifications.html",
    type: "communication"
  });

  assert.equal(calls[0].webpush.notification.title, "New message");
  assert.equal(calls[0].webpush.notification.renotify, false);
});

test("rejects unsafe or invalid notification routes", async () => {
  const { service } = makeHarness();

  const invalidRoutes = [
    "",
    "https://evil.example",
    "//evil.example/path",
    "x".repeat(501)
  ];

  for (const route of invalidRoutes) {
    await assert.rejects(
      service.sendToUser({
        uid: "user-a",
        notification: notification({ route })
      }),
      /PUSH_NOTIFICATION_INVALID/
    );
  }
});

test("removes stale invalid and unregistered FCM tokens", async () => {
  const { service, users } = makeHarness({
    responseFactory: payload => ({
      responses: payload.tokens.map(token => {
        if (token === "stale-token") {
          return {
            success: false,
            error: { code: "messaging/registration-token-not-registered" }
          };
        }

        if (token === "invalid-token") {
          return {
            success: false,
            error: { code: "messaging/invalid-registration-token" }
          };
        }

        return { success: true };
      })
    })
  });

  const devices = [
    ["device_aaaaaaaa", "stale-token"],
    ["device_bbbbbbbb", "invalid-token"],
    ["device_cccccccc", "valid-token"]
  ];

  for (const [deviceId, token] of devices) {
    await service.registerDevice({
      uid: "user-a",
      deviceId,
      token
    });
  }

  const result = await service.sendToUser({
    uid: "user-a",
    notification: notification()
  });

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 2);
  assert.equal(result.removed, 2);

  assert.equal(users.get("user-a").has("device_aaaaaaaa"), false);
  assert.equal(users.get("user-a").has("device_bbbbbbbb"), false);
  assert.equal(users.get("user-a").has("device_cccccccc"), true);
});

test("preserves valid devices when delivery partially fails", async () => {
  const { service, users } = makeHarness({
    responseFactory: payload => ({
      responses: payload.tokens.map((token, index) =>
        index === 0
          ? { success: true }
          : {
              success: false,
              error: { code: "messaging/server-unavailable" }
            }
      )
    })
  });

  for (const [deviceId, token] of [
    ["device_aaaaaaaa", "token-a"],
    ["device_bbbbbbbb", "token-b"]
  ]) {
    await service.registerDevice({
      uid: "user-a",
      deviceId,
      token
    });
  }

  const result = await service.sendToUser({
    uid: "user-a",
    notification: notification()
  });

  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.equal(users.get("user-a").size, 2);
});

test("splits multicast requests into batches of at most 500", async () => {
  const { service, calls } = makeHarness();

  for (let i = 0; i < 1001; i++) {
    await service.registerDevice({
      uid: "user-a",
      deviceId: `device_${String(i).padStart(8, "0")}`,
      token: `token-${i}`
    });
  }

  const result = await service.sendToUser({
    uid: "user-a",
    notification: notification()
  });

  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(call => call.tokens.length), [500, 500, 1]);
  assert.equal(result.sent, 1001);
  assert.equal(result.failed, 0);
});

test("throws when every FCM delivery fails", async () => {
  const { service } = makeHarness({
    responseFactory: payload => ({
      responses: payload.tokens.map(() => ({
        success: false,
        error: { code: "messaging/server-unavailable" }
      }))
    })
  });

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "token-a"
  });

  await assert.rejects(
    service.sendToUser({
      uid: "user-a",
      notification: notification()
    }),
    /FCM_ALL_DELIVERIES_FAILED/
  );
});

test("rejects malformed FCM multicast responses", async () => {
  const { service } = makeHarness({
    responseFactory: () => ({ responses: [] })
  });

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "token-a"
  });

  await assert.rejects(
    service.sendToUser({
      uid: "user-a",
      notification: notification()
    }),
    /FCM_RESPONSE_INVALID/
  );
});

test("handles an FCM transport exception", async () => {
  const { service } = makeHarness({
    sendError: new Error("FCM_TRANSPORT_ERROR")
  });

  await service.registerDevice({
    uid: "user-a",
    deviceId: "device_12345678",
    token: "token-a"
  });

  await assert.rejects(
    service.sendToUser({
      uid: "user-a",
      notification: notification()
    }),
    /FCM_TRANSPORT_ERROR/
  );
});
