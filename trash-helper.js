const { db } = require("./firebase");
const fs = require("fs");
const path = require("path");
const { createActivityAudit } = require("./activity-audit");
const activityAudit = createActivityAudit({ db });

function clean(value) {
    return String(value ?? "").trim();
}

const GENERIC_TRASH_POLICIES = {
    contacts: {
        type: "contact",
        module: "contacts",
        eventType: "contact.trashed"
    },
    deliveredOrders: {
        type: "deliveredOrder",
        module: "delivered",
        eventType: "delivered-order.trashed"
    },
    suppliers: {
        type: "supplier",
        module: "suppliers",
        eventType: "supplier.trashed"
    },
    notes: {
        type: "note",
        module: "notes",
        eventType: "note.trashed"
    },
    appointmentHistory: {
        type: "appointment-history",
        module: "appointments",
        eventType: "appointment.history.trashed"
    },
    appointments: {
        type: "appointment",
        module: "appointments",
        eventType: "appointment.trashed"
    },
    expenses: {
        type: "expense",
        module: "raw-material-expense",
        eventType: "expense.trashed"
    },
    communicationCallHistory: {
        type: "communication-call",
        module: "communication",
        eventType: "communication.call.trashed"
    }
};

function resolveGenericTrashPolicy(collection, type, extra) {
    const direct = GENERIC_TRASH_POLICIES[collection];

    if (direct && direct.type === type) return direct;

    const messageMatch = /^communicationRooms\/([A-Za-z0-9_-]{1,150})\/messages$/.exec(String(collection || ""));
    if (
        messageMatch &&
        type === "communication-message" &&
        clean(extra?.roomId) === messageMatch[1]
    ) {
        return {
            type: "communication-message",
            module: "communication",
            eventType: "communication.message.trashed"
        };
    }

    const parts = String(collection || "").split("/");
    if (
        parts.length === 3 &&
        parts[0] === "contacts" &&
        parts[1] &&
        parts[2] === "recordings" &&
        type === "contact-recording" &&
        clean(extra?.contactId) === parts[1]
    ) {
        return {
            type: "contact-recording",
            module: "contacts",
            eventType: "contact.recording.trashed"
        };
    }

    throw new Error("ይህ Generic Trash Collection/Type አልተፈቀደም።");
}

