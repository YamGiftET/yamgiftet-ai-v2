"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const store = {
  communicationCallHistory: new Map([
    ["call-test-1", {
      callId: "call-test-1",
      mediaType: "audio",
      callerRole: "owner",
      status: "ended",
      deletedAt: null
    }]
  ]),
  universalTrash: new Map(),
  activityAuditLogs: new Map()
};

let nextId = 0;

function ref(collection, id) {
  return {
    id,
    async get() {
      const value = store[collection].get(id);
      return {
        exists: value !== undefined,
        data: () => value && structuredClone(value)
      };
    },
    async delete() {
      store[collection].delete(id);
    }
  };
}

const fakeDb = {
  collection(name) {
    if (!store[name]) store[name] = new Map();
    return {
      doc(id) {
        const key = id || `generated-${++nextId}`;
        return {
          ...ref(name, key),
          set: async value => store[name].set(key, structuredClone(value)),
          delete: async () => store[name].delete(key)
        };
      }
    };
  },

  async runTransaction(callback) {
    const writes = [];
    const tx = {
      get: async documentRef => documentRef.get(),
      set: (documentRef, value) => writes.push(() =>
        store[collectionName(documentRef)].set(
          documentRef.id, structuredClone(value)
        )
      ),
      delete: documentRef => writes.push(() =>
        store[collectionName(documentRef)].delete(documentRef.id)
      )
    };
    const result = await callback(tx);
    writes.forEach(write => write());
    return result;
  }
};

function collectionName(documentRef) {
  for (const name of Object.keys(store)) {
    if (store[name].has(documentRef.id)) return name;
  }
  if (documentRef.id.startsWith("generated-")) return "universalTrash";
  if (documentRef.id === "call-test-1") return "communicationCallHistory";
  throw new Error("UNKNOWN_FAKE_COLLECTION");
}

const auditEvents = [];
const fakeAudit = {
  writeInTransaction(_tx, event) {
    auditEvents.push(event);
  }
};

const firebasePath = require.resolve("./firebase");
const auditPath = require.resolve("./activity-audit");
const helperPath = require.resolve("./trash-helper");

require.cache[firebasePath] = {
  id: firebasePath, filename: firebasePath, loaded: true,
  exports: { db: fakeDb }
};
require.cache[auditPath] = {
  id: auditPath, filename: auditPath, loaded: true,
  exports: { createActivityAudit: () => fakeAudit }
};
delete require.cache[helperPath];

const {
  moveToUniversalTrash,
  restoreFromUniversalTrash,
  permanentlyDeleteFromUniversalTrash
} = require("./trash-helper");

test("Call History moves to Universal Trash and writes audit", async () => {
  const result = await moveToUniversalTrash({
    collection: "communicationCallHistory",
    id: "call-test-1",
    type: "communication-call",
    actor: { uid: "owner-1", role: "owner" }
  });

  assert.equal(store.communicationCallHistory.has("call-test-1"), false);
  assert.equal(store.universalTrash.has(result.trashId), true);
  assert.equal(result.trashType, "communication-call");
  assert.equal(auditEvents.at(-1).eventType, "communication.call.trashed");
});

test("Call History restore is Owner-only and restores original record", async () => {
  const trashId = [...store.universalTrash.keys()][0];

  await assert.rejects(
    restoreFromUniversalTrash(trashId, { uid: "manager-1", role: "manager" }),
    /COMMUNICATION_CALL_RESTORE_OWNER_ONLY_OR_INVALID/
  );

  const result = await restoreFromUniversalTrash(
    trashId, { uid: "owner-1", role: "owner" }
  );

  assert.equal(result.success, true);
  assert.equal(store.communicationCallHistory.has("call-test-1"), true);
  assert.equal(store.universalTrash.has(trashId), false);
  assert.equal(auditEvents.at(-1).eventType, "communication.call.restored");
});

test("Call History Trash cannot be permanently deleted", async () => {
  store.universalTrash.set("protected-call", {
    originalId: "call-protected",
    sourceCollection: "communicationCallHistory",
    trashType: "communication-call"
  });

  await assert.rejects(
    permanentlyDeleteFromUniversalTrash("protected-call"),
    /Communication Call History Trash/
  );

  assert.equal(store.universalTrash.has("protected-call"), true);
});
