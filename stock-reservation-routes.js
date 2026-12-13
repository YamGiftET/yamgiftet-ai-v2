"use strict";

const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const { db } = require("./firebase");
const {
  moveReservationToUniversalTrash,
  moveHandoverHistoryToUniversalTrash
} = require("./trash-helper");

const {
    getAvailability,
    createReservationPlan,
    releaseReservationPlan,
    finalizeReservationPlan,
    getReservationStockConfig,
    createFIFOReservationPlan,
    validateQuantityForStockType
} = require("./stock-reservation-engine");

function clean(value) {
    return String(value ?? "").trim();
}

function positiveInteger(value, field) {
    if (
        typeof value === "boolean" ||
        value === null ||
        value === undefined ||
        (typeof value === "string" && value.trim() === "")
    ) {
        const error = new Error(`${field} ትክክለኛ አዎንታዊ ሙሉ ቁጥር መሆን አለበት።`);
        error.statusCode = 400;
        throw error;
    }

    const number = Number(value);

    if (!Number.isSafeInteger(number) || number <= 0) {
        const error = new Error(`${field} ትክክለኛ አዎንታዊ ሙሉ ቁጥር መሆን አለበት።`);
        error.statusCode = 400;
        throw error;
    }

    return number;
}

function isValidStockNumber(value, stockType) {
    return typeof value === "number" &&
        Number.isFinite(value) &&
        value >= 0 &&
        (stockType === "rawMaterial" || Number.isSafeInteger(value));
}

function stockNumbersEqual(a, b) {
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b)) * 8;
    return Math.abs(a - b) <= tolerance;
}

function httpError(message, statusCode) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function makeIdempotencyRef(requestId) {
    const safeRequestId = crypto
        .createHash("sha256")
        .update("STOCK_RESERVATION:" + requestId, "utf8")
        .digest("hex");

    return db.collection("stockIdempotency").doc(safeRequestId);
}

/*
 * SHARED STOCK RESERVATION API
 * Firestore writes will be added after transaction design validation.
 */


router.get("/stock-reservations/availability", async (req, res) => {
    try {
        const stockType = clean(req.query.stockType);
        const itemId = clean(req.query.itemId);

        if (!stockType || !itemId) {
            throw httpError("stockType እና itemId ያስፈልጋሉ።", 400);
        }

        const config = getReservationStockConfig(stockType);
        const itemRef = db.collection(config.aggregateCollection).doc(itemId);
        const itemSnap = await itemRef.get();

        if (!itemSnap.exists) {
            throw httpError("የተጠየቀው Stock Item አልተገኘም።", 404);
        }

        const item = itemSnap.data() || {};
        const aggregateStock = (item[config.aggregateStockField] ?? 0);
        if (!Object.prototype.hasOwnProperty.call(item, "reservedQuantity")) {
            throw httpError(
                "CONFLICT: Aggregate reservedQuantity መስክ አልተመዘገበም።",
                409
            );
        }

        const aggregateReserved = item.reservedQuantity;

        if (
            !isValidStockNumber(aggregateStock, stockType) ||
            !isValidStockNumber(aggregateReserved, stockType) ||
            aggregateReserved > aggregateStock
        ) {
            throw httpError("CONFLICT: Aggregate Stock መረጃ ትክክለኛ አይደለም።", 409);
        }

        let batchCount = 0;
        let batchStock = aggregateStock;
        let batchReserved = aggregateReserved;

        if (config.batchTracked) {
            const batchSnap = await db
                .collection(config.batchCollection)
                .where(config.batchForeignKey, "==", itemId)
                .get();

            batchCount = batchSnap.size;
            batchStock = 0;
            batchReserved = 0;

            for (const doc of batchSnap.docs) {
                const batch = doc.data() || {};
                if (!Object.prototype.hasOwnProperty.call(batch, config.batchReservedField)) {
                    throw httpError(
                        "CONFLICT: Batch reservedQuantity መስክ አልተመዘገበም።",
                        409
                    );
                }

                const available = (batch[config.batchStockField] ?? 0);
                const reserved = batch[config.batchReservedField];

                if (
                    !isValidStockNumber(available, stockType) ||
                    !isValidStockNumber(reserved, stockType) ||
                    reserved > available
                ) {
                    throw httpError("CONFLICT: Batch Stock መረጃ ትክክለኛ አይደለም።", 409);
                }

                batchStock += available;
                batchReserved += reserved;
            }

            if (
                !stockNumbersEqual(batchStock, aggregateStock) ||
                !stockNumbersEqual(batchReserved, aggregateReserved)
            ) {
                throw httpError(
                    "CONFLICT: Aggregate Stock እና Batch Stock አይጣጣሙም።",
                    409
                );
            }
        }

        const availability = getAvailability({
            stock: aggregateStock,
            reservedQuantity: aggregateReserved
        });

        return res.json({
            success: true,
            readOnly: true,
            stockType,
            itemId,
            itemName: clean(
                item.materialName ||
                item.productName ||
                item.packageName ||
                item.name
            ),
            ...availability,
            batchTracked: config.batchTracked,
            batchCount,
            stockConsistent: true
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.message || "Availability ማንበብ አልተቻለም።"
        });
    }
});


const RESERVATION_WRITES_ENABLED =
    String(process.env.YAM_STOCK_RESERVATIONS_WRITES_ENABLED || "")
        .trim()
        .toLowerCase() === "true";

router.post("/stock-reservations", async (req, res) => {
    if (!RESERVATION_WRITES_ENABLED) {
        return res.status(503).json({
            success: false,
            error: "STOCK_RESERVATION_WRITES_DISABLED"
        });
    }

    try {
        const body = req.body && typeof req.body === "object"
            ? req.body
            : {};

        const requestId = clean(body.requestId);
        const stockType = clean(body.stockType);
        const itemId = clean(body.itemId);
        const sourceType = clean(body.sourceType).toUpperCase();
        const sourceId = clean(body.sourceId);

        if (
            !requestId ||
            requestId.length > 200 ||
            !stockType ||
            !itemId ||
            !sourceType ||
            !sourceId
        ) {
            throw httpError(
                "requestId, stockType, itemId, sourceType እና sourceId ያስፈልጋሉ።",
                400
            );
        }

        const allowedSourceTypes = new Set([
            "ORDER",
            "RESALE",
            "PACKAGE_ASSEMBLY",
            "PACKAGE_SALE",
            "PRODUCTION"
        ]);

        if (!allowedSourceTypes.has(sourceType)) {
            throw httpError("sourceType የተፈቀደ አይደለም።", 400);
        }

        if (
            typeof body.expiresAt !== "string" ||
            !body.expiresAt.trim()
        ) {
            throw httpError("expiresAt ISO date string መሆን አለበት።", 400);
        }

        const expiresAtMs = Date.parse(body.expiresAt);
        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
            throw httpError("expiresAt ወደፊት ያለ ትክክለኛ ቀን መሆን አለበት።", 400);
        }

        const config = getReservationStockConfig(stockType);

        let quantity;
        try {
            quantity = validateQuantityForStockType(
                stockType,
                body.quantity,
                "quantity"
            );
        } catch (error) {
            throw httpError(error.message, 400);
        }

        const payload = {
            stockType,
            itemId,
            quantity,
            sourceType,
            sourceId,
            expiresAt: expiresAtMs
        };

        const payloadHash = crypto
            .createHash("sha256")
            .update(JSON.stringify(payload), "utf8")
            .digest("hex");

        const idempotencyRef = makeIdempotencyRef(requestId);
        const reservationRef = db
            .collection("stockReservations")
            .doc(idempotencyRef.id);
        const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");

        const createEventRef = reservationRef.collection("events").doc(idempotencyRef.id);
        const itemRef = db
            .collection(config.aggregateCollection)
            .doc(itemId);

        const reservationCounterRef = db
            .collection("counters")
            .doc("stockReservation");

        const result = await db.runTransaction(async (transaction) => {
            const idempotencySnap = await transaction.get(idempotencyRef);

            if (idempotencySnap.exists) {
                const previous = idempotencySnap.data() || {};

                if (previous.payloadHash !== payloadHash) {
                    throw httpError(
                        "IDEMPOTENCY_CONFLICT: requestId በተለየ መረጃ ተጠቅሟል።",
                        409
                    );
                }

                if (!previous.result) {
                    throw httpError(
                        "IDEMPOTENCY_CONFLICT: የቀድሞው Result አልተገኘም።",
                        409
                    );
                }

                return {
                    ...previous.result,
                    idempotentReplay: true
                };
            }

            const itemSnap = await transaction.get(itemRef);

            if (!itemSnap.exists) {
                throw httpError("የተጠየቀው Stock Item አልተገኘም።", 404);
            }

            const item = itemSnap.data() || {};

            if (
                !Object.prototype.hasOwnProperty.call(
                    item,
                    config.aggregateStockField
                ) ||
                !Object.prototype.hasOwnProperty.call(
                    item,
                    "reservedQuantity"
                )
            ) {
                throw httpError(
                    "CONFLICT: Aggregate Stock ወይም reservedQuantity መስክ ጎድሏል።",
                    409
                );
            }

            const aggregateStock = item[config.aggregateStockField];
            const aggregateReserved = item.reservedQuantity;

            if (
                !isValidStockNumber(aggregateStock, stockType) ||
                !isValidStockNumber(aggregateReserved, stockType) ||
                aggregateReserved > aggregateStock
            ) {
                throw httpError(
                    "CONFLICT: Aggregate Stock መረጃ ትክክለኛ አይደለም።",
                    409
                );
            }

            const aggregatePlan = createReservationPlan(
                {
                    stockType,
                    stock: aggregateStock,
                    reservedQuantity: aggregateReserved
                },
                quantity
            );

            let batchSnap = null;
            let fifoPlan = {
                requestedQuantity: quantity,
                allocatedQuantity: quantity,
                allocations: []
            };

            if (config.batchTracked) {
                const batchQuery = db
                    .collection(config.batchCollection)
                    .where(config.batchForeignKey, "==", itemId);

                batchSnap = await transaction.get(batchQuery);

                let batchStockTotal = 0;
                let batchReservedTotal = 0;

                const batches = batchSnap.docs.map((doc) => {
                    const batch = doc.data() || {};

                    if (
                        !Object.prototype.hasOwnProperty.call(
                            batch,
                            config.batchStockField
                        ) ||
                        !Object.prototype.hasOwnProperty.call(
                            batch,
                            config.batchReservedField
                        )
                    ) {
                        throw httpError(
                            "CONFLICT: Batch Stock ወይም reservedQuantity መስክ ጎድሏል።",
                            409
                        );
                    }

                    const available = batch[config.batchStockField];
                    const reserved = batch[config.batchReservedField];

                    if (
                        !isValidStockNumber(available, stockType) ||
                        !isValidStockNumber(reserved, stockType) ||
                        reserved > available
                    ) {
                        throw httpError(
                            "CONFLICT: Batch Stock መረጃ ትክክለኛ አይደለም።",
                            409
                        );
                    }

                    batchStockTotal += available;
                    batchReservedTotal += reserved;

                    return {
                        batchId: doc.id,
                        availableQuantity: available,
                        reservedQuantity: reserved,
                        [config.batchDateField]: batch[config.batchDateField] || ""
                    };
                });

                if (
                    !stockNumbersEqual(batchStockTotal, aggregateStock) ||
                    !stockNumbersEqual(batchReservedTotal, aggregateReserved)
                ) {
                    throw httpError(
                        "CONFLICT: Aggregate Stock እና Batch Stock አይጣጣሙም።",
                        409
                    );
                }

                fifoPlan = createFIFOReservationPlan(
                    batches,
                    quantity,
                    config.batchDateField,
                    stockType
                );

                if (fifoPlan.allocatedQuantity !== quantity) {
                    throw httpError(
                        "CONFLICT: FIFO ሙሉ መጠኑን አልመደበም።",
                        409
                    );
                }

                if (fifoPlan.allocations.length > 450) {
                    throw httpError(
                        "TRANSACTION_LIMIT: FIFO Batch Allocation ብዛት ከደህንነት ገደቡ በላይ ነው።",
                        409
                    );
                }
            }

            // Read the global reservation serial inside this transaction.
            const reservationCounterSnap =
                await transaction.get(reservationCounterRef);

            const reservationCounterData =
                reservationCounterSnap.exists
                    ? reservationCounterSnap.data() || {}
                    : {};

            const nextReservationSerial =
                reservationCounterSnap.exists
                    ? reservationCounterData.nextSerial
                    : 1;

            if (
                !Number.isSafeInteger(nextReservationSerial) ||
                nextReservationSerial < 1 ||
                nextReservationSerial >= Number.MAX_SAFE_INTEGER
            ) {
                throw httpError(
                    "CONFLICT: Reservation counter መረጃ ትክክለኛ አይደለም።",
                    409
                );
            }

            const reservationNumber =
                String(nextReservationSerial).padStart(3, "0");

            const reservationResult = {
                reservationId: reservationRef.id,
                reservationNumber,
                status: "RESERVED",
                stockType,
                itemId,
                quantity,
                sourceType,
                sourceId,
                expiresAt: new Date(expiresAtMs).toISOString()
            };

            const auditCounterSnap = await transaction.get(auditCounterRef);
            const lastAuditEventNumber = auditCounterSnap.exists
                ? auditCounterSnap.get("lastEventNumber")
                : 0;
            if (!Number.isSafeInteger(lastAuditEventNumber) || lastAuditEventNumber < 0 || lastAuditEventNumber >= Number.MAX_SAFE_INTEGER) {
                throw httpError("CONFLICT: Audit event counter is invalid.", 409);
            }
            const eventNumber = lastAuditEventNumber + 1;

            // All transaction reads are complete before any writes.
            transaction.set(auditCounterRef, {
                lastEventNumber: eventNumber,
                updatedAt: new Date()
            });

            transaction.set(reservationCounterRef, {
                nextSerial: nextReservationSerial + 1,
                updatedAt: new Date().toISOString()
            });

            transaction.update(itemRef, {
                reservedQuantity: aggregatePlan.newReservedQuantity
            });

            if (config.batchTracked) {
                for (const allocation of fifoPlan.allocations) {
                    const batchRef = db
                        .collection(config.batchCollection)
                        .doc(allocation.batchId);

                    transaction.update(batchRef, {
                        [config.batchReservedField]:
                            allocation.newReservedQuantity
                    });
                }
            }

            transaction.create(reservationRef, {
                ...reservationResult,
                allocations: fifoPlan.allocations,
                lifecycle: {
                    status: "RESERVED",
                    createdAt: new Date(),
                    expiresAt: new Date(expiresAtMs)
                },
                createdBy: req.user && req.user.uid
                    ? req.user.uid
                    : null,
                createdAt: new Date()
            });

            const createEventAt = new Date();

            transaction.create(createEventRef, {
                action: "CREATE",
                eventNumber,
                requestId,
                reservationId: reservationRef.id,
                reservationNumber,
                stockType,
                itemId,
                quantity,
                sourceType,
                sourceId,
                expiresAt: new Date(expiresAtMs),
                userId: req.user && req.user.uid ? req.user.uid : null,
                at: createEventAt,
                createdAt: createEventAt
            });

            transaction.create(idempotencyRef, {
                payloadHash,
                result: reservationResult,
                createdAt: new Date()
            });

            return {
                ...reservationResult,
                idempotentReplay: false
            };
        });

        return res.status(201).json({
            success: true,
            reservation: result
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.message || "Reservation መፍጠር አልተቻለም።"
        });
    }
});


