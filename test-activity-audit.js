"use strict";

const assert = require("node:assert/strict");
const {
  COLLECTION,
  createActivityAudit,
  sanitizeMetadata
} = require("./activity-audit");

async function main() {
  const saved = [];
  let nextId = 0;

  const fakeDb = {
    collection(name) {
      assert.equal(name, COLLECTION);

      return {
        async add(entry) {
          saved.push(entry);
          return { id: "fake-audit-" + (++nextId) };
        },
        doc() {
          return { id: "fake-audit-" + (++nextId) };
        }
      };
    }
  };

  const audit = createActivityAudit({
    db: fakeDb,
    clock: () => new Date("2026-11-26T10:00:00.000Z")
  });

  const created = await audit.write({
    actor: { uid: "staff-123", role: "owner" },
    eventType: "order.updated",
    module: "orders",
    recordId: "order-123",
    result: "success",
    metadata: {
      changedFields: ["status", "notes"],
      count: 2,
      email: "must-not-be-saved",
      phone: "must-not-be-saved",
      safeLabel: "controlled test"
    }
  });

  assert.equal(created.id, "fake-audit-1");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].actorUid, "staff-123");
  assert.equal(saved[0].actorRole, "owner");
  assert.equal(saved[0].metadata.safeLabel, "controlled test");
  assert.equal("email" in saved[0].metadata, false);
  assert.equal("phone" in saved[0].metadata, false);
  assert.equal(saved[0].createdAt, "2026-11-26T10:00:00.000Z");
  console.log("PASS: standard audit write and sensitive metadata filtering");

  await assert.rejects(
    () => audit.write({
      actor: { uid: "x", role: "unknown" },
      eventType: "order.updated",
      module: "orders"
    }),
    /AUDIT_ACTOR_ROLE_INVALID/
  );
  console.log("PASS: unknown role rejected");

  await assert.rejects(
    () => audit.write({
      actor: { uid: "x", role: "employee" },
      eventType: "bad event",
      module: "orders"
    }),
    /AUDIT_EVENT_TYPE_INVALID/
  );
  console.log("PASS: invalid event type rejected");

  await assert.rejects(
    () => audit.write({
      actor: { uid: "x", role: "employee" },
      eventType: "order.updated",
      module: "orders",
      result: "unknown"
    }),
    /AUDIT_RESULT_INVALID/
  );
  console.log("PASS: invalid result rejected");

  assert.deepEqual(
    sanitizeMetadata({ password: "hidden", count: 3 }),
    { count: 3 }
  );
  console.log("PASS: sensitive keys filtered");

  await assert.rejects(
    () => audit.write({
      actor: { uid: "x", role: "employee" },
      eventType: "order.updated",
      module: "orders",
      metadata: { nested: { secret: "value" } }
    }),
    /AUDIT_METADATA_VALUE_INVALID/
  );
  console.log("PASS: unsupported nested metadata rejected");

  const txWrites = [];
  const fakeTransaction = {
    set(ref, entry) {
      txWrites.push({ ref, entry });
    }
  };

  const txResult = audit.writeInTransaction(fakeTransaction, {
    actor: { uid: "staff-456", role: "manager" },
    eventType: "order.deleted",
    module: "orders",
    recordId: "order-456",
    metadata: { source: "unit-test" }
  });

  assert.equal(txResult.id, "fake-audit-2");
  assert.equal(txWrites.length, 1);
  assert.equal(txWrites[0].ref.id, txResult.id);
  assert.equal(txWrites[0].entry.actorUid, "staff-456");
  assert.equal(txWrites[0].entry.eventType, "order.deleted");
  console.log("PASS: audit entry staged inside transaction");

  const systemResult = await audit.write({
    actor: { uid: "system:ethiopian-report-scheduler", role: "system" },
    eventType: "report.period.closed",
    module: "financial-reports",
    recordId: "daily-test",
    metadata: { trigger: "scheduled-close" }
  });

  assert.equal(systemResult.entry.actorRole, "system");
  assert.equal(systemResult.entry.actorUid, "system:ethiopian-report-scheduler");
  console.log("PASS: system audit actor accepted");

  const systemTxResult = audit.writeInTransaction(fakeTransaction, {
    actor: { uid: "system:ethiopian-report-scheduler", role: "system" },
    eventType: "report.period.archived",
    module: "financial-reports",
    recordId: "monthly-test"
  });

  assert.equal(systemTxResult.entry.actorRole, "system");
  assert.equal(txWrites.length, 2);
  console.log("PASS: system audit actor accepted in transaction");

  assert.throws(
    () => audit.writeInTransaction(null, {
      actor: { uid: "x", role: "owner" },
      eventType: "order.deleted",
      module: "orders"
    }),
    /AUDIT_TRANSACTION_REQUIRED/
  );
  console.log("PASS: missing transaction rejected");

  assert.equal(saved.length, 2);
  console.log("PASS: rejected entries were not written");
  console.log("ALL ACTIVITY AUDIT TESTS PASSED");
}

main().catch(error => {
  console.error("ACTIVITY AUDIT TEST FAILED:", error.message);
  process.exitCode = 1;
});
