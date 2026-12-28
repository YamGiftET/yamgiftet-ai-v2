"use strict";

const { COLLECTION, DEFAULT_ROOMS } = require("./communication-constants");
const { createActivityAudit } = require("./activity-audit");

const MAX_SEARCH_SCAN = 200;
const MAX_SEARCH_RESULTS = 50;
const ALLOWED_REACTIONS = new Set([
    "👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉", "👀"
]);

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

function validateMessageId(messageId) {
    if (
        typeof messageId !== "string" ||
        !/^[A-Za-z0-9_-]{1,150}$/.test(messageId)
    ) {
        throw new Error("COMMUNICATION_MESSAGE_NOT_FOUND");
    }
}

function serializeTimestamp(value) {
    if (value && typeof value.toDate === "function") {
        return value.toDate().toISOString();
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    return null;
}

function createCommunicationFeatureService(options = {}) {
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

    // Per-user unread count cache. This is process-local and intentionally short-lived.
    const unreadCountCache = new Map();
    const unreadCountInFlight = new Map();
    const unreadCountVersions = new Map();
    const unreadCacheTtlMs = Number.isFinite(options.unreadCacheTtlMs)
        ? Math.max(0, Math.min(options.unreadCacheTtlMs, 120000))
        : 30000;

    function invalidateUnreadCountCache(uid) {
        unreadCountVersions.set(uid, (unreadCountVersions.get(uid) || 0) + 1);
        unreadCountCache.delete(uid);
    }

    function roomRef(roomId) {
        return database.collection(COLLECTION).doc(roomId);
    }

    async function verifyRoom(transaction, roomId) {
        const defaultRoom = DEFAULT_ROOMS.find(room => room.id === roomId);
        if (defaultRoom) return defaultRoom;

        const snapshot = await transaction.get(roomRef(roomId));
        if (!snapshot.exists) {
            throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
        }

        const data = snapshot.data() || {};
        if (data.type !== "shared" || data.status !== "active") {
            throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
        }

        return { id: roomId, name: data.name, type: "shared" };
    }

    function messageRef(roomId, messageId) {
        return roomRef(roomId).collection("messages").doc(messageId);
    }

    function writeAudit(transaction, actor, eventType, roomId, messageId, metadata = {}) {
        audit.writeInTransaction(transaction, {
            actor,
            eventType,
            module: "communication",
            recordId: messageId,
            result: "success",
            metadata: { roomId, ...metadata }
        });
    }

    async function setReaction({ actor, roomId, messageId, emoji } = {}) {
        validateActor(actor);
        validateRoomId(roomId);
        validateMessageId(messageId);

        if (typeof emoji !== "string" || !ALLOWED_REACTIONS.has(emoji)) {
            throw new Error("COMMUNICATION_REACTION_INVALID");
        }

        const targetRef = messageRef(roomId, messageId);
        const reactionRef = targetRef.collection("reactions").doc(actor.uid);

        return database.runTransaction(async transaction => {
            await verifyRoom(transaction, roomId);

            const messageSnapshot = await transaction.get(targetRef);
            if (!messageSnapshot.exists) {
                throw new Error("COMMUNICATION_MESSAGE_NOT_FOUND");
            }

            const existing = await transaction.get(reactionRef);
            const previous = existing.exists ? existing.data() || {} : null;

            if (previous && previous.emoji === emoji) {
                transaction.delete(reactionRef);
                writeAudit(transaction, actor, "communication.message.reaction.remove",
                    roomId, messageId, { emoji });
                return { messageId, emoji: null, removed: true };
            }

            transaction.set(reactionRef, {
                uid: actor.uid,
                role: actor.role,
                emoji,
                updatedAt: timestamp.now()
            });

            writeAudit(transaction, actor, "communication.message.reaction.set",
                roomId, messageId, { emoji });

            return { messageId, emoji, removed: false };
        });
    }

    async function listReactions({ actor, roomId, messageId } = {}) {
        validateActor(actor);
        validateRoomId(roomId);
        validateMessageId(messageId);

        const targetRef = messageRef(roomId, messageId);

        await database.runTransaction(async transaction => {
            await verifyRoom(transaction, roomId);

            const messageSnapshot = await transaction.get(targetRef);
            if (!messageSnapshot.exists) {
                throw new Error("COMMUNICATION_MESSAGE_NOT_FOUND");
            }
        });

        const snapshot = await targetRef.collection("reactions").get();
        const totals = new Map();

        for (const emoji of ALLOWED_REACTIONS) {
            totals.set(emoji, {
                emoji,
                count: 0,
                reactedByMe: false
            });
        }

        for (const doc of snapshot.docs || []) {
            const data = doc.data() || {};
            if (!ALLOWED_REACTIONS.has(data.emoji)) continue;

            const item = totals.get(data.emoji);
            item.count += 1;

            if (doc.id === actor.uid) {
                item.reactedByMe = true;
            }
        }

        return {
            messageId,
            reactions: [...totals.values()].filter(item => item.count > 0)
        };
    }

    async function setPinned({ actor, roomId, messageId, pinned = true } = {}) {
        validateActor(actor);
        validateRoomId(roomId);
        validateMessageId(messageId);

        if (typeof pinned !== "boolean") {
            throw new Error("COMMUNICATION_PIN_STATE_INVALID");
        }

        const targetRef = messageRef(roomId, messageId);
        const pinRef = roomRef(roomId)
            .collection("pinnedMessages")
            .doc(messageId);

        return database.runTransaction(async transaction => {
            await verifyRoom(transaction, roomId);

            const messageSnapshot = await transaction.get(targetRef);
            if (!messageSnapshot.exists) {
                throw new Error("COMMUNICATION_MESSAGE_NOT_FOUND");
            }

            const pinSnapshot = await transaction.get(pinRef);

            if (pinned) {
                if (!pinSnapshot.exists) {
                    transaction.set(pinRef, {
                        messageId,
                        pinnedByUid: actor.uid,
                        pinnedByRole: actor.role,
                        pinnedAt: timestamp.now()
                    });
                }
            } else if (pinSnapshot.exists) {
                transaction.delete(pinRef);
            }

            writeAudit(
                transaction,
                actor,
                pinned
                    ? "communication.message.pin"
                    : "communication.message.unpin",
                roomId,
                messageId
            );

            return { messageId, pinned };
        });
    }

    async function listPinned({ actor, roomId } = {}) {
        validateActor(actor);
        validateRoomId(roomId);

        await database.runTransaction(async transaction => {
            await verifyRoom(transaction, roomId);
        });

        const snapshot = await roomRef(roomId)
            .collection("pinnedMessages")
            .get();

        const messages = [];

        for (const doc of snapshot.docs) {
            const messageSnapshot = await messageRef(roomId, doc.id).get();
            if (!messageSnapshot.exists) continue;

            const data = messageSnapshot.data() || {};
            const pin = doc.data() || {};

            messages.push({
                id: doc.id,
                roomId,
                text: typeof data.text === "string" ? data.text : "",
                attachment: data.attachment || null,
                senderUid: data.senderUid || null,
                senderRole: data.senderRole || null,
                createdAt: serializeTimestamp(data.createdAt),
                pinnedAt: serializeTimestamp(pin.pinnedAt),
                pinnedByUid: pin.pinnedByUid || null,
                pinnedByRole: pin.pinnedByRole || null
            });
        }

        messages.sort((a, b) =>
            (Date.parse(b.pinnedAt || "") || 0) -
            (Date.parse(a.pinnedAt || "") || 0)
        );

        return { messages };
    }

    async function markRead({ actor, roomId, messageId } = {}) {
        validateActor(actor);
        validateRoomId(roomId);
        validateMessageId(messageId);

        const targetRef = messageRef(roomId, messageId);
        const receiptRef = targetRef.collection("readReceipts").doc(actor.uid);

        const result = await database.runTransaction(async transaction => {
            await verifyRoom(transaction, roomId);

            const messageSnapshot = await transaction.get(targetRef);
            if (!messageSnapshot.exists) {
                throw new Error("COMMUNICATION_MESSAGE_NOT_FOUND");
            }

            const receiptSnapshot = await transaction.get(receiptRef);
            if (receiptSnapshot.exists) {
                return { messageId, alreadyRead: true };
            }

            transaction.create(receiptRef, {
                uid: actor.uid,
                role: actor.role,
                readAt: timestamp.now()
            });

            writeAudit(transaction, actor, "communication.message.read",
                roomId, messageId);

            return { messageId, alreadyRead: false };
        });

        if (!result.alreadyRead) {
            invalidateUnreadCountCache(actor.uid);
        }

        return result;
    }

    async function listReadReceipts({ actor, roomId, messageId } = {}) {
        validateActor(actor);
        validateRoomId(roomId);
        validateMessageId(messageId);

        const targetRef = messageRef(roomId, messageId);

        await database.runTransaction(async transaction => {
            await verifyRoom(transaction, roomId);

            const messageSnapshot = await transaction.get(targetRef);
            if (!messageSnapshot.exists) {
                throw new Error("COMMUNICATION_MESSAGE_NOT_FOUND");
            }
        });

        const snapshot = await targetRef.collection("readReceipts").get();
        const receipts = (snapshot.docs || []).map(doc => {
            const data = doc.data() || {};
            return {
                uid: doc.id,
                role: data.role,
                readAt: serializeTimestamp(data.readAt)
            };
        });

        return { messageId, receipts };
    }

    async function countUnreadMessages({ actor } = {}) {
        validateActor(actor);

        const uid = actor.uid;
        const now = Date.now();
        const cached = unreadCountCache.get(uid);

        if (cached && cached.expiresAt > now) {
            return { ...cached.result, cached: true };
        }

        const existingRequest = unreadCountInFlight.get(uid);
        if (existingRequest) {
            return existingRequest;
        }

        const version = unreadCountVersions.get(uid) || 0;

        const request = (async () => {
            const roomIds = new Set(DEFAULT_ROOMS.map(room => room.id));
            const customRooms = await database.collection(COLLECTION).get();

            for (const doc of customRooms.docs || []) {
                const data = doc.data() || {};
                if (data.type === "shared" && data.status === "active") {
                    roomIds.add(doc.id);
                }
            }

            let count = 0;
            await Promise.all(Array.from(roomIds).map(async roomId => {
                const snapshot = await roomRef(roomId)
                    .collection("messages")
                    .orderBy("createdAt", "desc")
                    .limit(50)
                    .get();

                const checks = await Promise.all((snapshot.docs || []).map(async doc => {
                    const data = doc.data() || {};
                    if (data.senderUid === uid) return 0;

                    const receipt = await doc.ref
                        .collection("readReceipts")
                        .doc(uid)
                        .get();

                    return receipt.exists ? 0 : 1;
                }));

                count += checks.reduce((sum, value) => sum + value, 0);
            }));

            const result = { count, scanLimitPerRoom: 50 };

            // Do not cache a result if a read receipt invalidated this request while it ran.
            if (
                unreadCacheTtlMs > 0 &&
                (unreadCountVersions.get(uid) || 0) === version
            ) {
                if (unreadCountCache.size >= 1000) {
                    const oldestUid = unreadCountCache.keys().next().value;
                    if (oldestUid !== undefined) unreadCountCache.delete(oldestUid);
                }

                unreadCountCache.set(uid, {
                    result,
                    expiresAt: Date.now() + unreadCacheTtlMs
                });
            }

            return result;
        })();

        unreadCountInFlight.set(uid, request);

        try {
            return await request;
        } finally {
            if (unreadCountInFlight.get(uid) === request) {
                unreadCountInFlight.delete(uid);
            }
        }
    }

    async function searchMessages({
        actor,
        roomId,
        query,
        limit = 20
    } = {}) {
        validateActor(actor);
        validateRoomId(roomId);

        if (
            typeof query !== "string" ||
            query.trim().length < 2 ||
            query.trim().length > 100
        ) {
            throw new Error("COMMUNICATION_SEARCH_QUERY_INVALID");
        }

        if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > MAX_SEARCH_RESULTS
        ) {
            throw new Error("COMMUNICATION_SEARCH_LIMIT_INVALID");
        }

        const parentRef = roomRef(roomId);

        if (!DEFAULT_ROOMS.some(room => room.id === roomId)) {
            const roomSnapshot = await parentRef.get();
            if (!roomSnapshot.exists) {
                throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
            }

            const room = roomSnapshot.data() || {};
            if (room.type !== "shared" || room.status !== "active") {
                throw new Error("COMMUNICATION_ROOM_NOT_FOUND");
            }
        }

        const normalizedQuery = query.trim().toLocaleLowerCase();
        const snapshot = await parentRef
            .collection("messages")
            .orderBy("createdAt", "desc")
            .limit(MAX_SEARCH_SCAN)
            .get();

        const matches = [];

        for (const doc of snapshot.docs) {
            if (matches.length >= limit) break;

            const data = doc.data() || {};
            const text = typeof data.text === "string" ? data.text : "";

            if (text.toLocaleLowerCase().includes(normalizedQuery)) {
                matches.push({
                    id: doc.id,
                    roomId,
                    text,
                    attachment: data.attachment || null,
                    senderUid: data.senderUid || null,
                    senderRole: data.senderRole || null,
                    createdAt: serializeTimestamp(data.createdAt)
                });
            }
        }

        return {
            messages: matches,
            scanned: snapshot.docs.length,
            scanLimit: MAX_SEARCH_SCAN,
            hasMoreToScan: snapshot.docs.length === MAX_SEARCH_SCAN
        };
    }

    return {
        setReaction,
        listReactions,
        setPinned,
        listPinned,
        markRead,
        listReadReceipts,
        countUnreadMessages,
        searchMessages
    };
}

module.exports = {
    MAX_SEARCH_SCAN,
    MAX_SEARCH_RESULTS,
    ALLOWED_REACTIONS,
    createCommunicationFeatureService
};
