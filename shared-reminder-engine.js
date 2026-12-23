"use strict";

const COLLECTION = "sharedReminders";

function clean(value, max = 2000) {
  return String(value ?? "").trim().slice(0, max);
}

function createSharedReminderEngine({
  db,
  serverTimestamp = () => new Date(),
  timestampFromDate = date => date,
  clock = () => Date.now()
} = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("REMINDER_DATABASE_REQUIRED");
  }

  const reminders = db.collection(COLLECTION);

  function actorOf(actor) {
    const uid = clean(actor?.uid, 128);
    const role = clean(actor?.role, 30);
    if (!uid || !["owner", "manager"].includes(role)) {
      throw new Error("REMINDER_ACCESS_DENIED");
    }
    return { uid, role };
  }

  function validId(id) {
    const value = clean(id, 128);
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error("REMINDER_INVALID_ID");
    }
    return value;
  }

  function validDueAt(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= clock()) {
      throw new Error("REMINDER_INVALID_DUE_DATE");
    }
    return timestampFromDate(date);
  }

  function historyRef(ref) {
    return ref.collection("history").doc();
  }

  function historyRecord(actor, action, details = {}) {
    return {
      actorUid: actor.uid,
      actorRole: actor.role,
      action,
      details,
      createdAt: serverTimestamp()
    };
  }

  async function create({ actor, title, description = "", dueAt } = {}) {
    const user = actorOf(actor);
    const safeTitle = clean(title, 180);
    const safeDescription = clean(description, 4000);

    if (!safeTitle) throw new Error("REMINDER_TITLE_REQUIRED");

    const due = validDueAt(dueAt);
    const ref = reminders.doc();

    const record = {
      title: safeTitle,
      description: safeDescription,
      dueAt: due,
      status: "pending",
      notifiedAt: null,
      createdBy: user.uid,
      createdByRole: user.role,
      createdAt: serverTimestamp(),
      updatedBy: user.uid,
      updatedAt: serverTimestamp(),
      completedBy: null,
      completedAt: null,
      deletedAt: null
    };

    const batch = db.batch();
    batch.create(ref, record);
    batch.set(historyRef(ref), historyRecord(user, "created", {
      title: safeTitle,
      dueAt: due
    }));
    await batch.commit();

    return { id: ref.id, ...record };
  }

  async function list({ actor, limit = 100 } = {}) {
    actorOf(actor);
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));
    const snapshot = await reminders.orderBy("dueAt", "asc").limit(safeLimit).get();

    return snapshot.docs
      .filter(doc => doc.data().status !== "deleted")
      .map(doc => ({ id: doc.id, ...doc.data() }));
  }

  async function update({
    actor, id, title, description = "", dueAt
  } = {}) {
    const user = actorOf(actor);
    const ref = reminders.doc(validId(id));
    const snapshot = await ref.get();

    if (!snapshot.exists) throw new Error("REMINDER_NOT_FOUND");

    const old = snapshot.data();
    if (old.status === "completed" || old.status === "deleted") {
      throw new Error("REMINDER_NOT_EDITABLE");
    }

    const safeTitle = clean(title, 180);
    const safeDescription = clean(description, 4000);
    if (!safeTitle) throw new Error("REMINDER_TITLE_REQUIRED");

    const due = validDueAt(dueAt);
    const patch = {
      title: safeTitle,
      description: safeDescription,
      dueAt: due,
      notifiedAt: null,
      updatedBy: user.uid,
      updatedAt: serverTimestamp()
    };

    const batch = db.batch();
    batch.update(ref, patch);
    batch.set(historyRef(ref), historyRecord(user, "updated", {
      title: safeTitle,
      dueAt: due
    }));
    await batch.commit();

    return { id: ref.id, ...old, ...patch };
  }

  async function complete({ actor, id } = {}) {
    const user = actorOf(actor);
    const ref = reminders.doc(validId(id));
    const snapshot = await ref.get();

    if (!snapshot.exists) throw new Error("REMINDER_NOT_FOUND");

    const old = snapshot.data();
    if (old.status === "deleted") throw new Error("REMINDER_NOT_FOUND");
    if (old.status === "completed") {
      return { id: ref.id, ...old, alreadyCompleted: true };
    }

    const patch = {
      status: "completed",
      completedBy: user.uid,
      completedByRole: user.role,
      completedAt: serverTimestamp(),
      updatedBy: user.uid,
      updatedAt: serverTimestamp()
    };

    const batch = db.batch();
    batch.update(ref, patch);
    batch.set(historyRef(ref), historyRecord(user, "completed"));
    await batch.commit();

    return { id: ref.id, ...old, ...patch };
  }

  async function remove({ actor, id } = {}) {
    const user = actorOf(actor);
    const ref = reminders.doc(validId(id));
    const snapshot = await ref.get();

    if (!snapshot.exists || snapshot.data().status === "deleted") {
      throw new Error("REMINDER_NOT_FOUND");
    }

    const patch = {
      status: "deleted",
      deletedBy: user.uid,
      deletedByRole: user.role,
      deletedAt: serverTimestamp(),
      updatedBy: user.uid,
      updatedAt: serverTimestamp()
    };

    const batch = db.batch();
    batch.update(ref, patch);
    batch.set(historyRef(ref), historyRecord(user, "deleted"));
    await batch.commit();

    return { id: ref.id, deleted: true };
  }

  async function listHistory({ actor, id, limit = 50 } = {}) {
    actorOf(actor);
    const ref = reminders.doc(validId(id));
    const parent = await ref.get();
    if (!parent.exists) throw new Error("REMINDER_NOT_FOUND");

    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
    const snapshot = await ref.collection("history")
      .orderBy("createdAt", "desc")
      .limit(safeLimit)
      .get();

    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  }

  async function listDue() {
    const now = timestampFromDate(new Date(clock()));
    const snapshot = await reminders
      .where("status", "==", "pending")
      .where("dueAt", "<=", now)
      .limit(100)
      .get();

    return snapshot.docs
      .filter(doc => !doc.data().notifiedAt)
      .map(doc => ({ id: doc.id, ...doc.data() }));
  }

  async function markNotified(id) {
    const ref = reminders.doc(validId(id));

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return false;

      const data = snapshot.data();
      if (data.status !== "pending" || data.notifiedAt) return false;

      transaction.update(ref, { notifiedAt: serverTimestamp() });
      return true;
    });
  }

  return Object.freeze({
    create,
    list,
    update,
    complete,
    remove,
    listHistory,
    listDue,
    markNotified
  });
}

module.exports = { COLLECTION, createSharedReminderEngine };