async function moveToUniversalTrash({
    collection,
    id,
    data,
    type,
    displayName = "",
    extra = {},
    actor
}) {
    const sourceCollection = clean(collection);
    const originalId = clean(id);
    const actorUid = clean(actor?.uid);
    const actorRole = clean(actor?.role);

    if (!sourceCollection || !originalId) {
        throw new Error("Trash Source Collection እና ID ያስፈልጋሉ።");
    }

    if (!actorUid || !actorRole) {
        throw new Error("የTrash Actor መረጃ አልተረጋገጠም።");
    }

    if (type === "communication-message") {
        if (actorRole !== "owner") {
            throw new Error("COMMUNICATION_MESSAGE_TRASH_OWNER_ONLY");
        }
        if (!/^[A-Za-z0-9_-]{1,150}$/.test(originalId)) {
            throw new Error("COMMUNICATION_MESSAGE_ID_INVALID");
        }
    }

    if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
        throw new Error("የTrash Extra Metadata ትክክል አይደለም።");
    }

    const policy = resolveGenericTrashPolicy(
        sourceCollection,
        type,
        extra
    );

    const safeExtra = {};
    if (extra.deletedFrom !== undefined) {
        const allowedDeletedFrom = {
            contacts: "contacts",
            "contact-recordings": "contact-recordings",
            deliveredOrders: "deliveredOrders",
            appointmentHistory: "appointmentHistory",
            appointments: "appointments",
            expenses: "expenses"
        };

        if (
            !Object.values(allowedDeletedFrom).includes(extra.deletedFrom)
        ) {
            throw new Error("የTrash deletedFrom Metadata አልተፈቀደም።");
        }

        safeExtra.deletedFrom = extra.deletedFrom;
    }

    if (type === "communication-message") {
        safeExtra.roomId = clean(extra.roomId);
        if (!safeExtra.roomId) {
            throw new Error("COMMUNICATION_MESSAGE_ROOM_ID_REQUIRED");
        }
    }

    if (type === "contact-recording") {
        safeExtra.contactId = clean(extra.contactId);
        if (!safeExtra.contactId) {
            throw new Error("Contact Recording Contact ID ያስፈልጋል።");
        }
    }

    const sourceRef = db.collection(sourceCollection).doc(originalId);
    const trashRef = db.collection("universalTrash").doc();
    const now = new Date().toISOString();

    let trashData;

    await db.runTransaction(async transaction => {
        const sourceSnap = await transaction.get(sourceRef);

        if (!sourceSnap.exists) {
            throw new Error("ዋናው መረጃ አልተገኘም፤ Trash አልተፈጠረም።");
        }

        const sourceData = sourceSnap.data() || {};

        trashData = {
            ...sourceData,
            ...safeExtra,
            originalId,
            sourceCollection,
            trashType: policy.type,
            displayName: clean(
                displayName ||
                sourceData.name ||
                sourceData.title ||
                originalId
            ),
            deletedAt: now,
            trashStatus: "deleted"
        };

        activityAudit.writeInTransaction(transaction, {
            actor: { uid: actorUid, role: actorRole },
            eventType: policy.eventType,
            module: policy.module,
            recordId: originalId,
            metadata: {
                sourceCollection,
                trashType: policy.type
            }
        });

        transaction.set(trashRef, trashData);
        transaction.delete(sourceRef);
    });

    return {
        trashId: trashRef.id,
        ...trashData
    };
}

async function moveReservationToUniversalTrash({
    id,
    data = {},
    displayName = "",
    previousSection = "history"
}) {
    const reservationId = clean(id);
    if (!reservationId) throw new Error("Reservation ID ያስፈልጋል።");

    const originalRef = db.collection("stockReservations").doc(reservationId);
    const trashRef = db.collection("universalTrash").doc();
    const now = new Date().toISOString();

    await db.runTransaction(async transaction => {
        const originalSnap = await transaction.get(originalRef);
        if (!originalSnap.exists) throw new Error("Reservation አልተገኘም.");

        const original = originalSnap.data() || {};
        if (previousSection !== "history" || original.recordSection !== "history") {
            throw new Error("ወደ Trash ለመላክ Reservation በHistory ውስጥ መሆን አለበት።");
        }

        if (original.recordSection === "trash" || original.universalTrashId) {
            throw new Error("Reservation አስቀድሞ Trash ውስጥ ነው።");
        }

        transaction.set(trashRef, {
            originalId: reservationId,
            sourceCollection: "stockReservations",
            trashType: "reservation",
            displayName: clean(displayName || data.reservationNumber || reservationId),
            deletedAt: now,
            trashStatus: "deleted",
            deletedFrom: "stockReservations",
            previousRecordSection: previousSection,
            reservationNumber: original.reservationNumber || data.reservationNumber || "",
            status: original.status || data.status || "",
            customerName: original.customerName || data.customerName || ""
        });

        transaction.update(originalRef, {
            recordSection: "trash",
            previousRecordSection: previousSection,
            universalTrashId: trashRef.id,
            trashedAt: now
        });
    });

    return { success: true, id: reservationId, trashId: trashRef.id };
}


