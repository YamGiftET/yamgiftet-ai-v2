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

function createCommunicationRoutes({ adminAuth, ownerUid, featureService, db, supabaseFileStorage, notificationEngine } = {}) {
const router = express.Router();
const pendingUploads = db ? db.collection("pendingCommunicationUploads") : null;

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

const COMMUNICATION_FILE_LIMIT = 50 * 1024 * 1024;

const allowedFileTypes = {
    ".jpg": ["image/jpeg"],
    ".jpeg": ["image/jpeg"],
    ".png": ["image/png"],
    ".webp": ["image/webp"],
    ".gif": ["image/gif"],
    ".mp4": ["video/mp4"],
    ".mov": ["video/quicktime"],
    ".mkv": ["video/x-matroska", "video/matroska"],
    ".3gp": ["video/3gpp", "audio/3gpp"],
    ".webm": ["video/webm", "audio/webm"],
    ".mp3": ["audio/mpeg"],
    ".m4a": ["audio/mp4", "audio/x-m4a"],
    ".aac": ["audio/aac", "audio/aacp"],
    ".amr": ["audio/amr"],
    ".ogg": ["audio/ogg", "video/ogg"],
    ".wav": ["audio/wav", "audio/x-wav"],
    ".pdf": ["application/pdf"],
    ".txt": ["text/plain"],
    ".csv": ["text/csv", "application/csv", "application/vnd.ms-excel"],
    ".doc": ["application/msword"],
    ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ".xls": ["application/vnd.ms-excel", "application/msexcel"],
    ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ".ppt": ["application/vnd.ms-powerpoint"],
    ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"]
};

const communicationUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: COMMUNICATION_FILE_LIMIT, files: 1 },
    fileFilter: (req, file, cb) => {
        const path = require("node:path");
        const ext = path.extname(String(file.originalname || "").toLowerCase());
        const allowed = allowedFileTypes[ext];
        const normalizedMime = String(file.mimetype || "").toLowerCase().split(";")[0].trim();
        if (!allowed || !allowed.includes(normalizedMime)) {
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
        COMMUNICATION_REPLY_INVALID: 400,
        COMMUNICATION_REPLY_TARGET_NOT_FOUND: 404,
        COMMUNICATION_MESSAGE_LIMIT_INVALID: 400,
        COMMUNICATION_MESSAGE_CURSOR_INVALID: 400,
        COMMUNICATION_ATTACHMENT_INVALID: 400,
        COMMUNICATION_UPLOAD_INVALID: 400,
        COMMUNICATION_UPLOAD_NOT_FOUND: 404,
        COMMUNICATION_UPLOAD_NOT_COMPLETE: 400,
        COMMUNICATION_UPLOAD_ACCESS_DENIED: 403,
        COMMUNICATION_STORAGE_UNAVAILABLE: 503,
        COMMUNICATION_FILE_TYPE_NOT_ALLOWED: 400,
        COMMUNICATION_REACTION_INVALID: 400,
        COMMUNICATION_PIN_STATE_INVALID: 400,
        COMMUNICATION_SEARCH_QUERY_INVALID: 400,
        COMMUNICATION_SEARCH_LIMIT_INVALID: 400,
        COMMUNICATION_MESSAGE_NOT_FOUND: 404
    };

    if (statusMap[code]) {
        return res.status(statusMap[code]).json({
            success: false,
            error: code
        });
    }

    console.error("[COMMUNICATION_MESSAGE_ERROR]", {
        fallbackCode,
        errorName: error && error.name ? error.name : "UnknownError",
        errorCode: error && error.code ? String(error.code) : null,
        errorMessage: error && error.message
            ? String(error.message).slice(0, 500)
            : "Unknown error"
    });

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

router.get("/communication/unread-count", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService ||
        typeof featureService.countUnreadMessages !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_UNREAD_COUNT_UNAVAILABLE"
        });
    }

    try {
        const result = await featureService.countUnreadMessages({
            actor: req.user
        });

        return res.json({
            success: true,
            count: result.count,
            scanLimitPerRoom: result.scanLimitPerRoom
        });
    } catch (error) {
        console.error("COMMUNICATION_UNREAD_COUNT_FAILED");
        return res.status(500).json({
            success: false,
            error: "COMMUNICATION_UNREAD_COUNT_FAILED"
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

        // Add reaction totals to this page without changing message storage.
        if (featureService &&
            typeof featureService.listReactions === "function" &&
            Array.isArray(page.messages)) {
            page.messages = await Promise.all(page.messages.map(async message => {
                if (!message || typeof message.id !== "string") {
                    return message;
                }

                const aggregate = await featureService.listReactions({
                    actor: req.user,
                    roomId: req.params.roomId,
                    messageId: message.id
                });

                return {
                    ...message,
                    reactions: Array.isArray(aggregate.reactions)
                        ? aggregate.reactions
                        : []
                };
            }));
        }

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

router.post("/communication/rooms/:roomId/upload-url", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    try {
        const roomId = req.params.roomId;
        if (!/^(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(roomId)) {
            return res.status(404).json({ success: false, error: "COMMUNICATION_ROOM_NOT_FOUND" });
        }

        if (!db || !pendingUploads || !supabaseFileStorage) {
            return res.status(503).json({ success: false, error: "COMMUNICATION_STORAGE_UNAVAILABLE" });
        }

        const originalName = safeOriginalName(req.body?.name);
        const mimeType = String(req.body?.mimeType || "").toLowerCase().split(";")[0].trim();
        const size = Number(req.body?.size);
        const ext = require("node:path").extname(originalName.toLowerCase());

        if (!allowedFileTypes[ext] || !allowedFileTypes[ext].includes(mimeType)) {
            return res.status(400).json({ success: false, error: "COMMUNICATION_FILE_TYPE_NOT_ALLOWED" });
        }
        if (!Number.isSafeInteger(size) || size < 1 || size > COMMUNICATION_FILE_LIMIT) {
            return res.status(400).json({ success: false, error: "COMMUNICATION_FILE_INVALID" });
        }

        const upload = await supabaseFileStorage.createUploadUrl({
            folder: "communication/" + roomId,
            mimeType,
            originalName
        });

        const now = Date.now();
        await pendingUploads.doc(upload.uploadId).create({
            uploadId: upload.uploadId,
            roomId,
            storageProvider: "supabase",
            storagePath: upload.storagePath,
            originalName,
            mimeType,
            size,
            actorUid: req.user.uid,
            actorRole: req.user.role,
            createdAtMs: now,
            expiresAtMs: now + 30 * 60 * 1000
        });

        return res.status(201).json({
            success: true,
            uploadId: upload.uploadId,
            storagePath: upload.storagePath,
            signedUrl: upload.signedUrl,
            token: upload.token
        });
    } catch (error) {
        return handleMessageError(res, error, "COMMUNICATION_UPLOAD_URL_FAILED");
    }
});

router.post("/communication/rooms/:roomId/messages", uploadCommunicationFile, async (req, res) => {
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
        let pendingUploadRef = null;

        if (req.body?.uploadId) {
            const uploadId = String(req.body.uploadId);
            if (!/^[0-9a-f-]{36}$/i.test(uploadId) ||
                !db || !pendingUploads || !supabaseFileStorage) {
                return res.status(400).json({ success: false, error: "COMMUNICATION_UPLOAD_INVALID" });
            }

            pendingUploadRef = pendingUploads.doc(uploadId);
            const pendingSnap = await pendingUploadRef.get();
            if (!pendingSnap.exists) {
                return res.status(404).json({ success: false, error: "COMMUNICATION_UPLOAD_NOT_FOUND" });
            }

            const pending = pendingSnap.data() || {};
            if (pending.actorUid !== req.user.uid ||
                pending.actorRole !== req.user.role ||
                pending.roomId !== roomId ||
                pending.storageProvider !== "supabase" ||
                !Number.isFinite(pending.expiresAtMs) ||
                pending.expiresAtMs < Date.now() ||
                typeof pending.storagePath !== "string" ||
                !pending.storagePath.startsWith("communication/" + roomId + "/") ||
                pending.storagePath.includes("..")) {
                return res.status(403).json({ success: false, error: "COMMUNICATION_UPLOAD_ACCESS_DENIED" });
            }

            const uploaded = await supabaseFileStorage.verifyUploadedFile(pending.storagePath);
            if (!uploaded) {
                return res.status(400).json({ success: false, error: "COMMUNICATION_UPLOAD_NOT_COMPLETE" });
            }

            attachment = {
                storageProvider: "supabase",
                storagePath: pending.storagePath,
                originalName: safeOriginalName(pending.originalName),
                mimeType: pending.mimeType,
                size: pending.size
            };
        } else if (req.file) {
            const { storageBucket } = require("./firebase");
            const ext = require("node:path").extname(
                String(req.file.originalname || "").toLowerCase()
            );
            const mimeType = String(req.file.mimetype || "").toLowerCase().split(";")[0].trim();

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
                storageProvider: "firebase",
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
            attachment,
            replyTo: req.body?.replyTo ?? null
        });

        if (pendingUploadRef) {
            await pendingUploadRef.delete();
        }

        // Push notification is sent only after the message is persisted.
        // A push failure must never fail or undo the message.
        try {
            if (notificationEngine &&
                typeof notificationEngine.createForRecipients === "function") {
                const trustedOwnerUid = String(ownerUid || "").trim();
                const trustedManager = await resolveTrustedManager();

                let recipientUids = [];

                if (roomId === "private") {
                    if (req.user.role === "owner" && trustedManager?.uid) {
                        recipientUids = [trustedManager.uid];
                    } else if (req.user.role === "manager" && trustedOwnerUid) {
                        recipientUids = [trustedOwnerUid];
                    }
                } else {
                    recipientUids = [
                        trustedOwnerUid,
                        trustedManager?.uid
                    ].filter(Boolean);
                }

                if (recipientUids.length) {
                    await notificationEngine.createForRecipients({
                        recipientUids,
                        excludeUid: req.user.uid,
                        type: "communication",
                        title: "አዲስ መልዕክት",
                        body: roomId === "private"
                            ? "በግል ውይይት አዲስ መልዕክት ደርሷል።"
                            : "በጋራ ውይይት አዲስ መልዕክት ደርሷል።",
                        route: "/yamgiftet-ai-v2/communication.html",
                        sourceId: message.id,
                        idempotencyKey: "communication:" + message.id,
                        metadata: { roomId }
                    });
                }
            }
        } catch (notificationError) {
            console.error(
                "[COMMUNICATION_PUSH_NOTIFICATION_FAILED]",
                notificationError && notificationError.message
            );
        }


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


router.get("/communication/rooms/:roomId/messages/:messageId/reactions", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService || typeof featureService.listReactions !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const result = await featureService.listReactions({
            actor: req.user,
            roomId: req.params.roomId,
            messageId: req.params.messageId
        });

        return res.json({ success: true, ...result });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_REACTIONS_LIST_FAILED"
        );
    }
});

router.post("/communication/rooms/:roomId/messages/:messageId/reactions", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService ||
        typeof featureService.setReaction !== "function" ||
        typeof featureService.listReactions !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const roomId = req.params.roomId;
        const messageId = req.params.messageId;

        const reaction = await featureService.setReaction({
            actor: req.user,
            roomId,
            messageId,
            emoji: req.body?.emoji
        });

        const aggregate = await featureService.listReactions({
            actor: req.user,
            roomId,
            messageId
        });

        const payload = {
            roomId,
            messageId,
            reactions: aggregate.reactions
        };

        // Persist first; then notify only sockets in this communication room.
        try {
            const io = req.app.get("io");
            if (io && typeof io.to === "function") {
                io.to("communication:room:" + roomId)
                    .emit("communication:message:reactions", payload);
            }
        } catch (socketError) {
            console.error("COMMUNICATION_REACTION_SOCKET_FAILED");
        }

        return res.json({
            success: true,
            reaction,
            ...aggregate
        });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_REACTION_UPDATE_FAILED"
        );
    }
});

