"use strict";

const PUSH_TOKEN_COLLECTION = "userPushTokens";
const MAX_MULTICAST_TOKENS = 500;

function createNotificationPushService({
  db,
  messaging,
  serverTimestamp = () => new Date()
} = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("PUSH_DATABASE_REQUIRED");
  }

  if (!messaging ||
      typeof messaging.sendEachForMulticast !== "function") {
    throw new Error("FCM_MESSAGING_REQUIRED");
  }

  function cleanUid(uid) {
    return typeof uid === "string" ? uid.trim() : "";
  }

  function validDeviceId(deviceId) {
    return typeof deviceId === "string" &&
      /^[A-Za-z0-9_-]{8,128}$/.test(deviceId);
  }

  function userDevices(uid) {
    return db.collection(PUSH_TOKEN_COLLECTION)
      .doc(uid)
      .collection("devices");
  }

  async function registerDevice({
    uid,
    deviceId,
    token
  } = {}) {
    uid = cleanUid(uid);

    if (!uid) throw new Error("PUSH_UID_REQUIRED");
    if (!validDeviceId(deviceId)) {
      throw new Error("PUSH_DEVICE_ID_INVALID");
    }
    if (
      typeof token !== "string" ||
      !token.trim() ||
      token.trim().length > 8192
    ) {
      throw new Error("PUSH_TOKEN_INVALID");
    }

    const ref = userDevices(uid).doc(deviceId);
    const existing = await ref.get();

    const data = {
      token: token.trim(),
      platform: "web",
      updatedAt: serverTimestamp()
    };

    if (!existing.exists) {
      data.createdAt = serverTimestamp();
    }

    await ref.set(data, { merge: true });

    return { registered: true };
  }

  async function removeDevice({ uid, deviceId } = {}) {
    uid = cleanUid(uid);

    if (!uid) throw new Error("PUSH_UID_REQUIRED");
    if (!validDeviceId(deviceId)) {
      throw new Error("PUSH_DEVICE_ID_INVALID");
    }

    const ref = userDevices(uid).doc(deviceId);
    const existing = await ref.get();

    if (!existing.exists) {
      return { removed: false };
    }

    await ref.delete();
    return { removed: true };
  }

  async function removeAllDevices({ uid } = {}) {
    uid = cleanUid(uid);
    if (!uid) throw new Error("PUSH_UID_REQUIRED");

    const snapshot = await userDevices(uid).get();
    const docs = snapshot.docs || [];

    for (
      let offset = 0;
      offset < docs.length;
      offset += MAX_MULTICAST_TOKENS
    ) {
      const batch = docs.slice(offset, offset + MAX_MULTICAST_TOKENS);
      await Promise.all(batch.map(doc => doc.ref.delete()));
    }

    return { removed: docs.length };
  }

  async function sendToUser({
    uid,
    notification,
    soundEnabled = true
  } = {}) {
    uid = cleanUid(uid);

    if (!uid) throw new Error("PUSH_UID_REQUIRED");

    if (
      !notification ||
      typeof notification.title !== "string" ||
      !notification.title.trim() ||
      typeof notification.body !== "string" ||
      !notification.body.trim() ||
      typeof notification.route !== "string" ||
      !notification.route.startsWith("/") ||
      notification.route.startsWith("//") ||
      notification.route.length > 500
    ) {
      throw new Error("PUSH_NOTIFICATION_INVALID");
    }

    const snapshot = await userDevices(uid).get();
    const devices = snapshot.docs || [];

    if (!devices.length) {
      return {
        sent: 0,
        failed: 0,
        removed: 0,
        skipped: "NO_REGISTERED_DEVICES"
      };
    }

    let sent = 0;
    let failed = 0;
    const staleDeviceRefs = [];

    for (
      let offset = 0;
      offset < devices.length;
      offset += MAX_MULTICAST_TOKENS
    ) {
      const batch = devices.slice(
        offset,
        offset + MAX_MULTICAST_TOKENS
      );

      const validDevices = batch.filter(doc => {
        const token = String(doc.data()?.token || "").trim();
        return token.length > 0;
      });

      if (!validDevices.length) continue;

      const tokens = validDevices.map(doc =>
        String(doc.data()?.token || "").trim()
      );

      const response = await messaging.sendEachForMulticast({
        tokens,
        notification: {
          title: notification.title,
          body: notification.body
        },
        data: {
          notificationId: String(notification.id || ""),
          route: notification.route,
          type: String(notification.type || "")
        },
        webpush: {
          notification: {
            title: notification.title,
            body: notification.body,
            tag: String(notification.id || ""),
            renotify: false,
            silent: soundEnabled === false
          }
        }
      });

      if (
        !response ||
        !Array.isArray(response.responses) ||
        response.responses.length !== validDevices.length
      ) {
        throw new Error("FCM_RESPONSE_INVALID");
      }

      response.responses.forEach((result, index) => {
        if (result?.success) {
          sent++;
          return;
        }

        failed++;

        const code = result?.error?.code || "";

        if (
          code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-registration-token"
        ) {
          staleDeviceRefs.push(validDevices[index].ref);
        }
      });
    }

    const deletionResults = await Promise.allSettled(
      staleDeviceRefs.map(ref => ref.delete())
    );

    const removed = deletionResults.filter(
      result => result.status === "fulfilled"
    ).length;

    if (sent === 0 && failed > 0) {
      throw new Error("FCM_ALL_DELIVERIES_FAILED");
    }

    return {
      sent,
      failed,
      removed,
      skipped: sent === 0 && failed === 0
        ? "NO_VALID_DEVICE_TOKENS"
        : null
    };
  }

  return Object.freeze({
    registerDevice,
    removeDevice,
    removeAllDevices,
    sendToUser
  });
}

module.exports = {
  PUSH_TOKEN_COLLECTION,
  createNotificationPushService
};
