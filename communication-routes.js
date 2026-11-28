"use strict";

const express = require("express");
const { listRooms, createRoom } = require("./communication-service");
const {
    sendMessage,
    listMessages,
    MAX_PAGE_SIZE
} = require("./communication-message-service");

const router = express.Router();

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
        COMMUNICATION_MESSAGE_CURSOR_INVALID: 400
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

router.get("/communication/session", (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    return res.json({
        success: true,
        role: req.user.role
    });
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

router.post("/communication/rooms/:roomId/messages", async (req, res) => {
    if (!isCommunicationActor(req, res)) return;

    try {
        const message = await sendMessage({
            actor: req.user,
            roomId: req.params.roomId,
            text: req.body?.text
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
        return handleMessageError(
            res,
            error,
            "COMMUNICATION_MESSAGE_SEND_FAILED"
        );
    }
});

module.exports = router;