/* =========================================================
 * STOCK RESERVATION PARTIAL PICKUP API
 * Atomic aggregate + FIFO batch deduction.
 * Firestore writes remain guarded by the existing feature flag.
 * ========================================================= */

function makeActionIdempotencyRef(requestId) {
  const safeId = crypto
    .createHash("sha256")
    .update("STOCK_RESERVATION_ACTION:" + requestId, "utf8")
    .digest("hex");

  return db.collection("stockIdempotency").doc(safeId);
}

router.post("/stock-reservations/:id/pickup", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({
      success: false,
      error: "STOCK_RESERVATION_WRITES_DISABLED"
    });
  }

  try {
    const reservationId = clean(req.params.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const requestId = clean(body.requestId);

    if (
      !reservationId ||
      reservationId.length > 200 ||
      !requestId ||
      requestId.length > 200
    ) {
      throw httpError("reservationId እና requestId ያስፈልጋሉ።", 400);
    }

    const handedBy = clean(body.handedBy);
    const notes = clean(body.notes);

    if (handedBy.length > 120 || notes.length > 1000) {
      throw httpError("handedBy ወይም notes ከተፈቀደው ርዝመት በላይ ነው።", 400);
    }

    if (
      body.customerConfirmed !== undefined &&
      typeof body.customerConfirmed !== "boolean"
    ) {
      throw httpError("customerConfirmed boolean መሆን አለበት።", 400);
    }

    const quantityInput = body.quantity;
    if (
      typeof quantityInput === "boolean" ||
      quantityInput === null ||
      quantityInput === undefined ||
      (typeof quantityInput === "string" && quantityInput.trim() === "")
    ) {
      throw httpError("quantity ያስፈልጋል።", 400);
    }

    const actionPayload = {
      action: "PICKUP",
      reservationId,
      quantity: quantityInput,
      handedBy,
      customerConfirmed:
        body.customerConfirmed === undefined ? null : body.customerConfirmed,
      notes
    };

    const payloadHash = crypto
      .createHash("sha256")
      .update(JSON.stringify(actionPayload), "utf8")
      .digest("hex");

    const actionRef = makeActionIdempotencyRef(requestId);
    const reservationRef = db.collection("stockReservations").doc(reservationId);
    const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");
    const movementRef = db.collection("stockMovements").doc(actionRef.id);
    const eventRef = reservationRef.collection("events").doc(actionRef.id);
    const now = new Date();

    const result = await db.runTransaction(async (transaction) => {
      // All reads happen before any transaction writes.
      const actionSnap = await transaction.get(actionRef);

      if (actionSnap.exists) {
        const previous = actionSnap.data() || {};

        if (
          previous.action !== "PICKUP" ||
          previous.payloadHash !== payloadHash
        ) {
          throw httpError(
            "IDEMPOTENCY_CONFLICT: requestId በተለየ Action ወይም መረጃ ተጠቅሟል።",
            409
          );
        }

        if (!previous.result) {
          throw httpError("IDEMPOTENCY_CONFLICT: የቀድሞው Result አልተገኘም።", 409);
        }

        return { ...previous.result, idempotentReplay: true };
      }

      const reservationSnap = await transaction.get(reservationRef);

      if (!reservationSnap.exists) {
        throw httpError("Reservation አልተገኘም።", 404);
      }

      const reservation = reservationSnap.data() || {};
      const stockType = clean(reservation.stockType);
      const itemId = clean(reservation.itemId);
      const config = getReservationStockConfig(stockType);

      let quantity;
      try {
        quantity = validateQuantityForStockType(
          stockType,
          quantityInput,
          "quantity"
        );
      } catch (error) {
        throw httpError(error.message, 400);
      }

      const currentStatus = clean(
        reservation.status || (reservation.lifecycle || {}).status
      ).toUpperCase();

      if (!["RESERVED", "PROCESSING"].includes(currentStatus)) {
        throw httpError("RESERVATION_NOT_PICKUPABLE", 409);
      }

      const expiresAt = reservation.expiresAt ||
        (reservation.lifecycle || {}).expiresAt;

      const expiresAtMs =
        expiresAt instanceof Date
          ? expiresAt.getTime()
          : expiresAt && typeof expiresAt.toDate === "function"
            ? expiresAt.toDate().getTime()
            : typeof expiresAt === "string"
              ? Date.parse(expiresAt)
              : NaN;

      if (!Number.isFinite(expiresAtMs)) {
        throw httpError("CONFLICT: Reservation expiresAt ትክክለኛ አይደለም።", 409);
      }

      if (now.getTime() >= expiresAtMs) {
        throw httpError("RESERVATION_EXPIRED", 409);
      }

      const totalQuantity = reservation.quantity;
      if (!isValidStockNumber(totalQuantity, stockType) || totalQuantity <= 0) {
        throw httpError("CONFLICT: Reservation quantity ትክክለኛ አይደለም።", 409);
      }

      const collectedBefore = reservation.collectedQuantity === undefined
        ? 0
        : reservation.collectedQuantity;

      const releasedBefore = reservation.releasedQuantity === undefined
        ? 0
        : reservation.releasedQuantity;

      if (
        !isValidStockNumber(collectedBefore, stockType) ||
        !isValidStockNumber(releasedBefore, stockType) ||
        collectedBefore + releasedBefore > totalQuantity
      ) {
        throw httpError("CONFLICT: Reservation lifecycle quantities ተበላሽተዋል።", 409);
      }

      const remainingBefore = totalQuantity - collectedBefore - releasedBefore;

      if (
        reservation.remainingQuantity !== undefined &&
        !stockNumbersEqual(reservation.remainingQuantity, remainingBefore)
      ) {
        throw httpError("CONFLICT: remainingQuantity ከlifecycle መረጃ ጋር አይጣጣምም።", 409);
      }

      if (quantity > remainingBefore) {
        throw httpError("PICKUP_QUANTITY_EXCEEDS_REMAINING", 409);
      }

      const itemRef = db.collection(config.aggregateCollection).doc(itemId);
      const itemSnap = await transaction.get(itemRef);

      if (!itemSnap.exists) {
        throw httpError("የReservation Stock Item አልተገኘም።", 404);
      }

      const item = itemSnap.data() || {};
      const aggregateStock = item[config.aggregateStockField];
      const aggregateReserved = item.reservedQuantity;

      if (
        !isValidStockNumber(aggregateStock, stockType) ||
        !isValidStockNumber(aggregateReserved, stockType) ||
        (aggregateStock < quantity && !stockNumbersEqual(aggregateStock, quantity)) ||
        (aggregateReserved < quantity && !stockNumbersEqual(aggregateReserved, quantity))
      ) {
        throw httpError("CONFLICT: Aggregate Stock/Reserved Quantity በቂ ወይም ትክክለኛ አይደለም።", 409);
      }

      const allocations = Array.isArray(reservation.allocations)
        ? reservation.allocations.map((allocation) => ({ ...allocation }))
        : [];

      const batchChanges = [];
      const batchRefs = [];

      if (config.batchTracked) {
        if (allocations.length === 0) {
          throw httpError("CONFLICT: Batch-tracked Reservation FIFO allocations የሉትም።", 409);
        }

        // Validate FIFO allocation identity and lifecycle totals before batch reads.
        const seenBatchIds = new Set();
        let allocatedTotal = 0;
        let pickedTotal = 0;
        let releasedTotal = 0;

        for (const allocation of allocations) {
          if (!allocation || typeof allocation !== "object" || Array.isArray(allocation)) {
            throw httpError("CONFLICT: FIFO allocation object ትክክለኛ አይደለም።", 409);
          }

          const batchId = clean(allocation.batchId);
          const allocated = allocation.allocatedQuantity;
          const alreadyPicked = allocation.pickedQuantity === undefined
            ? 0
            : allocation.pickedQuantity;
          const alreadyReleased = allocation.releasedQuantity === undefined
            ? 0
            : allocation.releasedQuantity;

          if (
            !batchId ||
            allocation.batchId !== batchId ||
            seenBatchIds.has(batchId) ||
            !isValidStockNumber(allocated, stockType) ||
            allocated <= 0 ||
            !isValidStockNumber(alreadyPicked, stockType) ||
            !isValidStockNumber(alreadyReleased, stockType) ||
            alreadyPicked + alreadyReleased > allocated
          ) {
            throw httpError("CONFLICT: Duplicate Batch ID ወይም FIFO allocation መረጃ ተበላሽቷል።", 409);
          }

          seenBatchIds.add(batchId);
          allocatedTotal += allocated;
          pickedTotal += alreadyPicked;
          releasedTotal += alreadyReleased;
        }

        if (
          !stockNumbersEqual(allocatedTotal, totalQuantity) ||
          !stockNumbersEqual(pickedTotal, collectedBefore) ||
          !stockNumbersEqual(releasedTotal, releasedBefore)
        ) {
          throw httpError("CONFLICT: FIFO allocation totals ከReservation lifecycle quantities ጋር አይጣጣሙም።", 409);
        }

        let remainingToPick = quantity;

        for (let index = 0; index < allocations.length; index += 1) {
          const allocation = allocations[index];
          const allocated = allocation.allocatedQuantity;
          const alreadyPicked = allocation.pickedQuantity || 0;
          const alreadyReleased = allocation.releasedQuantity || 0;

          if (
            !clean(allocation.batchId) ||
            !isValidStockNumber(allocated, stockType) ||
            !isValidStockNumber(alreadyPicked, stockType) ||
            !isValidStockNumber(alreadyReleased, stockType) ||
            alreadyPicked + alreadyReleased > allocated
          ) {
            throw httpError("CONFLICT: FIFO allocation መረጃ ትክክለኛ አይደለም።", 409);
          }

          const allocationRemaining =
            allocated - alreadyPicked - alreadyReleased;
          const take = Math.min(allocationRemaining, remainingToPick);

          if (take > 0) {
            allocation.pickedQuantity = alreadyPicked + take;
            batchChanges.push({
              batchId: allocation.batchId,
              quantity: take
            });
            remainingToPick -= take;
          } else if (allocation.pickedQuantity === undefined) {
            allocation.pickedQuantity = alreadyPicked;
          }

          if (allocation.releasedQuantity === undefined) {
            allocation.releasedQuantity = alreadyReleased;
          }
        }

        if (remainingToPick > 0) {
          throw httpError("CONFLICT: FIFO allocations የPickup መጠኑን አይሸፍኑም።", 409);
        }

        if (batchChanges.length > 450) {
          throw httpError("TRANSACTION_LIMIT: Batch ብዛት ከደህንነት ገደቡ በላይ ነው።", 409);
        }

        for (const change of batchChanges) {
          const batchRef = db
            .collection(config.batchCollection)
            .doc(change.batchId);

          batchRefs.push({ ref: batchRef, change });
        }
      }

      const batchSnapshots = [];
      for (const entry of batchRefs) {
        const snap = await transaction.get(entry.ref);
        if (!snap.exists) {
          throw httpError("CONFLICT: የFIFO Batch አልተገኘም።", 409);
        }

        const batch = snap.data() || {};
        const available = batch[config.batchStockField];
        const reserved = batch[config.batchReservedField];

        if (
          !isValidStockNumber(available, stockType) ||
          !isValidStockNumber(reserved, stockType) ||
          (available < entry.change.quantity && !stockNumbersEqual(available, entry.change.quantity)) ||
          (reserved < entry.change.quantity && !stockNumbersEqual(reserved, entry.change.quantity))
        ) {
          throw httpError("CONFLICT: FIFO Batch Stock/Reserved Quantity በቂ አይደለም።", 409);
        }

        batchSnapshots.push({
          ref: entry.ref,
          change: entry.change,
          unit: clean(batch.unit),
          unitCost: batch.unitCost,
          newAvailable: stockNumbersEqual(available, entry.change.quantity) ? 0 : available - entry.change.quantity,
          newReserved: stockNumbersEqual(reserved, entry.change.quantity) ? 0 : reserved - entry.change.quantity
        });
      }

      const itemName = clean(
        item.materialName || item.productName || item.packageName || item.name
      );
      const movementUnit = stockType === "giftPackage" ? "pcs" : clean(item.unit);

      if (!itemName || !movementUnit) {
        throw httpError("CONFLICT: Stock Item Name/Unit መረጃ አልተሟላም።", 409);
      }

      let pickupTotalValue = 0;

      if (config.batchTracked) {
        let batchQuantityTotal = 0;

        for (const batch of batchSnapshots) {
          if (
            !batch.unit ||
            batch.unit !== movementUnit ||
            typeof batch.unitCost !== "number" ||
            !Number.isFinite(batch.unitCost) ||
            batch.unitCost < 0
          ) {
            throw httpError(
              "CONFLICT: FIFO Batch Unit/Unit Cost መረጃ የለም ወይም አይጣጣምም።",
              409
            );
          }

          batchQuantityTotal += batch.change.quantity;
          pickupTotalValue += batch.change.quantity * batch.unitCost;
        }

        if (!stockNumbersEqual(batchQuantityTotal, quantity)) {
          throw httpError("CONFLICT: FIFO Batch Cost Quantity አይጣጣምም።", 409);
        }
      } else {
        if (
          typeof item.unitCost !== "number" ||
          !Number.isFinite(item.unitCost) ||
          item.unitCost < 0
        ) {
          throw httpError("CONFLICT: Self Product Unit Cost ትክክለኛ አይደለም።", 409);
        }

        pickupTotalValue = quantity * item.unitCost;
      }

      if (!Number.isFinite(pickupTotalValue) || pickupTotalValue < 0) {
        throw httpError("CONFLICT: Pickup Total Cost ማስላት አልተቻለም።", 409);
      }

      const pickupUnitCost = pickupTotalValue / quantity;

      const collectedAfter = collectedBefore + quantity;
      const remainingAfter = totalQuantity - collectedAfter - releasedBefore;
      const fullyCollected = stockNumbersEqual(remainingAfter, 0);

      const pickupEvent = {
        action: "PICKUP",
        requestId,
        quantity,
        at: now,
        userId: req.user && req.user.uid ? req.user.uid : null,
        handedBy: handedBy || null,
        customerConfirmed:
          body.customerConfirmed === undefined ? null : body.customerConfirmed,
        notes: notes || null
      };

      const previousHistory = Array.isArray(reservation.pickupHistory)
        ? reservation.pickupHistory
        : [];

      const previousEvents =
        reservation.lifecycle && Array.isArray(reservation.lifecycle.events)
          ? reservation.lifecycle.events
          : [];

      const pickupHistory = [...previousHistory, pickupEvent].slice(-100);
      const lifecycleEvents = [...previousEvents, pickupEvent].slice(-100);

      const newStatus = fullyCollected ? "FINALIZED" : "PROCESSING";
      const pickupStatus = fullyCollected
        ? "COLLECTED"
        : "PARTIALLY_COLLECTED";

      const responseReservation = {
        reservationId,
        status: newStatus,
        pickupStatus,
        quantity: totalQuantity,
        collectedQuantity: collectedAfter,
        remainingQuantity: remainingAfter,
        releasedQuantity: releasedBefore
      };

      const auditCounterSnap = await transaction.get(auditCounterRef);
      const lastAuditEventNumber = auditCounterSnap.exists
          ? auditCounterSnap.get("lastEventNumber")
          : 0;

      if (
          !Number.isSafeInteger(lastAuditEventNumber) ||
          lastAuditEventNumber < 0 ||
          lastAuditEventNumber >= Number.MAX_SAFE_INTEGER
      ) {
          throw httpError("CONFLICT: Audit event counter is invalid.", 409);
      }

      const eventNumber = lastAuditEventNumber + 1;

      // All transaction reads are complete. Writes start here.
      transaction.set(auditCounterRef, {
          lastEventNumber: eventNumber,
          updatedAt: now
      });
      transaction.update(itemRef, {
        [config.aggregateStockField]: stockNumbersEqual(aggregateStock, quantity) ? 0 : aggregateStock - quantity,
        reservedQuantity: stockNumbersEqual(aggregateReserved, quantity) ? 0 : aggregateReserved - quantity
      });

      for (const batch of batchSnapshots) {
        transaction.update(batch.ref, {
          [config.batchStockField]: batch.newAvailable,
          [config.batchReservedField]: batch.newReserved
        });
      }

      transaction.update(reservationRef, {
        status: newStatus,
        collectedQuantity: collectedAfter,
        remainingQuantity: remainingAfter,
        releasedQuantity: releasedBefore,
        pickupStatus,
        allocations,
        pickupHistory,
        lifecycle: {
          ...(reservation.lifecycle || {}),
          status: newStatus,
          updatedAt: now,
          lastPickupAt: now,
          events: lifecycleEvents
        },
        updatedAt: now
      });

      transaction.create(movementRef, {
        itemType: stockType,
        itemId,
        itemName,
        movementType: "PICKUP",
        quantity,
        unit: movementUnit,
        previousStock: aggregateStock,
        remainingStock: stockNumbersEqual(aggregateStock, quantity)
          ? 0
          : aggregateStock - quantity,
        unitCost: pickupUnitCost,
        totalValue: pickupTotalValue,
        referenceId: reservationRef.id,
        requestId,
        reservationNumber: reservation.reservationNumber || null,
        movementDate: now,
        createdAt: now
      });

      const actionResult = {
        ...responseReservation,
        movementId: movementRef.id,
        idempotentReplay: false
      };

      transaction.create(eventRef, {
        ...pickupEvent,
        eventNumber,
        reservationId: reservationRef.id,
        reservationNumber: reservation.reservationNumber || null,
        createdAt: now
      });

      transaction.create(actionRef, {
        action: "PICKUP",
        requestId,
        reservationId,
        payloadHash,
        result: actionResult,
        createdAt: now
      });

      return actionResult;
    });

    return res.status(200).json({
      success: true,
      reservation: result
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Partial Pickup ማከናወን አልተቻለም።"
    });
  }
});


