"use strict";

const crypto = require("crypto");
const { db, Timestamp } = require("./firebase");
const { createActivityAudit } = require("./activity-audit");

const { COLLECTION, DEFAULT_ROOMS } = require("./communication-constants");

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
    audit = createActivityAudit({ db: database }),
    roomsCacheTtlMs = 30000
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

    const cacheTtl = Number.isFinite(roomsCacheTtlMs)
        ? Math.max(0, Math.min(roomsCacheTtlMs, 120000))
        : 30000;

    let roomsCache = null;
    let roomsCacheExpiresAt = 0;
    let roomsInFlight = null;

    function invalidateRoomsCache() {
        roomsCache = null;
        roomsCacheExpiresAt = 0;
    }

    function cloneRooms(rooms) {
        return rooms.map(room => ({ ...room }));
    }

    async function listRooms() {
        const now = Date.now();

        if (roomsCache && now < roomsCacheExpiresAt) {
            return cloneRooms(roomsCache);
        }

        if (roomsInFlight) {
            return cloneRooms(await roomsInFlight);
        }

        roomsInFlight = (async () => {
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
        })();

        try {
            const rooms = await roomsInFlight;

            if (cacheTtl > 0) {
                roomsCache = cloneRooms(rooms);
                roomsCacheExpiresAt = Date.now() + cacheTtl;
            }

            return cloneRooms(rooms);
        } finally {
            roomsInFlight = null;
        }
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

        const createdRoom = await database.runTransaction(async transaction => {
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

        invalidateRoomsCache();
        return createdRoom;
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
