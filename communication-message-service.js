"use strict";

const {
    createActivityAudit
} = require("./activity-audit");

const {
    COLLECTION,
    DEFAULT_ROOMS
} = require("./communication-constants");

const MAX_MESSAGE_LENGTH = 4000;
const MAX_PAGE_SIZE = 100;

function validateActor(actor) {
    if (
        !actor ||
        typeof actor.uid !== "string" ||
        !actor.uid.trim() ||
        !["owner", "manager"].includes(actor.role)
    ) {
        throw new Error("COMMUNICATION_ACCESS_DENIED");
    }
}

function validateRoomId(roomId) {
    if (
        typeof roomId !== "string" ||
        !/^(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(roomId)
    ) {
        throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
    }
}

function validateMessageText(text) {
    if (
        typeof text !== "string" ||
        !text.trim() ||
        text.trim().length > MAX_MESSAGE_LENGTH ||
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)
    ) {
        throw new Error("COMMUNICATION_MESSAGE_INVALID");
    }

    return text.trim();
}

function createCommunicationMessageService(options = {}) {
    const needsFirebase = !options.database || !options.timestamp;
    const firebase = needsFirebase ? require("./firebase") : {};
    const database = options.database || firebase.db;
    const timestamp = options.timestamp || firebase.Timestamp;
    const audit = options.audit || createActivityAudit({ db: database });
    if (!database || typeof database.collection !== "function") {
        throw new Error("COMMUNICATION_DATABASE_REQUIRED");
    }

    if (typeof database.runTransaction !== "function") {
        throw new Error("COMMUNICATION_TRANSACTION_REQUIRED");
    }

    if (!timestamp || typeof timestamp.now !== "function") {
        throw new Error("COMMUNICATION_TIMESTAMP_REQUIRED");
    }

    if (!audit || typeof audit.writeInTransaction !== "function") {
        throw new Error("COMMUNICATION_AUDIT_REQUIRED");
    }

    function getRoomReference(roomId) {
        return database.collection(COLLECTION).doc(roomId);
    }

    async function verifyRoom(transaction, roomId) {
        const defaultRoom = DEFAULT_ROOMS.find(room => room.id === roomId);

        if (defaultRoom) {
            return defaultRoom;
        }

        const roomRef = getRoomReference(roomId);
        const snapshot = await transaction.get(roomRef);

        if (!snapshot.exists) {
            throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
        }

        const data = snapshot.data() || {};

        if (data.type !== "shared" || data.status !== "active") {
            throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
        }

        return {
            id: roomId,
            name: data.name,
            type: "shared"
        };
    }

    async function sendMessage({ actor, roomId, text, attachment = null, replyTo = null } = {}) {
        validateActor(actor);
        validateRoomId(roomId);

        const messageText = typeof text === "string" ? text.trim() : "";
        if (messageText.length > MAX_MESSAGE_LENGTH ||
            /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(messageText)) {
            throw new Error("COMMUNICATION_MESSAGE_INVALID");
        }

        if (attachment !== null) {
            if (!attachment || typeof attachment !== "object" ||
                typeof attachment.storagePath !== "string" ||
                !attachment.storagePath.startsWith("communication/" + roomId + "/") ||
                typeof attachment.originalName !== "string" ||
                !attachment.originalName.trim() ||
                attachment.originalName.length > 255 ||
                typeof attachment.mimeType !== "string" ||
                !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(attachment.mimeType) ||
                !Number.isSafeInteger(attachment.size) ||
                attachment.size < 1 || attachment.size > 50 * 1024 * 1024) {
                throw new Error("COMMUNICATION_ATTACHMENT_INVALID");
            }
        }

        if (!messageText && !attachment) {
            throw new Error("COMMUNICATION_MESSAGE_INVALID");
        }

        if (replyTo !== null &&
            (typeof replyTo !== "string" ||
             !/^[A-Za-z0-9_-]{1,150}$/.test(replyTo))) {
            throw new Error("COMMUNICATION_REPLY_INVALID");
        }

        const roomRef = getRoomReference(roomId);
        const messagesRef = roomRef.collection("messages");
        const messageRef = messagesRef.doc();

        return database.runTransaction(async transaction => {
            const room = await verifyRoom(transaction, roomId);

            let replySnapshot = null;

            if (replyTo !== null) {
                const targetRef = messagesRef.doc(replyTo);
                const target = await transaction.get(targetRef);

                if (!target.exists) {
                    throw new Error("COMMUNICATION_REPLY_TARGET_NOT_FOUND");
                }

                const targetData = target.data() || {};
                const targetText = typeof targetData.text === "string"
                    ? targetData.text
                    : "";

                replySnapshot = {
                    messageId: replyTo,
                    text: targetText.slice(0, 200),
                    senderUid: targetData.senderUid || null,
                    senderRole: targetData.senderRole || null,
                    ...(targetData.attachment &&
                        typeof targetData.attachment.originalName === "string"
                        ? { attachmentName: targetData.attachment.originalName.slice(0, 255) }
                        : {})
                };
            }

            const message = {
                roomId,
                text: messageText,
                ...(attachment ? { attachment } : {}),
                ...(replySnapshot ? { replyTo: replySnapshot } : {}),
                senderUid: actor.uid,
                senderRole: actor.role,
                createdAt: timestamp.now()
            };

            transaction.create(messageRef, message);

            audit.writeInTransaction(transaction, {
                actor,
                eventType: "communication.message.send",
                module: "communication",
                recordId: messageRef.id,
                result: "success",
                metadata: {
                    roomId,
                    messageLength: messageText.length,
                    hasAttachment: Boolean(attachment),
                    attachmentSize: attachment ? attachment.size : 0
                }
            });

            return {
                id: messageRef.id,
                roomId,
                roomName: room.name,
                text: messageText,
                attachment: attachment || null,
                replyTo: replySnapshot,
                senderUid: actor.uid,
                senderRole: actor.role,
                createdAt: message.createdAt
            };
        });
    }

    async function listMessages({
        actor,
        roomId,
        limit = MAX_PAGE_SIZE,
        before = null
    } = {}) {
        validateActor(actor);
        validateRoomId(roomId);

        if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > MAX_PAGE_SIZE
        ) {
            throw new Error("COMMUNICATION_MESSAGE_LIMIT_INVALID");
        }

        if (
            before !== null &&
            (
                typeof before !== "string" ||
                !/^[A-Za-z0-9_-]{1,1500}$/.test(before)
            )
        ) {
            throw new Error("COMMUNICATION_MESSAGE_CURSOR_INVALID");
        }

        const roomRef = getRoomReference(roomId);

        if (!DEFAULT_ROOMS.some(room => room.id === roomId)) {
            const roomSnapshot = await roomRef.get();

            if (!roomSnapshot.exists) {
                throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
            }

            const room = roomSnapshot.data() || {};

            if (room.type !== "shared" || room.status !== "active") {
                throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
            }
        }

        const messagesRef = roomRef.collection("messages");
        let query = messagesRef
            .orderBy("createdAt", "desc");

        if (before !== null) {
            const cursorSnapshot = await messagesRef.doc(before).get();

            if (!cursorSnapshot.exists) {
                throw new Error("COMMUNICATION_MESSAGE_CURSOR_INVALID");
            }

            query = query.startAfter(cursorSnapshot);
        }

        const snapshot = await query.limit(limit + 1).get();
        const hasMore = snapshot.docs.length > limit;
        const pageDocs = snapshot.docs.slice(0, limit);

        const messages = pageDocs.map(doc => {
            const data = doc.data() || {};
            const createdAt = data.createdAt;

            return {
                id: doc.id,
                roomId,
                text: data.text || "",
                attachment: data.attachment || null,
                replyTo: data.replyTo || null,
                senderUid: data.senderUid,
                senderRole: data.senderRole,
                createdAt:
                    createdAt && typeof createdAt.toDate === "function"
                        ? createdAt.toDate().toISOString()
                        : createdAt instanceof Date
                            ? createdAt.toISOString()
                            : null
            };
        });

        return {
            messages,
            hasMore,
            nextCursor: hasMore && pageDocs.length
                ? pageDocs[pageDocs.length - 1].id
                : null
        };
    }

    return {
        sendMessage,
        listMessages
    };
}

let defaultService;

function getDefaultService() {
    if (!defaultService) {
        const firebase = require("./firebase");
        defaultService = createCommunicationMessageService({
            database: firebase.db,
            timestamp: firebase.Timestamp,
            audit: createActivityAudit({ db: firebase.db })
        });
    }

    return defaultService;
}

module.exports = {
    MAX_MESSAGE_LENGTH,
    MAX_PAGE_SIZE,
    createCommunicationMessageService,
    sendMessage: (...args) => getDefaultService().sendMessage(...args),
    listMessages: (...args) => getDefaultService().listMessages(...args)
};
