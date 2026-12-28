"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createNotificationEngine,
  NOTIFICATIONS_COLLECTION,
  SETTINGS_COLLECTION
} = require("./notification-engine");

function makeHarness(options = {}) {
  const collections = new Map();

  function getCollection(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  function makeRef(collectionName, id) {
    const docs = getCollection(collectionName);

    return {
      id,
      async get() {
        const data = docs.get(id);
        return {
          id,
          exists: docs.has(id),
          data: () => data
        };
      },
      async create(data) {
        if (docs.has(id)) {
          const error = new Error("Document already exists");
          error.code = 6;
          throw error;
        }
        docs.set(id, structuredClone(data));
      },
      async update(changes) {
        if (!docs.has(id)) throw new Error("DOCUMENT_NOT_FOUND");
        docs.set(id, { ...docs.get(id), ...changes });
      },
      async delete() {
        docs.delete(id);
      },
      async set(data, settings = {}) {
        docs.set(
          id,
          settings.merge
            ? { ...(docs.get(id) || {}), ...structuredClone(data) }
            : structuredClone(data)
        );
      }
    };
  }

  function makeQuery(collectionName, filters = [], max = Infinity, ordering = null) {
    const query = {
      where(field, operator, value) {
        assert.equal(operator, "==");
        return makeQuery(
          collectionName,
          [...filters, { field, value }],
          max,
          ordering
        );
      },
      orderBy(field, direction) {
        return makeQuery(
          collectionName,
          filters,
          max,
          { field, direction }
        );
      },
      limit(value) {
        return makeQuery(collectionName, filters, value, ordering);
      },
      async get() {
        let entries = [...getCollection(collectionName).entries()]
          .filter(([, data]) =>
            filters.every(filter => data[filter.field] === filter.value)
          )
          .map(([id, data]) => ({
            id,
            ref: makeRef(collectionName, id),
            data: () => data
          }));

        if (ordering) {
          entries.sort((a, b) => {
            const av = a.data()[ordering.field] || 0;
            const bv = b.data()[ordering.field] || 0;
            return ordering.direction === "desc"
              ? (bv > av ? 1 : bv < av ? -1 : 0)
              : (av > bv ? 1 : av < bv ? -1 : 0);
          });
        }

        entries = entries.slice(0, max);
        return {
          docs: entries,
          size: entries.length,
          empty: entries.length === 0
        };
      }
    };
    return query;
  }

  const db = {
    collection(name) {
      return {
        doc(id) {
          return makeRef(name, id);
        },
        where(field, operator, value) {
          return makeQuery(name, [{ field, value }]);
        },
        orderBy(field, direction) {
          return makeQuery(name, [], Infinity, { field, direction });
        }
      };
    },
    batch() {
      const updates = [];
      return {
        update(ref, changes) {
          updates.push({ ref, changes });
        },
        async commit() {
          for (const item of updates) {
            await item.ref.update(item.changes);
          }
        }
      };
    }
  };

  const engine = createNotificationEngine({
    db,
    serverTimestamp: () => new Date("2026-12-23T10:00:00.000Z"),
    clock: () => options.now || 1000,
    sendPush: options.sendPush || null
  });

  return { engine, collections };
}

function sample(overrides = {}) {
  return {
    recipientUid: "user-a",
    type: "communication",
    title: "Sender",
    body: "New message",
    idempotencyKey: "message-001",
    ...overrides
  };
}

test("disabled notifications are still saved in history without push", async () => {
  let pushes = 0;
  const { engine } = makeHarness({
    sendPush: async () => { pushes++; }
  });

  await engine.updateSettings("user-a", { enabled: false });
  const result = await engine.createNotification(sample());

  assert.equal(result.created, true);
  assert.equal(result.pushSent, false);
  assert.equal(result.pushSkippedReason, "DISABLED");
  assert.equal(pushes, 0);

  const items = await engine.listNotifications("user-a");
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Sender");
});

test("disabled notification type is saved but not pushed", async () => {
  let pushes = 0;
  const { engine } = makeHarness({
    sendPush: async () => { pushes++; }
  });

  await engine.updateSettings("user-a", {
    types: { communication: false }
  });

  const result = await engine.createNotification(sample());

  assert.equal(result.created, true);
  assert.equal(result.pushSkippedReason, "DISABLED");
  assert.equal(pushes, 0);
  assert.equal((await engine.listNotifications("user-a")).length, 1);
});

test("enabled notifications are pushed with the sound preference", async () => {
  const sent = [];
  const { engine } = makeHarness({
    sendPush: async payload => { sent.push(payload); return { sent: 1 }; }
  });

  await engine.updateSettings("user-a", { soundEnabled: false });
  const result = await engine.createNotification(sample());

  assert.equal(result.created, true);
  assert.equal(result.pushSent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].soundEnabled, false);
  assert.equal(sent[0].notification.body, "New message");
});

