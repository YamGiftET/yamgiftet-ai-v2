"use strict";

const express = require("express");

function createNotificationRoutes({ notificationEngine, pushService } = {}) {
  if (!notificationEngine) {
    throw new Error("NOTIFICATION_ENGINE_REQUIRED");
  }

  if (!pushService) {
    throw new Error("NOTIFICATION_PUSH_SERVICE_REQUIRED");
  }

  const router = express.Router();

  function actorUid(req) {
    return typeof req.user?.uid === "string" ? req.user.uid.trim() : "";
  }

  function requireActor(req, res) {
    const uid = actorUid(req);
    if (!uid) {
      res.status(401).json({
        success: false,
        error: "የተጠቃሚ መለያ አልተረጋገጠም።"
      });
      return null;
    }
    return uid;
  }

  function handleError(res, error) {
    const code = String(error?.message || "");

    const clientErrors = [
      "NOTIFICATION_UID_REQUIRED",
      "NOTIFICATION_ID_REQUIRED",
      "NOTIFICATION_SETTINGS_INVALID",
      "NOTIFICATION_SETTING_NOT_ALLOWED",
      "NOTIFICATION_SETTING_VALUE_INVALID",
      "NOTIFICATION_MUTE_VALUE_INVALID",
      "NOTIFICATION_TYPES_INVALID",
      "NOTIFICATION_TYPE_SETTING_INVALID",
      "PUSH_UID_REQUIRED",
      "PUSH_DEVICE_ID_INVALID",
      "PUSH_TOKEN_INVALID"
    ];

    if (clientErrors.includes(code)) {
      return res.status(400).json({
        success: false,
        error: "የተላከው መረጃ ትክክል አይደለም።"
      });
    }

    console.error("Notification API Error:", error);
    return res.status(500).json({
      success: false,
      error: "የማሳወቂያ ጥያቄውን ማስኬድ አልተቻለም።"
    });
  }

  router.get("/notifications", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const unreadOnly = req.query.unreadOnly === "true";
      const type = typeof req.query.type === "string" ? req.query.type : null;

      const items = await notificationEngine.listNotifications(uid, {
        limit,
        unreadOnly,
        type
      });

      return res.json({ success: true, notifications: items });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.get("/notifications/unread-count", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const count = await notificationEngine.getUnreadCount(uid);
      return res.json({ success: true, count });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.get("/notifications/settings", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const settings = await notificationEngine.getSettings(uid);
      return res.json({ success: true, settings });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.patch("/notifications/settings", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const settings = await notificationEngine.updateSettings(
        uid,
        req.body || {}
      );
      return res.json({ success: true, settings });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.patch("/notifications/:id/read", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const result = await notificationEngine.markRead(uid, req.params.id);
      if (!result.updated && result.reason === "NOT_FOUND") {
        return res.status(404).json({
          success: false,
          error: "ማሳወቂያው አልተገኘም።"
        });
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.patch("/notifications/read-all", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const result = await notificationEngine.markAllRead(uid);
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });


  router.get("/notifications/trash", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;
    try {
      const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 50)));
      const items = await notificationEngine.listTrash(uid, limit);
      return res.json({ success: true, notifications: items });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.patch("/notifications/:id/trash", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;
    try {
      const result = await notificationEngine.moveToTrash(uid, req.params.id);
      if (!result.updated && !result.alreadyTrashed) {
        return res.status(404).json({ success: false, error: "ማሳወቂያው አልተገኘም።" });
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.patch("/notifications/:id/restore", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;
    try {
      const result = await notificationEngine.restoreFromTrash(uid, req.params.id);
      if (!result.updated) {
        return res.status(404).json({ success: false, error: "በTrash ውስጥ ያለው ማሳወቂያ አልተገኘም።" });
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.delete("/notifications/:id/permanent", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;
    try {
      const result = await notificationEngine.permanentlyDelete(uid, req.params.id);
      if (!result.deleted) {
        return res.status(404).json({ success: false, error: "በTrash ውስጥ ያለው ማሳወቂያ አልተገኘም።" });
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.post("/notifications/push/register", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const result = await pushService.registerDevice({
        uid,
        deviceId: req.body?.deviceId,
        token: req.body?.token
      });
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.delete("/notifications/push/device/:deviceId", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const result = await pushService.removeDevice({
        uid,
        deviceId: req.params.deviceId
      });
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.delete("/notifications/push/devices", async (req, res) => {
    const uid = requireActor(req, res);
    if (!uid) return;

    try {
      const result = await pushService.removeAllDevices({ uid });
      return res.json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error);
    }
  });

  return router;
}

module.exports = { createNotificationRoutes };
