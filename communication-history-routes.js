"use strict";

const express = require("express");
function moveToUniversalTrash(args) {
  return require("./trash-helper").moveToUniversalTrash(args);
}

function createCommunicationHistoryRouter({
  db,
  moveCallToTrash = moveToUniversalTrash,
  moveMessageToTrash = moveToUniversalTrash
}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("COMMUNICATION_HISTORY_DATABASE_REQUIRED");
  }

  const router = express.Router();

  router.get("/communication/history/activity", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);

    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_HISTORY_LIMIT_INVALID"
      });
    }

    try {
      const snapshot = await db.collection("activityAuditLogs")
        .where("module", "==", "communication")
        .orderBy("createdAt", "desc")
        .limit(limit)
        .get();

      const events = snapshot.docs.map(doc => {
        const data = doc.data() || {};
        return {
          id: doc.id,
          actorRole: data.actorRole || null,
          eventType: data.eventType || null,
          recordId: data.recordId || null,
          result: data.result || null,
          createdAt: data.createdAt || null
        };
      });

      return res.json({ success: true, events });
    } catch (error) {
      console.error("COMMUNICATION_ACTIVITY_HISTORY_READ_FAILED");
      return res.status(500).json({
        success: false,
        error: "COMMUNICATION_ACTIVITY_HISTORY_UNAVAILABLE"
      });
    }
  });


  router.get("/communication/history/chat", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_HISTORY_LIMIT_INVALID"
      });
    }

    try {
      const snapshot = await db.collectionGroup("messages")
        .orderBy("createdAt", "desc")
        .limit(limit)
        .get();

      const messages = snapshot.docs.map(doc => {
        const data = doc.data() || {};
        const createdAt = data.createdAt;
        return {
          id: doc.id,
          roomId: data.roomId || null,
          text: data.text || "",
          senderUid: data.senderUid || null,
          senderRole: data.senderRole || null,
          createdAt: createdAt && typeof createdAt.toDate === "function"
            ? createdAt.toDate().toISOString()
            : createdAt instanceof Date
              ? createdAt.toISOString()
              : typeof createdAt === "string" ? createdAt : null
        };
      });

      return res.json({ success: true, messages });
    } catch (error) {
      console.error("COMMUNICATION_CHAT_HISTORY_READ_FAILED");
      return res.status(500).json({
        success: false,
        error: "COMMUNICATION_CHAT_HISTORY_UNAVAILABLE"
      });
    }
  });


  router.delete("/communication/history/chat/:roomId/:id", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const roomId = String(req.params.roomId || "").trim();
    const id = String(req.params.id || "").trim();

    if (!/^[A-Za-z0-9_-]{1,150}$/.test(roomId) || !id) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_MESSAGE_ID_OR_ROOM_INVALID"
      });
    }

    try {
      const result = await moveMessageToTrash({
        collection: `communicationRooms/${roomId}/messages`,
        id,
        type: "communication-message",
        displayName: "Communication Message " + id,
        extra: { roomId },
        actor: req.user
      });

      return res.json({
        success: true,
        movedToTrash: true,
        trashId: result.trashId
      });
    } catch (error) {
      const notFound = String(error.message || "").includes("አልተገኘም");
      return res.status(notFound ? 404 : 500).json({
        success: false,
        error: error.message || "COMMUNICATION_MESSAGE_TRASH_FAILED"
      });
    }
  });

  router.get("/communication/history/calls", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);

    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_HISTORY_LIMIT_INVALID"
      });
    }

    function toIso(value) {
      if (value && typeof value.toDate === "function") {
        return value.toDate().toISOString();
      }
      if (value instanceof Date) return value.toISOString();
      return typeof value === "string" ? value : null;
    }

    try {
      const snapshot = await db.collection("communicationCallHistory")
        .where("deletedAt", "==", null)
        .orderBy("startedAt", "desc")
        .limit(limit)
        .get();

      const calls = snapshot.docs.map(doc => {
        const data = doc.data() || {};
        return {
          callId: data.callId || doc.id,
          mediaType: data.mediaType || null,
          callerRole: data.callerRole || null,
          status: data.status || null,
          startedAt: toIso(data.startedAt),
          acceptedAt: toIso(data.acceptedAt),
          endedAt: toIso(data.endedAt),
          durationMs: Number.isFinite(data.durationMs)
            ? data.durationMs
            : 0
        };
      });

      return res.json({ success: true, calls });
    } catch (error) {
      console.error("COMMUNICATION_CALL_HISTORY_READ_FAILED");
      return res.status(500).json({
        success: false,
        error: "COMMUNICATION_CALL_HISTORY_UNAVAILABLE"
      });
    }
  });

  router.delete("/communication/history/calls/:id", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const id = String(req.params.id || "").trim();
    if (!id) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_CALL_ID_REQUIRED"
      });
    }

    try {
      const result = await moveCallToTrash({
        collection: "communicationCallHistory",
        id,
        type: "communication-call",
        displayName: "Communication Call " + id,
        actor: req.user
      });

      return res.json({
        success: true,
        movedToTrash: true,
        trashId: result.trashId
      });
    } catch (error) {
      const notFound = String(error.message || "").includes("አልተገኘም");
      return res.status(notFound ? 404 : 500).json({
        success: false,
        error: error.message || "COMMUNICATION_CALL_TRASH_FAILED"
      });
    }
  });


  router.get("/communication/history/media-files", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_HISTORY_LIMIT_INVALID"
      });
    }

    try {
      const snapshot = await db.collectionGroup("messages")
        .orderBy("createdAt", "desc")
        .limit(500)
        .get();

      const files = [];
      for (const doc of snapshot.docs) {
        const data = doc.data() || {};
        const attachment = data.attachment;
        const documentPath = doc.ref && doc.ref.path;
        const pathParts = typeof documentPath === "string"
          ? documentPath.split("/")
          : [];
        const roomId = pathParts.length === 4 &&
          pathParts[0] === "communicationRooms" &&
          pathParts[2] === "messages"
          ? pathParts[1]
          : null;
        const storagePath = attachment && attachment.storagePath;
        const storageParts = typeof storagePath === "string"
          ? storagePath.split("/")
          : [];

        if (
          !roomId ||
          !/^(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(roomId) ||
          pathParts[3] !== doc.id ||
          !attachment ||
          typeof storagePath !== "string" ||
          storageParts.length !== 3 ||
          storageParts[0] !== "communication" ||
          storageParts[1] !== roomId ||
          !storageParts[2] ||
          storageParts[2] === "." ||
          storageParts[2] === ".." ||
          typeof attachment.originalName !== "string" ||
          !attachment.originalName.trim() ||
          !Number.isSafeInteger(attachment.size) ||
          attachment.size < 1 ||
          attachment.size > 20 * 1024 * 1024 ||
          typeof attachment.mimeType !== "string"
        ) continue;

        const createdAt = data.createdAt;
        files.push({
          id: doc.id,
          roomId,
          originalName: attachment.originalName,
          mimeType: attachment.mimeType,
          size: attachment.size,
          senderRole: data.senderRole || null,
          createdAt: createdAt && typeof createdAt.toDate === "function"
            ? createdAt.toDate().toISOString()
            : createdAt instanceof Date
              ? createdAt.toISOString()
              : typeof createdAt === "string" ? createdAt : null
        });

        if (files.length >= limit) break;
      }

      return res.json({
        success: true,
        files,
        scannedMessages: snapshot.docs.length,
        scanLimit: 500
      });
    } catch (error) {
      console.error("COMMUNICATION_MEDIA_FILE_HISTORY_READ_FAILED");
      return res.status(500).json({
        success: false,
        error: "COMMUNICATION_MEDIA_FILE_HISTORY_UNAVAILABLE"
      });
    }
  });

  router.delete("/communication/history/media-files/:roomId/:id", async (req, res) => {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "COMMUNICATION_HISTORY_OWNER_ONLY"
      });
    }

    const roomId = String(req.params.roomId || "").trim();
    const id = String(req.params.id || "").trim();

    if (!/^(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(roomId) ||
        !/^[A-Za-z0-9_-]{1,150}$/.test(id)) {
      return res.status(400).json({
        success: false,
        error: "COMMUNICATION_MESSAGE_ID_OR_ROOM_INVALID"
      });
    }

    try {
      const result = await moveMessageToTrash({
        collection: `communicationRooms/${roomId}/messages`,
        id,
        type: "communication-message",
        displayName: "Communication Attachment " + id,
        extra: { roomId },
        actor: req.user
      });

      return res.json({
        success: true,
        movedToTrash: true,
        trashId: result.trashId
      });
    } catch (error) {
      const notFound = String(error.message || "").includes("አልተገኘም");
      return res.status(notFound ? 404 : 500).json({
        success: false,
        error: error.message || "COMMUNICATION_MEDIA_FILE_TRASH_FAILED"
      });
    }
  });

  return router;
}

module.exports = { createCommunicationHistoryRouter };
