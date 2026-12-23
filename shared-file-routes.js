"use strict";

const express = require("express");
const multer = require("multer");
const path = require("path");

const MAX_SIZE = 20 * 1024 * 1024;
const ALLOWED = {
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
  ".webp": ["image/webp"],
  ".gif": ["image/gif"],
  ".mp4": ["video/mp4"],
  ".webm": ["video/webm", "audio/webm"],
  ".mp3": ["audio/mpeg"],
  ".m4a": ["audio/mp4", "audio/x-m4a"],
  ".ogg": ["audio/ogg"],
  ".wav": ["audio/wav", "audio/x-wav"],
  ".pdf": ["application/pdf"],
  ".txt": ["text/plain"],
  ".csv": ["text/csv", "application/vnd.ms-excel"],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"]
};

function safeName(value) {
  return path.basename(String(value || "file"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]/g, "_")
    .trim()
    .slice(0, 255) || "file";
}

function publicFile(file) {
  if (!file || typeof file !== "object") return file;
  const { storagePath, ...safe } = file;
  return safe;
}

function createSharedFileRoutes({
  fileEngine,
  ownerUid,
  resolveManager,
  activityAudit
} = {}) {
  if (!fileEngine || !ownerUid || typeof resolveManager !== "function") {
    throw new Error("SHARED_FILE_ROUTES_DEPENDENCIES_REQUIRED");
  }

  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_SIZE, files: 1 },
    fileFilter(req, file, callback) {
      const ext = path.extname(file.originalname || "").toLowerCase();
      const types = ALLOWED[ext];
      if (!types || !types.includes(file.mimetype)) {
        return callback(new Error("SHARED_FILE_TYPE_NOT_ALLOWED"));
      }
      callback(null, true);
    }
  });

  router.use(async (req, res, next) => {
    try {
      const user = req.user;
      if (!user || !user.uid ||
          !["owner", "manager"].includes(user.role)) {
        return res.status(403).json({
          success: false, error: "SHARED_FILES_ACCESS_DENIED"
        });
      }

      if (user.role === "owner") {
        if (String(user.uid) !== String(ownerUid)) {
          return res.status(403).json({
            success: false, error: "SHARED_FILES_ACCESS_DENIED"
          });
        }
      } else {
        const manager = await resolveManager();
        if (!manager || manager.disabled === true ||
            String(manager.uid) !== String(user.uid)) {
          return res.status(403).json({
            success: false, error: "SHARED_FILES_ACCESS_DENIED"
          });
        }
      }

      req.sharedFileActor = { uid: user.uid, role: user.role };
      next();
    } catch (error) {
      next(error);
    }
  });

  async function audit(req, eventType, recordId) {
    if (activityAudit && typeof activityAudit.write === "function") {
      await activityAudit.write({
        actor: req.sharedFileActor,
        eventType,
        module: "shared-files",
        recordId,
        result: "success"
      });
    }
  }

  router.get("/shared-files", async (req, res, next) => {
    try {
      const items = (await fileEngine.list()).map(publicFile);
      res.json({ success: true, items });
    } catch (error) { next(error); }
  });

  router.get("/shared-files/history", async (req, res, next) => {
    try {
      const items = await fileEngine.getHistory();
      res.json({ success: true, items });
    } catch (error) { next(error); }
  });

  router.post("/shared-files", (req, res, next) => {
    upload.single("file")(req, res, async error => {
      if (error) {
        return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : error.message === "SHARED_FILE_TYPE_NOT_ALLOWED" ? 415 : 400)
          .json({ success: false, error: error.message });
      }
      try {
        if (!req.file) {
          return res.status(400).json({
            success: false, error: "SHARED_FILE_REQUIRED"
          });
        }
        const item = await fileEngine.upload({
          buffer: req.file.buffer,
          originalName: safeName(req.file.originalname),
          mimeType: req.file.mimetype,
          size: req.file.size,
          actor: req.sharedFileActor
        });
        await audit(req, "shared_file_uploaded", item.id);
        res.status(201).json({ success: true, item: publicFile(item) });
      } catch (err) { next(err); }
    });
  });

  router.get("/shared-files/:id/download", async (req, res, next) => {
    try {
      const item = await fileEngine.getDownload(
        req.params.id, req.sharedFileActor
      );
      if (!item) {
        return res.status(404).json({
          success: false, error: "SHARED_FILE_NOT_FOUND"
        });
      }
      const filename = safeName(item.name);
      res.setHeader("Content-Type", item.mimeType);
      res.setHeader("Content-Length", String(item.size));
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      await audit(req, "shared_file_downloaded", item.id);
      item.stream.on("error", next);
      item.stream.pipe(res);
    } catch (error) { next(error); }
  });

  router.patch("/shared-files/:id/rename", async (req, res, next) => {
    try {
      const rawName = req.body && typeof req.body.name === "string"
        ? req.body.name.trim() : "";
      if (!rawName) {
        return res.status(400).json({
          success: false, error: "SHARED_FILE_NAME_REQUIRED"
        });
      }
      const item = await fileEngine.rename(
        req.params.id, safeName(rawName),
        req.sharedFileActor
      );
      if (!item) {
        return res.status(404).json({
          success: false, error: "SHARED_FILE_NOT_FOUND"
        });
      }
      await audit(req, "shared_file_renamed", item.id);
      res.json({ success: true, item: publicFile(item) });
    } catch (error) { next(error); }
  });

  router.delete("/shared-files/:id", async (req, res, next) => {
    try {
      const result = await fileEngine.remove(
        req.params.id, req.sharedFileActor
      );
      if (!result) {
        return res.status(404).json({
          success: false, error: "SHARED_FILE_NOT_FOUND"
        });
      }
      await audit(req, "shared_file_deleted", result.id);
      res.json({ success: true, ...result });
    } catch (error) { next(error); }
  });

  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : error.message === "SHARED_FILE_TYPE_NOT_ALLOWED" ? 415 : error.message === "SHARED_FILE_NAME_REQUIRED" ? 400 : 500;
    res.status(status).json({
      success: false,
      error: error.message || "SHARED_FILE_OPERATION_FAILED"
    });
  });

  return router;
}

module.exports = { createSharedFileRoutes };