test("muted notifications are saved but not pushed", async () => {
  let pushes = 0;
  const { engine } = makeHarness({
    now: 5000,
    sendPush: async () => { pushes++; }
  });

  await engine.updateSettings("user-a", { mutedUntil: 9000 });
  const result = await engine.createNotification(sample());

  assert.equal(result.created, true);
  assert.equal(result.pushSkippedReason, "MUTED");
  assert.equal(pushes, 0);
  assert.equal((await engine.listNotifications("user-a")).length, 1);
});

test("push failure does not fail notification creation", async () => {
  const { engine } = makeHarness({
    sendPush: async () => { throw new Error("PUSH_OFFLINE"); }
  });

  const result = await engine.createNotification(sample());

  assert.equal(result.created, true);
  assert.equal(result.pushSent, false);
  assert.equal(result.pushSkippedReason, "PUSH_FAILED");
  assert.equal((await engine.listNotifications("user-a")).length, 1);
});

test("idempotency prevents duplicate records and duplicate pushes", async () => {
  let pushes = 0;
  const { engine } = makeHarness({
    sendPush: async () => { pushes++; }
  });

  const first = await engine.createNotification(sample());
  const second = await engine.createNotification(sample());

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.duplicate, true);
  assert.equal(pushes, 1);
  assert.equal((await engine.listNotifications("user-a")).length, 1);
});

test("recipient creation removes duplicates and excludes sender", async () => {
  const { engine } = makeHarness();

  const results = await engine.createForRecipients({
    recipientUids: ["user-a", "user-b", "user-b", "user-c"],
    excludeUid: "user-a",
    type: "communication",
    title: "Sender",
    body: "New message",
    idempotencyKey: "message-002"
  });

  assert.equal(results.length, 2);
  assert.equal((await engine.listNotifications("user-a")).length, 0);
  assert.equal((await engine.listNotifications("user-b")).length, 1);
  assert.equal((await engine.listNotifications("user-c")).length, 1);
});

test("users cannot read or count another user's notifications", async () => {
  const { engine } = makeHarness();

  await engine.createNotification(sample({ idempotencyKey: "private-a" }));
  await engine.createNotification(sample({
    recipientUid: "user-b",
    idempotencyKey: "private-b"
  }));

  assert.equal(await engine.getUnreadCount("user-a"), 1);
  assert.equal(await engine.getUnreadCount("user-b"), 1);

  const foreign = await engine.markRead("user-a", "not-a-real-id");
  assert.equal(foreign.updated, false);
  assert.equal(foreign.reason, "NOT_FOUND");
});

test("markRead and markAllRead only affect the requesting user", async () => {
  const { engine } = makeHarness();

  const first = await engine.createNotification(sample({
    idempotencyKey: "read-a"
  }));
  await engine.createNotification(sample({
    recipientUid: "user-b",
    idempotencyKey: "read-b"
  }));

  assert.equal((await engine.markRead("user-a", first.id)).updated, true);
  assert.equal(await engine.getUnreadCount("user-a"), 0);
  assert.equal(await engine.getUnreadCount("user-b"), 1);

  await engine.createNotification(sample({ idempotencyKey: "read-a-2" }));
  const result = await engine.markAllRead("user-a");

  assert.equal(result.updated, 1);
  assert.equal(await engine.getUnreadCount("user-a"), 0);
  assert.equal(await engine.getUnreadCount("user-b"), 1);
});