/* =========================================================
   STOCK RESERVATION LIST API — READ ONLY
   Cursor pagination; no stock or reservation writes
   ========================================================= */

/* =========================================================
 * STOCK RESERVATION FINALIZE / RELEASE / RECOVERY API
 * Finalize confirms completed pickup; it never deducts stock.
 * Release returns only uncollected reserved quantity.
 * Recovery is read-only and replays committed action results.
 * ========================================================= */

router.post("/stock-reservations/:id/finalize", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({
      success: false,
      error: "STOCK_RESERVATION_WRITES_DISABLED"
    });
  }

  try {
    const reservationId = clean(req.params.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const requestId = clean(body.requestId);
    const notes = clean(body.notes);
    const finalizedBy = clean(body.finalizedBy);

    if (
      !reservationId || reservationId.length > 200 ||
      !requestId || requestId.length > 200
    ) {
      throw httpError("reservationId እና requestId ያስፈልጋሉ።", 400);
    }
    if (notes.length > 1000 || finalizedBy.length > 120) {
      throw httpError("finalizedBy ወይም notes ከተፈቀደው ርዝመት በላይ ነው።", 400);
    }

    const payloadHash = crypto
      .createHash("sha256")
      .update(JSON.stringify({
        action: "FINALIZE",
        reservationId,
        notes,
        finalizedBy
      }), "utf8")
      .digest("hex");

    const actionRef = makeActionIdempotencyRef(requestId);
    const reservationRef = db.collection("stockReservations").doc(reservationId);
    const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");
    const eventRef = reservationRef.collection("events").doc(actionRef.id);
    const now = new Date();

    const result = await db.runTransaction(async (transaction) => {
      const actionSnap = await transaction.get(actionRef);

      if (actionSnap.exists) {
        const previous = actionSnap.data() || {};
        if (previous.action !== "FINALIZE" || previous.payloadHash !== payloadHash) {
          throw httpError("IDEMPOTENCY_CONFLICT: requestId በተለየ Action ወይም መረጃ ተጠቅሟል።", 409);
        }
        if (!previous.result) {
          throw httpError("IDEMPOTENCY_CONFLICT: የቀድሞው Result አልተገኘም።", 409);
        }
        return { ...previous.result, idempotentReplay: true };
      }

      const reservationSnap = await transaction.get(reservationRef);
      if (!reservationSnap.exists) {
        throw httpError("Reservation አልተገኘም።", 404);
      }

      const reservation = reservationSnap.data() || {};
      const stockType = clean(reservation.stockType);
      const total = reservation.quantity;
      const collected = reservation.collectedQuantity === undefined
        ? 0
        : reservation.collectedQuantity;
      const released = reservation.releasedQuantity === undefined
        ? 0
        : reservation.releasedQuantity;
      const remaining = total - collected - released;
      const status = clean(
        reservation.status || (reservation.lifecycle || {}).status
      ).toUpperCase();

      if (
        !isValidStockNumber(total, stockType) || total <= 0 ||
        !isValidStockNumber(collected, stockType) ||
        !isValidStockNumber(released, stockType) ||
        collected + released > total
      ) {
        throw httpError("CONFLICT: Reservation lifecycle quantities ትክክለኛ አይደሉም።", 409);
      }
      if (
        !stockNumbersEqual(remaining, 0) ||
        !stockNumbersEqual(collected, total)
      ) {
        throw httpError("PICKUP_REMAINDER_EXISTS: Finalize ከመደረጉ በፊት ሙሉ Pickup መጠናቀቅ አለበት።", 409);
      }
      if (!["FINALIZED", "PROCESSING", "RESERVED"].includes(status)) {
        throw httpError("RESERVATION_NOT_FINALIZABLE", 409);
      }
      if (
        reservation.remainingQuantity !== undefined &&
        !stockNumbersEqual(reservation.remainingQuantity, 0)
      ) {
        throw httpError("CONFLICT: remainingQuantity ዜሮ አይደለም።", 409);
      }

      const auditCounterSnap = await transaction.get(auditCounterRef);
      const lastAuditEventNumber = auditCounterSnap.exists
        ? auditCounterSnap.get("lastEventNumber")
        : 0;

      if (
        !Number.isSafeInteger(lastAuditEventNumber) ||
        lastAuditEventNumber < 0 ||
        lastAuditEventNumber >= Number.MAX_SAFE_INTEGER
      ) {
        throw httpError("CONFLICT: Audit event counter is invalid.", 409);
      }

      const eventNumber = lastAuditEventNumber + 1;

      const event = {
        action: "FINALIZE",
        eventNumber,
        requestId,
        at: now,
        userId: req.user && req.user.uid ? req.user.uid : null,
        finalizedBy: finalizedBy || null,
        notes: notes || null
      };
      const lifecycle = reservation.lifecycle || {};
      const events = Array.isArray(lifecycle.events) ? lifecycle.events : [];
      const finalEvents = [...events, event].slice(-100);

      const responseReservation = {
        reservationId,
        status: "FINALIZED",
        quantity: total,
        collectedQuantity: collected,
        remainingQuantity: 0,
        releasedQuantity: released
      };
      const actionResult = {
        ...responseReservation,
        idempotentReplay: false
      };

      transaction.set(auditCounterRef, {
        lastEventNumber: eventNumber,
        updatedAt: now
      });

      transaction.update(reservationRef, {
        status: "FINALIZED",
        remainingQuantity: 0,
        lifecycle: {
          ...lifecycle,
          status: "FINALIZED",
          finalizedAt: lifecycle.finalizedAt || now,
          updatedAt: now,
          events: finalEvents
        },
        updatedAt: now
      });

      transaction.create(eventRef, {
        ...event,
        reservationId: reservationRef.id,
        reservationNumber: reservation.reservationNumber || null,
        createdAt: now
      });

      transaction.create(actionRef, {
        action: "FINALIZE",
        requestId,
        reservationId,
        payloadHash,
        result: actionResult,
        createdAt: now
      });

      return actionResult;
    });

    return res.status(200).json({ success: true, reservation: result });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation Finalize ማከናወን አልተቻለም።"
    });
  }
});



