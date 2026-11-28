"use strict";

const ROOM_PREFIX = "communication:room:";

function createCommunicationSocketEvents({ io, listRooms } = {}) {
    if (!io || typeof io.on !== "function") {
        throw new Error("COMMUNICATION_SOCKET_IO_REQUIRED");
    }

    if (typeof listRooms !== "function") {
        throw new Error("COMMUNICATION_ROOM_LIST_REQUIRED");
    }

    io.on("connection", (socket) => {
        const user = socket.data && socket.data.user;

        if (
            !user ||
            typeof user.uid !== "string" ||
            !["owner", "manager"].includes(user.role)
        ) {
            socket.disconnect(true);
            return;
        }

        socket.on("communication:room:join", async (payload, acknowledge) => {
            const ack = typeof acknowledge === "function"
                ? acknowledge
                : () => {};

            try {
                const roomId = payload && payload.roomId;

                if (
                    typeof roomId !== "string" ||
                    !roomId ||
                    roomId.length > 100
                ) {
                    return ack({
                        success: false,
                        error: "COMMUNICATION_ROOM_INVALID"
                    });
                }

                const rooms = await listRooms();
                const roomExists = Array.isArray(rooms) &&
                    rooms.some(room => room && room.id === roomId);

                if (!roomExists) {
                    return ack({
                        success: false,
                        error: "COMMUNICATION_ROOM_NOT_FOUND"
                    });
                }

                await socket.join(ROOM_PREFIX + roomId);

                return ack({
                    success: true,
                    roomId
                });
            } catch (_) {
                return ack({
                    success: false,
                    error: "COMMUNICATION_ROOM_JOIN_FAILED"
                });
            }
        });

        socket.on("communication:room:leave", async (payload, acknowledge) => {
            const ack = typeof acknowledge === "function"
                ? acknowledge
                : () => {};

            try {
                const roomId = payload && payload.roomId;

                if (
                    typeof roomId !== "string" ||
                    !roomId ||
                    roomId.length > 100
                ) {
                    return ack({
                        success: false,
                        error: "COMMUNICATION_ROOM_INVALID"
                    });
                }

                await socket.leave(ROOM_PREFIX + roomId);

                return ack({
                    success: true,
                    roomId
                });
            } catch (_) {
                return ack({
                    success: false,
                    error: "COMMUNICATION_ROOM_LEAVE_FAILED"
                });
            }
        });
    });

    return {
        roomPrefix: ROOM_PREFIX
    };
}

module.exports = {
    ROOM_PREFIX,
    createCommunicationSocketEvents
};
