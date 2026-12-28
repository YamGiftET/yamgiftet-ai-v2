"use strict";

const express = require("express");

function createSharedReminderRoutes({
  reminderEngine,
  ownerUid,
  resolveManager,
  activityAudit
} = {}) {
  if (!reminderEngine) throw new Error("REMINDER_ENGINE_REQUIRED");

  const router = express.Router();

  async function authorize(req, res, next) {
    try {
      const uid = String(req.user?.uid || "").trim();
      const role = String(req.user?.role || "").trim();

      if (!uid || !["owner", "manager"].includes(role)) {
        return res.status(403).json({ error: "ይህን ማስታወሻ የመጠቀም ፈቃድ የለዎትም" });
      }

      if (role === "owner" && uid !== String(ownerUid || "").trim()) {
        return res.status(403).json({ error: "የOwner ፈቃድ አልተረጋገጠም" });
      }

      if (role === "manager") {
        if (typeof resolveManager !== "function") {
          return res.status(403).json({ error: "የManager ፈቃድ አልተረጋገጠም" });
        }
        const manager = await resolveManager();
        if (!manager || manager.uid !== uid || manager.disabled === true) {
          return res.status(403).json({ error: "የManager ፈቃድ አልተረጋገጠም" });
        }
      }

      req.reminderActor = { uid, role };
      next();
    } catch (error) {
      next(error);
    }
  }

  function audit(req, eventType, recordId) {
    if (!activityAudit?.write) return Promise.resolve();
    return activityAudit.write({
      actor: req.reminderActor,
      eventType,
      module: "shared-reminders",
      recordId: recordId || null,
      result: "success"
    });
  }

  function handleError(res, error) {
    const code = String(error?.message || "");

    const notFound = code === "REMINDER_NOT_FOUND";
    const denied = code === "REMINDER_ACCESS_DENIED";
    const badRequest = code.startsWith("REMINDER_INVALID_") ||
      code === "REMINDER_TITLE_REQUIRED" ||
      code === "REMINDER_NOT_EDITABLE";

    return res.status(notFound ? 404 : denied ? 403 : badRequest ? 400 : 500)
      .json({
        error: badRequest || denied || notFound
          ? code
          : "የማስታወሻ ስርዓቱ ላይ ስህተት ተፈጥሯል"
      });
  }

  router.use("/shared-reminders", authorize);

  router.get("/shared-reminders", async (req, res) => {
    try {
      const items = await reminderEngine.list({
        actor: req.reminderActor,
        limit: req.query.limit
      });
      res.json({ success: true, items });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post("/shared-reminders", async (req, res) => {
    try {
      const item = await reminderEngine.create({
        actor: req.reminderActor,
        title: req.body?.title,
        description: req.body?.description,
        dueAt: req.body?.dueAt
      });
      await audit(req, "reminder_created", item.id);
      res.status(201).json({ success: true, item });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.patch("/shared-reminders/:id", async (req, res) => {
    try {
      const item = await reminderEngine.update({
        actor: req.reminderActor,
        id: req.params.id,
        title: req.body?.title,
        description: req.body?.description,
        dueAt: req.body?.dueAt
      });
      await audit(req, "reminder_updated", item.id);
      res.json({ success: true, item });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.patch("/shared-reminders/:id/complete", async (req, res) => {
    try {
      const item = await reminderEngine.complete({
        actor: req.reminderActor,
        id: req.params.id
      });
      if (!item.alreadyCompleted) {
        await audit(req, "reminder_completed", item.id);
      }
      res.json({ success: true, item });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.delete("/shared-reminders/:id", async (req, res) => {
    try {
      const result = await reminderEngine.remove({
        actor: req.reminderActor,
        id: req.params.id
      });
      await audit(req, "reminder_deleted", req.params.id);
      res.json({ success: true, ...result });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get("/shared-reminders/:id/history", async (req, res) => {
    try {
      const items = await reminderEngine.listHistory({
        actor: req.reminderActor,
        id: req.params.id
      });
      res.json({ success: true, items });
    } catch (error) {
      handleError(res, error);
    }
  });

  return router;
}

module.exports = { createSharedReminderRoutes };