async function moveSelfProductToUniversalTrash({ id, displayName = "", actor }) {
    const actorUid = clean(actor?.uid);
    const actorRole = clean(actor?.role);
    if (!actorUid || !actorRole) {
        throw new Error("የDelete Actor መረጃ አልተረጋገጠም።");
    }

    const productId = clean(id);
    if (!productId) throw new Error("የምርት ID ያስፈልጋል።");

    const originalRef = db.collection("selfProducts").doc(productId);
    const trashRef = db.collection("universalTrash").doc();
    const now = new Date().toISOString();

    await db.runTransaction(async transaction => {
        const originalSnap = await transaction.get(originalRef);
        if (!originalSnap.exists) throw new Error("Self Product አልተገኘም።");

        const original = originalSnap.data() || {};
        if (original.recordSection === "trash" || original.universalTrashId) {
            throw new Error("Self Product አስቀድሞ Trash ውስጥ ነው።");
        }

        activityAudit.writeInTransaction(transaction, {
            actor: { uid: actorUid, role: actorRole },
            eventType: "self-product.trashed",
            module: "self-products",
            recordId: productId,
            metadata: { previousSection: "active" }
        });

        transaction.set(trashRef, {
            originalId: productId,
            sourceCollection: "selfProducts",
            trashType: "selfProduct",
            displayName: clean(
                displayName ||
                original.productName ||
                original.name ||
                original.title ||
                productId
            ),
            deletedAt: now,
            deletedByUid: actorUid,
            deletedByRole: actorRole,
            trashStatus: "deleted",
            previousRecordSection: "active",
            productName: clean(original.productName || original.name || original.title)
        });

        transaction.update(originalRef, {
            recordSection: "trash",
            previousRecordSection: "active",
            universalTrashId: trashRef.id,
            trashedAt: now,
            trashedByUid: actorUid,
            trashedByRole: actorRole
        });
    });

    return {
        success: true,
        id: productId,
        trashId: trashRef.id,
        collection: "selfProducts",
        type: "selfProduct"
    };
}


async function moveOrderToUniversalTrash({ id, sourceCollection, displayName = "", actor }) {
    const actorUid = clean(actor?.uid);
    const actorRole = clean(actor?.role);
    if (!actorUid || !actorRole) {
        throw new Error("የDelete Actor መረጃ አልተረጋገጠም።");
    }

    const orderId = clean(id);
    const collection = clean(sourceCollection);

    if (!orderId) throw new Error("Order ID ያስፈልጋል።");
    if (!["orders", "orderHistory"].includes(collection)) {
        throw new Error("የOrder source collection አይፈቀድም።");
    }

    const originalRef = db.collection(collection).doc(orderId);
    const trashRef = db.collection("universalTrash").doc();
    const now = new Date().toISOString();
    const previousSection = collection === "orderHistory" ? "history" : "active";

    await db.runTransaction(async transaction => {
        const originalSnap = await transaction.get(originalRef);
        if (!originalSnap.exists) throw new Error("Order አልተገኘም።");

        const original = originalSnap.data() || {};
        if (original.recordSection === "trash" || original.universalTrashId) {
            throw new Error("Order አስቀድሞ Trash ውስጥ ነው።");
        }
        if (
            collection === "orderHistory" &&
            original.recordSection &&
            original.recordSection !== "history"
        ) {
            throw new Error("Order History መዝገቡ በተጠበቀው ክፍል ውስጥ አይደለም።");
        }

        activityAudit.writeInTransaction(transaction, {
            actor: { uid: actorUid, role: actorRole },
            eventType: "order.trashed",
            module: "orders",
            recordId: orderId,
            metadata: {
                sourceCollection: collection,
                previousSection
            }
        });

        transaction.set(trashRef, {
            originalId: orderId,
            sourceCollection: collection,
            trashType: "order",
            displayName: clean(displayName || original.customerName || original.productName || orderId),
            deletedAt: now,
            deletedByUid: actorUid,
            deletedByRole: actorRole,
            trashStatus: "deleted",
            previousRecordSection: previousSection,
            customerName: clean(original.customerName),
            productName: clean(original.productName),
            status: clean(original.status)
        });

        transaction.update(originalRef, {
            recordSection: "trash",
            previousRecordSection: previousSection,
            universalTrashId: trashRef.id,
            trashedAt: now,
            trashedByUid: actorUid,
            trashedByRole: actorRole
        });
    });

    return { success: true, id: orderId, trashId: trashRef.id, collection, type: "order" };
}


