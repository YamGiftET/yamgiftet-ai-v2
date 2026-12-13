"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const store = {
  activityAuditLogs: new Map([
    ["alert-1", {
      eventType: "authorization.denied",
      result: "denied",
      actorRole: "manager",
      module: "orders",
      metadata: {
        method: "POST",
        reason: "SECURITY_POLICY_NOT_REGISTERED"
      },
      createdAt: "2026-12-05T10:00:00.000Z"
    }]
  ]),
  securityAlertDismissals: new Map(),
  universalTrash: new Map()
};

let nextId = 0;
const auditEvents = [];

function makeRef(collection, id) {
  return {
    collection,
    id,

    async get() {
      const value = store[collection].get(id);
      return {
        exists: value !== undefined,
        data: () => value === undefined ? undefined : structuredClone(value)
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
        return makeRef(name, id || `generated-${++nextId}`);
      }
    };
  },

  async runTransaction(callback) {
    const writes = [];

    const tx = {
      get: ref => ref.get(),

      create(ref, value) {
        writes.push(() => {
          if (store[ref.collection].has(ref.id)) {
            throw new Error("FAKE_DOCUMENT_ALREADY_EXISTS");
          }
          store[ref.collection].set(ref.id, structuredClone(value));
        });
      },

      set(ref, value) {
        writes.push(() =>
          store[ref.collection].set(ref.id, structuredClone(value))
        );
      },

      delete(ref) {
        writes.push(() => store[ref.collection].delete(ref.id));
      }
    };

    const result = await callback(tx);
    for (const write of writes) write();
    return result;
  }
};

const fakeAudit = {
  writeInTransaction(_tx, event) {
    auditEvents.push(structuredClone(event));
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
  exports: {
    createActivityAudit: () => fakeAudit
  }
};

delete require.cache[helperPath];

const {
  moveSecurityAlertToUniversalTrash,
  restoreFromUniversalTrash,
  permanentlyDeleteFromUniversalTrash
} = require("./trash-helper");

test("Security Alert move is Owner-only", async () => {
  await assert.rejects(
    moveSecurityAlertToUniversalTrash(
      "alert-1",
      { uid: "manager-1", role: "manager" }
    ),
    /SECURITY_ALERT_TRASH_OWNER_ONLY_OR_INVALID/
  );

  assert.equal(store.universalTrash.size, 0);
  assert.equal(store.activityAuditLogs.has("alert-1"), true);
});

test("Owner moves Security Alert to Trash without deleting audit log", async () => {
  const result = await moveSecurityAlertToUniversalTrash(
    "alert-1",
    { uid: "owner-1", role: "owner" }
  );

  assert.equal(result.success, true);
  assert.equal(result.type, "security-alert");
  assert.equal(store.activityAuditLogs.has("alert-1"), true);
  assert.equal(store.universalTrash.has(result.trashId), true);

  const trash = store.universalTrash.get(result.trashId);
  assert.equal(trash.trashType, "security-alert");
  assert.equal(trash.originalId, "alert-1");
  assert.equal(trash.sourceCollection, "activityAuditLogs");

  const dismissal = store.securityAlertDismissals.get("alert-1");
  assert.equal(dismissal.trashId, result.trashId);

  assert.equal(auditEvents.at(-1).eventType, "security.alert.trashed");
});

test("Already trashed Security Alert cannot be moved twice", async () => {
  await assert.rejects(
    moveSecurityAlertToUniversalTrash(
      "alert-1",
      { uid: "owner-1", role: "owner" }
    ),
    /SECURITY_ALERT_ALREADY_IN_TRASH/
  );

  assert.equal(store.universalTrash.size, 1);
});

test("Security Alert restore is Owner-only", async () => {
  const trashId = [...store.universalTrash.keys()][0];

  await assert.rejects(
    restoreFromUniversalTrash(
      trashId,
      { uid: "employee-1", role: "employee" }
    ),
    /SECURITY_ALERT_RESTORE_OWNER_ONLY_OR_INVALID/
  );

  assert.equal(store.universalTrash.has(trashId), true);
  assert.equal(store.securityAlertDismissals.has("alert-1"), true);
});

test("Owner restores alert visibility and preserves original audit log", async () => {
  const trashId = [...store.universalTrash.keys()][0];
  const originalBefore = structuredClone(
    store.activityAuditLogs.get("alert-1")
  );

  const result = await restoreFromUniversalTrash(
    trashId,
    { uid: "owner-1", role: "owner" }
  );

  assert.equal(result.success, true);
  assert.equal(result.type, "security-alert");
  assert.equal(store.universalTrash.has(trashId), false);
  assert.equal(store.securityAlertDismissals.has("alert-1"), false);
  assert.deepEqual(
    store.activityAuditLogs.get("alert-1"),
    originalBefore
  );
  assert.equal(auditEvents.at(-1).eventType, "security.alert.restored");
});

test("Security Alert Trash cannot be permanently deleted", async () => {
  store.universalTrash.set("protected-alert", {
    trashType: "security-alert",
    sourceCollection: "activityAuditLogs",
    originalId: "alert-protected"
  });

  await assert.rejects(
    permanentlyDeleteFromUniversalTrash("protected-alert"),
    /Security Alert Trash/
  );

  assert.equal(store.universalTrash.has("protected-alert"), true);
});
