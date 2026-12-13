"use strict";

const { allocateAvailableFIFO } = require("./fifo-engine");
const {
    normalizePricingConfig,
    calculatePricing,
    calculateProductionBaseCost,
    roundMoney
} = require("./pricing-engine");
const {
    normalizeUnit,
    getUnitFamily,
    isCompatible,
    convert
} = require("./units-converter-engine");

function clean(value) {
    return String(value ?? "").trim();
}

function pendingQuote(reason) {
    return {
        pricingStatus: "pending_quote",
        quoteReason: reason,
        pricingSnapshot: null,
        totalAmount: null,
        workCost: null,
        profit: null,
        remaining: null,
        deposit: 0
    };
}

function sortBatchesFIFO(batches) {
    return [...batches].sort((a, b) => {
        const dateCompare = String(a.purchaseDate ?? "")
            .localeCompare(String(b.purchaseDate ?? ""));

        if (dateCompare !== 0) return dateCompare;

        return String(a.batchId ?? "")
            .localeCompare(String(b.batchId ?? ""));
    });
}

function configuredCost(value) {
    if (
        value === null ||
        value === undefined ||
        value === "" ||
        typeof value === "boolean"
    ) {
        return null;
    }

    const amount = Number(value);

    return Number.isFinite(amount) && amount >= 0
        ? amount
        : null;
}

