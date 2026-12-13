"use strict";

const express = require("express");

function createManagerLocationRouter({
  db,
  activityAudit,
  serverTimestamp
} = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("MANAGER_LOCATION_DATABASE_REQUIRED");
  }
  if (typeof serverTimestamp !== "function") {
    throw new Error("MANAGER_LOCATION_TIMESTAMP_REQUIRED");
  }
  if (!activityAudit || typeof activityAudit.write !== "function") {
    throw new Error("MANAGER_LOCATION_AUDIT_REQUIRED");
  }

  const router = express.Router();
  const COLLECTION = "managerLiveLocations";
  const STALE_AFTER_MS = 2 * 60 * 1000;

  router.post("/manager-location/update", async (req, res) => {
    if (!req.user || req.user.role !== "manager" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "MANAGER_LOCATION_MANAGER_ONLY"
      });
    }

    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({
        success: false,
        error: "MANAGER_LOCATION_INVALID_BODY"
      });
    }

    const { latitude, longitude, accuracy } = body;

    if (
      typeof latitude !== "number" ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      typeof longitude !== "number" ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180 ||
      (accuracy !== undefined &&
        (typeof accuracy !== "number" ||
          !Number.isFinite(accuracy) ||
          accuracy < 0 ||
          accuracy > 10000))
    ) {
      return res.status(400).json({
        success: false,
        error: "MANAGER_LOCATION_INVALID_COORDINATES"
      });
    }

    try {
      const uid = req.user.uid;
      await db.collection(COLLECTION).doc(uid).set({
        managerUid: uid,
        latitude,
        longitude,
        accuracy: accuracy === undefined ? null : accuracy,
        updatedAt: serverTimestamp(),
        source: "android_foreground_service"
      }, { merge: true });

      await activityAudit.write({
        actor: req.user,
        eventType: "manager.location.update",
        module: "manager-location",
        recordId: uid,
        metadata: { source: "android_foreground_service" }
      });

      return res.json({ success: true });
    } catch (error) {
      console.error("[MANAGER_LOCATION_UPDATE_FAILED]");
      return res.status(500).json({
        success: false,
        error: "MANAGER_LOCATION_UPDATE_FAILED"
      });
    }
  });

  router.get("/manager-location/latest", async (req, res) => {
    if (!req.user || req.user.role !== "owner") {
      return res.status(403).json({
        success: false,
        error: "MANAGER_LOCATION_OWNER_ONLY"
      });
    }

    try {
      const snapshot = await db.collection(COLLECTION).get();
      const now = Date.now();

      const locations = snapshot.docs.map(doc => {
        const data = doc.data() || {};
        const updatedAt = data.updatedAt;
        const updatedDate =
          updatedAt && typeof updatedAt.toDate === "function"
            ? updatedAt.toDate()
            : null;
        const updatedMs =
          updatedDate instanceof Date ? updatedDate.getTime() : NaN;
        const validTime = Number.isFinite(updatedMs);

        return {
          managerUid: doc.id,
          latitude: data.latitude,
          longitude: data.longitude,
          accuracy: data.accuracy ?? null,
          lastUpdate: validTime ? updatedDate.toISOString() : null,
          status:
            validTime && now - updatedMs <= STALE_AFTER_MS
              ? "active"
              : "stale"
        };
      });

      return res.json({ success: true, locations });
    } catch (error) {
      console.error("[MANAGER_LOCATION_READ_FAILED]");
      return res.status(500).json({
        success: false,
        error: "MANAGER_LOCATION_READ_FAILED"
      });
    }
  });

  return router;
}

module.exports = { createManagerLocationRouter };