router.get("/communication/rooms/:roomId/search", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService || typeof featureService.searchMessages !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const limit = req.query.limit === undefined
            ? 20
            : Number(req.query.limit);

        const result = await featureService.searchMessages({
            actor: req.user,
            roomId: req.params.roomId,
            query: req.query.q,
            limit
        });

        return res.json({ success: true, ...result });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_SEARCH_FAILED"
        );
    }
});

router.get("/communication/rooms/:roomId/pins", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService || typeof featureService.listPinned !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const result = await featureService.listPinned({
            actor: req.user,
            roomId: req.params.roomId
        });

        return res.json({ success: true, ...result });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_PINS_LIST_FAILED"
        );
    }
});

router.post("/communication/rooms/:roomId/messages/:messageId/pin", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService ||
        typeof featureService.setPinned !== "function" ||
        typeof featureService.listPinned !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const roomId = req.params.roomId;
        const messageId = req.params.messageId;

        const pin = await featureService.setPinned({
            actor: req.user,
            roomId,
            messageId,
            pinned: req.body?.pinned === undefined
                ? true
                : req.body.pinned
        });

        const aggregate = await featureService.listPinned({
            actor: req.user,
            roomId
        });

        const payload = {
            roomId,
            pins: aggregate.messages
        };

        // Notify only clients connected to this communication room.
        try {
            const io = req.app.get("io");
            if (io && typeof io.to === "function") {
                io.to("communication:room:" + roomId)
                    .emit("communication:message:pins", payload);
            }
        } catch (socketError) {
            console.error("COMMUNICATION_PIN_SOCKET_FAILED");
        }

        return res.json({
            success: true,
            pin,
            pins: aggregate.messages
        });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_PIN_UPDATE_FAILED"
        );
    }
});

