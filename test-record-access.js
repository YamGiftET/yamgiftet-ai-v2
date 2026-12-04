"use strict";

const assert = require("node:assert/strict");
const {
    normalizeActor,
    canAccessRecord,
    applyRecordQueryScope
} = require("./record-access");

function fakeQuery() {
    return {
        filters: [],
        where(field, operator, value) {
            this.filters.push({ field, operator, value });
            return this;
        }
    };
}

// Trusted actor validation
assert.deepEqual(
    normalizeActor({ uid: "owner-1", role: "owner" }),
    { uid: "owner-1", role: "owner" }
);
assert.throws(
    () => normalizeActor(null),
    { code: "RECORD_ACCESS_ACTOR_REQUIRED" }
);
assert.throws(
    () => normalizeActor({ uid: "", role: "owner" }),
    { code: "RECORD_ACCESS_ACTOR_UID_INVALID" }
);
assert.throws(
    () => normalizeActor({ uid: "u1", role: "guest" }),
    { code: "RECORD_ACCESS_ACTOR_ROLE_INVALID" }
);

// Individual record access
const record = {
    customerUid: "customer-1",
    assignedToUid: "employee-1",
    createdByUid: "manager-1"
};

assert.equal(canAccessRecord(record, { uid: "owner-1", role: "owner" }), true);
assert.equal(canAccessRecord(record, { uid: "manager-1", role: "manager" }), false);
assert.equal(
    canAccessRecord(record, { uid: "manager-1", role: "manager" }, {
        managerCanViewAll: true
    }),
    true
);
assert.equal(canAccessRecord(record, { uid: "employee-1", role: "employee" }), true);
assert.equal(canAccessRecord(record, { uid: "employee-2", role: "employee" }), false);
assert.equal(canAccessRecord(record, { uid: "customer-1", role: "customer" }), true);
assert.equal(canAccessRecord(record, { uid: "customer-2", role: "customer" }), false);

// Creator metadata must not grant ownership or assignment access
assert.equal(
    canAccessRecord(
        { createdByUid: "employee-1" },
        { uid: "employee-1", role: "employee" }
    ),
    false
);
assert.equal(
    canAccessRecord(
        { createdByUid: "customer-1" },
        { uid: "customer-1", role: "customer" }
    ),
    false
);

// Legacy records without ownership/assignment are denied
assert.equal(canAccessRecord({}, { uid: "employee-1", role: "employee" }), false);
assert.equal(canAccessRecord({}, { uid: "customer-1", role: "customer" }), false);
assert.equal(canAccessRecord(null, { uid: "owner-1", role: "owner" }), false);

// Query-level scoping
const ownerQuery = fakeQuery();
assert.equal(
    applyRecordQueryScope(ownerQuery, { uid: "owner-1", role: "owner" }),
    ownerQuery
);
assert.equal(ownerQuery.filters.length, 0);

const employeeQuery = fakeQuery();
applyRecordQueryScope(employeeQuery, { uid: "employee-1", role: "employee" });
assert.deepEqual(employeeQuery.filters, [
    { field: "assignedToUid", operator: "==", value: "employee-1" }
]);

const customerQuery = fakeQuery();
applyRecordQueryScope(customerQuery, { uid: "customer-1", role: "customer" });
assert.deepEqual(customerQuery.filters, [
    { field: "customerUid", operator: "==", value: "customer-1" }
]);

assert.throws(
    () => applyRecordQueryScope(fakeQuery(), { uid: "manager-1", role: "manager" }),
    { code: "RECORD_ACCESS_MANAGER_SCOPE_NOT_GRANTED" }
);

const managerQuery = fakeQuery();
assert.equal(
    applyRecordQueryScope(managerQuery, { uid: "manager-1", role: "manager" }, {
        managerCanViewAll: true
    }),
    managerQuery
);
assert.equal(managerQuery.filters.length, 0);

assert.throws(
    () => applyRecordQueryScope({}, { uid: "owner-1", role: "owner" }),
    { code: "RECORD_ACCESS_QUERY_INVALID" }
);

console.log("PASS: actor validation");
console.log("PASS: owner / manager / employee / customer record access");
console.log("PASS: createdByUid does not grant record access");
console.log("PASS: legacy records denied for employee and customer");
console.log("PASS: Firestore query scoping");
console.log("PASS: manager global access requires explicit permission");
console.log("ALL RECORD ACCESS TESTS PASSED");
