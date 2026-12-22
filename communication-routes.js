"use strict";

const express = require("express");
const multer = require("multer");
const { randomUUID } = require("node:crypto");
const { listRooms, createRoom } = require("./communication-service");
const {
    sendMessage,
    listMessages,
    MAX_PAGE_SIZE
} = require("./communication-message-service");

function createCommunicationRoutes({ adminAuth, ownerUid } = {}) {
const router = express.Router();

async function resolveTrustedManager() {
    if (!adminAuth || typeof adminAuth.listUsers !== "function") {
        return null;
    }

    let pageToken;
    let activeManager = null;

    do {
        const page = await adminAuth.listUsers(1000, pageToken || undefined);

        for (const user of page.users || []) {
            if (user.customClaims?.role !== "manager" || user.disabled === true) {
                continue;
            }

            if (activeManager) return null;

            activeManager = {
                uid: user.uid,
                role: "manager",
                disabled: user.disabled
            };
        }

        pageToken = page.pageToken;
    } while (pageToken);

    return activeManager;
}

const COMMUNICATION_FILE_LIMIT = 20 * 1024 * 1024;

const allowedFileTypes = {
    ".jpg": ["image/jpeg"],
    ".jpeg": ["image/jpeg"],
    ".png": ["image/png"],
    ".webp": ["image/webp"],
    ".gif": ["image/gif"],
    ".mp4": ["video/mp4"],
    ".webm": ["video/webm", "audio/webm"],
    ".mp3": ["audio/mpeg"],
    ".m4a": ["audio/mp4", "audio/x-m4a"],
    ".ogg": ["audio/ogg", "video/ogg"],
    ".wav": ["audio/wav", "audio/x-wav"],
    ".pdf": ["application/pdf"],
    ".txt": ["text/plain"],
    ".csv": ["text/csv", "application/csv"],
    ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"]
};

const communicationUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: COMMUNICATION_FILE_LIMIT, files: 1 },
    fileFilter: (req, file, cb) => {
        const path = require("node:path");
        const ext = path.extname(String(file.originalname || "").toLowerCase());
        const allowed = allowedFileTypes[ext];
        if (!allowed || !allowed.includes(String(file.mimetype || "").toLowerCase())) {
            return cb(new Error("COMMUNICATION_FILE_TYPE_NOT_ALLOWED"));
        }
        cb(null, true);
    }
});

function uploadCommunicationFile(req, res, next) {
    if (!req.user || !["owner", "manager"].includes(req.user.role)) {
        return res.status(403).json({
            success: false,
            error: "COMMUNICATION_ACCESS_DENIED"
        });
    }

    communicationUpload.single("file")(req, res, error => {
        if (!error) return next();

        const tooLarge = error.code === "LIMIT_FILE_SIZE";
        return res.status(400).json({
            success: false,
            error: tooLarge
                ? "COMMUNICATION_FILE_TOO_LARGE"
                : "COMMUNICATION_FILE_INVALID"
        });
    });
}

function safeOriginalName(value) {
    return String(value || "file")
        .replace(/\\/g, "/")
        .split("/")
        .pop()
        .replace(/[\\u0000-\\u001f\\u007f]/g, "")
        .trim()
        .slice(0, 255) || "file";
}


function requirePrivateRoomE2EE(req, res, next) {
    if (!req.user || !["owner", "manager"].includes(req.user.role)) {
        return res.status(403).json({
            success: false,
            error: "COMMUNICATION_ACCESS_DENIED"
        });
    }

    if (req.params.roomId !== "private") return next();

    return res.status(423).json({
        success: false,
        error: "COMMUNICATION_E2EE_NOT_READY"
    });
}

function isCommunicationActor(req, res) {
    if (!req.user || !["owner", "manager"].includes(req.user.role)) {
        res.status(403).json({
            success: false,
            error: "COMMUNICATION_ACCESS_DENIED"
        });
        return false;
    }

    return true;
}

function handleMessageError(res, error, fallbackCode) {
    const code = error && error.message;

    const statusMap = {
        COMMUNICATION_ACCESS_DENIED: 403,
        COMMUNICATION_ROOM_NOT_FOUND: 404,
        COMMUNICATION_MESSAGE_INVALID: 400,
        COMMUNICATION_MESSAGE_LIMIT_INVALID: 400,
        COMMUNICATION_MESSAGE_CURSOR_INVALID: 400,
        COMMUNICATION_ATTACHMENT_INVALID: 400,
        COMMUNICATION_FILE_TYPE_NOT_ALLOWED: 400
    };

    if (statusMap[code]) {
        return res.status(statusMap[code]).json({
            success: false,
            error: code
        });
    }

    console.error(fallbackCode);

    return res.status(500).json({
        success: false,
        error: fallbackCode
    });
}