test("settings reject unknown keys and invalid type values", async () => {
  const { engine } = makeHarness();

  await assert.rejects(
    engine.updateSettings("user-a", { unexpected: true }),
    /NOTIFICATION_SETTING_NOT_ALLOWED/
  );

  await assert.rejects(
    engine.updateSettings("user-a", {
      types: { communication: "yes" }
    }),
    /NOTIFICATION_TYPE_SETTING_INVALID/
  );
});


test("Trash lifecycle moves, lists, restores, and permanently deletes safely", async () => {
  const { engine, collections } = makeHarness();

  const created = await engine.createNotification(sample({
    idempotencyKey: "trash-lifecycle"
  }));

  assert.equal((await engine.moveToTrash("user-a", created.id)).updated, true);
  assert.equal((await engine.listNotifications("user-a")).length, 0);

  const trash = await engine.listTrash("user-a");
  assert.equal(trash.length, 1);
  assert.equal(trash[0].id, created.id);

  assert.equal((await engine.restoreFromTrash("user-a", created.id)).updated, true);
  assert.equal((await engine.listTrash("user-a")).length, 0);
  assert.equal((await engine.listNotifications("user-a")).length, 1);

  await engine.moveToTrash("user-a", created.id);
  assert.equal((await engine.permanentlyDelete("user-a", created.id)).deleted, true);
  assert.equal(collections.get(NOTIFICATIONS_COLLECTION).has(created.id), false);
});

test("Trash actions cannot affect another user's notification", async () => {
  const { engine, collections } = makeHarness();

  const created = await engine.createNotification(sample({
    recipientUid: "user-b",
    idempotencyKey: "foreign-trash-item"
  }));

  assert.equal((await engine.moveToTrash("user-a", created.id)).reason, "NOT_FOUND");
  assert.equal((await engine.restoreFromTrash("user-a", created.id)).reason, "NOT_FOUND");
  assert.equal((await engine.permanentlyDelete("user-a", created.id)).reason, "NOT_FOUND");
  assert.equal(collections.get(NOTIFICATIONS_COLLECTION).has(created.id), true);
  assert.equal((await engine.listTrash("user-a")).length, 0);
  assert.equal((await engine.listNotifications("user-b")).length, 1);
});

test("Unread count and markAllRead exclude trashed notifications", async () => {
  const { engine } = makeHarness();

  const trashed = await engine.createNotification(sample({
    idempotencyKey: "trashed-unread"
  }));
  await engine.moveToTrash("user-a", trashed.id);

  const active = await engine.createNotification(sample({
    idempotencyKey: "active-unread"
  }));

  assert.equal(await engine.getUnreadCount("user-a"), 1);

  const result = await engine.markAllRead("user-a");
  assert.equal(result.updated, 1);
  assert.equal(await engine.getUnreadCount("user-a"), 0);

  const trash = await engine.listTrash("user-a");
  assert.equal(trash.length, 1);
  assert.ok(trash[0].readAt);

  const activeAgain = await engine.markRead("user-a", active.id);
  assert.equal(activeAgain.updated, false);
  assert.equal(activeAgain.alreadyRead, true);
});

test("markRead refuses notifications that are in Trash", async () => {
  const { engine } = makeHarness();

  const created = await engine.createNotification(sample({
    idempotencyKey: "mark-read-trashed"
  }));
  await engine.moveToTrash("user-a", created.id);

  const result = await engine.markRead("user-a", created.id);
  assert.equal(result.updated, false);
  assert.equal(result.reason, "IN_TRASH");
});

test("permanent deletion is allowed only for the owning user's trashed item", async () => {
  const { engine, collections } = makeHarness();

  const created = await engine.createNotification(sample({
    idempotencyKey: "cannot-delete-active"
  }));

  const activeDelete = await engine.permanentlyDelete("user-a", created.id);
  assert.equal(activeDelete.deleted, false);
  assert.equal(activeDelete.reason, "NOT_FOUND");
  assert.equal(collections.get(NOTIFICATIONS_COLLECTION).has(created.id), true);
});