async function moveRawMaterialToUniversalTrash({
    id,
    displayName = ""
}) {
    const materialId = clean(id);
    if (!materialId) throw new Error("Raw Material ID ያስፈልጋል።");

    const originalRef = db.collection("rawMaterials").doc(materialId);
    const trashRef = db.collection("universalTrash").doc();
    const now = new Date().toISOString();

    await db.runTransaction(async transaction => {
        const originalSnap = await transaction.get(originalRef);
        if (!originalSnap.exists) throw new Error("Raw Material አልተገኘም።");

        const original = originalSnap.data() || {};
        if (original.recordSection === "trash" || original.universalTrashId) {
            throw new Error("Raw Material አስቀድሞ Trash ውስጥ ነው።");
        }

        const previousSection =
            clean(original.recordSection) || "active";

        transaction.set(trashRef, {
            originalId: materialId,
            sourceCollection: "rawMaterials",
            trashType: "rawMaterial",
            displayName: clean(
                displayName ||
                original.materialName ||
                original.name ||
                original.title ||
                materialId
            ),
            deletedAt: now,
            trashStatus: "deleted",
            previousRecordSection: previousSection,
            materialName: clean(
                original.materialName ||
                original.name ||
                original.title
            )
        });

        transaction.update(originalRef, {
            recordSection: "trash",
            previousRecordSection: previousSection,
            universalTrashId: trashRef.id,
            trashedAt: now
        });
    });

    return {
        success: true,
        id: materialId,
        trashId: trashRef.id,
        collection: "rawMaterials",
        type: "rawMaterial"
    };
}