router.post("/stock-reservations/:id/handover", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({
      success: false,
      error: "STOCK_RESERVATION_WRITES_DISABLED"
    });
  }

  try {
    const reservationId = clean(req.params.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const requestId = clean(body.requestId);
    const receivedBy = clean(body.receivedBy);
    const handedOverBy = clean(body.handedOverBy);
    const notes = clean(body.notes);
    const quantityInput = body.quantity;

    if (
      !reservationId || reservationId.length > 200 ||
      !requestId || requestId.length > 200
    ) {
      throw httpError("reservationId እና requestId ያስፈልጋሉ።", 400);
    }

    if (
      !receivedBy || receivedBy.length > 120 ||
      handedOverBy.length > 120 ||
      notes.length > 1000
    ) {
      throw httpError("receivedBy ያስፈልጋል፤ የስም ወይም notes ርዝመት ትክክለኛ አይደለም።", 400);
    }

    if (body.customerConfirmed !== true) {
      throw httpError("CUSTOMER_HANDOVER_CONFIRMATION_REQUIRED", 400);
    }

    const action = "HANDOVER";
    const payloadHash = crypto
      .createHash("sha256")
      .update(JSON.stringify({
        action,
        reservationId,
        quantity: quantityInput,
        receivedBy,
        handedOverBy,
        customerConfirmed: body.customerConfirmed,
        notes
      }), "utf8")
      .digest("hex");

    const actionRef = makeActionIdempotencyRef(requestId);
    const reservationRef = db.collection("stockReservations").doc(reservationId);
    const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");
    const handoverRef = reservationRef.collection("handovers").doc(actionRef.id);
    const eventRef = reservationRef.collection("events").doc(actionRef.id);
    const now = new Date();

    const result = await db.runTransaction(async (transaction) => {
      const actionSnap = await transaction.get(actionRef);

      if (actionSnap.exists) {
        const previous = actionSnap.data() || {};

        if (
          previous.action !== action ||
          previous.payloadHash !== payloadHash
        ) {
          throw httpError("IDEMPOTENCY_CONFLICT: requestId በተለየ Action ወይም መረጃ ተጠቅሟል።", 409);
        }

        if (!previous.result) {
          throw httpError("IDEMPOTENCY_CONFLICT: የቀድሞው Result አልተገኘም።", 409);
        }

        return { ...previous.result, idempotentReplay: true };
      }

      const reservationSnap = await transaction.get(reservationRef);

      if (!reservationSnap.exists) {
        throw httpError("Reservation አልተገኘም።", 404);
      }

      const reservation = reservationSnap.data() || {};
      const stockType = clean(reservation.stockType);

      let quantity;
      try {
        quantity = validateQuantityForStockType(
          stockType,
          quantityInput,
          "quantity"
        );
      } catch (error) {
        throw httpError(error.message, 400);
      }

      const total = reservation.quantity;
      const collected = reservation.collectedQuantity === undefined
        ? 0
        : reservation.collectedQuantity;
      const released = reservation.releasedQuantity === undefined
        ? 0
        : reservation.releasedQuantity;
      const handedOver = reservation.handedOverQuantity === undefined
        ? 0
        : reservation.handedOverQuantity;

      const status = clean(
        reservation.status || (reservation.lifecycle || {}).status
      ).toUpperCase();

      const allowedStatuses = [
        "RESERVED",
        "PROCESSING",
        "FINALIZED",
        "RELEASED",
        "EXPIRED",
        "CANCELLED"
      ];

      if (!allowedStatuses.includes(status)) {
        throw httpError("RESERVATION_NOT_HANDOVERABLE", 409);
      }

      if (
        !isValidStockNumber(total, stockType) || total <= 0 ||
        !isValidStockNumber(collected, stockType) ||
        !isValidStockNumber(released, stockType) ||
        !isValidStockNumber(handedOver, stockType) ||
        collected + released > total ||
        handedOver > collected
      ) {
        throw httpError("CONFLICT: Reservation lifecycle quantities ትክክለኛ አይደሉም።", 409);
      }

      const remaining = total - collected - released;

      if (
        reservation.remainingQuantity !== undefined &&
        !stockNumbersEqual(reservation.remainingQuantity, remaining)
      ) {
        throw httpError("CONFLICT: remainingQuantity ከlifecycle መረጃ ጋር አይጣጣምም።", 409);
      }

      const previousHandoverCount = reservation.handoverCount === undefined
        ? 0
        : reservation.handoverCount;

      if (
        !Number.isSafeInteger(previousHandoverCount) ||
        previousHandoverCount < 0 ||
        previousHandoverCount >= Number.MAX_SAFE_INTEGER
      ) {
        throw httpError("CONFLICT: handoverCount መረጃ ትክክለኛ አይደለም።", 409);
      }

      const handoverAvailable = collected - handedOver;

      if (quantity > handoverAvailable) {
        throw httpError("HANDOVER_QUANTITY_EXCEEDS_UNHANDED_PICKUP", 409);
      }

      const newHandedOverQuantity = handedOver + quantity;

      const auditCounterSnap = await transaction.get(auditCounterRef);
      const lastAuditEventNumber = auditCounterSnap.exists
        ? auditCounterSnap.get("lastEventNumber")
        : 0;

      if (
        !Number.isSafeInteger(lastAuditEventNumber) ||
        lastAuditEventNumber < 0 ||
        lastAuditEventNumber >= Number.MAX_SAFE_INTEGER
      ) {
        throw httpError("CONFLICT: Audit event counter is invalid.", 409);
      }

      const eventNumber = lastAuditEventNumber + 1;
      const event = {
        action: "HANDOVER",
        eventNumber,
        requestId,
        quantity,
        at: now,
        userId: req.user && req.user.uid ? req.user.uid : null,
        receivedBy,
        handedOverBy: handedOverBy || null,
        customerConfirmed: true,
        notes: notes || null
      };

      const lifecycle = reservation.lifecycle || {};
      const previousEvents = Array.isArray(lifecycle.events)
        ? lifecycle.events
        : [];

      const newHandoverCount = previousHandoverCount + 1;
      const lifecycleEvents = [...previousEvents, event].slice(-100);

      const actionResult = {
        reservationId,
        status,
        quantity,
        collectedQuantity: collected,
        handedOverQuantity: newHandedOverQuantity,
        unhandedQuantity: collected - newHandedOverQuantity,
        remainingQuantity: remaining,
        releasedQuantity: released,
        handoverStatus: stockNumbersEqual(newHandedOverQuantity, collected)
          ? "HANDED_OVER"
          : "PARTIALLY_HANDED_OVER",
        idempotentReplay: false
      };

      transaction.set(auditCounterRef, {
        lastEventNumber: eventNumber,
        updatedAt: now
      });

      transaction.create(handoverRef, {
        ...event,
        reservationId,
        createdAt: now
      });

      transaction.update(reservationRef, {
        handedOverQuantity: newHandedOverQuantity,
        handoverCount: newHandoverCount,
        lifecycle: {
          ...lifecycle,
          updatedAt: now,
          lastHandoverAt: now,
          events: lifecycleEvents
        },
        updatedAt: now
      });

      transaction.create(eventRef, {
        ...event,
        reservationId: reservationRef.id,
        createdAt: now
      });

      transaction.create(actionRef, {
        action,
        requestId,
        reservationId,
        payloadHash,
        result: actionResult,
        createdAt: now
      });

      return actionResult;
    });

    return res.status(200).json({
      success: true,
      reservation: result
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation Handover ማከናወን አልተቻለም።"
    });
  }
});