async function calculateOrderPricing({
    db,
    productId,
    quantity,
    now = new Date().toISOString()
}) {
    if (!db) throw new Error("ORDER_PRICING_DB_REQUIRED");

    const id = clean(productId);
    const orderQuantity = Number(quantity);

    if (!id || !Number.isInteger(orderQuantity) || orderQuantity < 1) {
        return pendingQuote("የምርት መረጃ ወይም የትዕዛዝ ብዛት ትክክል አይደለም።");
    }

    const productSnap = await db.collection("selfProducts").doc(id).get();

    if (!productSnap.exists) {
        return pendingQuote("የተመረጠው ምርት አልተገኘም።");
    }

    const product = productSnap.data() || {};
    const productUnit = normalizeUnit(product.unit || "pcs");

    if (getUnitFamily(productUnit) !== "count") {
        return pendingQuote("የOrder ምርት መለኪያ Count/pcs መሆን አለበት።");
    }

    const recipeQuery = await db.collection("recipes")
        .where("productId", "==", id)
        .where("active", "==", true)
        .limit(1)
        .get();

    if (recipeQuery.empty || !recipeQuery.docs.length) {
        return pendingQuote("ለዚህ ምርት Active Recipe አልተገኘም።");
    }

    const recipeDoc = recipeQuery.docs[0];
    const recipe = recipeDoc.data() || {};
    const materials = Array.isArray(recipe.materials)
        ? recipe.materials
        : [];

    if (!materials.length) {
        return pendingQuote("Recipe የRaw Material ዝርዝር የለውም።");
    }

    const costSettingsSnap = await db.collection("orderCostSettings")
        .doc("current")
        .get();

    if (!costSettingsSnap.exists) {
        return pendingQuote("Owner የLabor፣ Design እና Special Cost ቅንብሮችን አልጨረሰም።");
    }

    const costSettings = costSettingsSnap.data() || {};
    const laborPerUnit = configuredCost(costSettings.laborCostPerUnit);
    const designPerUnit = configuredCost(costSettings.designCostPerUnit);
    const specialPerUnit = configuredCost(costSettings.specialCostsPerUnit);

    if (
        laborPerUnit === null ||
        designPerUnit === null ||
        specialPerUnit === null
    ) {
        return pendingQuote("Owner ሦስቱንም የወጪ ቅንብሮች ማስገባት አለበት።");
    }

    const pricingConfigSnap = await db.collection("pricingSettings")
        .doc("current")
        .get();

    const pricingConfig = normalizePricingConfig(
        pricingConfigSnap.exists
            ? pricingConfigSnap.data()
            : undefined
    );

    const materialIds = materials.map(item => clean(item.materialId));

    if (materialIds.some(materialId => !materialId)) {
        return pendingQuote("Recipe ውስጥ የተሳሳተ Material ID አለ።");
    }

    if (new Set(materialIds).size !== materialIds.length) {
        return pendingQuote("Recipe ውስጥ Duplicate Material ID ተገኝቷል።");
    }

    let materialCost = 0;
    const materialSnapshots = [];

    for (const material of materials) {
        const materialId = clean(material.materialId);
        const materialSnap = await db.collection("rawMaterials")
            .doc(materialId)
            .get();

        if (!materialSnap.exists) {
            return pendingQuote(`Raw Material አልተገኘም፦ ${materialId}`);
        }

        const materialData = materialSnap.data() || {};
        const quantityPerUnit = Number(material.quantityPerUnit);

        if (!Number.isFinite(quantityPerUnit) || quantityPerUnit <= 0) {
            return pendingQuote(`የRecipe Quantity ትክክል አይደለም፦ ${materialId}`);
        }

        const recipeUnit = normalizeUnit(
            material.unit || materialData.unit || ""
        );
        const stockUnit = normalizeUnit(
            materialData.unit || material.unit || ""
        );

        const recipeFamily = getUnitFamily(recipeUnit);
        const stockFamily = getUnitFamily(stockUnit);

        if (
            !recipeFamily ||
            !stockFamily ||
            !isCompatible(recipeUnit, stockUnit)
        ) {
            return pendingQuote(`የMaterial Unit አይጣጣምም፦ ${materialId}`);
        }

        const requiredRecipeQuantity = quantityPerUnit * orderQuantity;
        const requiredStockQuantity = convert(
            requiredRecipeQuantity,
            recipeUnit,
            stockUnit,
            recipeFamily
        );

        const stock = Number(materialData.stock);

        if (
            !Number.isFinite(requiredStockQuantity) ||
            requiredStockQuantity <= 0 ||
            !Number.isFinite(stock) ||
            stock < requiredStockQuantity
        ) {
            return pendingQuote(`በቂ Raw Material Stock የለም፦ ${materialData.materialName || materialId}`);
        }

        const batchSnap = await db.collection("materialBatches")
            .where("materialId", "==", materialId)
            .get();

        const batches = sortBatchesFIFO(
            batchSnap.docs.map(doc => {
                const data = doc.data() || {};

                return {
                    ...data,
                    id: doc.id,
                    batchId: clean(data.batchId) || doc.id
                };
            })
        );

        if (!batches.length) {
            return pendingQuote(`የFIFO Batch አልተገኘም፦ ${materialData.materialName || materialId}`);
        }

        let fifo;

        try {
            fifo = allocateAvailableFIFO(batches, requiredStockQuantity);
        } catch (error) {
            if (error.statusCode === 409) {
                return pendingQuote(`በቂ Unreserved FIFO Stock የለም፦ ${materialData.materialName || materialId}`);
            }
            throw error;
        }

        materialCost += fifo.totalCost;

        materialSnapshots.push({
            materialId,
            materialName: materialData.materialName || material.materialName || "",
            recipeQuantity: roundMoney(requiredRecipeQuantity),
            recipeUnit,
            requiredStockQuantity: roundMoney(requiredStockQuantity),
            stockUnit,
            totalCost: roundMoney(fifo.totalCost),
            batchAllocations: fifo.allocations.map(allocation => ({
                batchId: allocation.batchId,
                allocatedQuantity: allocation.allocatedQuantity,
                unit: normalizeUnit(allocation.unit || stockUnit),
                unitCost: allocation.unitCost,
                allocationCost: roundMoney(allocation.allocationCost)
            }))
        });
    }

    const laborCost = roundMoney(laborPerUnit * orderQuantity);
    const designCost = roundMoney(designPerUnit * orderQuantity);
    const specialCosts = roundMoney(specialPerUnit * orderQuantity);

    const baseCosts = calculateProductionBaseCost({
        materialCost,
        laborCost,
        designCost,
        specialCosts
    });

    const unitCost = roundMoney(baseCosts.totalBaseCost / orderQuantity);
    const pricing = calculatePricing(unitCost, pricingConfig, { productId: id });
    const totalAmount = roundMoney(pricing.finalPrice * orderQuantity);
    const workCost = baseCosts.totalBaseCost;
    const profit = roundMoney(pricing.netProfit * orderQuantity);

    return {
        pricingStatus: "priced",
        quoteReason: "",
        totalAmount,
        workCost,
        profit,
        remaining: totalAmount,
        deposit: 0,
        pricingSnapshot: {
            version: 1,
            calculatedAt: now,
            productId: id,
            productName: clean(product.productName),
            quantity: orderQuantity,
            recipeId: recipeDoc.id,
            recipeVersion: recipe.recipeVersion ?? null,
            materialCost: roundMoney(materialCost),
            laborCost,
            designCost,
            specialCosts,
            totalBaseCost: baseCosts.totalBaseCost,
            unitCost,
            pricingConfig,
            materialAllocations: materialSnapshots,
            pricing
        }
    };
}

module.exports = {
    calculateOrderPricing,
    pendingQuote,
    sortBatchesFIFO
};