async function restoreFromUniversalTrash(trashId, actor) {
    const id = clean(trashId);

    if (!id) {
        throw new Error("Trash ID ያስፈልጋል።");
    }

    const trashRef = db
        .collection("universalTrash")
        .doc(id);

    const trashSnap = await trashRef.get();

    if (!trashSnap.exists) {
        throw new Error("በUniversal Trash ውስጥ አልተገኘም።");
    }

    const trashData = trashSnap.data() || {};

    if (trashData.trashType === "communication-message") {
        const actorUid = clean(actor?.uid);
        const actorRole = clean(actor?.role);
        const originalId = clean(trashData.originalId);
        const roomId = clean(trashData.roomId);
        const expectedCollection = `communicationRooms/${roomId}/messages`;

        if (
            !actorUid || actorRole !== "owner" || !originalId ||
            !/^[A-Za-z0-9_-]{1,150}$/.test(roomId) ||
            trashData.sourceCollection !== expectedCollection
        ) {
            throw new Error("COMMUNICATION_MESSAGE_RESTORE_OWNER_ONLY_OR_INVALID");
        }

        const originalRef = db.collection("communicationRooms")
            .doc(roomId).collection("messages").doc(originalId);

        await db.runTransaction(async transaction => {
            const currentTrashSnap = await transaction.get(trashRef);
            if (!currentTrashSnap.exists) {
                throw new Error("COMMUNICATION_MESSAGE_TRASH_NOT_FOUND");
            }

            const currentTrash = currentTrashSnap.data() || {};
            if (
                currentTrash.trashType !== "communication-message" ||
                currentTrash.sourceCollection !== expectedCollection ||
                currentTrash.originalId !== originalId ||
                clean(currentTrash.roomId) !== roomId
            ) {
                throw new Error("COMMUNICATION_MESSAGE_TRASH_LINK_INVALID");
            }

            const originalSnap = await transaction.get(originalRef);
            if (originalSnap.exists) {
                throw new Error("COMMUNICATION_MESSAGE_ALREADY_EXISTS");
            }

            const restoredData = { ...currentTrash };
            for (const key of [
                "originalId", "sourceCollection", "trashType",
                "displayName", "deletedAt", "trashStatus"
            ]) delete restoredData[key];

            restoredData.restoredAt = new Date().toISOString();

            activityAudit.writeInTransaction(transaction, {
                actor: { uid: actorUid, role: actorRole },
                eventType: "communication.message.restored",
                module: "communication",
                recordId: originalId,
                metadata: { roomId, sourceCollection: expectedCollection }
            });

            transaction.set(originalRef, restoredData);
            transaction.delete(trashRef);
        });

        return {
            success: true,
            id: originalId,
            roomId,
            collection: expectedCollection,
            type: "communication-message"
        };
    }

    if (trashData.trashType === "communication-call") {
        const actorUid = clean(actor?.uid);
        const actorRole = clean(actor?.role);
        const originalId = clean(trashData.originalId);

        if (!actorUid || actorRole !== "owner" || !originalId ||
            trashData.sourceCollection !== "communicationCallHistory") {
            throw new Error("COMMUNICATION_CALL_RESTORE_OWNER_ONLY_OR_INVALID");
        }

        const originalRef = db.collection("communicationCallHistory").doc(originalId);

        await db.runTransaction(async transaction => {
            const currentTrashSnap = await transaction.get(trashRef);
            if (!currentTrashSnap.exists) {
                throw new Error("COMMUNICATION_CALL_TRASH_NOT_FOUND");
            }

            const currentTrash = currentTrashSnap.data() || {};
            if (
                currentTrash.trashType !== "communication-call" ||
                currentTrash.sourceCollection !== "communicationCallHistory" ||
                currentTrash.originalId !== originalId
            ) {
                throw new Error("COMMUNICATION_CALL_TRASH_LINK_INVALID");
            }

            const originalSnap = await transaction.get(originalRef);
            if (originalSnap.exists) {
                throw new Error("COMMUNICATION_CALL_ALREADY_EXISTS");
            }

            const restoredData = { ...currentTrash };
            for (const key of [
                "originalId", "sourceCollection", "trashType",
                "displayName", "deletedAt", "trashStatus"
            ]) delete restoredData[key];

            restoredData.deletedAt = null;
            restoredData.restoredAt = new Date().toISOString();

            activityAudit.writeInTransaction(transaction, {
                actor: { uid: actorUid, role: actorRole },
                eventType: "communication.call.restored",
                module: "communication",
                recordId: originalId,
                metadata: { sourceCollection: "communicationCallHistory" }
            });

            transaction.set(originalRef, restoredData);
            transaction.delete(trashRef);
        });

        return {
            success: true,
            id: originalId,
            collection: "communicationCallHistory",
            type: "communication-call"
        };
    }

    if (trashData.trashType === "order") {
        const actorUid = clean(actor?.uid);
        const actorRole = clean(actor?.role);
        if (!actorUid || !actorRole) {
            throw new Error("የRestore Actor መረጃ አልተረጋገጠም።");
        }

        const originalId = clean(trashData.originalId);
        const collection = clean(trashData.sourceCollection);

        if (!originalId || !["orders", "orderHistory"].includes(collection)) {
            throw new Error("የOrder Trash መረጃ ትክክል አይደለም።");
        }

        const originalRef = db.collection(collection).doc(originalId);

        await db.runTransaction(async transaction => {
            const currentTrashSnap = await transaction.get(trashRef);
            if (!currentTrashSnap.exists) throw new Error("Trash መዝገቡ አልተገኘም።");

            const currentTrash = currentTrashSnap.data() || {};
            if (
                currentTrash.trashType !== "order" ||
                currentTrash.originalId !== originalId ||
                currentTrash.sourceCollection !== collection
            ) {
                throw new Error("የOrder Trash ግንኙነት አልተረጋገጠም።");
            }

            const originalSnap = await transaction.get(originalRef);
            if (!originalSnap.exists) throw new Error("ዋናው Order የለም፤ Restore ተከልክሏል።");

            const original = originalSnap.data() || {};
            if (original.universalTrashId !== id || original.recordSection !== "trash") {
                throw new Error("የTrash እና Order ግንኙነት አልተረጋገጠም።");
            }

            const expected = collection === "orderHistory" ? "history" : "active";
            if (currentTrash.previousRecordSection !== expected) {
                throw new Error("የOrder ቀድሞ ክፍል መረጃ አይዛመድም።");
            }

            activityAudit.writeInTransaction(transaction, {
                actor: { uid: actorUid, role: actorRole },
                eventType: "order.restored",
                module: "orders",
                recordId: originalId,
                metadata: {
                    sourceCollection: collection,
                    previousSection: expected
                }
            });

            transaction.update(originalRef, {
                recordSection: expected,
                previousRecordSection: null,
                universalTrashId: null,
                trashedAt: null,
                restoredAt: new Date().toISOString(),
                restoredByUid: actorUid,
                restoredByRole: actorRole,
                updatedByUid: actorUid,
                updatedByRole: actorRole
            });
            transaction.delete(trashRef);
        });

        return { success: true, id: originalId, collection, type: "order" };
    }


    if (trashData.trashType === "selfProduct") {
        const actorUid = clean(actor?.uid);
        const actorRole = clean(actor?.role);
        if (!actorUid || !actorRole) {
            throw new Error("የRestore Actor መረጃ አልተረጋገጠም።");
        }

        const originalId = clean(trashData.originalId);
        const collection = clean(trashData.sourceCollection);

        if (!originalId || collection !== "selfProducts") {
            throw new Error("የSelf Product Trash መረጃ ትክክል አይደለም።");
        }

        const originalRef = db.collection("selfProducts").doc(originalId);

        await db.runTransaction(async transaction => {
            const currentTrashSnap = await transaction.get(trashRef);
            if (!currentTrashSnap.exists) {
                throw new Error("Trash መዝገቡ አልተገኘም።");
            }

            const currentTrash = currentTrashSnap.data() || {};
            if (
                currentTrash.trashType !== "selfProduct" ||
                currentTrash.originalId !== originalId ||
                currentTrash.sourceCollection !== "selfProducts"
            ) {
                throw new Error("የSelf Product Trash ግንኙነት አልተረጋገጠም።");
            }

            const originalSnap = await transaction.get(originalRef);
            if (!originalSnap.exists) {
                throw new Error("ዋናው Self Product የለም፤ Restore ተከልክሏል።");
            }

            const original = originalSnap.data() || {};
            if (
                original.universalTrashId !== id ||
                original.recordSection !== "trash"
            ) {
                throw new Error("የTrash እና Self Product ግንኙነት አልተረጋገጠም።");
            }

            if (currentTrash.previousRecordSection !== "active") {
                throw new Error("የSelf Product ቀድሞ ክፍል መረጃ አይዛመድም።");
            }

            activityAudit.writeInTransaction(transaction, {
                actor: { uid: actorUid, role: actorRole },
                eventType: "self-product.restored",
                module: "self-products",
                recordId: originalId,
                metadata: { previousSection: "active" }
            });

            transaction.update(originalRef, {
                recordSection: "active",
                previousRecordSection: null,
                universalTrashId: null,
                trashedAt: null,
                restoredAt: new Date().toISOString(),
                restoredByUid: actorUid,
                restoredByRole: actorRole,
                updatedByUid: actorUid,
                updatedByRole: actorRole
            });
            transaction.delete(trashRef);
        });

        return {
            success: true,
            id: originalId,
            collection: "selfProducts",
            type: "selfProduct"
        };
    }


    if (trashData.trashType === "reservation") {
        const originalId = clean(trashData.originalId);
        if (!originalId || trashData.sourceCollection !== "stockReservations") {
            throw new Error("የReservation Trash መረጃ ትክክል አይደለም።");
        }

        const originalRef = db.collection("stockReservations").doc(originalId);

        await db.runTransaction(async transaction => {
            const currentTrashSnap = await transaction.get(trashRef);
            if (!currentTrashSnap.exists) {
                throw new Error("Trash መዝገቡ አልተገኘም፤ Restore ተከልክሏል።");
            }

            const currentTrash = currentTrashSnap.data() || {};
            if (
                currentTrash.trashType !== "reservation" ||
                currentTrash.originalId !== originalId ||
                currentTrash.sourceCollection !== "stockReservations"
            ) {
                throw new Error("የReservation Trash ግንኙነት አልተረጋገጠም።");
            }

            const originalSnap = await transaction.get(originalRef);
            if (!originalSnap.exists) {
                throw new Error("ዋናው Reservation የለም፤ Restore ተከልክሏል።");
            }

            const original = originalSnap.data() || {};
            if (original.universalTrashId !== id || original.recordSection !== "trash") {
                throw new Error("የTrash እና Reservation ግንኙነት አልተረጋገጠም።");
            }

            const previous = ["active", "history"].includes(currentTrash.previousRecordSection)
                ? currentTrash.previousRecordSection
                : "history";

            transaction.update(originalRef, {
                recordSection: previous,
                previousRecordSection: null,
                universalTrashId: null,
                trashedAt: null,
                restoredAt: new Date().toISOString()
            });
            transaction.delete(trashRef);
        });

        return {
            success: true,
            id: originalId,
            collection: "stockReservations",
            type: "reservation"
        };
    }


    if (trashData.trashType === "rawMaterial") {
        const originalId = clean(trashData.originalId);
        if (!originalId || trashData.sourceCollection !== "rawMaterials") {
            throw new Error("የRaw Material Trash መረጃ ትክክል አይደለም።");
        }

        const originalRef = db.collection("rawMaterials").doc(originalId);

        await db.runTransaction(async transaction => {
            const currentTrashSnap = await transaction.get(trashRef);
            if (!currentTrashSnap.exists) {
                throw new Error("Trash መዝገቡ አልተገኘም።");
            }

            const currentTrash = currentTrashSnap.data() || {};
            if (
                currentTrash.trashType !== "rawMaterial" ||
                currentTrash.originalId !== originalId ||
                currentTrash.sourceCollection !== "rawMaterials"
            ) {
                throw new Error("የRaw Material Trash ግንኙነት አልተረጋገጠም።");
            }

            const originalSnap = await transaction.get(originalRef);
            if (!originalSnap.exists) {
                throw new Error("ዋናው Raw Material የለም፤ Restore ተከልክሏል።");
            }

            const original = originalSnap.data() || {};
            if (
                original.universalTrashId !== id ||
                original.recordSection !== "trash"
            ) {
                throw new Error("የTrash እና Raw Material ግንኙነት አልተረጋገጠም።");
            }

            const previous = clean(currentTrash.previousRecordSection) || "active";
            if (!["active", "history"].includes(previous)) {
                throw new Error("የRaw Material ቀድሞ ክፍል መረጃ አይዛመድም።");
            }

            transaction.update(originalRef, {
                recordSection: previous,
                previousRecordSection: null,
                universalTrashId: null,
                trashedAt: null,
                restoredAt: new Date().toISOString()
            });
            transaction.delete(trashRef);
        });

        return {
            success: true,
            id: originalId,
            collection: "rawMaterials",
            type: "rawMaterial"
        };
    }

    const collection = clean(
        trashData.sourceCollection
    );

    const originalId = clean(
        trashData.originalId
    );

    if (!collection || !originalId) {
        throw new Error(
            "የTrash መረጃው ሙሉ አይደለም።"
        );
    }

    const restoredData = {
        ...trashData
    };

    delete restoredData.originalId;
    delete restoredData.sourceCollection;
    delete restoredData.trashType;
    delete restoredData.displayName;
    delete restoredData.deletedAt;
    delete restoredData.trashStatus;

    restoredData.restoredAt =
        new Date().toISOString();

    restoredData.restoredFromTrash = true;

    const originalRef = db
        .collection(collection)
        .doc(originalId);

    await db.runTransaction(async transaction => {
        const existing = await transaction.get(
            originalRef
        );

        if (existing.exists) {
            throw new Error(
                "ዋናው መረጃ አስቀድሞ አለ። Restore ማድረግ አይቻልም።"
            );
        }

        transaction.set(
            originalRef,
            restoredData
        );

        transaction.delete(trashRef);
    });

    return {
        success: true,
        id: originalId,
        collection,
        type: trashData.trashType || ""
    };
}