router.get("/stock-reservations/:id/handovers", async (req, res) => {
  try {
    const reservationId = clean(req.params.id);

    if (!reservationId || reservationId.length > 200) {
      throw httpError("reservationId ትክክለኛ አይደለም።", 400);
    }

    const limitRaw = req.query.limit === undefined
      ? 50
      : Number(req.query.limit);

    if (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 200) {
      throw httpError("limit ከ1 እስከ 200 መሆን አለበት።", 400);
    }

    let cursor = null;

    if (req.query.cursor !== undefined) {
      if (
        typeof req.query.cursor !== "string" ||
        !req.query.cursor.trim()
      ) {
        throw httpError("cursor ትክክለኛ አይደለም።", 400);
      }

      try {
        const decoded = JSON.parse(
          Buffer.from(req.query.cursor, "base64url").toString("utf8")
        );

        if (
          !decoded ||
          !Number.isSafeInteger(decoded.atMs) ||
          decoded.atMs <= 0 ||
          typeof decoded.id !== "string" ||
          !decoded.id.trim() ||
          decoded.id.length > 200
        ) {
          throw new Error("Invalid cursor");
        }

        cursor = {
          atMs: decoded.atMs,
          id: decoded.id
        };
      } catch (_) {
        throw httpError("cursor ትክክለኛ አይደለም።", 400);
      }
    }

    const reservationRef = db
      .collection("stockReservations")
      .doc(reservationId);

    const reservationSnap = await reservationRef.get();

    if (!reservationSnap.exists) {
      throw httpError("Reservation አልተገኘም።", 404);
    }

    const reservation = reservationSnap.data() || {};

    let query = reservationRef
      .collection("handovers")
      .orderBy("at", "desc")
      .orderBy("__name__", "desc");

    if (cursor) {
      query = query.startAfter(new Date(cursor.atMs), cursor.id);
    }

    const visibleDocs = [];
    let scanAfter = null;
    let exhausted = false;
    const scanBatchSize = 200;

    while (visibleDocs.length < limitRaw + 1 && !exhausted) {
      let batchQuery = query.limit(scanBatchSize);
      if (scanAfter) batchQuery = batchQuery.startAfter(scanAfter);

      const batch = await batchQuery.get();

      if (!batch.docs.length) {
        exhausted = true;
        break;
      }

      for (const doc of batch.docs) {
        const data = doc.data() || {};
        if (data.historyHidden !== true) {
          visibleDocs.push(doc);
          if (visibleDocs.length >= limitRaw + 1) break;
        }
      }

      scanAfter = batch.docs[batch.docs.length - 1];
      if (batch.docs.length < scanBatchSize) exhausted = true;
    }

    const hasMore = visibleDocs.length > limitRaw;
    const pageDocs = hasMore
      ? visibleDocs.slice(0, limitRaw)
      : visibleDocs;

    const handovers = pageDocs.map((doc) => ({
      ...(doc.data() || {}),
      id: doc.id
    }));

    let nextCursor = null;

    if (hasMore && pageDocs.length) {
      const lastDoc = pageDocs[pageDocs.length - 1];
      const lastData = lastDoc.data() || {};
      const at = lastData.at;

      let atMs = null;

      if (at instanceof Date) {
        atMs = at.getTime();
      } else if (at && typeof at.toDate === "function") {
        atMs = at.toDate().getTime();
      } else if (typeof at === "string" && at.trim()) {
        atMs = Date.parse(at);
      }

      if (!Number.isSafeInteger(atMs) || atMs <= 0) {
        throw httpError(
          "CONFLICT: Handover History cursor መረጃ ትክክለኛ አይደለም።",
          409
        );
      }

      nextCursor = Buffer.from(
        JSON.stringify({ atMs, id: lastDoc.id }),
        "utf8"
      ).toString("base64url");
    }

    return res.status(200).json({
      success: true,
      reservationId,
      handoverCount: reservation.handoverCount ?? 0,
      handedOverQuantity: reservation.handedOverQuantity ?? 0,
      count: handovers.length,
      handovers,
      hasMore,
      nextCursor
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Handover History ማንበብ አልተቻለም።"
    });
  }
});


router.post("/stock-reservations/:id/handovers/:handoverId/trash", async (req, res) => {
  try {
    const reservationId = clean(req.params.id);
    const handoverId = clean(req.params.handoverId);

    if (
      !reservationId ||
      reservationId.length > 200 ||
      !handoverId ||
      handoverId.length > 200
    ) {
      throw httpError("የReservation ወይም Handover መለያ ትክክለኛ አይደለም።", 400);
    }

    const result = await moveHandoverHistoryToUniversalTrash({
      reservationId,
      handoverId,
      actor: {
        uid: req.user?.uid,
        role: req.user?.role
      }
    });

    return res.status(200).json({
      success: true,
      trash: result
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Handover History ወደ Trash ማስገባት አልተቻለም።"
    });
  }
});


router.get("/stock-reservations/:id/events", async (req, res) => {
  try {
    const reservationId = clean(req.params.id);

    if (!reservationId || reservationId.length > 200) {
      throw httpError("የReservation መለያ ትክክለኛ አይደለም።", 400);
    }

    const limit = req.query.limit === undefined
      ? 50
      : Number(req.query.limit);

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw httpError("የገጽ መጠን ከ1 እስከ 200 መሆን አለበት።", 400);
    }

    let cursor = null;

    if (req.query.cursor !== undefined) {
      if (
        typeof req.query.cursor !== "string" ||
        !req.query.cursor.trim()
      ) {
        throw httpError("የPagination መለያ ትክክለኛ አይደለም።", 400);
      }

      try {
        const decoded = JSON.parse(
          Buffer.from(req.query.cursor, "base64url").toString("utf8")
        );

        if (
          !decoded ||
          typeof decoded !== "object" ||
          Array.isArray(decoded) ||
          !["numbered", "legacy"].includes(decoded.phase)
        ) {
          throw new Error("Invalid cursor");
        }

        if (decoded.phase === "numbered") {
          if (
            typeof decoded.id !== "string" ||
            !decoded.id.trim() ||
            decoded.id.length > 200 ||
            !Number.isSafeInteger(decoded.eventNumber) ||
            decoded.eventNumber < 1
          ) {
            throw new Error("Invalid numbered cursor");
          }

          cursor = {
            phase: "numbered",
            eventNumber: decoded.eventNumber,
            id: decoded.id
          };
        } else if (decoded.start === true) {
          cursor = {
            phase: "legacy",
            start: true
          };
        } else {
          if (
            typeof decoded.id !== "string" ||
            !decoded.id.trim() ||
            decoded.id.length > 200 ||
            !Number.isSafeInteger(decoded.createdAtMs) ||
            decoded.createdAtMs <= 0
          ) {
            throw new Error("Invalid legacy cursor");
          }

          cursor = {
            phase: "legacy",
            createdAtMs: decoded.createdAtMs,
            id: decoded.id
          };
        }
      } catch (_) {
        throw httpError("የPagination መለያ ትክክለኛ አይደለም።", 400);
      }
    }

    const reservationRef = db
      .collection("stockReservations")
      .doc(reservationId);

    const reservationSnap = await reservationRef.get();

    if (!reservationSnap.exists) {
      throw httpError("Reservation አልተገኘም።", 404);
    }

    const eventsRef = reservationRef.collection("events");

    const encodeCursor = (value) => Buffer
      .from(JSON.stringify(value), "utf8")
      .toString("base64url");

    const getCreatedAtMs = (value) => {
      if (value instanceof Date) {
        return value.getTime();
      }

      if (value && typeof value.toDate === "function") {
        return value.toDate().getTime();
      }

      if (typeof value === "string" && value.trim()) {
        return Date.parse(value);
      }

      return null;
    };

    const readLegacyEvents = async (after, needed) => {
      let query = eventsRef
        .orderBy("createdAt", "desc")
        .orderBy("__name__", "desc");

      if (after && after.start !== true) {
        query = query.startAfter(
          new Date(after.createdAtMs),
          after.id
        );
      }

      const found = [];
      let exhausted = false;

      while (found.length < needed) {
        const snapshot = await query.limit(200).get();

        if (snapshot.empty) {
          exhausted = true;
          break;
        }

        for (const doc of snapshot.docs) {
          const data = doc.data() || {};

          const hasValidEventNumber =
            Number.isSafeInteger(data.eventNumber) &&
            data.eventNumber > 0;

          if (!hasValidEventNumber) {
            found.push(doc);
          }

          if (found.length >= needed) {
            break;
          }
        }

        if (found.length >= needed) {
          break;
        }

        if (snapshot.docs.length < 200) {
          exhausted = true;
          break;
        }

        const lastScanned = snapshot.docs[snapshot.docs.length - 1];
        const lastData = lastScanned.data() || {};
        const lastCreatedAtMs = getCreatedAtMs(lastData.createdAt);

        if (
          !Number.isSafeInteger(lastCreatedAtMs) ||
          lastCreatedAtMs <= 0
        ) {
          throw httpError(
            "የቀድሞ Event የPagination ቀን መረጃ ትክክለኛ አይደለም።",
            409
          );
        }

        query = eventsRef
          .orderBy("createdAt", "desc")
          .orderBy("__name__", "desc")
          .startAfter(new Date(lastCreatedAtMs), lastScanned.id);
      }

      return {
        docs: found,
        exhausted
      };
    };

    let events = [];
    let hasMore = false;
    let nextCursor = null;

    if (!cursor || cursor.phase === "numbered") {
      let numberedQuery = eventsRef
        .orderBy("eventNumber", "desc")
        .orderBy("__name__", "desc");

      if (cursor) {
        numberedQuery = numberedQuery.startAfter(
          cursor.eventNumber,
          cursor.id
        );
      }

      const numberedSnapshot = await numberedQuery
        .limit(limit + 1)
        .get();

      const numberedHasMore = numberedSnapshot.docs.length > limit;
      const numberedPage = numberedHasMore
        ? numberedSnapshot.docs.slice(0, limit)
        : numberedSnapshot.docs;

      events = numberedPage.map((doc) => ({
        ...(doc.data() || {}),
        id: doc.id
      }));

      if (numberedHasMore) {
        const lastDoc = numberedPage[numberedPage.length - 1];
        const lastData = lastDoc.data() || {};

        hasMore = true;
        nextCursor = encodeCursor({
          phase: "numbered",
          eventNumber: lastData.eventNumber,
          id: lastDoc.id
        });
      } else {
        const remaining = limit - events.length;
        const legacyResult = await readLegacyEvents(null, remaining + 1);
        const legacyPage = legacyResult.docs.slice(0, remaining);

        events.push(...legacyPage.map((doc) => ({
          ...(doc.data() || {}),
          id: doc.id,
          legacy: true
        })));

        if (legacyResult.docs.length > remaining) {
          hasMore = true;

          if (remaining === 0) {
            nextCursor = encodeCursor({
              phase: "legacy",
              start: true
            });
          } else {
            const lastLegacy = legacyPage[legacyPage.length - 1];
            const lastData = lastLegacy.data() || {};
            const createdAtMs = getCreatedAtMs(lastData.createdAt);

            if (
              !Number.isSafeInteger(createdAtMs) ||
              createdAtMs <= 0
            ) {
              throw httpError(
                "የLegacy Event የPagination ቀን መረጃ ትክክለኛ አይደለም።",
                409
              );
            }

            nextCursor = encodeCursor({
              phase: "legacy",
              createdAtMs,
              id: lastLegacy.id
            });
          }
        }
      }
    } else {
      const legacyResult = await readLegacyEvents(cursor, limit + 1);
      const legacyPage = legacyResult.docs.slice(0, limit);

      events = legacyPage.map((doc) => ({
        ...(doc.data() || {}),
        id: doc.id,
        legacy: true
      }));

      if (legacyResult.docs.length > limit) {
        const lastLegacy = legacyPage[legacyPage.length - 1];
        const lastData = lastLegacy.data() || {};
        const createdAtMs = getCreatedAtMs(lastData.createdAt);

        if (
          !Number.isSafeInteger(createdAtMs) ||
          createdAtMs <= 0
        ) {
          throw httpError(
            "የLegacy Event የPagination ቀን መረጃ ትክክለኛ አይደለም።",
            409
          );
        }

        hasMore = true;
        nextCursor = encodeCursor({
          phase: "legacy",
          createdAtMs,
          id: lastLegacy.id
        });
      }
    }

    return res.status(200).json({
      success: true,
      reservationId,
      count: events.length,
      events,
      hasMore,
      nextCursor
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "የReservation Audit History ማንበብ አልተቻለም።"
    });
  }
});


