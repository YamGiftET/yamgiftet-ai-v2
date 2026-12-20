"use strict";

const express = require("express");
const crypto = require("crypto");
const router = express.Router();

const { db } = require("./firebase");
const { getAddisBusinessDate } = require("./ethiopian-report-period");
const { allocateFIFO, allocateAvailableFIFO } = require("./fifo-engine");
const {
  normalizeUnit,
  getUnitFamily,
  isCompatible,
  convert
} = require("./units-converter-engine");
const {
  normalizePricingConfig,
  calculatePricing
} = require("./pricing-engine");

function clean(value) {
  return String(value ?? "").trim();
}

function fail(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function positiveNumber(value, field) {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    String(value).trim() === ""
  ) {
    fail(`${field} ያስፈልጋል።`);
  }

  const number = Number(value);

  if (!Number.isFinite(number) || number <= 0) {
    fail(`${field} ከ0 በላይ መሆን አለበት።`);
  }

  return number;
}

function nonNegativeNumber(value, field) {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    String(value).trim() === ""
  ) {
    fail(`${field} ልክ አይደለም።`);
  }

  const number = Number(value);

  if (!Number.isFinite(number) || number < 0) {
    fail(`${field} ከ0 በታች መሆን አይችልም።`);
  }

  return number;
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value;
}