async function removeContactUpload(filename, kind) {
    const name = clean(filename);

    if (!name || path.basename(name) !== name) return;

    const config = {
        photo: {
            directory: path.join(__dirname, "uploads", "contacts"),
            prefix: "contact-"
        },
        recording: {
            directory: path.join(__dirname, "uploads", "contacts", "recordings"),
            prefix: "recording-"
        }
    }[kind];

    if (!config || !name.startsWith(config.prefix)) return;

    const filePath = path.join(config.directory, name);

    try {
        await fs.promises.unlink(filePath);
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}

async function cleanupContactTrash(trashData) {
    const source = clean(trashData.sourceCollection);
    const type = clean(trashData.trashType);
    const originalId = clean(trashData.originalId);

    if (type === "contact-recording" &&
        /^contacts\/[^/]+\/recordings$/.test(source)) {
        await removeContactUpload(trashData.fileName, "recording");
        return;
    }

    if (type !== "contact" || source !== "contacts" || !originalId) {
        return;
    }

    const recordingsRef = db.collection("contacts")
        .doc(originalId)
        .collection("recordings");

    const recordingsSnap = await recordingsRef.get();

    for (let start = 0; start < recordingsSnap.docs.length; start += 400) {
        const docs = recordingsSnap.docs.slice(start, start + 400);
        const batch = db.batch();

        for (const doc of docs) {
            const recording = doc.data() || {};
            await removeContactUpload(recording.fileName, "recording");
            batch.delete(doc.ref);
        }

        await batch.commit();
    }

    const photoName = clean(trashData.photoUrl)
        .startsWith("/uploads/contacts/")
        ? clean(trashData.photoUrl).slice("/uploads/contacts/".length)
        : "";

    await removeContactUpload(photoName, "photo");
}

async function permanentlyDeleteFromUniversalTrash(
    trashId
) {
    const id = clean(trashId);

    if (!id) {
        throw new Error("Trash ID ያስፈልጋል።");
    }

    const trashRef = db
        .collection("universalTrash")
        .doc(id);

    const trashSnap = await trashRef.get();

    if (!trashSnap.exists) {
        throw new Error(
            "በUniversal Trash ውስጥ አልተገኘም።"
        );
    }

    const trashData = trashSnap.data() || {};

    if (
        trashData.trashType === "communication-call" ||
        trashData.sourceCollection === "communicationCallHistory" ||
        trashData.trashType === "communication-message" ||
        /^communicationRooms\/[A-Za-z0-9_-]{1,150}\/messages$/.test(clean(trashData.sourceCollection))
    ) {
        throw new Error("Communication Call History Trash በቋሚነት መሰረዝ አይፈቀድም።");
    }

    if (trashData.trashType === "selfProduct") {
        throw new Error("Self Product Trash በቋሚነት መሰረዝ አይፈቀድም።");
    }
    if (trashData.trashType === "order") {
        throw new Error("Order Trash በቋሚነት መሰረዝ አይፈቀድም።");
    }
    if (trashData.trashType === "reservation") {
        throw new Error("Reservation Trash በቋሚነት መሰረዝ አይፈቀድም።");
    }

    if (trashData.trashType === "rawMaterial") {
        throw new Error("Raw Material Trash በቋሚነት መሰረዝ አይፈቀድም።");
    }

    await cleanupContactTrash(trashData);
    await trashRef.delete();

    return {
        success: true,
        permanentlyDeleted: true,
        id
    };
}

module.exports = {
    moveToUniversalTrash,
    moveReservationToUniversalTrash,
    moveOrderToUniversalTrash,
    moveSelfProductToUniversalTrash,
    moveRawMaterialToUniversalTrash,
    restoreFromUniversalTrash,
    permanentlyDeleteFromUniversalTrash
};