router.post("/stock-reservations/:id/release", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({
      success: false,
      error: "STOCK_RESERVATION_WRITES_DISABLED"
    });
  }

  try {
    const reservationId = clean(req.params.id);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const requestId = clean(body.requestId);
    const releasedBy = clean(body.releasedBy);
    const notes = clean(body.notes);

    if (
      !reservationId || reservationId.length > 200 ||
      !requestId || requestId.length > 200
    ) {
      throw httpError("reservationId እና requestId ያስፈልጋሉ።", 400);
    }
    if (releasedBy.length > 120 || notes.length > 1000) {
      throw httpError("releasedBy ወይም notes ከተፈቀደው ርዝመት በላይ ነው።", 400);
    }

    const payloadHash = crypto
      .createHash("sha256")
      .update(JSON.stringify({
        action: "RELEASE",
        reservationId,
        releasedBy,
        notes
      }), "utf8")
      .digest("hex");

    const actionRef = makeActionIdempotencyRef(requestId);
    const reservationRef = db.collection("stockReservations").doc(reservationId);
    const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");
    const eventRef = reservationRef.collection("events").doc(actionRef.id);
    const now = new Date();

    const result = await db.runTransaction(async (transaction) => {
      const actionSnap = await transaction.get(actionRef);

      if (actionSnap.exists) {
        const previous = actionSnap.data() || {};
        if (previous.action !== "RELEASE" || previous.payloadHash !== payloadHash) {
          throw httpError("IDEMPOTENCY_CONFLICT: requestId በተለየ Action ወይም መረጃ ተጠቅሟል።", 409);
        }
        if (!previous.result) {
          throw httpError("IDEMPOTENCY_CONFLICT: የቀድሞው Result አልተገኘም።", 409);
        }
        return { ...previous.result, idempotentReplay: true };
      }

      const reservationSnap = await transaction.get(reservationRef);
      if (!reservationSnap.exists) {
        throw httpError("Reservation አልተገኘም።", 404);
      }

      const reservation = reservationSnap.data() || {};
      const stockType = clean(reservation.stockType);
      const itemId = clean(reservation.itemId);
      const config = getReservationStockConfig(stockType);
      const total = reservation.quantity;
      const collectedBefore = reservation.collectedQuantity === undefined
        ? 0
        : reservation.collectedQuantity;
      const releasedBefore = reservation.releasedQuantity === undefined
        ? 0
        : reservation.releasedQuantity;
      const remaining = total - collectedBefore - releasedBefore;
      const status = clean(
        reservation.status || (reservation.lifecycle || {}).status
      ).toUpperCase();

      if (!["RESERVED", "PROCESSING"].includes(status)) {
        throw httpError("RESERVATION_NOT_RELEASABLE", 409);
      }
      if (
        !itemId ||
        !isValidStockNumber(total, stockType) || total <= 0 ||
        !isValidStockNumber(collectedBefore, stockType) ||
        !isValidStockNumber(releasedBefore, stockType) ||
        collectedBefore + releasedBefore > total ||
        !isValidStockNumber(remaining, stockType)
      ) {
        throw httpError("CONFLICT: Reservation lifecycle quantities ተበላሽተዋል።", 409);
      }
      if (
        remaining <= 0 ||
        (reservation.remainingQuantity !== undefined &&
          !stockNumbersEqual(reservation.remainingQuantity, remaining))
      ) {
        throw httpError("CONFLICT: Reservation remainingQuantity ትክክለኛ አይደለም።", 409);
      }

      const itemRef = db.collection(config.aggregateCollection).doc(itemId);
      const itemSnap = await transaction.get(itemRef);
      if (!itemSnap.exists) {
        throw httpError("የReservation Stock Item አልተገኘም።", 404);
      }

      const item = itemSnap.data() || {};
      const aggregateStock = item[config.aggregateStockField];
      const aggregateReserved = item.reservedQuantity;
      if (
        !isValidStockNumber(aggregateStock, stockType) ||
        !isValidStockNumber(aggregateReserved, stockType) ||
        (aggregateReserved < remaining && !stockNumbersEqual(aggregateReserved, remaining)) ||
        aggregateReserved > aggregateStock
      ) {
        throw httpError("CONFLICT: Aggregate Stock/Reserved Quantity ትክክለኛ አይደለም።", 409);
      }

      const allocations = Array.isArray(reservation.allocations)
        ? reservation.allocations.map((allocation) => ({ ...allocation }))
        : [];
      const batchRefs = [];
      const seenBatchIds = new Set();

      if (config.batchTracked) {
        if (allocations.length === 0) {
          throw httpError("CONFLICT: Batch-tracked Reservation FIFO allocations የሉትም።", 409);
        }

        let allocatedTotal = 0;
        let pickedTotal = 0;
        let releasedTotal = 0;

        for (const allocation of allocations) {
          if (!allocation || typeof allocation !== "object" || Array.isArray(allocation)) {
            throw httpError("CONFLICT: FIFO allocation object ትክክለኛ አይደለም።", 409);
          }

          const batchId = clean(allocation.batchId);
          const allocated = allocation.allocatedQuantity;
          const picked = allocation.pickedQuantity === undefined ? 0 : allocation.pickedQuantity;
          const released = allocation.releasedQuantity === undefined ? 0 : allocation.releasedQuantity;

          if (
            !batchId || allocation.batchId !== batchId ||
            seenBatchIds.has(batchId) ||
            !isValidStockNumber(allocated, stockType) || allocated <= 0 ||
            !isValidStockNumber(picked, stockType) ||
            !isValidStockNumber(released, stockType) ||
            picked + released > allocated
          ) {
            throw httpError("CONFLICT: FIFO allocation መረጃ ተበላሽቷል።", 409);
          }

          seenBatchIds.add(batchId);
          allocatedTotal += allocated;
          pickedTotal += picked;
          releasedTotal += released;

          const batchRemaining = allocated - picked - released;
          if (batchRemaining > 0) {
            batchRefs.push({
              ref: db.collection(config.batchCollection).doc(batchId),
              batchId,
              quantity: batchRemaining
            });
          }
        }

        if (
          !stockNumbersEqual(allocatedTotal, total) ||
          !stockNumbersEqual(pickedTotal, collectedBefore) ||
          !stockNumbersEqual(releasedTotal, releasedBefore) ||
          !stockNumbersEqual(allocatedTotal - pickedTotal - releasedTotal, remaining)
        ) {
          throw httpError("CONFLICT: FIFO allocation totals ከReservation lifecycle quantities ጋር አይጣጣሙም።", 409);
        }
        if (batchRefs.length > 450) {
          throw httpError("TRANSACTION_LIMIT: Batch ብዛት ከደህንነት ገደቡ በላይ ነው።", 409);
        }
      }

      const batchUpdates = [];
      for (const entry of batchRefs) {
        const batchSnap = await transaction.get(entry.ref);
        if (!batchSnap.exists) {
          throw httpError("CONFLICT: የFIFO Batch አልተገኘም።", 409);
        }

        const batch = batchSnap.data() || {};
        const available = batch[config.batchStockField];
        const reserved = batch[config.batchReservedField];

        if (
          !isValidStockNumber(available, stockType) ||
          !isValidStockNumber(reserved, stockType) ||
          (reserved < entry.quantity && !stockNumbersEqual(reserved, entry.quantity)) ||
          reserved > available
        ) {
          throw httpError("CONFLICT: FIFO Batch reservedQuantity ትክክለኛ አይደለም።", 409);
        }

        batchUpdates.push({
          ref: entry.ref,
          newReserved: stockNumbersEqual(reserved, entry.quantity) ? 0 : reserved - entry.quantity
        });
      }

      for (const allocation of allocations) {
        if (allocation.pickedQuantity === undefined) allocation.pickedQuantity = 0;
        if (allocation.releasedQuantity === undefined) allocation.releasedQuantity = 0;
        const allocationRemaining =
          allocation.allocatedQuantity -
          allocation.pickedQuantity -
          allocation.releasedQuantity;
        if (allocationRemaining > 0) {
          allocation.releasedQuantity += allocationRemaining;
        }
      }

      const collectedAfterRelease = collectedBefore;
      const releasedAfter = releasedBefore + remaining;
      const finalStatus = stockNumbersEqual(collectedAfterRelease, total)
        ? "FINALIZED"
        : "RELEASED";

      const auditCounterSnap = await transaction.get(auditCounterRef);
      const lastAuditEventNumber = auditCounterSnap.exists
        ? auditCounterSnap.get("lastEventNumber")
        : 0;

      if (
        !Number.isSafeInteger(lastAuditEventNumber) ||
        lastAuditEventNumber < 0 ||
        lastAuditEventNumber >= Number.MAX_SAFE_INTEGER
      ) {
        throw httpError("CONFLICT: Audit event counter is invalid.", 409);
      }

      const eventNumber = lastAuditEventNumber + 1;
      const event = {
        action: "RELEASE",
        eventNumber,
        requestId,
        quantity: remaining,
        at: now,
        userId: req.user && req.user.uid ? req.user.uid : null,
        releasedBy: releasedBy || null,
        notes: notes || null
      };
      const lifecycle = reservation.lifecycle || {};
      const events = Array.isArray(lifecycle.events) ? lifecycle.events : [];
      const lifecycleEvents = [...events, event].slice(-100);

      const responseReservation = {
        reservationId,
        status: finalStatus,
        quantity: total,
        collectedQuantity: collectedAfterRelease,
        remainingQuantity: 0,
        releasedQuantity: releasedAfter,
        releasedNow: remaining
      };
      const actionResult = {
        ...responseReservation,
        idempotentReplay: false
      };

      // All reads are complete. Release only reserved quantities; stock stays unchanged.
      transaction.set(auditCounterRef, {
        lastEventNumber: eventNumber,
        updatedAt: now
      });

      transaction.update(itemRef, {
        reservedQuantity: stockNumbersEqual(aggregateReserved, remaining) ? 0 : aggregateReserved - remaining
      });

      for (const update of batchUpdates) {
        transaction.update(update.ref, {
          [config.batchReservedField]: update.newReserved
        });
      }

      transaction.update(reservationRef, {
        status: finalStatus,
        collectedQuantity: collectedAfterRelease,
        releasedQuantity: releasedAfter,
        remainingQuantity: 0,
        allocations,
        lifecycle: {
          ...lifecycle,
          status: finalStatus,
          releasedAt: now,
          updatedAt: now,
          events: lifecycleEvents
        },
        updatedAt: now
      });

      transaction.create(eventRef, {
        ...event,
        reservationId: reservationRef.id,
        reservationNumber: reservation.reservationNumber || null,
        createdAt: now
      });

      transaction.create(actionRef, {
        action: "RELEASE",
        requestId,
        reservationId,
        payloadHash,
        result: actionResult,
        createdAt: now
      });

      return actionResult;
    });

    return res.status(200).json({ success: true, reservation: result });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation Release ማከናወን አልተቻለም።"
    });
  }
});



/* =========================================================
 * MANUAL RESERVATION EXPIRY API
 * Processes one page per invocation; total reservations are unlimited.
 * Releases only uncollected reserved quantities.
 * ========================================================= */
