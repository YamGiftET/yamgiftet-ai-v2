"use strict";

const { db } = require("./firebase");

const ALLOWED_SOURCE_COLLECTIONS = new Set([
    "orders",
    "orderHistory"
]);

function makeError(message, statusCode, code) {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

/**
 * One canonical, transactional Order -> Delivered Archive operation.
 * All Firestore reads happen before transaction writes.
 */
async function archiveOrderAtomically({
    orderId,
    sourceCollection,
    archiveData,
    expectedUpdatedAt,
    actor
}) {
    const id = String(orderId ?? "").trim();

    if (!id) {
        throw makeError("የትዕዛዝ ID የለም።", 400, "DELIVERY_ORDER_ID_REQUIRED");
    }

    if (!ALLOWED_SOURCE_COLLECTIONS.has(sourceCollection)) {
        throw makeError(
            "የOrder Source Collection አይፈቀድም።",
            400,
            "DELIVERY_SOURCE_NOT_ALLOWED"
        );
    }

    if (!archiveData || typeof archiveData !== "object" || Array.isArray(archiveData)) {
        throw makeError(
            "የDelivered Archive መረጃ ትክክለኛ አይደለም።",
            400,
            "DELIVERY_ARCHIVE_DATA_INVALID"
        );
    }

    const sourceRef = db.collection(sourceCollection).doc(id);
    const deliveredCollection = db.collection("deliveredOrders");
    const duplicateQuery = deliveredCollection
        .where("originalOrderId", "==", id)
        .limit(2);

    return db.runTransaction(async (transaction) => {
        // Read source and duplicate archive before making any writes.
        const sourceSnap = await transaction.get(sourceRef);
        const duplicateSnap = await transaction.get(duplicateQuery);

        if (duplicateSnap.size > 1) {
            throw makeError(
                "ለዚህ Order ከአንድ በላይ Delivered Archive ተገኝቷል። በAudit መመርመር ያስፈልጋል።",
                409,
                "DELIVERY_DUPLICATE_ARCHIVES_EXIST"
            );
        }

        if (duplicateSnap.size === 1) {
            const duplicateDoc = duplicateSnap.docs[0];

            if (sourceSnap.exists) {
                throw makeError(
                    "Delivered Archive አስቀድሞ አለ፣ ግን Source Order አሁንም አለ። በእጅ ከመቀጠል በፊት Audit ያስፈልጋል።",
                    409,
                    "DELIVERY_SOURCE_ARCHIVE_CONFLICT"
                );
            }

            return {
                alreadyDelivered: true,
                id: duplicateDoc.id,
                archive: {
                    id: duplicateDoc.id,
                    ...duplicateDoc.data()
                }
            };
        }

        if (!sourceSnap.exists) {
            throw makeError(
                "ትዕዛዙ በSource Collection ውስጥ አልተገኘም።",
                404,
                "DELIVERY_ORDER_NOT_FOUND"
            );
        }

        const currentOrder = sourceSnap.data() || {};

        if (
            expectedUpdatedAt !== undefined &&
            (currentOrder.updatedAt ?? null) !== (expectedUpdatedAt ?? null)
        ) {
            throw makeError(
                "ትዕዛዙ በሌላ ሂደት ተቀይሯል። መረጃውን እንደገና አድስና ደግመህ ሞክር።",
                409,
                "DELIVERY_ORDER_CHANGED_RETRY"
            );
        }

        const deliveredRef = deliveredCollection.doc();
        const now = new Date().toISOString();

        const finalArchive = {
            ...archiveData,

            // Customer identity comes only from the trusted source Order.
            customerUid:
                String(currentOrder.customerUid ?? "").trim() || null,
            contactId:
                String(currentOrder.contactId ?? "").trim() ||
                String(archiveData.contactId ?? "").trim() ||
                null,

            id: deliveredRef.id,
            originalOrderId: id,
            delivered: true,
            isDelivered: true,
            deliveryStatus: "delivered",
            deliveredAt: archiveData.deliveredAt || now,
            archivedAt: now,
            updatedAt: now,
            deliveredByUid: actor?.uid || null,
            deliveredByRole: actor?.role || null
        };

        transaction.set(deliveredRef, finalArchive);
        transaction.delete(sourceRef);

        return {
            alreadyDelivered: false,
            id: deliveredRef.id,
            archive: finalArchive
        };
    });
}

module.exports = {
    archiveOrderAtomically
};
