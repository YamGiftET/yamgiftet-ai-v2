"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createCustomerAccountLinking } = require("./customer-account-linking");

function makeHarness() {
  const documents = new Map([
    ["contacts/contact-1", { name: "Test Customer", phone: "0000000000" }],
    ["contacts/contact-2", { name: "Another Customer", phone: "0000000001" }]
  ]);

  const users = new Map([
    ["customer-1", {
      uid: "customer-1",
      disabled: false,
      emailVerified: false,
      customClaims: {}
    }],
    ["manager-1", {
      uid: "manager-1",
      disabled: false,
      customClaims: { role: "manager" }
    }]
  ]);

  const calls = [];
  const auditEvents = [];
  const fail = {};
  let transactionCount = 0;
  let failCommitNumber = 0;

  function makeRef(collection, id) {
    const path = `${collection}/${id}`;
    return {
      id,
      path,
      async get() {
        const data = documents.get(path);
        return {
          exists: Boolean(data),
          data: () => data ? { ...data } : undefined
        };
      }
    };
  }

  const db = {
    collection(name) {
      return {
        doc(id) {
          return makeRef(name, id || `generated-${documents.size}`);
        }
      };
    },

    async runTransaction(callback) {
      transactionCount++;
      const operations = [];

      const transaction = {
        async get(ref) {
          const data = documents.get(ref.path);
          return {
            exists: Boolean(data),
            data: () => data ? { ...data } : undefined
          };
        },
        create(ref, data) {
          operations.push({ type: "create", path: ref.path, data });
        },
        update(ref, data) {
          operations.push({ type: "update", path: ref.path, data });
        },
        set(ref, data) {
          operations.push({ type: "set", path: ref.path, data });
        }
      };

      const result = await callback(transaction);

      if (failCommitNumber === transactionCount) {
        throw Object.assign(new Error("Injected transaction failure"), {
          code: "firestore/unavailable"
        });
      }

      for (const operation of operations) {
        const exists = documents.has(operation.path);

        if (operation.type === "create" && exists) {
          throw new Error("DOCUMENT_ALREADY_EXISTS");
        }

        if (operation.type === "update" && !exists) {
          throw new Error("DOCUMENT_NOT_FOUND");
        }

        if (operation.type === "create" || operation.type === "set") {
          documents.set(operation.path, { ...operation.data });
        } else {
          documents.set(operation.path, {
            ...documents.get(operation.path),
            ...operation.data
          });
        }
      }

      return result;
    }
  };

  const adminAuth = {
    async getUser(uid) {
      calls.push("getUser");
      const user = users.get(uid);
      if (!user) {
        throw Object.assign(new Error("User not found"), {
          code: "auth/user-not-found"
        });
      }
      return { ...user, customClaims: { ...user.customClaims } };
    },

    async setCustomUserClaims(uid, claims) {
      calls.push("setCustomUserClaims");
      users.get(uid).customClaims = { ...claims };
    },

    async revokeRefreshTokens() {
      calls.push("revokeRefreshTokens");
      if (fail.revokeRefreshTokens) throw fail.revokeRefreshTokens;
    },

    async updateUser(uid, changes) {
      calls.push("updateUser");
      if (fail.updateUser) throw fail.updateUser;
      Object.assign(users.get(uid), changes);
    }
  };

  const activityAudit = {
    writeInTransaction(transaction, event) {
      if (fail.audit) throw fail.audit;
      auditEvents.push(event);
      transaction.set(
        db.collection("activityAuditLogs").doc(`audit-${auditEvents.length}`),
        { eventType: event.eventType, actorUid: event.actor.uid }
      );
    }
  };

  const service = createCustomerAccountLinking({
    db,
    adminAuth,
    activityAudit,
    serverTimestamp: () => ({ mockTimestamp: true })
  });

  return {
    service,
    adminAuth,
    fail,
    documents,
    users,
    calls,
    auditEvents,
    setFailCommitNumber(value) {
      failCommitNumber = value;
    }
  };
}

const owner = { uid: "owner-1", role: "owner" };

test("Owner links an authenticated UID to an existing contact", async () => {
  const h = makeHarness();

  const result = await h.service.link({
    actor: owner,
    uid: "customer-1",
    contactId: "contact-1"
  });

  assert.deepEqual(result, {
    changed: true,
    uid: "customer-1",
    contactId: "contact-1",
    status: "active"
  });

  assert.equal(
    h.documents.get("contacts/contact-1").customerUid,
    "customer-1"
  );
  assert.equal(
    h.documents.get("customerAccountLinks/customer-1").status,
    "active"
  );
  assert.equal(h.users.get("customer-1").customClaims.role, "customer");
  assert.deepEqual(h.auditEvents.map(x => x.eventType), [
    "customer.account.link_reserved",
    "customer.account.link_activated"
  ]);
});