router.post("/stock-reservations/expire", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({
      success: false,
      error: "STOCK_RESERVATION_WRITES_DISABLED"
    });
  }

  try {
    const pageSize = 100;
    const now = new Date();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    let cursor = null;

    if (body.cursor !== undefined && body.cursor !== null) {
      if (typeof body.cursor !== "string" || !body.cursor.trim()) {
        throw httpError("የExpiry pagination cursor ትክክለኛ አይደለም።", 400);
      }

      try {
        const decoded = Buffer.from(body.cursor, "base64url").toString("utf8");
        cursor = JSON.parse(decoded);

        if (
          !cursor ||
          typeof cursor !== "object" ||
          Array.isArray(cursor) ||
          !Number.isSafeInteger(cursor.expiresAtMs) ||
          cursor.expiresAtMs <= 0 ||
          typeof cursor.id !== "string" ||
          !cursor.id.trim()
        ) {
          throw new Error("Invalid expiry cursor");
        }
      } catch (cursorError) {
        throw httpError("የExpiry pagination cursor ትክክለኛ አይደለም።", 400);
      }
    }

    let query = db.collection("stockReservations")
      .where("lifecycle.expiresAt", "<=", now)
      .orderBy("lifecycle.expiresAt", "asc")
      .orderBy("__name__", "asc");

    if (cursor) {
      query = query.startAfter(new Date(cursor.expiresAtMs), cursor.id);
    }

    const page = await query.limit(pageSize).get();
    let processed = 0;
    let skipped = 0;
    let replayed = 0;
    const errors = [];
    let firstErrorIndex = -1;

    for (let pageIndex = 0; pageIndex < page.docs.length; pageIndex += 1) {
      const doc = page.docs[pageIndex];
      const reservationId = doc.id;
      const requestId = "EXPIRE:" + reservationId;
      const actionRef = makeActionIdempotencyRef(requestId);
      const reservationRef = db.collection("stockReservations").doc(reservationId);
      const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");

      try {
        const result = await db.runTransaction(async (transaction) => {
          const actionSnap = await transaction.get(actionRef);

          if (actionSnap.exists) {
            const previous = actionSnap.data() || {};
            const expectedHash = crypto
              .createHash("sha256")
              .update(JSON.stringify({
                action: "EXPIRE",
                reservationId
              }), "utf8")
              .digest("hex");

            if (
              previous.action !== "EXPIRE" ||
              previous.requestId !== requestId ||
              previous.reservationId !== reservationId ||
              previous.payloadHash !== expectedHash ||
              !previous.result
            ) {
              throw httpError("IDEMPOTENCY_CONFLICT: Expiry action መረጃ አይጣጣምም።", 409);
            }

            return { ...previous.result, idempotentReplay: true };
          }

          const reservationSnap = await transaction.get(reservationRef);
          if (!reservationSnap.exists) {
            return { skipped: true, reason: "RESERVATION_NOT_FOUND" };
          }

          const reservation = reservationSnap.data() || {};
          const lifecycle = reservation.lifecycle || {};
          const status = clean(reservation.status || lifecycle.status).toUpperCase();

          if (!["RESERVED", "PROCESSING"].includes(status)) {
            return { skipped: true, reason: "NOT_ACTIVE" };
          }

          const expiresAt = lifecycle.expiresAt;
          const expiresAtMs =
            expiresAt instanceof Date
              ? expiresAt.getTime()
              : expiresAt && typeof expiresAt.toDate === "function"
                ? expiresAt.toDate().getTime()
                : typeof expiresAt === "string"
                  ? Date.parse(expiresAt)
                  : NaN;

          if (!Number.isFinite(expiresAtMs)) {
            throw httpError("CONFLICT: lifecycle.expiresAt ትክክለኛ አይደለም።", 409);
          }

          if (expiresAtMs > now.getTime()) {
            return { skipped: true, reason: "NOT_EXPIRED" };
          }

          const stockType = clean(reservation.stockType);
          const itemId = clean(reservation.itemId);
          const config = getReservationStockConfig(stockType);
          const total = reservation.quantity;
          const collected = reservation.collectedQuantity === undefined
            ? 0
            : reservation.collectedQuantity;
          const released = reservation.releasedQuantity === undefined
            ? 0
            : reservation.releasedQuantity;

          let remaining = total - collected - released;

          if (
            !itemId ||
            !isValidStockNumber(total, stockType) ||
            total <= 0 ||
            !isValidStockNumber(collected, stockType) ||
            !isValidStockNumber(released, stockType) ||
            !Number.isFinite(remaining) ||
            remaining < 0 && !stockNumbersEqual(remaining, 0)
          ) {
            throw httpError("CONFLICT: Reservation lifecycle quantities ተበላሽተዋል።", 409);
          }

          if (stockNumbersEqual(remaining, 0)) {
            return { skipped: true, reason: "NO_REMAINING_QUANTITY" };
          }

          if (
            reservation.remainingQuantity !== undefined &&
            !stockNumbersEqual(reservation.remainingQuantity, remaining)
          ) {
            throw httpError("CONFLICT: remainingQuantity ከLifecycle መረጃ ጋር አይጣጣምም።", 409);
          }

          const itemRef = db.collection(config.aggregateCollection).doc(itemId);
          const itemSnap = await transaction.get(itemRef);

          if (!itemSnap.exists) {
            throw httpError("የReservation Stock Item አልተገኘም።", 404);
          }

          const item = itemSnap.data() || {};
          const aggregateStock = item[config.aggregateStockField];
          const aggregateReserved = item.reservedQuantity;

          if (
            !isValidStockNumber(aggregateStock, stockType) ||
            !isValidStockNumber(aggregateReserved, stockType) ||
            (aggregateReserved < remaining && !stockNumbersEqual(aggregateReserved, remaining)) ||
            aggregateReserved > aggregateStock
          ) {
            throw httpError("CONFLICT: Aggregate Stock/Reserved Quantity ትክክለኛ አይደለም።", 409);
          }

          const allocations = Array.isArray(reservation.allocations)
            ? reservation.allocations.map((allocation) => ({ ...allocation }))
            : [];
          const batchRefs = [];
          const seenBatchIds = new Set();

          if (config.batchTracked) {
            if (allocations.length === 0) {
              throw httpError("CONFLICT: FIFO allocations አልተገኙም።", 409);
            }

            let allocatedTotal = 0;
            let pickedTotal = 0;
            let releasedTotal = 0;

            for (const allocation of allocations) {
              if (!allocation || typeof allocation !== "object" || Array.isArray(allocation)) {
                throw httpError("CONFLICT: FIFO allocation object ትክክለኛ አይደለም።", 409);
              }

              const batchId = clean(allocation.batchId);
              const allocated = allocation.allocatedQuantity;
              const picked = allocation.pickedQuantity === undefined ? 0 : allocation.pickedQuantity;
              const alreadyReleased = allocation.releasedQuantity === undefined
                ? 0
                : allocation.releasedQuantity;

              if (
                !batchId ||
                allocation.batchId !== batchId ||
                seenBatchIds.has(batchId) ||
                !isValidStockNumber(allocated, stockType) ||
                allocated <= 0 ||
                !isValidStockNumber(picked, stockType) ||
                !isValidStockNumber(alreadyReleased, stockType) ||
                picked + alreadyReleased > allocated &&
                  !stockNumbersEqual(picked + alreadyReleased, allocated)
              ) {
                throw httpError("CONFLICT: FIFO allocation መረጃ ተበላሽቷል።", 409);
              }

              seenBatchIds.add(batchId);
              allocatedTotal += allocated;
              pickedTotal += picked;
              releasedTotal += alreadyReleased;

              const batchRemaining = allocated - picked - alreadyReleased;
              if (batchRemaining > 0 && !stockNumbersEqual(batchRemaining, 0)) {
                batchRefs.push({
                  ref: db.collection(config.batchCollection).doc(batchId),
                  batchId,
                  quantity: batchRemaining
                });
              }
            }

            if (
              !stockNumbersEqual(allocatedTotal, total) ||
              !stockNumbersEqual(pickedTotal, collected) ||
              !stockNumbersEqual(releasedTotal, released) ||
              !stockNumbersEqual(allocatedTotal - pickedTotal - releasedTotal, remaining)
            ) {
              throw httpError("CONFLICT: FIFO allocation totals ከLifecycle quantities ጋር አይጣጣሙም።", 409);
            }

            if (batchRefs.length > 450) {
              throw httpError("TRANSACTION_LIMIT: FIFO Batch ብዛት ከደህንነት ገደቡ በላይ ነው።", 409);
            }
          }

          const batchUpdates = [];

          for (const entry of batchRefs) {
            const batchSnap = await transaction.get(entry.ref);

            if (!batchSnap.exists) {
              throw httpError("CONFLICT: FIFO Batch አልተገኘም።", 409);
            }

            const batch = batchSnap.data() || {};
            const available = batch[config.batchStockField];
            const reserved = batch[config.batchReservedField];

            if (
              !isValidStockNumber(available, stockType) ||
              !isValidStockNumber(reserved, stockType) ||
              reserved < entry.quantity &&
                !stockNumbersEqual(reserved, entry.quantity) ||
              reserved > available
            ) {
              throw httpError("CONFLICT: FIFO Batch reservedQuantity ትክክለኛ አይደለም።", 409);
            }

            batchUpdates.push({
              ref: entry.ref,
              newReserved: stockNumbersEqual(reserved, entry.quantity) ? 0 : reserved - entry.quantity
            });
          }

          for (const allocation of allocations) {
            if (allocation.pickedQuantity === undefined) allocation.pickedQuantity = 0;
            if (allocation.releasedQuantity === undefined) allocation.releasedQuantity = 0;

            const allocationRemaining =
              allocation.allocatedQuantity -
              allocation.pickedQuantity -
              allocation.releasedQuantity;

            if (allocationRemaining > 0 && !stockNumbersEqual(allocationRemaining, 0)) {
              allocation.releasedQuantity += allocationRemaining;
            }
          }

          const releasedAfter = released + remaining;

          const auditCounterSnap = await transaction.get(auditCounterRef);
          const lastAuditEventNumber = auditCounterSnap.exists
            ? auditCounterSnap.get("lastEventNumber")
            : 0;

          if (
            !Number.isSafeInteger(lastAuditEventNumber) ||
            lastAuditEventNumber < 0 ||
            lastAuditEventNumber >= Number.MAX_SAFE_INTEGER
          ) {
            throw httpError("CONFLICT: Audit event counter is invalid.", 409);
          }

          const eventNumber = lastAuditEventNumber + 1;
          const event = {
            action: "EXPIRE",
            eventNumber,
            requestId,
            quantity: remaining,
            at: now,
            userId: req.user && req.user.uid ? req.user.uid : null
          };
          const eventRef = reservationRef.collection("events").doc(actionRef.id);
          const previousEvents = Array.isArray(lifecycle.events) ? lifecycle.events : [];
          const lifecycleEvents = [...previousEvents, event].slice(-100);

          const actionResult = {
            reservationId,
            status: "EXPIRED",
            quantity: total,
            collectedQuantity: collected,
            releasedQuantity: releasedAfter,
            remainingQuantity: 0,
            releasedNow: remaining,
            expiredAt: now,
            idempotentReplay: false
          };

          // All transaction reads are complete. Stock is not reduced here.
          transaction.set(auditCounterRef, {
            lastEventNumber: eventNumber,
            updatedAt: now
          });

          transaction.update(itemRef, {
            reservedQuantity: stockNumbersEqual(aggregateReserved, remaining) ? 0 : aggregateReserved - remaining
          });

          for (const update of batchUpdates) {
            transaction.update(update.ref, {
              [config.batchReservedField]: update.newReserved
            });
          }

          transaction.update(reservationRef, {
            status: "EXPIRED",
            collectedQuantity: collected,
            releasedQuantity: releasedAfter,
            remainingQuantity: 0,
            allocations,
            lifecycle: {
              ...lifecycle,
              status: "EXPIRED",
              expiredAt: now,
              updatedAt: now,
              events: lifecycleEvents
            },
            updatedAt: now
          });

          const payloadHash = crypto
            .createHash("sha256")
            .update(JSON.stringify({ action: "EXPIRE", reservationId }), "utf8")
            .digest("hex");

          transaction.create(eventRef, {
            ...event,
            reservationId,
            reservationNumber: reservation.reservationNumber || null,
            createdAt: now
          });

          transaction.create(actionRef, {
            action: "EXPIRE",
            requestId,
            reservationId,
            payloadHash,
            result: actionResult,
            createdAt: now
          });

          return actionResult;
        });

        if (result.idempotentReplay) {
          replayed += 1;
        } else if (result.skipped) {
          skipped += 1;
        } else {
          processed += 1;
        }
      } catch (error) {
        if (firstErrorIndex === -1) firstErrorIndex = pageIndex;
        errors.push({
          reservationId,
          error: error.message || "EXPIRY_PROCESSING_FAILED"
        });
      }
    }

    let nextCursor = null;
    let hasMore = page.docs.length === pageSize;

    if (firstErrorIndex !== -1) {
      hasMore = true;

      if (firstErrorIndex === 0) {
        nextCursor = body.cursor || null;
      } else {
        const previousDoc = page.docs[firstErrorIndex - 1];
        const previousLifecycle = (previousDoc.data() || {}).lifecycle || {};
        const previousExpiry = previousLifecycle.expiresAt;
        const previousExpiryMs =
          previousExpiry instanceof Date
            ? previousExpiry.getTime()
            : previousExpiry && typeof previousExpiry.toDate === "function"
              ? previousExpiry.toDate().getTime()
              : NaN;

        if (Number.isSafeInteger(previousExpiryMs) && previousExpiryMs > 0) {
          nextCursor = Buffer.from(JSON.stringify({
            expiresAtMs: previousExpiryMs,
            id: previousDoc.id
          }), "utf8").toString("base64url");
        } else {
          nextCursor = body.cursor || null;
        }
      }
    } else if (hasMore && page.docs.length > 0) {
      const lastDoc = page.docs[page.docs.length - 1];
      const lastLifecycle = (lastDoc.data() || {}).lifecycle || {};
      const lastExpiry = lastLifecycle.expiresAt;
      const lastExpiryMs =
        lastExpiry instanceof Date
          ? lastExpiry.getTime()
          : lastExpiry && typeof lastExpiry.toDate === "function"
            ? lastExpiry.toDate().getTime()
            : NaN;

      if (Number.isSafeInteger(lastExpiryMs) && lastExpiryMs > 0) {
        nextCursor = Buffer.from(JSON.stringify({
          expiresAtMs: lastExpiryMs,
          id: lastDoc.id
        }), "utf8").toString("base64url");
      }
    }

    return res.status(200).json({
      success: errors.length === 0,
      scanned: page.docs.length,
      processed,
      skipped,
      replayed,
      errorCount: errors.length,
      errors,
      hasMore,
      nextCursor
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation Expiry ማከናወን አልተቻለም።"
    });
  }
});

