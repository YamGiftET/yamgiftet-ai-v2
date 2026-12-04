"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const store = new Map();
const auditEvents = [];
let nextId = 0;

function docRef(collectionPath, id) {
  return {
    id,
    collectionPath,

    async get() {
      const value = store.get(`${collectionPath}/${id}`);
      return {
        exists: value !== undefined,
        data: () => value && structuredClone(value)
      };
    },

    collection(name) {
      return collectionRef(`${collectionPath}/${id}/${name}`);
    },

    async set(value) {
      store.set(`${collectionPath}/${id}`, structuredClone(value));
    },

    async delete() {
      store.delete(`${collectionPath}/${id}`);
    }
  };
}

function collectionRef(path) {
  return {
    doc(id) {
      return docRef(path, id || `generated-${++nextId}`);
    }
  };
}

const fakeDb = {
  collection: collectionRef,

  async runTransaction(callback) {
    const writes = [];
    const tx = {
      get: ref => ref.get(),
      set: (ref, value) => writes.push(() =>
        store.set(`${ref.collectionPath}/${ref.id}`, structuredClone(value))
      ),
      delete: ref => writes.push(() =>
        store.delete(`${ref.collectionPath}/${ref.id}`)
      )
    };

    const result = await callback(tx);
    writes.forEach(write => write());
    return result;
  }
};

const fakeAudit = {
  writeInTransaction(_tx, event) {
    auditEvents.push(event);
  }
};

const firebasePath = require.resolve("./firebase");
const auditPath = require.resolve("./activity-audit");
const helperPath = require.resolve("./trash-helper");

require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: { db: fakeDb }
};

require.cache[auditPath] = {
  id: auditPath,
  filename: auditPath,
  loaded: true,
  exports: { createActivityAudit: () => fakeAudit }
};

delete require.cache[helperPath];

const {
  moveToUniversalTrash,
  restoreFromUniversalTrash,
  permanentlyDeleteFromUniversalTrash
} = require("./trash-helper");

const roomId = "room-test-1";
const messageId = "message-test-1";
const messageCollection = `communicationRooms/${roomId}/messages`;
const messageKey = `${messageCollection}/${messageId}`;

store.set(messageKey, {
  roomId,
  text: "Test message",
  senderUid: "owner-1",
  senderRole: "owner",
  createdAt: "2026-12-03T08:00:00.000Z"
});

let messageTrashId;

test("Message History Delete is Owner-only and moves message to Universal Trash", async () => {
  await assert.rejects(
    moveToUniversalTrash({
      collection: messageCollection,
      id: messageId,
      type: "communication-message",
      extra: { roomId },
      actor: { uid: "manager-1", role: "manager" }
    }),
    /COMMUNICATION_MESSAGE_TRASH_OWNER_ONLY/
  );

  assert.equal(store.has(messageKey), true);

  const result = await moveToUniversalTrash({
    collection: messageCollection,
    id: messageId,
    type: "communication-message",
    extra: { roomId },
    actor: { uid: "owner-1", role: "owner" }
  });

  messageTrashId = result.trashId;

  assert.equal(store.has(messageKey), false);
  assert.equal(store.has(`universalTrash/${messageTrashId}`), true);
  assert.equal(result.trashType, "communication-message");
  assert.equal(result.roomId, roomId);
  assert.equal(
    auditEvents.at(-1).eventType,
    "communication.message.trashed"
  );
});

test("Message History Restore is Owner-only and restores original message", async () => {
  await assert.rejects(
    restoreFromUniversalTrash(messageTrashId, {
      uid: "manager-1",
      role: "manager"
    }),
    /COMMUNICATION_MESSAGE_RESTORE_OWNER_ONLY_OR_INVALID/
  );

  const result = await restoreFromUniversalTrash(messageTrashId, {
    uid: "owner-1",
    role: "owner"
  });

  assert.equal(result.success, true);
  assert.equal(result.roomId, roomId);
  assert.equal(store.has(messageKey), true);
  assert.equal(store.has(`universalTrash/${messageTrashId}`), false);
  assert.equal(
    auditEvents.at(-1).eventType,
    "communication.message.restored"
  );
});

test("Message History Trash cannot be permanently deleted", async () => {
  store.set("universalTrash/protected-message", {
    originalId: messageId,
    roomId,
    sourceCollection: messageCollection,
    trashType: "communication-message"
  });

  await assert.rejects(
    permanentlyDeleteFromUniversalTrash("protected-message"),
    /Communication Call History Trash/
  );

  assert.equal(store.has("universalTrash/protected-message"), true);
});
