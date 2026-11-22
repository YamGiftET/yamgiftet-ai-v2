"use strict";

function nonNegative(value, field) {
    const number = Number(value ?? 0);

    if (!Number.isFinite(number) || number < 0) {
        throw new Error(`${field} መረጃ ልክ አይደለም።`);
    }

    return number;
}

function positive(value, field) {
    if (
        (typeof value !== "number" && typeof value !== "string") ||
        (typeof value === "string" && value.trim() === "")
    ) {
        throw new Error(`${field} ትክክለኛ አዎንታዊ ቁጥር መሆን አለበት።`);
    }

    const number = Number(value);

    if (!Number.isFinite(number) || number <= 0) {
        throw new Error(`${field} ከ 0 በላይ መሆን አለበት።`);
    }

    return number;
}

function validateQuantityForStockType(stockType, value, field = "quantity") {
    const number = positive(value, field);

    if (stockType !== "rawMaterial" && !Number.isSafeInteger(number)) {
        throw new Error(`${field} ለዚህ Stock Type ሙሉ ቁጥር መሆን አለበት።`);
    }

    return number;
}

function getAvailability(stockData) {
    const stock = nonNegative(stockData.stock, "stock");
    const reservedQuantity = nonNegative(
        stockData.reservedQuantity,
        "reservedQuantity"
    );

    if (reservedQuantity > stock) {
        throw new Error("Reserved Stock ከ Actual Stock መብለጥ የለበትም።");
    }

    return {
        stock,
        reservedQuantity,
        availableStock: stock - reservedQuantity
    };
}

function createReservationPlan(stockData, quantity) {
    const requested = validateQuantityForStockType(stockData.stockType, quantity);
    const availability = getAvailability(stockData);

    if (requested > availability.availableStock) {
        const error = new Error("በቂ Available Stock የለም።");
        error.statusCode = 409;
        throw error;
    }

    return {
        previousStock: availability.stock,
        previousReservedQuantity: availability.reservedQuantity,
        availableStock: availability.availableStock,
        reservedQuantity: requested,
        newReservedQuantity:
            availability.reservedQuantity + requested
    };
}

function releaseReservationPlan(stockData, quantity) {
    const requested = validateQuantityForStockType(stockData.stockType, quantity);
    const availability = getAvailability(stockData);

    if (requested > availability.reservedQuantity) {
        throw new Error("የሚለቀቀው Reservation መጠን ከተያዘው በላይ ነው።");
    }

    return {
        newReservedQuantity:
            availability.reservedQuantity - requested
    };
}

function finalizeReservationPlan(stockData, quantity) {
    const requested = validateQuantityForStockType(stockData.stockType, quantity);
    const availability = getAvailability(stockData);

    if (
        requested > availability.reservedQuantity ||
        requested > availability.stock
    ) {
        throw new Error("Reservation ለመጨረስ በቂ Stock የለም።");
    }

    return {
        previousStock: availability.stock,
        newStock: availability.stock - requested,
        previousReservedQuantity: availability.reservedQuantity,
        newReservedQuantity:
            availability.reservedQuantity - requested
    };
}

const RESERVATION_STOCK_CONFIG = Object.freeze({
    rawMaterial: Object.freeze({
        aggregateCollection: "rawMaterials",
        aggregateStockField: "stock",
        batchCollection: "materialBatches",
        batchForeignKey: "materialId",
        batchStockField: "availableQuantity",
        batchReservedField: "reservedQuantity",
        batchDateField: "purchaseDate",
        batchTracked: true
    }),
    resaleProduct: Object.freeze({
        aggregateCollection: "resaleProducts",
        aggregateStockField: "stock",
        batchCollection: "resaleBatches",
        batchForeignKey: "productId",
        batchStockField: "availableQuantity",
        batchReservedField: "reservedQuantity",
        batchDateField: "purchaseDate",
        batchTracked: true
    }),
    giftPackage: Object.freeze({
        aggregateCollection: "giftPackages",
        aggregateStockField: "preparedStock",
        batchCollection: "giftPackageBatches",
        batchForeignKey: "packageId",
        batchStockField: "availableQuantity",
        batchReservedField: "reservedQuantity",
        batchDateField: "assemblyDate",
        batchTracked: true
    }),
    selfProduct: Object.freeze({
        aggregateCollection: "selfProducts",
        aggregateStockField: "stock",
        batchCollection: null,
        batchForeignKey: null,
        batchStockField: null,
        batchReservedField: null,
        batchTracked: false
    })
});

function createFIFOReservationPlan(batches, quantity, dateField = "purchaseDate", stockType = "resaleProduct") {
    if (!Array.isArray(batches)) {
        throw new Error("Batches መረጃ ልክ አይደለም።");
    }

    const requested = validateQuantityForStockType(stockType, quantity);

    const ordered = batches.map((batch, index) => {
        const available = nonNegative(
            batch.availableQuantity,
            `batches[${index}].availableQuantity`
        );
        const reserved = nonNegative(
            batch.reservedQuantity,
            `batches[${index}].reservedQuantity`
        );

        if (reserved > available) {
            throw new Error("Batch Reserved Stock ከAvailable Stock መብለጥ የለበትም።");
        }

        const batchId = String(batch.batchId ?? batch.id ?? "").trim();
        if (!batchId) {
            throw new Error("Batch ID ያስፈልጋል።");
        }

        return {
            batchId,
            purchaseDate: String(batch[dateField] ?? ""),
            availableQuantity: available,
            reservedQuantity: reserved,
            freeQuantity: available - reserved
        };
    });

    ordered.sort((a, b) => {
        const dateCompare = a.purchaseDate.localeCompare(b.purchaseDate);
        if (dateCompare !== 0) return dateCompare;
        return a.batchId.localeCompare(b.batchId);
    });

    const freeTotal = ordered.reduce(
        (sum, batch) => sum + batch.freeQuantity,
        0
    );

    if (requested > freeTotal) {
        const error = new Error("በቂ Unreserved FIFO Stock የለም።");
        error.statusCode = 409;
        throw error;
    }

    let remaining = requested;
    const allocations = [];

    for (const batch of ordered) {
        if (remaining <= 0) break;
        if (batch.freeQuantity <= 0) continue;

        const allocatedQuantity = Math.min(
            remaining,
            batch.freeQuantity
        );

        allocations.push({
            batchId: batch.batchId,
            allocatedQuantity,
            previousReservedQuantity: batch.reservedQuantity,
            newReservedQuantity: batch.reservedQuantity + allocatedQuantity,
            availableQuantity: batch.availableQuantity
        });

        remaining -= allocatedQuantity;
    }

    return {
        requestedQuantity: requested,
        allocatedQuantity: requested - remaining,
        allocations
    };
}

function getReservationStockConfig(stockType) {
    const config = RESERVATION_STOCK_CONFIG[stockType];
    if (!config) {
        throw new Error(`Unsupported reservation stock type: ${stockType}`);
    }
    return { stockType, ...config };
}

module.exports = {
    getAvailability,
    createReservationPlan,
    releaseReservationPlan,
    finalizeReservationPlan,
    getReservationStockConfig,
    createFIFOReservationPlan,
    validateQuantityForStockType
};