router.get("/stock-reservations/recover", async (req, res) => {
  try {
    const requestId = clean(req.query.requestId);
    if (!requestId || requestId.length > 200) {
      throw httpError("requestId ያስፈልጋል።", 400);
    }

    const actionRef = makeActionIdempotencyRef(requestId);
    const actionSnap = await actionRef.get();

    if (!actionSnap.exists) {
      throw httpError("NO_RECOVERABLE_ACTION", 404);
    }

    const action = actionSnap.data() || {};
    if (
      !["PICKUP", "FINALIZE", "RELEASE", "EXPIRE", "HANDOVER"].includes(action.action) ||
      action.requestId !== requestId ||
      !action.result
    ) {
      throw httpError("NO_RECOVERABLE_ACTION", 404);
    }

    return res.status(200).json({
      success: true,
      recovered: true,
      action: action.action,
      requestId,
      result: action.result
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation Recovery ማከናወን አልተቻለም።"
    });
  }
});


router.get("/stock-reservations", async (req, res) => {
    try {
        const limitRaw = Number(req.query.limit);
        const limit = Number.isFinite(limitRaw)
            ? Math.min(Math.max(Math.floor(limitRaw), 1), 500)
            : 100;

        let cursor = null;

        if (req.query.cursor !== undefined) {
            if (
                typeof req.query.cursor !== "string" ||
                !req.query.cursor.trim()
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የpagination cursor ትክክለኛ አይደለም።"
                });
            }

            try {
                const decoded = Buffer
                    .from(req.query.cursor, "base64url")
                    .toString("utf8");

                cursor = JSON.parse(decoded);

                if (
                    !cursor ||
                    typeof cursor !== "object" ||
                    Array.isArray(cursor) ||
                    !Number.isSafeInteger(cursor.createdAtMs) ||
                    cursor.createdAtMs <= 0 ||
                    typeof cursor.id !== "string" ||
                    !cursor.id.trim()
                ) {
                    throw new Error("Invalid cursor shape");
                }
            } catch (cursorError) {
                return res.status(400).json({
                    success: false,
                    error: "የpagination cursor ትክክለኛ አይደለም።"
                });
            }
        }

        const sectionFilter = clean(req.query.section || "").toLowerCase();
    if (sectionFilter && !["active", "history"].includes(sectionFilter)) {
      return res.status(400).json({
        success: false,
        error: "Reservation section ትክክለኛ አይደለም።"
      });
    }

    const baseQuery = db
      .collection("stockReservations")
      .orderBy("createdAt", "desc")
      .orderBy("__name__", "desc");

    let scanQuery = baseQuery;
    if (cursor) {
      scanQuery = scanQuery.startAfter(
        new Date(cursor.createdAtMs),
        cursor.id
      );
    }

    let pageDocs = [];
    let hasMore = false;

    if (!sectionFilter) {
      const snapshot = await scanQuery.limit(limit + 1).get();
      hasMore = snapshot.docs.length > limit;
      pageDocs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;
    } else {
      while (pageDocs.length <= limit) {
        const snapshot = await scanQuery.limit(500).get();
        if (snapshot.empty) break;

        for (const doc of snapshot.docs) {
          const data = doc.data() || {};
          const recordSection = clean(data.recordSection || "active").toLowerCase();

          if (recordSection === sectionFilter) {
            pageDocs.push(doc);
            if (pageDocs.length > limit) {
              hasMore = true;
              break;
            }
          }
        }

        if (hasMore || snapshot.docs.length < 500) break;

        const lastScanned = snapshot.docs[snapshot.docs.length - 1];
        scanQuery = baseQuery.startAfter(lastScanned);
      }
    }

    if (hasMore) pageDocs = pageDocs.slice(0, limit);

    const reservations = pageDocs.map(doc => ({
            id: doc.id,
            ...doc.data()
        }));

        let nextCursor = null;

        if (hasMore && pageDocs.length > 0) {
            const lastDoc = pageDocs[pageDocs.length - 1];
            const lastData = lastDoc.data() || {};
            const createdAt = lastData.createdAt;

            let createdAtMs = null;

            if (createdAt instanceof Date) {
                createdAtMs = createdAt.getTime();
            } else if (
                createdAt &&
                typeof createdAt.toDate === "function"
            ) {
                createdAtMs = createdAt.toDate().getTime();
            } else if (
                typeof createdAt === "string" &&
                createdAt.trim()
            ) {
                createdAtMs = Date.parse(createdAt);
            }

            if (
                Number.isSafeInteger(createdAtMs) &&
                createdAtMs > 0
            ) {
                nextCursor = Buffer
                    .from(JSON.stringify({
                        createdAtMs,
                        id: lastDoc.id
                    }), "utf8")
                    .toString("base64url");
            }
        }

        return res.json({
            success: true,
            count: reservations.length,
            reservations,
            hasMore,
            nextCursor
        });
    } catch (error) {
        console.error("Stock Reservation List Error:", error);

        return res.status(500).json({
            success: false,
            error: "የReservation መረጃን ማምጣት አልተቻለም።"
        });
    }
});


router.post("/stock-reservations/:id/archive", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({ success: false, error: "STOCK_RESERVATION_WRITES_DISABLED" });
  }

  try {
    const id = clean(req.params.id);
    if (!id || id.length > 200) throw httpError("reservationId ትክክለኛ አይደለም።", 400);

    const reservationRef = db.collection("stockReservations").doc(id);
    const auditCounterRef = reservationRef.collection("counters").doc("auditEvents");
    const eventRef = reservationRef.collection("events").doc();

    const result = await db.runTransaction(async transaction => {
      const reservationSnap = await transaction.get(reservationRef);
      if (!reservationSnap.exists) throw httpError("Reservation አልተገኘም።", 404);

      const reservation = reservationSnap.data() || {};
      const section = clean(reservation.recordSection || "active").toLowerCase();
      if (section !== "active") throw httpError("Reservation በActive ውስጥ አይገኝም።", 409);

      const status = clean(reservation.status || (reservation.lifecycle || {}).status).toUpperCase();
      if (!["FINALIZED", "RELEASED", "EXPIRED", "CANCELLED"].includes(status)) {
        throw httpError("ይህ Reservation ወደ History ለመግባት ገና አልተዘጋም።", 409);
      }

      const total = Number(reservation.quantity);
      const collected = Number(reservation.collectedQuantity || 0);
      const released = Number(reservation.releasedQuantity || 0);
      const handedOver = Number(reservation.handedOverQuantity || 0);

      if (
        !Number.isFinite(total) || total <= 0 ||
        !Number.isFinite(collected) || collected < 0 ||
        !Number.isFinite(released) || released < 0 ||
        !Number.isFinite(handedOver) || handedOver < 0 ||
        !stockNumbersEqual(collected + released, total) ||
        !stockNumbersEqual(handedOver, collected)
      ) {
        throw httpError("ያልተረከበ ወይም ያልተዘጋ መጠን አለ፤ History ማድረግ አይቻልም።", 409);
      }

      const auditSnap = await transaction.get(auditCounterRef);
      const lastNumber = auditSnap.exists ? auditSnap.get("lastEventNumber") : 0;
      if (!Number.isSafeInteger(lastNumber) || lastNumber < 0 || lastNumber >= Number.MAX_SAFE_INTEGER) {
        throw httpError("Audit event counter ትክክለኛ አይደለም።", 409);
      }

      const now = new Date();
      const eventNumber = lastNumber + 1;
      const event = {
        action: "ARCHIVE_TO_HISTORY",
        eventNumber,
        reservationId: id,
        reservationNumber: reservation.reservationNumber || null,
        status,
        at: now,
        userId: req.user && req.user.uid ? req.user.uid : null
      };

      transaction.update(reservationRef, {
        recordSection: "history",
        archivedAt: now,
        archivedBy: event.userId,
        updatedAt: now
      });
      transaction.set(auditCounterRef, { lastEventNumber: eventNumber, updatedAt: now });
      transaction.create(eventRef, { ...event, createdAt: now });

      return { id, recordSection: "history", status };
    });

    return res.json({ success: true, reservation: result });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation History ማድረግ አልተቻለም።"
    });
  }
});

router.post("/stock-reservations/:id/trash", async (req, res) => {
  if (!RESERVATION_WRITES_ENABLED) {
    return res.status(503).json({ success: false, error: "STOCK_RESERVATION_WRITES_DISABLED" });
  }

  try {
    const id = clean(req.params.id);
    if (!id || id.length > 200) throw httpError("reservationId ትክክለኛ አይደለም።", 400);

    const reservationSnap = await db.collection("stockReservations").doc(id).get();
    if (!reservationSnap.exists) throw httpError("Reservation አልተገኘም።", 404);

    const reservation = reservationSnap.data() || {};
    if (clean(reservation.recordSection).toLowerCase() !== "history") {
      throw httpError("ወደ Trash ለመላክ Reservation በHistory ውስጥ መሆን አለበት።", 409);
    }

    const result = await moveReservationToUniversalTrash({
      id,
      data: reservation,
      displayName: reservation.reservationNumber || id,
      previousSection: "history"
    });

    return res.json({ success: true, trash: result });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || "Reservation Trash ማድረግ አልተቻለም።"
    });
  }
});

router.get("/stock-reservations/health", (req, res) => {
    return res.json({
        success: true,
        module: "stock-reservation",
        status: "INITIALIZED",
        firestoreWritesEnabled: RESERVATION_WRITES_ENABLED
    });
});

module.exports = router;