router.get("/communication/session", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    try {
        const trustedOwnerUid = String(ownerUid || "").trim();

        if (!trustedOwnerUid) {
            return res.status(503).json({
                success: false,
                error: "COMMUNICATION_PRIVATE_IDENTITY_UNAVAILABLE"
            });
        }

        const manager = await resolveTrustedManager();

        if (!manager || !manager.uid) {
            return res.status(503).json({
                success: false,
                error: "COMMUNICATION_PRIVATE_PEER_UNAVAILABLE"
            });
        }

        let peerUid;

        if (req.user.role === "owner" && req.user.uid === trustedOwnerUid) {
            peerUid = manager.uid;
        } else if (req.user.role === "manager" && req.user.uid === manager.uid) {
            peerUid = trustedOwnerUid;
        } else {
            return res.status(403).json({
                success: false,
                error: "COMMUNICATION_PRIVATE_IDENTITY_NOT_ALLOWED"
            });
        }

        return res.json({
            success: true,
            uid: req.user.uid,
            role: req.user.role,
            peerUid
        });
    } catch (_) {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_PRIVATE_PEER_UNAVAILABLE"
        });
    }
});

router.get("/communication/rooms", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    try {
        const rooms = await listRooms();

        return res.json({
            success: true,
            rooms
        });
    } catch (error) {
        console.error("COMMUNICATION_ROOMS_LIST_FAILED");

        return res.status(500).json({
            success: false,
            error: "COMMUNICATION_ROOMS_UNAVAILABLE"
        });
    }
});

router.post("/communication/rooms", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    try {
        const room = await createRoom({
            actor: req.user,
            name: req.body?.name
        });

        return res.status(201).json({
            success: true,
            room
        });
    } catch (error) {
        const code = error && error.message;

        if (code === "COMMUNICATION_ROOM_OWNER_ONLY") {
            return res.status(403).json({
                success: false,
                error: code
            });
        }

        if (code === "COMMUNICATION_ROOM_NAME_INVALID") {
            return res.status(400).json({
                success: false,
                error: code
            });
        }

        if (code === "COMMUNICATION_ROOM_ALREADY_EXISTS") {
            return res.status(409).json({
                success: false,
                error: code
            });
        }

        console.error("COMMUNICATION_ROOM_CREATE_FAILED");

        return res.status(500).json({
            success: false,
            error: "COMMUNICATION_ROOM_CREATE_FAILED"
        });
    }
});

router.get("/communication/rooms/:roomId/messages", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;
    if (req.params.roomId === "private") {
        return res.status(423).json({
            success: false,
            error: "COMMUNICATION_E2EE_NOT_READY"
        });
    }

    try {
        const rawLimit = req.query.limit;
        let limit = MAX_PAGE_SIZE;

        if (rawLimit !== undefined) {
            if (
                typeof rawLimit !== "string" ||
                !/^[1-9][0-9]*$/.test(rawLimit)
            ) {
                return res.status(400).json({
                    success: false,
                    error: "COMMUNICATION_MESSAGE_LIMIT_INVALID"
                });
            }

            limit = Number(rawLimit);

            if (!Number.isSafeInteger(limit) || limit > MAX_PAGE_SIZE) {
                return res.status(400).json({
                    success: false,
                    error: "COMMUNICATION_MESSAGE_LIMIT_INVALID"
                });
            }
        }

        const page = await listMessages({
            actor: req.user,
            roomId: req.params.roomId,
            limit,
            before: req.query.before === undefined
                ? null
                : req.query.before
        });

        return res.json({
            success: true,
            ...page
        });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_MESSAGES_LIST_FAILED"
        );
    }
});

