"use strict";

const { normalizeActor } = require("./record-access");

const MODULE_COLLECTIONS = Object.freeze({
  appointments: "appointments"
});

function makeError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function createRecordAssignment({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp,
  authorizeModuleAction
} = {}) {
  if (!db || typeof db.runTransaction !== "function" ||
      typeof db.collection !== "function") {
    throw makeError("ASSIGNMENT_DATABASE_REQUIRED");
  }

  if (!adminAuth || typeof adminAuth.getUser !== "function") {
    throw makeError("ASSIGNMENT_AUTH_REQUIRED");
  }

  if (!activityAudit ||
      typeof activityAudit.writeInTransaction !== "function") {
    throw makeError("ASSIGNMENT_AUDIT_REQUIRED");
  }

  if (typeof serverTimestamp !== "function") {
    throw makeError("ASSIGNMENT_TIMESTAMP_REQUIRED");
  }

  if (typeof authorizeModuleAction !== "function") {
    throw makeError("ASSIGNMENT_AUTHORIZER_REQUIRED");
  }

  async function assign({
    actor,
    module,
    recordId,
    employeeUid
  } = {}) {
    const trustedActor = normalizeActor(actor);

    if (!["owner", "manager"].includes(trustedActor.role)) {
      throw makeError("ASSIGNMENT_ACTOR_FORBIDDEN");
    }

    if (typeof module !== "string" ||
        !Object.prototype.hasOwnProperty.call(MODULE_COLLECTIONS, module)) {
      throw makeError("ASSIGNMENT_MODULE_NOT_ALLOWED");
    }

    let authorized = false;
    try {
      authorized = authorizeModuleAction(
        module,
        trustedActor,
        "manage"
      ) === true;
    } catch {
      authorized = false;
    }

    if (!authorized) {
      throw makeError("ASSIGNMENT_MODULE_PERMISSION_DENIED");
    }

    if (typeof recordId !== "string" ||
        !recordId.trim() ||
        recordId.trim().length > 128) {
      throw makeError("ASSIGNMENT_RECORD_ID_INVALID");
    }

    if (typeof employeeUid !== "string" ||
        !employeeUid.trim() ||
        employeeUid.trim().length > 128) {
      throw makeError("ASSIGNMENT_EMPLOYEE_UID_INVALID");
    }

    const targetUid = employeeUid.trim();

    let target;
    try {
      target = await adminAuth.getUser(targetUid);
    } catch (error) {
      if (error && error.code === "auth/user-not-found") {
        throw makeError("ASSIGNMENT_EMPLOYEE_NOT_FOUND");
      }
      throw error;
    }

    if (!target || target.uid !== targetUid) {
      throw makeError("ASSIGNMENT_TARGET_INVALID");
    }

    const claims = target.customClaims || {};
    if (
      claims.owner === true ||
      claims.admin === true ||
      claims.role === "owner" ||
      claims.role === "admin" ||
      claims.role !== "employee"
    ) {
      throw makeError("ASSIGNMENT_TARGET_NOT_EMPLOYEE");
    }

    if (target.disabled !== false) {
      throw makeError("ASSIGNMENT_TARGET_DISABLED");
    }

    const collection = MODULE_COLLECTIONS[module];
    const recordRef = db.collection(collection).doc(recordId.trim());

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(recordRef);

      if (!snapshot.exists) {
        throw makeError("ASSIGNMENT_RECORD_NOT_FOUND");
      }

      const current = snapshot.data() || {};

      if (current.assignedToUid === targetUid) {
        return {
          changed: false,
          recordId: recordRef.id,
          assignedToUid: targetUid
        };
      }

      transaction.update(recordRef, {
        assignedToUid: targetUid,
        assignedByUid: trustedActor.uid,
        assignedAt: serverTimestamp()
      });

      activityAudit.writeInTransaction(transaction, {
        actor: trustedActor,
        eventType: "record.assigned",
        module,
        recordId: recordRef.id,
        result: "success",
        metadata: {
          assignedToUid: targetUid,
          previousAssignedToUid:
            typeof current.assignedToUid === "string"
              ? current.assignedToUid
              : ""
        }
      });

      return {
        changed: true,
        recordId: recordRef.id,
        assignedToUid: targetUid,
        assignedByUid: trustedActor.uid
      };
    });
  }

  return { assign };
}

module.exports = {
  MODULE_COLLECTIONS,
  createRecordAssignment
};