router.post("/gift-packages/:id/sales", async (req, res) => {
  try {
    const body = req.body || {};
    const allowedFields = [
      "requestId",
      "mode",
      "quantity",
      "received",
      "saleDate",
      "notes"
    ];

    const unexpected = Object.keys(body).filter(
      key => !allowedFields.includes(key)
    );

    if (unexpected.length) {
      fail("ያልተፈቀዱ የRequest መስኮች ተልከዋል።");
    }

    const packageId = clean(req.params.id);
    const requestId = clean(body.requestId);
    const mode = clean(body.mode);
    const quantity = Number(body.quantity);
    const saleDate =
      clean(body.saleDate) || getAddisBusinessDate();
    const notes = clean(body.notes);

    if (!packageId) fail("Package ID ያስፈልጋል.");

    if (!requestId || requestId.length > 200) {
      fail("ትክክለኛ requestId ያስፈልጋል።");
    }

    if (!["prepared", "direct"].includes(mode)) {
      fail("Sale Mode prepared ወይም direct መሆን አለበት።");
    }

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      fail("የSale Quantity ከ0 በላይ ሙሉ ቁጥር መሆን አለበት።");
    }

    if (!validDate(saleDate)) {
      fail("Sale Date YYYY-MM-DD መሆን አለበት።");
    }

    if (notes.length > 1000) {
      fail("Notes ከ1000 ቁምፊ መብለጥ የለበትም።");
    }

    const requestedReceived =
      body.received === undefined
        ? null
        : nonNegativeNumber(body.received, "Received");

    const payloadHash = hash(JSON.stringify({
      operation: "GIFT_PACKAGE_SALE",
      packageId,
      mode,
      quantity,
      received: requestedReceived,
      saleDate,
      notes
    }));

    const idempotencyId = hash(
      `GIFT_PACKAGE_SALE:${packageId}:${requestId}`
    );

    const idempotencyRef = db
      .collection("stockIdempotency")
      .doc(idempotencyId);

    const packageRef = db.collection("giftPackages").doc(packageId);
    const saleRef = db.collection("giftPackageSales").doc();

    const result = await db.runTransaction(async transaction => {
      // All reads happen before any writes.
      const idempotencySnap = await transaction.get(idempotencyRef);

      if (idempotencySnap.exists) {
        const previous = idempotencySnap.data() || {};

        if (
          previous.operation !== "GIFT_PACKAGE_SALE" ||
          previous.payloadHash !== payloadHash
        ) {
          fail("ይህ requestId በተለየ ጥያቄ ቀድሞ ተጠቅሟል።", 409);
        }

        return {
          ...previous.result,
          idempotentReplay: true
        };
      }

      const packageSnap = await transaction.get(packageRef);

      if (!packageSnap.exists) {
        fail("Package አልተገኘም።", 404);
      }

      const packageData = packageSnap.data() || {};

      if (packageData.status !== "active") {
        fail("Package ንቁ አይደለም።", 409);
      }

      const packageName = clean(packageData.packageName);

      let totalCost = 0;
      let unitCost = 0;
      let allocations = [];
      let directPlans = [];
      let packageBatchPlans = [];
      let oldPreparedStock = null;
      let newPreparedStock = null;

      if (mode === "prepared") {
        oldPreparedStock = Number(packageData.preparedStock ?? 0);

        if (
          !Number.isSafeInteger(oldPreparedStock) ||
          oldPreparedStock < 0 ||
          quantity > oldPreparedStock
        ) {
          fail("በቂ Prepared Package Stock የለም።", 409);
        }

        const packageReservedStock = Number(packageData.reservedQuantity);
            if (
                !Object.prototype.hasOwnProperty.call(packageData, "reservedQuantity") ||
                !Number.isSafeInteger(packageReservedStock) ||
                packageReservedStock < 0 ||
                packageReservedStock > oldPreparedStock
            ) {
                fail("Prepared Package Reservation መረጃ ልክ አይደለም።", 409);
            }

            const batchQuery = db.collection("giftPackageBatches")
          .where("packageId", "==", packageId);

        const batchSnap = await transaction.get(batchQuery);
        const seenBatchIds = new Set();

        let batchReservedTotal = 0;
        const batches = batchSnap.docs.map(doc => {
          const data = doc.data() || {};
          const batchId = clean(data.batchId);
          const available = Number(data.availableQuantity);

          if (
            !batchId ||
            batchId !== doc.id ||
            seenBatchIds.has(batchId) ||
            !Number.isSafeInteger(available) ||
            available < 0 ||
            data.unit !== "pcs"
          ) {
            fail("የGift Package Batch መረጃ ልክ አይደለም።", 409);
          }

          const batchReservationQty = Number(data.reservedQuantity);
            if (
                !Object.prototype.hasOwnProperty.call(data, "reservedQuantity") ||
                !Number.isSafeInteger(batchReservationQty) ||
                batchReservationQty < 0 ||
                batchReservationQty > available
            ) {
                fail("Gift Package Batch Reservation መረጃ ልክ አይደለም።", 409);
            }
            batchReservedTotal += batchReservationQty;

                seenBatchIds.add(batchId);
                return { ...data, id: doc.id, batchId };
        });

        const batchStockTotal = batches.reduce(
          (sum, batch) => sum + Number(batch.availableQuantity),
          0
        );

        if (
          !Number.isSafeInteger(batchStockTotal) ||
          batchStockTotal !== oldPreparedStock
        ) {
          fail("Prepared Stock እና Package Batch Stock አይጣጣሙም።", 409);
        }

        if (
            !Number.isSafeInteger(batchReservedTotal) ||
            batchReservedTotal !== packageReservedStock
        ) {
            fail("Package Aggregate Reservation እና Batch Reservation አይጣጣሙም።", 409);
        }

        if (quantity > oldPreparedStock - packageReservedStock) {
            fail("Reserved Package Stock ለዚህ Sale መጠቀም አይቻልም።", 409);
        }

        batches.sort((a, b) => {
          const dateCompare = String(a.assemblyDate || "")
            .localeCompare(String(b.assemblyDate || ""));
          return dateCompare || a.batchId.localeCompare(b.batchId);
        });

        let fifo;

        try {
          fifo = allocateAvailableFIFO(batches, quantity);
        } catch (error) {
          fail(error.message, 409);
        }

        packageBatchPlans = fifo.allocations.map(allocation => {
          const batch = batches.find(
            item => item.batchId === allocation.batchId
          );

          if (!batch) {
            fail("Package FIFO Batch አልተገኘም።", 409);
          }

          const remaining =
            Number(batch.availableQuantity) - allocation.allocatedQuantity;

          if (!Number.isSafeInteger(remaining) || remaining < 0) {
            fail("Package Batch Stock ቅነሳ ስሌት ልክ አይደለም።", 409);
          }

          return {
            batchId: batch.id,
            allocatedQuantity: allocation.allocatedQuantity,
            remaining,
            reservedQuantity: Number(batch.reservedQuantity),
            unitCost: allocation.unitCost,
            allocationCost: allocation.allocationCost
          };
        });

        totalCost = roundMoney(fifo.totalCost);
        allocations = packageBatchPlans;
        newPreparedStock = oldPreparedStock - quantity;
      } else {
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
          const key = `${component.itemType}:${component.itemId}`;

          if (
            !component.itemId ||
            !["resaleProduct", "selfProduct"].includes(component.itemType) ||
            seen.has(key) ||
            !Number.isFinite(Number(component.quantity)) ||
            Number(component.quantity) <= 0
          ) {
            fail("የPackage Component መረጃ ልክ አይደለም።", 409);
          }

          seen.add(key);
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

        for (let index = 0; index < components.length; index++) {
          const component = components[index];
          const productSnap = productSnaps[index];

          if (!productSnap.exists) {
            fail(`Component ምርት አልተገኘም: ${component.itemId}`, 409);
          }

          const product = productSnap.data() || {};
          const productRef = productRefs[index];
          const requiredEntered = Number(component.quantity) * quantity;

          if (!Number.isFinite(requiredEntered) || requiredEntered <= 0) {
            fail("Direct Sale Component Quantity ስሌት ልክ አይደለም።", 409);
          }

          if (component.itemType === "resaleProduct") {
            if (product.status !== "active") {
              fail("Resale Component ንቁ አይደለም።", 409);
            }

            const oldStock = Number(product.stock ?? 0);

            if (
              !Number.isSafeInteger(oldStock) ||
              oldStock < 0 ||
              !Number.isSafeInteger(requiredEntered) ||
              component.unit !== "pcs"
            ) {
              fail("የResale Stock ወይም Unit መረጃ ልክ አይደለም።", 409);
            }

            const productReserved = Number(product.reservedQuantity);
            if (
                !Object.prototype.hasOwnProperty.call(product, "reservedQuantity") ||
                !Number.isSafeInteger(productReserved) ||
                productReserved < 0 ||
                productReserved > oldStock
            ) {
                fail("Resale Product Reservation መረጃ ልክ አይደለም።", 409);
            }

            const seenBatchIds = new Set();
            let batchReservedTotal = 0;
            const batches = batchSnaps[index].docs.map(doc => {
              const data = doc.data() || {};
              const batchId = clean(data.batchId);
              const available = Number(data.availableQuantity);

              if (
                !batchId ||
                batchId !== doc.id ||
                seenBatchIds.has(batchId) ||
                !Number.isSafeInteger(available) ||
                available < 0 ||
                data.unit !== "pcs"
              ) {
                fail("የResale Batch መረጃ ልክ አይደለም።", 409);
              }

              const batchReserved = Number(data.reservedQuantity);
              if (
                !Object.prototype.hasOwnProperty.call(data, "reservedQuantity") ||
                !Number.isSafeInteger(batchReserved) ||
                batchReserved < 0 ||
                batchReserved > available
              ) {
                fail("Resale Batch Reservation መረጃ ልክ አይደለም።", 409);
              }

              batchReservedTotal += batchReserved;

              seenBatchIds.add(batchId);
              return { ...data, id: doc.id, batchId };
            });

            const batchTotal = batches.reduce(
              (sum, batch) => sum + Number(batch.availableQuantity),
              0
            );

            if (
              !Number.isSafeInteger(batchTotal) ||
              batchTotal !== oldStock
            ) {
              fail("Resale Product Stock እና Batch Stock አይጣጣሙም።", 409);
            }

            if (
                !Number.isSafeInteger(batchReservedTotal) ||
                batchReservedTotal !== productReserved
            ) {
                fail("Resale Aggregate Reservation እና Batch Reservation አይጣጣሙም።", 409);
            }

            if (requiredEntered > oldStock - productReserved) {
              fail(`በ${clean(product.productName)} ላይ በቂ Resale Stock የለም።`, 409);
            }

            batches.sort((a, b) => {
              const dateCompare = String(a.purchaseDate || "")
                .localeCompare(String(b.purchaseDate || ""));
              return dateCompare || a.batchId.localeCompare(b.batchId);
            });

            let fifo;

            try {
              fifo = allocateAvailableFIFO(batches, requiredEntered);
            } catch (error) {
              fail(error.message, 409);
            }

            const batchPlans = fifo.allocations.map(allocation => {
              const batch = batches.find(
                item => item.batchId === allocation.batchId
              );

              if (!batch) fail("FIFO Batch አልተገኘም።", 409);

              const remaining =
                Number(batch.availableQuantity) - allocation.allocatedQuantity;

              if (!Number.isSafeInteger(remaining) || remaining < 0) {
                fail("FIFO Batch Stock ቅነሳ ስሌት ልክ አይደለም።", 409);
              }

              return {
                batchId: batch.id,
                allocatedQuantity: allocation.allocatedQuantity,
                remaining,
            reservedQuantity: Number(batch.reservedQuantity),
                unitCost: allocation.unitCost,
                allocationCost: allocation.allocationCost
              };
            });

            const componentCost = roundMoney(fifo.totalCost);

            if (!Number.isFinite(componentCost) || componentCost <= 0) {
              fail("Resale FIFO Cost ልክ አይደለም።", 409);
            }

            directPlans.push({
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
              allocations: batchPlans
            });

            totalCost += componentCost;
            allocations.push({
              itemType: "resaleProduct",
              itemId: component.itemId,
              quantity: requiredEntered,
              unit: "pcs",
              batches: batchPlans
            });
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
              fail("Self Product Unit ከPackage Component Unit ጋር አይጣጣምም።", 409);
            }

            let perPackageQuantity;

            try {
              perPackageQuantity = convert(
                Number(component.quantity),
                component.unit,
                currentUnit
              );
            } catch (error) {
              fail("Self Product Unit Conversion አልተሳካም።", 409);
            }

            const required = perPackageQuantity * quantity;
            const oldStock = Number(product.stock ?? 0);
            const productUnitCost = Number(product.unitCost ?? 0);

            if (
              !Number.isFinite(required) ||
              required <= 0 ||
              !Number.isFinite(oldStock) ||
              oldStock < 0 ||
              !Number.isFinite(productUnitCost) ||
              productUnitCost <= 0
            ) {
              fail("Self Product Stock ወይም Unit Cost መረጃ ልክ አይደለም።", 409);
            }

            if (required > oldStock) {
              fail(`በ${clean(product.productName)} ላይ በቂ Self Product Stock የለም።`, 409);
            }

            const componentCost = roundMoney(required * productUnitCost);

            directPlans.push({
              itemType: "selfProduct",
              itemId: component.itemId,
              itemName: clean(product.productName),
              productRef,
              oldStock,
              newStock: oldStock - required,
              quantity: required,
              unit: currentUnit,
              unitCost: productUnitCost,
              totalCost: componentCost,
              allocations: []
            });

            totalCost += componentCost;
            allocations.push({
              itemType: "selfProduct",
              itemId: component.itemId,
              quantity: required,
              unit: currentUnit,
              unitCost: productUnitCost,
              totalCost: componentCost
            });
          }
        }
      }

      totalCost = roundMoney(totalCost);
      unitCost = roundMoney(totalCost / quantity);

      if (
        !Number.isFinite(totalCost) ||
        totalCost <= 0 ||
        !Number.isFinite(unitCost) ||
        unitCost <= 0
      ) {
        fail("Gift Package Sale Cost ስሌት ልክ አይደለም።", 409);
      }

      const pricingConfigRef = db
        .collection("pricingSettings")
        .doc("current");
      const pricingConfigSnap = await transaction.get(pricingConfigRef);
      const pricingConfig = normalizePricingConfig(
        pricingConfigSnap.exists
          ? pricingConfigSnap.data()
          : undefined
      );

      const pricingBreakdown = calculatePricing(
        unitCost,
        pricingConfig,
        { productId: packageId }
      );
      const salePrice = roundMoney(pricingBreakdown.finalPrice);
      const totalSales = roundMoney(salePrice * quantity);

      if (!Number.isFinite(totalSales) || totalSales <= 0) {
        fail("Total Sales ስሌት ልክ አይደለም።", 409);
      }

      const received =
        requestedReceived === null ? totalSales : requestedReceived;

      if (received > totalSales) {
        fail("Received ከTotal Sales መብለጥ አይችልም።", 409);
      }

      const receivable = roundMoney(totalSales - received);
      const paymentStatus =
        receivable === 0 ? "paid" : received > 0 ? "partial" : "unpaid";

      const totalProfit = roundMoney(totalSales - totalCost);
      const now = new Date().toISOString();
      const movementRefs = directPlans.map(() =>
        db.collection("stockMovements").doc()
      );
      const packageMovementRef = db.collection("stockMovements").doc();

      // All transaction writes begin here.
      if (mode === "prepared") {
        for (const plan of packageBatchPlans) {
          transaction.update(
            db.collection("giftPackageBatches").doc(plan.batchId),
            {
              availableQuantity: plan.remaining,
              status: plan.remaining === 0 &&
                plan.reservedQuantity === 0
                ? "depleted"
                : "available",
              updatedAt: now
            }
          );
        }

        transaction.update(packageRef, {
          preparedStock: newPreparedStock,
          updatedAt: now
        });
      } else {
        // Serialize direct sales against package-definition edits.
        transaction.update(packageRef, { updatedAt: now });

        for (let index = 0; index < directPlans.length; index++) {
          const plan = directPlans[index];

          if (plan.itemType === "resaleProduct") {
            for (const allocation of plan.allocations) {
              transaction.update(
                db.collection("resaleBatches").doc(allocation.batchId),
                {
                  availableQuantity: allocation.remaining,
                  status: allocation.remaining === 0 &&
                    allocation.reservedQuantity === 0
                    ? "depleted"
                    : "available",
                  updatedAt: now
                }
              );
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
            movementType: "PACKAGE_DIRECT_SALE",
            quantity: plan.quantity,
            unit: plan.unit,
            previousStock: plan.oldStock,
            remainingStock: plan.newStock,
            unitCost: plan.unitCost,
            totalValue: plan.totalCost,
            referenceId: saleRef.id,
            movementDate: saleDate,
            createdAt: now
          });
        }
      }

      transaction.create(packageMovementRef, {
        itemType: "giftPackage",
        itemId: packageId,
        itemName: packageName,
        movementType: mode === "prepared" ? "SALE" : "DIRECT_PACKAGE_SALE",
        quantity,
        unit: "pcs",
        ...(mode === "prepared"
          ? {
              previousStock: oldPreparedStock,
              remainingStock: newPreparedStock
            }
          : {}),
        unitCost,
        totalValue: totalCost,
        referenceId: saleRef.id,
        movementDate: saleDate,
        createdAt: now
      });

      const saleRecord = {
        saleType: "GIFT_PACKAGE",
        mode,
        packageId,
        packageName,
        quantity,
        unit: "pcs",
        salePrice,
        pricingBreakdown,
        unitCost,
        totalSales,
        totalCost,
        totalProfit,
        received,
        receivable,
        paymentStatus,
        saleDate,
        allocations,
        notes,
        createdAt: now,
        updatedAt: now
      };

      transaction.create(saleRef, saleRecord);

      const transactionResult = {
        saleId: saleRef.id,
        packageId,
        packageName,
        mode,
        quantity,
        unit: "pcs",
        salePrice,
        pricingBreakdown,
        totalSales,
        totalCost,
        totalProfit,
        received,
        receivable,
        paymentStatus,
        preparedStock: mode === "prepared" ? newPreparedStock : undefined
      };

      transaction.create(idempotencyRef, {
        operation: "GIFT_PACKAGE_SALE",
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
        ? "የቀድሞ Sale Request ውጤት ተመልሷል።"
        : "Gift Package Sale ተመዝግቧል።",
      sale: result
    });
  } catch (error) {
    console.error("Gift Package SALE Error:", error);

    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode
        ? error.message
        : "Gift Package Sale ማስኬድ አልተቻለም።"
    });
  }
});

module.exports = router;