router.get("/communication/media/:roomId/:messageId", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;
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
        const safeInline = /^(image\/(jpeg|png|webp|gif)|audio\/(mpeg|mp4|ogg|wav|webm)|video\/(mp4|webm|ogg)|application\/pdf)$/.test(
            String(attachment.mimeType || "").toLowerCase().split(";")[0]
        );
        res.setHeader("Content-Disposition",
            (safeInline ? "inline" : "attachment") +
            "; filename*=UTF-8''" + encodeURIComponent(filename));
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");

        const provider = attachment.storageProvider || "firebase";

        if (provider === "supabase") {
            if (!supabaseFileStorage ||
                !/^communication\/(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})\/[0-9a-f-]{36}$/i.test(attachment.storagePath)) {
                return res.status(404).json({ success: false, error: "COMMUNICATION_MEDIA_NOT_FOUND" });
            }

            const signedUrl = await supabaseFileStorage.createDownloadUrl(
                attachment.storagePath,
                120
            );
            return res.redirect(302, signedUrl);
        }

        if (provider !== "firebase") {
            return res.status(404).json({ success: false, error: "COMMUNICATION_MEDIA_NOT_FOUND" });
        }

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


router.post("/communication/rooms/:roomId/messages/:messageId/read", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService ||
        typeof featureService.markRead !== "function" ||
        typeof featureService.listReadReceipts !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const roomId = req.params.roomId;
        const messageId = req.params.messageId;

        const result = await featureService.markRead({
            actor: req.user,
            roomId,
            messageId
        });

        const aggregate = await featureService.listReadReceipts({
            actor: req.user,
            roomId,
            messageId
        });

        const payload = {
            roomId,
            messageId,
            receipts: aggregate.receipts
        };

        // Notify only after the read receipt has been persisted.
        try {
            const io = req.app.get("io");
            if (io && typeof io.to === "function") {
                io.to("communication:room:" + roomId)
                    .emit("communication:message:read", payload);
            }
        } catch (socketError) {
            console.error("COMMUNICATION_READ_SOCKET_FAILED");
        }

        return res.json({
            success: true,
            ...result,
            receipts: aggregate.receipts
        });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_MESSAGE_READ_FAILED"
        );
    }
});

router.get("/communication/rooms/:roomId/messages/:messageId/read-receipts", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    if (!featureService ||
        typeof featureService.listReadReceipts !== "function") {
        return res.status(503).json({
            success: false,
            error: "COMMUNICATION_FEATURE_UNAVAILABLE"
        });
    }

    try {
        const result = await featureService.listReadReceipts({
            actor: req.user,
            roomId: req.params.roomId,
            messageId: req.params.messageId
        });

        return res.json({ success: true, ...result });
    } catch (error) {
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_READ_RECEIPTS_LIST_FAILED"
        );
    }
});

return router;
}

module.exports = { createCommunicationRoutes };