test("Non-owner cannot create a customer link", async () => {
  const h = makeHarness();

  await assert.rejects(
    h.service.link({
      actor: { uid: "manager-1", role: "manager" },
      uid: "customer-1",
      contactId: "contact-1"
    }),
    { code: "CUSTOMER_LINK_OWNER_REQUIRED" }
  );

  assert.equal(h.documents.has("customerAccountLinks/customer-1"), false);
  assert.deepEqual(h.calls, []);
});

test("Missing UID and contact are rejected", async () => {
  const h = makeHarness();

  await assert.rejects(
    h.service.link({ actor: owner, uid: "../bad", contactId: "contact-1" }),
    { code: "CUSTOMER_LINK_UID_INVALID" }
  );

  await assert.rejects(
    h.service.link({ actor: owner, uid: "customer-1", contactId: "missing" }),
    { code: "CUSTOMER_LINK_CONTACT_NOT_FOUND" }
  );
});

test("A contact cannot be linked to a second UID", async () => {
  const h = makeHarness();

  await h.service.link({
    actor: owner,
    uid: "customer-1",
    contactId: "contact-1"
  });

  h.users.set("customer-2", {
    uid: "customer-2",
    disabled: false,
    customClaims: {}
  });

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-2",
      contactId: "contact-1"
    }),
    { code: "CUSTOMER_LINK_CONTACT_ALREADY_LINKED" }
  );
});

test("A UID cannot be linked to a second contact", async () => {
  const h = makeHarness();

  await h.service.link({
    actor: owner,
    uid: "customer-1",
    contactId: "contact-1"
  });

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-1",
      contactId: "contact-2"
    }),
    { code: "CUSTOMER_LINK_ALREADY_LINKED" }
  );
});

test("Repeated identical linking is idempotent", async () => {
  const h = makeHarness();

  await h.service.link({
    actor: owner,
    uid: "customer-1",
    contactId: "contact-1"
  });

  const result = await h.service.link({
    actor: owner,
    uid: "customer-1",
    contactId: "contact-1"
  });

  assert.equal(result.changed, false);
  assert.equal(h.auditEvents.length, 2);
});

test("Disabled accounts and non-customer roles are rejected", async () => {
  const h = makeHarness();

  h.users.get("customer-1").disabled = true;

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-1",
      contactId: "contact-1"
    }),
    { code: "CUSTOMER_LINK_TARGET_DISABLED" }
  );

  h.users.get("customer-1").disabled = false;
  h.users.get("customer-1").customClaims = { role: "employee" };

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-1",
      contactId: "contact-1"
    }),
    { code: "CUSTOMER_LINK_ROLE_NOT_ELIGIBLE" }
  );
});

test("Pending link can be safely retried after activation transaction failure", async () => {
  const h = makeHarness();
  h.setFailCommitNumber(2);

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-1",
      contactId: "contact-1"
    })
  );

  assert.equal(
    h.documents.get("customerAccountLinks/customer-1").status,
    "pending_claim"
  );
  assert.equal(h.documents.get("contacts/contact-1").customerUid, undefined);
  assert.equal(h.users.get("customer-1").customClaims.role, "customer");

  h.setFailCommitNumber(0);

  const result = await h.service.link({
    actor: owner,
    uid: "customer-1",
    contactId: "contact-1"
  });

  assert.equal(result.status, "active");
  assert.equal(
    h.documents.get("customerAccountLinks/customer-1").status,
    "active"
  );
  assert.equal(
    h.documents.get("contacts/contact-1").customerUid,
    "customer-1"
  );
});

test("Audit failure prevents customer link reservation", async () => {
  const h = makeHarness();
  h.fail.audit = Object.assign(
    new Error("Injected audit failure"),
    { code: "AUDIT_WRITE_FAILED" }
  );

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-1",
      contactId: "contact-1"
    }),
    { code: "AUDIT_WRITE_FAILED" }
  );

  assert.equal(
    h.documents.has("customerAccountLinks/customer-1"),
    false
  );
  assert.equal(
    h.documents.get("contacts/contact-1").customerUid,
    undefined
  );
  assert.equal(
    h.users.get("customer-1").customClaims.role,
    undefined
  );
  assert.deepEqual(h.calls, ["getUser"]);
  assert.equal(h.auditEvents.length, 0);
});

test("Session revocation failure disables the account and leaves link pending", async () => {
  const h = makeHarness();
  h.fail.revokeRefreshTokens = Object.assign(
    new Error("Injected revocation failure"),
    { code: "auth/internal-error" }
  );

  await assert.rejects(
    h.service.link({
      actor: owner,
      uid: "customer-1",
      contactId: "contact-1"
    }),
    { code: "CUSTOMER_LINK_SESSION_REVOCATION_FAILED" }
  );

  assert.equal(h.users.get("customer-1").disabled, true);
  assert.equal(h.users.get("customer-1").customClaims.role, "customer");
  assert.equal(
    h.documents.get("customerAccountLinks/customer-1").status,
    "pending_claim"
  );
  assert.equal(h.documents.get("contacts/contact-1").customerUid, undefined);
  assert.ok(h.calls.includes("updateUser"));
});
