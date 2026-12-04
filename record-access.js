"use strict";

const ROLES = new Set(["owner", "manager", "employee", "customer"]);

function makeError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function normalizeActor(actor) {
    if (!actor || typeof actor !== "object" || Array.isArray(actor)) {
        throw makeError("RECORD_ACCESS_ACTOR_REQUIRED");
    }

    const uid = typeof actor.uid === "string" ? actor.uid.trim() : "";
    const role = typeof actor.role === "string" ? actor.role.trim().toLowerCase() : "";

    if (!uid || uid.length > 128) {
        throw makeError("RECORD_ACCESS_ACTOR_UID_INVALID");
    }

    if (!ROLES.has(role)) {
        throw makeError("RECORD_ACCESS_ACTOR_ROLE_INVALID");
    }

    return { uid, role };
}

function canAccessRecord(record, actor, options = {}) {
    const trustedActor = normalizeActor(actor);

    if (!record || typeof record !== "object" || Array.isArray(record)) {
        return false;
    }

    if (trustedActor.role === "owner") {
        return true;
    }

    if (trustedActor.role === "manager") {
        return options.managerCanViewAll === true;
    }

    if (trustedActor.role === "employee") {
        return record.assignedToUid === trustedActor.uid;
    }

    if (trustedActor.role === "customer") {
        return record.customerUid === trustedActor.uid;
    }

    return false;
}

function applyRecordQueryScope(query, actor, options = {}) {
    const trustedActor = normalizeActor(actor);

    if (!query || typeof query.where !== "function") {
        throw makeError("RECORD_ACCESS_QUERY_INVALID");
    }

    if (trustedActor.role === "owner") {
        return query;
    }

    if (trustedActor.role === "manager") {
        if (options.managerCanViewAll === true) {
            return query;
        }
        throw makeError("RECORD_ACCESS_MANAGER_SCOPE_NOT_GRANTED");
    }

    if (trustedActor.role === "employee") {
        return query.where("assignedToUid", "==", trustedActor.uid);
    }

    if (trustedActor.role === "customer") {
        return query.where("customerUid", "==", trustedActor.uid);
    }

    throw makeError("RECORD_ACCESS_DENIED");
}

module.exports = {
    normalizeActor,
    canAccessRecord,
    applyRecordQueryScope
};