router.post("/communication/rooms/:roomId/messages", requirePrivateRoomE2EE, uploadCommunicationFile, async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    let uploadedStoragePath = null;

    try {
        const roomId = req.params.roomId;
        if (!/^(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(roomId)) {
            return res.status(404).json({
                success: false,
                error: "COMMUNICATION_ROOM_NOT_FOUND"
            });
        }

        let attachment = null;

        if (req.file) {
            const { storageBucket } = require("./firebase");
            const ext = require("node:path").extname(
                String(req.file.originalname || "").toLowerCase()
            );
            const mimeType = String(req.file.mimetype || "").toLowerCase();

            if (!allowedFileTypes[ext] ||
                !allowedFileTypes[ext].includes(mimeType) ||
                !Buffer.isBuffer(req.file.buffer) ||
                req.file.size < 1 ||
                req.file.size > COMMUNICATION_FILE_LIMIT) {
                return res.status(400).json({
                    success: false,
                    error: "COMMUNICATION_FILE_INVALID"
                });
            }

            uploadedStoragePath = "communication/" + roomId + "/" + randomUUID();

            await storageBucket.file(uploadedStoragePath).save(req.file.buffer, {
                resumable: false,
                metadata: { contentType: mimeType }
            });

            attachment = {
                storagePath: uploadedStoragePath,
                originalName: safeOriginalName(req.file.originalname),
                mimeType,
                size: req.file.size
            };
        }

        const message = await sendMessage({
            actor: req.user,
            roomId,
            text: req.body?.text,
            attachment
        });

        const createdAt = message.createdAt &&
            typeof message.createdAt.toDate === "function"
            ? message.createdAt.toDate().toISOString()
            : message.createdAt instanceof Date
                ? message.createdAt.toISOString()
                : null;

        const responseMessage = {
            ...message,
            createdAt
        };

        // Realtime notification only; Firestore and Audit remain the source of truth.
        try {
            const io = req.app.get("io");

            if (io && typeof io.to === "function") {
                io.to("communication:room:" + message.roomId)
                    .emit("communication:message:new", responseMessage);
            }
        } catch (socketError) {
            console.error(
                "[COMMUNICATION_SOCKET_BROADCAST_FAILED]",
                socketError && socketError.message
            );
        }

        return res.status(201).json({
            success: true,
            message: responseMessage
        });
    } catch (error) {
        if (uploadedStoragePath) {
            try {
                const { storageBucket } = require("./firebase");
                await storageBucket.file(uploadedStoragePath).delete({ ignoreNotFound: true });
            } catch (cleanupError) {
                console.error("[COMMUNICATION_UPLOAD_CLEANUP_FAILED]");
            }
        }

        if (error && error.message === "COMMUNICATION_FILE_TYPE_NOT_ALLOWED") {
            return res.status(400).json({
                success: false,
                error: "COMMUNICATION_FILE_TYPE_NOT_ALLOWED"
            });
        }

        return handleMessageError(
            res,
            error,
            "COMMUNICATION_MESSAGE_SEND_FAILED"
        );
    }
});

router.get("/communication/media/:roomId/:messageId", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;
    if (req.params.roomId === "private") {
        return res.status(423).json({
            success: false,
            error: "COMMUNICATION_E2EE_NOT_READY"
        });
    }

    const { roomId, messageId } = req.params;
    if (!/^(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(roomId) ||
        !/^[A-Za-z0-9_-]{1,1500}$/.test(messageId)) {
        return res.status(404).json({ success: false, error: "COMMUNICATION_MEDIA_NOT_FOUND" });
    }

    try {
        const { db, storageBucket } = require("./firebase");
        const snap = await db.collection("communicationRooms")
            .doc(roomId).collection("messages").doc(messageId).get();

        if (!snap.exists) {
            return res.status(404).json({ success: false, error: "COMMUNICATION_MEDIA_NOT_FOUND" });
        }

        const attachment = (snap.data() || {}).attachment;
        const expectedPrefix = "communication/" + roomId + "/";

        if (!attachment ||
            typeof attachment.storagePath !== "string" ||
            !attachment.storagePath.startsWith(expectedPrefix) ||
            attachment.storagePath.includes("..")) {
            return res.status(404).json({ success: false, error: "COMMUNICATION_MEDIA_NOT_FOUND" });
        }

        const filename = safeOriginalName(attachment.originalName);
        res.setHeader("Content-Type", attachment.mimeType || "application/octet-stream");
        res.setHeader("Content-Length", String(attachment.size));
        res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" +
            encodeURIComponent(filename));
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");

        const stream = storageBucket.file(attachment.storagePath).createReadStream();
        stream.on("error", () => {
            if (!res.headersSent) {
                res.status(404).json({ success: false, error: "COMMUNICATION_MEDIA_NOT_FOUND" });
            } else {
                res.destroy();
            }
        });
        stream.pipe(res);
    } catch (error) {
        console.error("[COMMUNICATION_MEDIA_READ_FAILED]");
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: "COMMUNICATION_MEDIA_READ_FAILED" });
        }
    }
});

return router;
}

module.exports = { createCommunicationRoutes };
