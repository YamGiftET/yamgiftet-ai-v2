"use strict";

const crypto = require("crypto");
const { db, Timestamp } = require("./firebase");
const { createActivityAudit } = require("./activity-audit");

const COLLECTION = "communicationRooms";

const DEFAULT_ROOMS = Object.freeze([
    { id: "private", name: "Private Chat", type: "private" },
    { id: "sales", name: "Sales", type: "shared" },
    { id: "stock", name: "Stock", type: "shared" },
    { id: "finance", name: "Finance", type: "shared" },
    { id: "orders", name: "Orders", type: "shared" },
    { id: "delivery", name: "Delivery", type: "shared" },
    { id: "management", name: "Management", type: "shared" }
]);

function normalizeRoomName(value) {
    if (typeof value !== "string") {
        throw new Error("COMMUNICATION_ROOM_NAME_INVALID");
    }

    const name = value.normalize("NFKC").trim().replace(/\s+/g, " ");

    if (!name || name.length > 50) {
        throw new Error("COMMUNICATION_ROOM_NAME_INVALID");
    }

    return name;
}

function roomNameKey(name) {
    return name.toLocaleLowerCase("en");
}

function customRoomId(name) {
    const hash = crypto
        .createHash("sha256")
        .update(roomNameKey(name), "utf8")
        .digest("hex");

    return `custom_${hash}`;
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

function createCommunicationService({
    database = db,
    timestamp = Timestamp,
    audit = createActivityAudit({ db: database })
} = {}) {
    if (!database || typeof database.collection !== "function") {
        throw new Error("COMMUNICATION_DATABASE_REQUIRED");
    }

    if (!database || typeof database.runTransaction !== "function") {
        throw new Error("COMMUNICATION_TRANSACTION_REQUIRED");
    }

    if (!timestamp || typeof timestamp.now !== "function") {
        throw new Error("COMMUNICATION_TIMESTAMP_REQUIRED");
    }

    if (!audit || typeof audit.writeInTransaction !== "function") {
        throw new Error("COMMUNICATION_AUDIT_REQUIRED");
    }

    async function listRooms() {
        const snapshot = await database.collection(COLLECTION).get();

        const customRooms = snapshot.docs
            .map(doc => {
                const data = doc.data();

                if (
                    data.status !== "active" ||
                    data.type !== "shared" ||
                    typeof data.name !== "string"
                ) {
                    return null;
                }

                return {
                    id: doc.id,
                    name: data.name,
                    type: "shared",
                    createdAt: serializeTimestamp(data.createdAt)
                };
            })
            .filter(Boolean);

        return [
            ...DEFAULT_ROOMS.map(room => ({ ...room })),
            ...customRooms
        ];
    }

    async function createRoom({ actor, name } = {}) {
        if (!actor || !actor.uid || actor.role !== "owner") {
            throw new Error("COMMUNICATION_ROOM_OWNER_ONLY");
        }

        const normalizedName = normalizeRoomName(name);
        const normalizedKey = roomNameKey(normalizedName);

        const existingDefault = DEFAULT_ROOMS.some(
            room => roomNameKey(room.name) === normalizedKey
        );

        if (existingDefault) {
            throw new Error("COMMUNICATION_ROOM_ALREADY_EXISTS");
        }

        const roomId = customRoomId(normalizedName);
        const roomRef = database.collection(COLLECTION).doc(roomId);

        return database.runTransaction(async transaction => {
            const existing = await transaction.get(roomRef);

            if (existing.exists) {
                throw new Error("COMMUNICATION_ROOM_ALREADY_EXISTS");
            }

            const room = {
                name: normalizedName,
                type: "shared",
                status: "active",
                createdByUid: actor.uid,
                createdAt: timestamp.now()
            };

            transaction.create(roomRef, room);

            audit.writeInTransaction(transaction, {
                actor,
                eventType: "communication.room.create",
                module: "communication",
                recordId: roomId,
                result: "success",
                metadata: {
                    roomName: normalizedName,
                    roomType: "shared"
                }
            });

            return {
                id: roomId,
                name: normalizedName,
                type: "shared",
                createdAt: room.createdAt
            };
        });
    }

    return { listRooms, createRoom };
}

const defaultService = createCommunicationService({
    database: db,
    timestamp: Timestamp,
    audit: createActivityAudit({ db })
});

module.exports = {
    COLLECTION,
    DEFAULT_ROOMS,
    createCommunicationService,
    listRooms: defaultService.listRooms,
    createRoom: defaultService.createRoom,
    normalizeRoomName
};
