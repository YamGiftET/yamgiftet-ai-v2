"use strict";

const assert = require("node:assert/strict");
const { createRecordAssignment } = require("./record-assignment");

async function main() {
  const records = {
    "appointment-1": {
      customerUid: "customer-1",
      createdByUid: "employee-2",
      assignedToUid: "employee-old"
    }
  };

  const writes = [];
  const audits = [];
  let authCalls = 0;
  let managerManageAllowed = true;

  const fakeDb = {
    collection(name) {
      return {
        doc(id) {
          return { id, collection: name };
        }
      };
    },
    async runTransaction(callback) {
      const transaction = {
        async get(ref) {
          const data = records[ref.id];
          return {
            exists: Boolean(data),
            data: () => data
          };
        },
        update(ref, fields) {
          writes.push({ ref, fields });
          Object.assign(records[ref.id], fields);
        }
      };
      return callback(transaction);
    }
  };

  const users = {
    "employee-1": {
      uid: "employee-1",
      customClaims: { role: "employee" },
      disabled: false
    },
    "employee-2": {
      uid: "employee-2",
      customClaims: { role: "employee" },
      disabled: false
    },
    "employee-disabled": {
      uid: "employee-disabled",
      customClaims: { role: "employee" },
      disabled: true
    },
    "manager-2": {
      uid: "manager-2",
      customClaims: { role: "manager" },
      disabled: false
    },
    "owner-2": {
      uid: "owner-2",
      customClaims: { role: "owner", owner: true },
      disabled: false
    }
  };

  const fakeAuth = {
    async getUser(uid) {
      authCalls++;
      if (!users[uid]) {
        const error = new Error("User not found");
        error.code = "auth/user-not-found";
        throw error;
      }
      return users[uid];
    }
  };

  const fakeAudit = {
    writeInTransaction(transaction, event) {
      audits.push(event);
      return { id: "audit-1" };
    }
  };

  const assignment = createRecordAssignment({
    db: fakeDb,
    adminAuth: fakeAuth,
    activityAudit: fakeAudit,
    serverTimestamp: () => "SERVER_TIMESTAMP",
    authorizeModuleAction(module, actor, action) {
      if (module !== "appointments" || action !== "manage") return false;
      if (actor.role === "owner") return true;
      return actor.role === "manager" && managerManageAllowed;
    }
  });

  const ownerResult = await assignment.assign({
    actor: { uid: "owner-1", role: "owner" },
    module: "appointments",
    recordId: "appointment-1",
    employeeUid: "employee-1"
  });

  assert.equal(ownerResult.changed, true);
  assert.equal(records["appointment-1"].assignedToUid, "employee-1");
  assert.equal(records["appointment-1"].assignedByUid, "owner-1");
  assert.equal(records["appointment-1"].assignedAt, "SERVER_TIMESTAMP");
  assert.equal(records["appointment-1"].customerUid, "customer-1");
  assert.equal(records["appointment-1"].createdByUid, "employee-2");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].eventType, "record.assigned");
  assert.equal(audits[0].actor.uid, "owner-1");
  assert.equal(audits[0].metadata.assignedToUid, "employee-1");
  console.log("PASS: owner assignment and audit");

  const writesBeforeRepeat = writes.length;
  const auditsBeforeRepeat = audits.length;

  const repeated = await assignment.assign({
    actor: { uid: "owner-1", role: "owner" },
    module: "appointments",
    recordId: "appointment-1",
    employeeUid: "employee-1"
  });

  assert.equal(repeated.changed, false);
  assert.equal(writes.length, writesBeforeRepeat);
  assert.equal(audits.length, auditsBeforeRepeat);
  console.log("PASS: repeated assignment is idempotent");

  await assignment.assign({
    actor: { uid: "manager-1", role: "manager" },
    module: "appointments",
    recordId: "appointment-1",
    employeeUid: "employee-2"
  });
  assert.equal(records["appointment-1"].assignedToUid, "employee-2");
  console.log("PASS: manager assignment with explicit manage permission");

  managerManageAllowed = false;
  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "manager-1", role: "manager" },
      module: "appointments",
      recordId: "appointment-1",
      employeeUid: "employee-1"
    }),
    { code: "ASSIGNMENT_MODULE_PERMISSION_DENIED" }
  );
  console.log("PASS: manager denied without manage permission");

  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "employee-1", role: "employee" },
      module: "appointments",
      recordId: "appointment-1",
      employeeUid: "employee-1"
    }),
    { code: "ASSIGNMENT_ACTOR_FORBIDDEN" }
  );
  console.log("PASS: employee cannot assign");

  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "owner-1", role: "owner" },
      module: "orders",
      recordId: "appointment-1",
      employeeUid: "employee-1"
    }),
    { code: "ASSIGNMENT_MODULE_NOT_ALLOWED" }
  );
  console.log("PASS: unapproved module rejected");

  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "owner-1", role: "owner" },
      module: "appointments",
      recordId: "appointment-1",
      employeeUid: "manager-2"
    }),
    { code: "ASSIGNMENT_TARGET_NOT_EMPLOYEE" }
  );
  console.log("PASS: non-employee target rejected");

  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "owner-1", role: "owner" },
      module: "appointments",
      recordId: "appointment-1",
      employeeUid: "employee-disabled"
    }),
    { code: "ASSIGNMENT_TARGET_DISABLED" }
  );
  console.log("PASS: disabled employee rejected");

  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "owner-1", role: "owner" },
      module: "appointments",
      recordId: "appointment-1",
      employeeUid: "missing-user"
    }),
    { code: "ASSIGNMENT_EMPLOYEE_NOT_FOUND" }
  );
  console.log("PASS: missing employee rejected");

  await assert.rejects(
    () => assignment.assign({
      actor: { uid: "owner-1", role: "owner" },
      module: "appointments",
      recordId: "missing-record",
      employeeUid: "employee-1"
    }),
    { code: "ASSIGNMENT_RECORD_NOT_FOUND" }
  );
  console.log("PASS: missing appointment rejected");

  console.log("ALL RECORD ASSIGNMENT TESTS PASSED");
}

main().catch(error => {
  console.error("RECORD ASSIGNMENT TEST FAILED:", error);
  process.exitCode = 1;
});
