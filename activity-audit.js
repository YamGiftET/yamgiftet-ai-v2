"use strict";

const COLLECTION = "activityAuditLogs";
const ROLES = new Set(["owner", "manager", "employee", "customer", "system"]);
const RESULTS = new Set(["success", "denied", "failed"]);
const SENSITIVE_KEY =
  /(password|token|secret|authorization|cookie|email|phone|address|private.?key)/i;

function cleanText(value, max = 160) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function sanitizeMetadata(input) {
  if (input == null) return {};

  if (
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  ) {
    throw new Error("AUDIT_METADATA_MUST_BE_PLAIN_OBJECT");
  }

  const output = {};
  const entries = Object.entries(input);

  if (entries.length > 20) {
    throw new Error("AUDIT_METADATA_TOO_LARGE");
  }

  for (const [rawKey, value] of entries) {
    const key = cleanText(rawKey, 50);
    if (!key || SENSITIVE_KEY.test(key)) continue;

    if (
      value === null ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      output[key] = value;
    } else if (typeof value === "string") {
      output[key] = value.slice(0, 200);
    } else if (Array.isArray(value)) {
      if (value.length > 10) {
        throw new Error("AUDIT_METADATA_ARRAY_TOO_LARGE");
      }

      output[key] = value.map(item => {
        if (
          item === null ||
          typeof item === "boolean" ||
          (typeof item === "number" && Number.isFinite(item))
        ) return item;

        if (typeof item === "string") return item.slice(0, 100);
        throw new Error("AUDIT_METADATA_VALUE_INVALID");
      });
    } else {
      throw new Error("AUDIT_METADATA_VALUE_INVALID");
    }
  }

  return output;
}

function createActivityAudit({ db, clock = () => new Date() } = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("AUDIT_DATABASE_REQUIRED");
  }

  function buildEntry({
    actor,
    eventType,
    module,
    recordId = null,
    result = "success",
    metadata = {}
  } = {}) {
    const uid = cleanText(actor && actor.uid, 128);
    const role = cleanText(actor && actor.role, 20).toLowerCase();
    const event = cleanText(eventType, 80);
    const moduleName = cleanText(module, 80);

    if (!uid) throw new Error("AUDIT_ACTOR_UID_REQUIRED");
    if (!ROLES.has(role)) throw new Error("AUDIT_ACTOR_ROLE_INVALID");
    if (!/^[a-zA-Z0-9._:-]+$/.test(event)) {
      throw new Error("AUDIT_EVENT_TYPE_INVALID");
    }
    if (!/^[a-zA-Z0-9._:-]+$/.test(moduleName)) {
      throw new Error("AUDIT_MODULE_INVALID");
    }
    if (!RESULTS.has(result)) {
      throw new Error("AUDIT_RESULT_INVALID");
    }

    const safeRecordId =
      recordId == null ? null : cleanText(recordId, 128);

    if (recordId != null && !safeRecordId) {
      throw new Error("AUDIT_RECORD_ID_INVALID");
    }

    const timestamp = clock();

    if (
      !(timestamp instanceof Date) ||
      !Number.isFinite(timestamp.getTime())
    ) {
      throw new Error("AUDIT_CLOCK_INVALID");
    }

    return {
      actorUid: uid,
      actorRole: role,
      eventType: event,
      module: moduleName,
      recordId: safeRecordId,
      result,
      metadata: sanitizeMetadata(metadata),
      createdAt: timestamp.toISOString()
    };
  }

  return {
    async write(event) {
      const entry = buildEntry(event);
      const ref = await db.collection(COLLECTION).add(entry);
      return { id: ref.id, entry };
    },

    writeInTransaction(transaction, event) {
      if (!transaction || typeof transaction.set !== "function") {
        throw new Error("AUDIT_TRANSACTION_REQUIRED");
      }

      const entry = buildEntry(event);
      const ref = db.collection(COLLECTION).doc();

      transaction.set(ref, entry);

      return { id: ref.id, entry };
    }
  };
}

module.exports = {
  COLLECTION,
  createActivityAudit,
  sanitizeMetadata
};
