"use strict";

const crypto = require("crypto");

const NOTIFICATIONS_COLLECTION = "userNotifications";
const SETTINGS_COLLECTION = "userNotificationSettings";

const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  soundEnabled: true,
  mutedUntil: null,
  types: {
    communication: true,
    calls: true,
    appointments: true,
    tasks: true,
    orders: true,
    payments: true,
    inventory: true,
    reminders: true,
    system: true
  },
  updatedAt: null
});

function cleanUid(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeLimit(value, fallback = 50) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(100, Math.floor(number)));
}

function stableId(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function createNotificationEngine({
  db,
  serverTimestamp = () => new Date(),
  sendPush = null,
  clock = () => Date.now()
} = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("NOTIFICATION_DATABASE_REQUIRED");
  }

  const notifications = db.collection(NOTIFICATIONS_COLLECTION);
  const settings = db.collection(SETTINGS_COLLECTION);

  async function getSettings(uid) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("NOTIFICATION_UID_REQUIRED");

    const snap = await settings.doc(uid).get();
    const stored = snap.exists ? snap.data() || {} : {};

    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      types: {
        ...DEFAULT_SETTINGS.types,
        ...(stored.types || {})
      }
    };
  }

  async function createNotification({
    recipientUid,
    type,
    title,
    body,
    route = "/yamgiftet-ai-v2/notifications.html",
    sourceId = null,
    idempotencyKey = null,
    metadata = {}
  } = {}) {
    const uid = cleanUid(recipientUid);

    if (!uid) throw new Error("NOTIFICATION_RECIPIENT_REQUIRED");
    if (typeof type !== "string" || !/^[a-z][a-z0-9_-]{1,39}$/.test(type)) {
      throw new Error("NOTIFICATION_TYPE_INVALID");
    }
    if (typeof title !== "string" || !title.trim() || title.length > 120) {
      throw new Error("NOTIFICATION_TITLE_INVALID");
    }
    if (typeof body !== "string" || !body.trim() || body.length > 240) {
      throw new Error("NOTIFICATION_BODY_INVALID");
    }
    if (typeof route !== "string" || !route.startsWith("/") || route.startsWith("//")) {
      throw new Error("NOTIFICATION_ROUTE_INVALID");
    }
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      throw new Error("NOTIFICATION_METADATA_INVALID");
    }

    const settingsData = await getSettings(uid);
    const typeEnabled = settingsData.types[type] !== false;
    const pushEnabled = settingsData.enabled !== false && typeEnabled;

    const docId = idempotencyKey
      ? stableId(uid + ":" + String(idempotencyKey))
      : crypto.randomUUID();

    const ref = notifications.doc(docId);
    const existing = await ref.get();

    if (existing.exists) {
      return { created: false, duplicate: true, id: docId };
    }

    const record = {
      uid,
      type,
      title: title.trim(),
      body: body.trim(),
      route,
      sourceId: sourceId ? String(sourceId).slice(0, 160) : null,
      metadata,
      readAt: null,
      createdAt: serverTimestamp()
    };

    try {
      await ref.create(record);
    } catch (error) {
      const code = String(error?.code || "").toLowerCase();
      const message = String(error?.message || "").toLowerCase();
      const alreadyExists =
        code === "6" ||
        code === "already-exists" ||
        code === "already_exists" ||
        message.includes("already exists") ||
        message.includes("document_already_exists");

      if (alreadyExists) {
        return { created: false, duplicate: true, id: docId };
      }
      throw error;
    }

    const mutedUntil = Number(settingsData.mutedUntil || 0);
    const muted = mutedUntil > clock();

    let pushSent = false;
    let pushSkippedReason = null;

    if (!pushEnabled) {
      pushSkippedReason = "DISABLED";
    } else if (muted) {
      pushSkippedReason = "MUTED";
    } else if (typeof sendPush !== "function") {
      pushSkippedReason = "PUSH_UNAVAILABLE";
    } else {
      try {
        const pushResult = await sendPush({
          uid,
          notification: {
            id: docId,
            title: record.title,
            body: record.body,
            route: record.route,
            type: record.type
          },
          settings: settingsData,
          soundEnabled: settingsData.soundEnabled !== false
        });

        if (pushResult && Number(pushResult.sent) > 0) {
          pushSent = true;
        } else {
          pushSkippedReason =
            pushResult?.skipped || "NO_PUSH_DELIVERED";
        }
      } catch (_) {
        // Push failure must never undo a saved notification.
        pushSkippedReason = "PUSH_FAILED";
      }
    }

    return {
      created: true,
      id: docId,
      pushSent,
      pushSkippedReason
    };
  }

  async function createForRecipients({
    recipientUids,
    excludeUid = null,
    ...notification
  } = {}) {
    if (!Array.isArray(recipientUids)) {
      throw new Error("NOTIFICATION_RECIPIENTS_INVALID");
    }

    const excluded = cleanUid(excludeUid);
    const uniqueUids = [...new Set(recipientUids.map(cleanUid).filter(Boolean))]
      .filter(uid => uid !== excluded);

    const results = [];

    for (const uid of uniqueUids) {
      results.push(await createNotification({
        ...notification,
        recipientUid: uid,
        idempotencyKey: notification.idempotencyKey
          ? notification.idempotencyKey
          : null
      }));
    }

    return results;
  }

  async function listNotifications(uid, {
    limit = 50,
    unreadOnly = false,
    type = null
  } = {}) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("NOTIFICATION_UID_REQUIRED");

    const snapshot = await notifications
      .where("uid", "==", uid)
      .orderBy("createdAt", "desc")
      .get();

    return snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(item => item.trashedAt == null)
      .filter(item => !unreadOnly || item.readAt == null)
      .filter(item => !type || item.type === String(type))
      .slice(0, safeLimit(limit));
  }

  async function getUnreadCount(uid) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("NOTIFICATION_UID_REQUIRED");

    const snapshot = await notifications
      .where("uid", "==", uid)
      .get();

    return snapshot.docs.filter(doc => {
      const item = doc.data();
      return item.readAt == null && item.trashedAt == null;
    }).length;
  }

  async function markRead(uid, notificationId) {
    uid = cleanUid(uid);
    const id = cleanUid(notificationId);

    if (!uid || !id) throw new Error("NOTIFICATION_ID_REQUIRED");

    const ref = notifications.doc(id);
    const snap = await ref.get();

    if (!snap.exists || snap.data()?.uid !== uid) {
      return { updated: false, reason: "NOT_FOUND" };
    }

    if (snap.data()?.trashedAt != null) {
      return { updated: false, reason: "IN_TRASH" };
    }

    if (snap.data()?.readAt) {
      return { updated: false, alreadyRead: true };
    }

    await ref.update({ readAt: serverTimestamp() });
    return { updated: true };
  }

  async function markAllRead(uid) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("NOTIFICATION_UID_REQUIRED");

    const snapshot = await notifications
      .where("uid", "==", uid)
      .get();

    const activeUnread = snapshot.docs.filter(doc => {
      const item = doc.data();
      return item.readAt == null && item.trashedAt == null;
    }).slice(0, 400);

    if (!activeUnread.length) return { updated: 0 };

    const batch = db.batch();
    activeUnread.forEach(doc => {
      batch.update(doc.ref, { readAt: serverTimestamp() });
    });

    await batch.commit();
    return { updated: activeUnread.length };
  }


  async function listTrash(uid, limit = 50) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("NOTIFICATION_UID_REQUIRED");

    const snapshot = await notifications
      .where("uid", "==", uid)
      .get();

    const timestampValue = value => {
      if (value == null) return 0;
      if (typeof value.toMillis === "function") {
        const n = Number(value.toMillis());
        return Number.isFinite(n) ? n : 0;
      }
      if (typeof value.toDate === "function") {
        const n = value.toDate().getTime();
        return Number.isFinite(n) ? n : 0;
      }
      if (typeof value === "object") {
        const seconds = Number(value.seconds ?? value._seconds);
        if (Number.isFinite(seconds)) return seconds * 1000;
      }
      const n = new Date(value).getTime();
      return Number.isFinite(n) ? n : 0;
    };

    return snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(item => item.trashedAt != null)
      .sort((a, b) => timestampValue(b.trashedAt) - timestampValue(a.trashedAt))
      .slice(0, safeLimit(limit));
  }

  async function moveToTrash(uid, notificationId) {
    uid = cleanUid(uid);
    const id = cleanUid(notificationId);
    if (!uid || !id) throw new Error("NOTIFICATION_ID_REQUIRED");

    const ref = notifications.doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.uid !== uid) {
      return { updated: false, reason: "NOT_FOUND" };
    }
    if (snap.data()?.trashedAt != null) {
      return { updated: false, alreadyTrashed: true };
    }

    await ref.update({
      trashedAt: serverTimestamp(),
      readAt: snap.data()?.readAt || serverTimestamp()
    });
    return { updated: true };
  }

  async function restoreFromTrash(uid, notificationId) {
    uid = cleanUid(uid);
    const id = cleanUid(notificationId);
    if (!uid || !id) throw new Error("NOTIFICATION_ID_REQUIRED");

    const ref = notifications.doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.uid !== uid || snap.data()?.trashedAt == null) {
      return { updated: false, reason: "NOT_FOUND" };
    }

    await ref.update({ trashedAt: null });
    return { updated: true };
  }

  async function permanentlyDelete(uid, notificationId) {
    uid = cleanUid(uid);
    const id = cleanUid(notificationId);
    if (!uid || !id) throw new Error("NOTIFICATION_ID_REQUIRED");

    const ref = notifications.doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.uid !== uid || snap.data()?.trashedAt == null) {
      return { deleted: false, reason: "NOT_FOUND" };
    }

    await ref.delete();
    return { deleted: true };
  }

  async function updateSettings(uid, changes = {}) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("NOTIFICATION_UID_REQUIRED");
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new Error("NOTIFICATION_SETTINGS_INVALID");
    }

    const allowed = ["enabled", "soundEnabled", "mutedUntil", "types"];
    for (const key of Object.keys(changes)) {
      if (!allowed.includes(key)) {
        throw new Error("NOTIFICATION_SETTING_NOT_ALLOWED");
      }
    }

    const update = {};

    for (const key of ["enabled", "soundEnabled"]) {
      if (Object.prototype.hasOwnProperty.call(changes, key)) {
        if (typeof changes[key] !== "boolean") {
          throw new Error("NOTIFICATION_SETTING_VALUE_INVALID");
        }
        update[key] = changes[key];
      }
    }

    if (Object.prototype.hasOwnProperty.call(changes, "mutedUntil")) {
      const value = changes.mutedUntil;
      if (value !== null && (!Number.isFinite(Number(value)) || Number(value) < 0)) {
        throw new Error("NOTIFICATION_MUTE_VALUE_INVALID");
      }
      update.mutedUntil = value === null ? null : Number(value);
    }

    if (Object.prototype.hasOwnProperty.call(changes, "types")) {
      const types = changes.types;
      if (!types || typeof types !== "object" || Array.isArray(types)) {
        throw new Error("NOTIFICATION_TYPES_INVALID");
      }

      const allowedTypes = Object.keys(DEFAULT_SETTINGS.types);
      update.types = {};

      for (const [key, value] of Object.entries(types)) {
        if (!allowedTypes.includes(key) || typeof value !== "boolean") {
          throw new Error("NOTIFICATION_TYPE_SETTING_INVALID");
        }
        update.types[key] = value;
      }
    }

    update.updatedAt = serverTimestamp();

    await settings.doc(uid).set(update, { merge: true });
    return getSettings(uid);
  }

  return Object.freeze({
    getSettings,
    createNotification,
    createForRecipients,
    listNotifications,
    listTrash,
    moveToTrash,
    restoreFromTrash,
    permanentlyDelete,
    getUnreadCount,
    markRead,
    markAllRead,
    updateSettings
  });
}

module.exports = {
  DEFAULT_SETTINGS,
  NOTIFICATIONS_COLLECTION,
  SETTINGS_COLLECTION,
  createNotificationEngine
};
