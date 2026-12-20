"use strict";

const express = require("express");
const crypto = require("crypto");
const router = express.Router();

const { db } = require("./firebase");
const { allocateAvailableFIFO } = require("./fifo-engine");
const {
    normalizeUnit,
    getUnitFamily,
    isCompatible,
    convert
} = require("./units-converter-engine");

function clean(value) {
    return String(value ?? "").trim();
}

function fail(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    throw error;
}

function roundMoney(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

function hash(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}

/* OWNER AND MANAGER ASSEMBLY HISTORY */
router.get("/gift-package-assembly-history", async (req, res) => {
    const role = clean(req.user?.role);

    if (!["owner", "manager"].includes(role)) {
        return res.status(403).json({
            success: false,
            error: "የAssembly History የOwner ወይም Manager ፈቃድ ይፈልጋል።"
        });
    }

    try {
        const snapshot = await db.collection("giftPackageAssemblies")
            .orderBy("createdAt", "desc")
            .limit(200)
            .get();

        const assemblies = snapshot.docs.map(doc => {
            const data = doc.data() || {};
            const createdAt = data.createdAt;

            return {
                id: doc.id,
                packageId: clean(data.packageId),
                packageName: clean(data.packageName),
                assembledQuantity: Number(data.assembledQuantity),
                unit: clean(data.unit) || "pcs",
                assemblyDate: clean(data.assemblyDate),
                createdAt: createdAt && typeof createdAt.toDate === "function"
                    ? createdAt.toDate().toISOString()
                    : null
            };
        });

        return res.json({
            success: true,
            count: assemblies.length,
            assemblies
        });
    } catch (error) {
        console.error("Gift Package Assembly History Error:", error);
        return res.status(500).json({
            success: false,
            error: "የAssembly History ማምጣት አልተቻለም።"
        });
    }
});

router.post("/gift-packages/:id/assemblies", async (req, res) => {
    try {
        const packageId = clean(req.params.id);
        const requestId = clean(req.body?.requestId);
        const assemblyQuantity = Number(req.body?.quantity);
        const assemblyDate =
            clean(req.body?.assemblyDate) ||
            new Date().toISOString().slice(0, 10);

        if (!packageId) fail("Package ID ያስፈልጋል።");
        if (!requestId || requestId.length > 200) {
            fail("ትክክለኛ requestId ያስፈልጋል።");
        }
        if (
            !Number.isSafeInteger(assemblyQuantity) ||
            assemblyQuantity <= 0
        ) {
            fail("የAssembly Quantity ከ0 በላይ የሆነ ሙሉ ቁጥር መሆን አለበት።");
        }

        const payloadHash = hash(JSON.stringify({
            operation: "GIFT_PACKAGE_ASSEMBLY",
            packageId,
            quantity: assemblyQuantity,
            assemblyDate
        }));

        const idempotencyId = hash(
            `GIFT_PACKAGE_ASSEMBLY:${packageId}:${requestId}`
        );

        const idempotencyRef =
            db.collection("stockIdempotency").doc(idempotencyId);
        const packageRef =
            db.collection("giftPackages").doc(packageId);
        const assemblyRef =
            db.collection("giftPackageAssemblies").doc();
        const packageBatchRef =
            db.collection("giftPackageBatches").doc();

        const result = await db.runTransaction(async transaction => {
            const idempotencySnap =
                await transaction.get(idempotencyRef);

            if (idempotencySnap.exists) {
                const previous = idempotencySnap.data() || {};

                if (
                    previous.operation !== "GIFT_PACKAGE_ASSEMBLY" ||
                    previous.payloadHash !== payloadHash
                ) {
                    fail(
                        "ይህ requestId በተለየ ጥያቄ ቀድሞ ተጠቅሟል።",
                        409
                    );
                }

                return {
                    ...previous.result,
                    idempotentReplay: true
                };
            }

            const packageSnap = await transaction.get(packageRef);
            const packageBatchQuery = db.collection("giftPackageBatches")
                .where("packageId", "==", packageId);
            const packageBatchSnap = await transaction.get(packageBatchQuery);


            if (!packageSnap.exists) {
                fail("Package አልተገኘም።", 404);
            }

            const packageData = packageSnap.data() || {};
            // PACKAGE_BATCH_RESERVATION_INTEGRITY_CHECK
            const packagePreparedStock = Number(packageData.preparedStock);
            const packageReservedStock = Number(packageData.reservedQuantity);

            if (
                !Number.isSafeInteger(packagePreparedStock) ||
                packagePreparedStock < 0
            ) {
                throw new Error("INVALID_PACKAGE_PREPARED_STOCK");
            }

            if (
                !Number.isSafeInteger(packageReservedStock) ||
                packageReservedStock < 0 ||
                packageReservedStock > packagePreparedStock
            ) {
                throw new Error("INVALID_PACKAGE_RESERVED_QUANTITY");
            }

            let packageBatchAvailableTotal = 0;
            let packageBatchReservedTotal = 0;

            for (const packageBatchDoc of packageBatchSnap.docs) {
                const batch = packageBatchDoc.data() || {};
                const available = Number(batch.availableQuantity);
                const reservedQty = Number(batch.reservedQuantity);

                if (
                    batch.packageId !== packageId ||
                    batch.unit !== "pcs" ||
                    !Number.isSafeInteger(available) ||
                    available < 0
                ) {
                    throw new Error("INVALID_PACKAGE_BATCH_DATA");
                }

                if (
                    !Number.isSafeInteger(reservedQty) ||
                    reservedQty < 0 ||
                    reservedQty > available
                ) {
                    throw new Error("INVALID_PACKAGE_BATCH_RESERVATION");
                }

                packageBatchAvailableTotal += available;
                packageBatchReservedTotal += reservedQty;
            }

            if (
                packageBatchAvailableTotal !== packagePreparedStock ||
                packageBatchReservedTotal !== packageReservedStock
            ) {
                throw new Error("PACKAGE_BATCH_STOCK_RESERVATION_MISMATCH");
            }


            if (packageData.status !== "active") {
                fail("ይህ Package ንቁ አይደለም።", 409);
            }

            const components = packageData.components;

            if (
                !Array.isArray(components) ||
                components.length === 0 ||
                components.length > 100
            ) {
                fail("የPackage Components መረጃ ልክ አይደለም።", 409);
            }

            const seen = new Set();

            for (const component of components) {
                const key =
                    `${component.itemType}:${component.itemId}`;

                if (
                    !component.itemId ||
                    !["resaleProduct", "selfProduct"].includes(
                        component.itemType
                    ) ||
                    seen.has(key)
                ) {
                    fail("የPackage Component መለያ ወይም ድግግሞሽ ችግር አለ።", 409);
                }

                seen.add(key);

                if (
                    !Number.isFinite(Number(component.quantity)) ||
                    Number(component.quantity) <= 0
                ) {
                    fail("የPackage Component Quantity ልክ አይደለም።", 409);
                }
            }

            const productRefs = components.map(component =>
                db.collection(
                    component.itemType === "resaleProduct"
                        ? "resaleProducts"
                        : "selfProducts"
                ).doc(component.itemId)
            );

            const productSnaps = await Promise.all(
                productRefs.map(ref => transaction.get(ref))
            );

            const batchQueries = components.map(component =>
                component.itemType === "resaleProduct"
                    ? db.collection("resaleBatches")
                        .where("productId", "==", component.itemId)
                    : null
            );

            const batchSnaps = await Promise.all(
                batchQueries.map(query =>
                    query ? transaction.get(query) : Promise.resolve(null)
                )
            );

            const plans = [];
            let totalCost = 0;
            let plannedWrites = 5;

            for (let index = 0; index < components.length; index++) {
                const component = components[index];
                const productSnap = productSnaps[index];

                if (!productSnap.exists) {
                    fail(
                        `Component ምርት አልተገኘም: ${component.productName || component.itemId}`,
                        409
                    );
                }

                const product = productSnap.data() || {};
                const productRef = productRefs[index];
                const requiredEntered =
                    Number(component.quantity) * assemblyQuantity;

                if (
                    !Number.isFinite(requiredEntered) ||
                    requiredEntered <= 0
                ) {
                    fail("የAssembly Component Quantity ስሌት ልክ አይደለም።", 409);
                }

                if (component.itemType === "resaleProduct") {
                    if (product.status !== "active") {
                        fail("Resale Component ንቁ አይደለም።", 409);
                    }

                    const oldStock = Number(product.stock ?? 0);

                    if (
                        !Number.isSafeInteger(oldStock) ||
                        oldStock < 0
                    ) {
                        fail("የResale Stock መረጃ ልክ አይደለም።", 409);
                    }

                    const oldReserved = Number(product.reservedQuantity);
                if (
                    !Object.prototype.hasOwnProperty.call(product, "reservedQuantity") ||
                    !Number.isSafeInteger(oldReserved) ||
                    oldReserved < 0 ||
                    oldReserved > oldStock
                ) {
                    fail("Resale Product Reservation መረጃ ልክ አይደለም።", 409);
                }

                if (!Number.isSafeInteger(requiredEntered)) {
                        fail("Resale Component Quantity በpcs ሙሉ ቁጥር መሆን አለበት።");
                    }

                    if (component.unit !== "pcs") {
                        fail("Resale Component Unit pcs መሆን አለበት።", 409);
                    }

                    const batchIds = new Set();

                    const batches = batchSnaps[index].docs.map(doc => {
                        const data = doc.data() || {};
                        const batchId = clean(data.batchId);

                        if (!batchId || batchId !== doc.id || batchIds.has(batchId)) {
                            fail("የResale Batch ID መረጃ የማይጣጣም ወይም የተደጋገመ ነው።", 409);
                        }

                        batchIds.add(batchId);

                        return {
                            ...data,
                            id: doc.id,
                            batchId
                        };
                    });

                    let batchStockTotal = 0;
                let batchReservedTotal = 0;

                    for (const batch of batches) {
                        const available = Number(batch.availableQuantity);

                        if (
                            !Number.isSafeInteger(available) ||
                            available < 0 ||
                            batch.unit !== "pcs"
                        ) {
                            fail("የResale Batch Stock መረጃ ልክ አይደለም።", 409);
                        }

                        batchStockTotal += available;
                    const reserved = Number(batch.reservedQuantity);
                    if (
                        !Object.prototype.hasOwnProperty.call(batch, "reservedQuantity") ||
                        !Number.isSafeInteger(reserved) ||
                        reserved < 0 ||
                        reserved > available
                    ) {
                        fail("Resale Batch Reservation መረጃ ልክ አይደለም።", 409);
                    }
                    batchReservedTotal += reserved;
                    }

                    if (
                        !Number.isSafeInteger(batchStockTotal) ||
                        batchStockTotal !== oldStock
                    ) {
                        fail("Resale Product Stock እና Batch Stock አይጣጣሙም።", 409);
                    }

                    if (
                    !Number.isSafeInteger(batchReservedTotal) ||
                    batchReservedTotal !== oldReserved
                ) {
                    fail("Resale Aggregate Reservation እና Batch Reservation አይጣጣሙም።", 409);
                }

                if (requiredEntered > oldStock - oldReserved) {
                        fail(
                            `በ${clean(product.productName)} ላይ በቂ Resale Stock የለም።`,
                            409
                        );
                    }

                    batches.sort((a, b) => {
                        const dateCompare =
                            String(a.purchaseDate ?? "")
                                .localeCompare(String(b.purchaseDate ?? ""));
                        if (dateCompare !== 0) return dateCompare;
                        return String(a.batchId).localeCompare(String(b.batchId));
                    });

                    let fifo;

                    try {
                        fifo = allocateAvailableFIFO(batches, requiredEntered);
                    } catch (error) {
                        fail(error.message, 409);
                    }

                    const allocations = fifo.allocations.map(allocation => {
                        const batch = batches.find(
                            item => item.batchId === allocation.batchId
                        );

                        if (!batch) {
                            fail("FIFO Batch ማጣቀሻ አልተገኘም።", 409);
                        }

                        const remaining =
                            Number(batch.availableQuantity) -
                            allocation.allocatedQuantity;

                        if (
                            !Number.isSafeInteger(remaining) ||
                            remaining < 0
                        ) {
                            fail("የFIFO Batch Stock ቅነሳ ስሌት ልክ አይደለም።", 409);
                        }

                        return {
                            batchId: batch.id,
                            remaining,
                            reservedQuantity: Number(batch.reservedQuantity),
                            allocatedQuantity: allocation.allocatedQuantity,
                            unitCost: allocation.unitCost,
                            allocationCost: allocation.allocationCost
                        };
                    });

                    const componentCost = roundMoney(fifo.totalCost);

                    if (!Number.isFinite(componentCost) || componentCost <= 0) {
                        fail("የResale FIFO Cost ልክ አይደለም።", 409);
                    }

                    plans.push({
                        itemType: "resaleProduct",
                        itemId: component.itemId,
                        itemName: clean(product.productName),
                        productRef,
                        oldStock,
                        newStock: oldStock - requiredEntered,
                        quantity: requiredEntered,
                        unit: "pcs",
                        unitCost: componentCost / requiredEntered,
                        totalCost: componentCost,
                        allocations
                    });

                    plannedWrites += allocations.length + 2;
                    totalCost += componentCost;
                } else {
                    let currentUnit;

                    try {
                        currentUnit = normalizeUnit(product.unit || "pcs");
                    } catch (error) {
                        fail("የSelf Product Unit ልክ አይደለም።", 409);
                    }

                    if (
                        !currentUnit ||
                        !getUnitFamily(currentUnit) ||
                        !isCompatible(component.unit, currentUnit)
                    ) {
                        fail("የSelf Product Unit ከPackage Component Unit ጋር አይጣጣምም።", 409);
                    }

                    let perPackageQuantity;

                    try {
                        perPackageQuantity = convert(
                            Number(component.quantity),
                            component.unit,
                            currentUnit
                        );
                    } catch (error) {
                        fail("የSelf Product Unit Conversion አልተሳካም።", 409);
                    }

                    const required = perPackageQuantity * assemblyQuantity;
                    const oldStock = Number(product.stock ?? 0);
                    const unitCost = Number(product.unitCost ?? 0);

                    if (
                        !Number.isFinite(required) ||
                        required <= 0 ||
                        !Number.isFinite(oldStock) ||
                        oldStock < 0 ||
                        !Number.isFinite(unitCost) ||
                        unitCost <= 0
                    ) {
                        fail("የSelf Product Stock ወይም Unit Cost መረጃ ልክ አይደለም።", 409);
                    }

                    const oldReserved = Number(product.reservedQuantity);

                    if (
                        !Object.prototype.hasOwnProperty.call(product, "reservedQuantity") ||
                        !Number.isFinite(oldReserved) ||
                        oldReserved < 0 ||
                        oldReserved > oldStock
                    ) {
                        fail("Self Product Reservation መረጃ ልክ አይደለም።", 409);
                    }

                    if (required > oldStock - oldReserved) {
                        fail(
                            `በ${clean(product.productName)} ላይ ከReservation በኋላ በቂ Self Product Stock የለም።`,
                            409
                        );
                    }

                    const componentCost = roundMoney(required * unitCost);

                    plans.push({
                        itemType: "selfProduct",
                        itemId: component.itemId,
                        itemName: clean(product.productName),
                        productRef,
                        oldStock,
                        newStock: oldStock - required,
                        quantity: required,
                        unit: currentUnit,
                        unitCost,
                        totalCost: componentCost,
                        allocations: []
                    });

                    plannedWrites += 2;
                    totalCost += componentCost;
                }
            }

            if (plannedWrites > 450) {
                fail("ይህ Assembly የFirestore Write Limit ሊያልፍ ይችላል። Components በትንሽ ክፍል አድርግ።", 409);
            }

            totalCost = roundMoney(totalCost);
            const unitCost = roundMoney(totalCost / assemblyQuantity);

            if (
                !Number.isFinite(totalCost) ||
                totalCost <= 0 ||
                !Number.isFinite(unitCost) ||
                unitCost <= 0
            ) {
                fail("የPackage Assembly Cost ስሌት ልክ አይደለም።", 409);
            }

            const oldPreparedStock = Number(packageData.preparedStock ?? 0);

            if (
                !Number.isSafeInteger(oldPreparedStock) ||
                oldPreparedStock < 0 ||
                !Number.isSafeInteger(oldPreparedStock + assemblyQuantity)
            ) {
                fail("የPrepared Package Stock መረጃ ልክ አይደለም።", 409);
            }

            const now = new Date().toISOString();
            const newPreparedStock = oldPreparedStock + assemblyQuantity;
            const movementRefs = plans.map(() =>
                db.collection("stockMovements").doc()
            );
            const packageMovementRef =
                db.collection("stockMovements").doc();

            const componentSnapshots = plans.map(plan => ({
                itemType: plan.itemType,
                itemId: plan.itemId,
                itemName: plan.itemName,
                quantity: plan.quantity,
                unit: plan.unit,
                unitCost: plan.unitCost,
                totalCost: plan.totalCost,
                fifoAllocations: plan.allocations
            }));

            const assemblyRecord = {
                packageId,
                packageName: clean(packageData.packageName),
                assembledQuantity: assemblyQuantity,
                unit: "pcs",
                components: componentSnapshots,
                totalCost,
                unitCost,
                assemblyDate,
                createdAt: now
            };

            for (let index = 0; index < plans.length; index++) {
                const plan = plans[index];

                if (plan.itemType === "resaleProduct") {
                    for (const allocation of plan.allocations) {
                        const batchRef = db.collection("resaleBatches")
                            .doc(allocation.batchId);

                        transaction.update(batchRef, {
                            availableQuantity: allocation.remaining,
                            status: allocation.remaining === 0 &&
                                allocation.reservedQuantity === 0
                                ? "depleted"
                                : "available",
                            updatedAt: now
                        });
                    }
                }

                transaction.update(plan.productRef, {
                    stock: plan.newStock,
                    updatedAt: now
                });

                transaction.create(movementRefs[index], {
                    itemType: plan.itemType,
                    itemId: plan.itemId,
                    itemName: plan.itemName,
                    movementType: "PACKAGE_ASSEMBLY",
                    quantity: plan.quantity,
                    unit: plan.unit,
                    previousStock: plan.oldStock,
                    remainingStock: plan.newStock,
                    unitCost: plan.unitCost,
                    totalValue: plan.totalCost,
                    referenceId: assemblyRef.id,
                    movementDate: assemblyDate,
                    createdAt: now
                });
            }

            transaction.create(assemblyRef, assemblyRecord);

            transaction.create(packageBatchRef, {
                packageId,
                assemblyId: assemblyRef.id,
                batchId: packageBatchRef.id,
                assembledQuantity: assemblyQuantity,
                availableQuantity: assemblyQuantity,
                reservedQuantity: 0,
                unit: "pcs",
                unitCost,
                totalCost,
                assemblyDate,
                status: "available",
                components: componentSnapshots,
                createdAt: now,
                updatedAt: now
            });

            transaction.update(packageRef, {
                preparedStock: newPreparedStock,
                updatedAt: now
            });

            transaction.create(packageMovementRef, {
                itemType: "giftPackage",
                itemId: packageId,
                itemName: clean(packageData.packageName),
                movementType: "PACKAGE_ASSEMBLY",
                quantity: assemblyQuantity,
                unit: "pcs",
                previousStock: oldPreparedStock,
                remainingStock: newPreparedStock,
                unitCost,
                totalValue: totalCost,
                referenceId: assemblyRef.id,
                movementDate: assemblyDate,
                createdAt: now
            });

            const transactionResult = {
                assemblyId: assemblyRef.id,
                packageBatchId: packageBatchRef.id,
                packageId,
                packageName: clean(packageData.packageName),
                assembledQuantity: assemblyQuantity,
                preparedStock: newPreparedStock,
                unitCost,
                totalCost
            };

            transaction.create(idempotencyRef, {
                operation: "GIFT_PACKAGE_ASSEMBLY",
                requestId,
                payloadHash,
                result: transactionResult,
                createdAt: now,
                updatedAt: now
            });

            return transactionResult;
        });

        return res.status(result.idempotentReplay ? 200 : 201).json({
            success: true,
            message: result.idempotentReplay
                ? "የቀድሞ Assembly ውጤት ተመልሷል።"
                : "Package Assembly ተመዝግቧል።",
            assembly: result
        });
    } catch (error) {
        console.error("Gift Package ASSEMBLY Error:", error);
        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.statusCode
                ? error.message
                : "Package Assembly ማከናወን አልተቻለም።"
        });
    }
});

module.exports = router;
