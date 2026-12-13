"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    calculateOrderPricing
} = require("./order-pricing-engine");

function makeDb({
    costSettings = {
        laborCostPerUnit: 0,
        designCostPerUnit: 0,
        specialCostsPerUnit: 0
    },
    availableQuantity = 10,
    reservedQuantity = 0
} = {}) {
    const data = {
        selfProducts: {
            product1: {
                productName: "Test Product",
                unit: "pcs"
            }
        },
        recipes: {
            recipe1: {
                productId: "product1",
                productName: "Test Product",
                recipeVersion: 1,
                active: true,
                materials: [{
                    materialId: "material1",
                    materialName: "Test Material",
                    quantityPerUnit: 1,
                    unit: "kg"
                }]
            }
        },
        rawMaterials: {
            material1: {
                materialName: "Test Material",
                unit: "kg",
                stock: 10
            }
        },
        materialBatches: {
            batch1: {
                batchId: "batch1",
                materialId: "material1",
                purchaseDate: "2026-12-01",
                availableQuantity,
                reservedQuantity,
                unit: "kg",
                unitCost: 100
            }
        },
        orderCostSettings: costSettings
            ? { current: costSettings }
            : {},
        pricingSettings: {}
    };

    function snapshot(id, value) {
        return {
            id,
            exists: value !== undefined,
            data: () => value === undefined ? undefined : structuredClone(value)
        };
    }

    return {
        collection(name) {
            const collectionData = data[name] || {};

            return {
                doc(id) {
                    return {
                        async get() {
                            return snapshot(id, collectionData[id]);
                        }
                    };
                },

                where(field, operator, value) {
                    let results = Object.entries(collectionData)
                        .filter(([, item]) => {
                            if (operator !== "==") return false;
                            return item[field] === value;
                        });

                    return {
                        where() {
                            return this;
                        },
                        limit() {
                            return this;
                        },
                        async get() {
                            return {
                                empty: results.length === 0,
                                docs: results.map(([id, item]) =>
                                    snapshot(id, item)
                                )
                            };
                        }
                    };
                }
            };
        }
    };
}

test("Missing cost settings keeps order Pending Quote", async () => {
    const db = makeDb({ costSettings: null });

    const result = await calculateOrderPricing({
        db,
        productId: "product1",
        quantity: 1
    });

    assert.equal(result.pricingStatus, "pending_quote");
    assert.equal(result.totalAmount, null);
    assert.equal(result.deposit, 0);
    assert.equal(result.pricingSnapshot, null);
});

test("Explicit zero work costs are valid and produce a server price", async () => {
    const db = makeDb();

    const result = await calculateOrderPricing({
        db,
        productId: "product1",
        quantity: 1
    });

    assert.equal(result.pricingStatus, "priced");
    assert.equal(result.workCost, 100);
    assert.equal(result.totalAmount, 209);
    assert.equal(result.profit, 22.5);
    assert.equal(result.pricingSnapshot.recipeId, "recipe1");
    assert.equal(
        result.pricingSnapshot.materialAllocations[0].batchAllocations[0].batchId,
        "batch1"
    );
});

test("Reserved FIFO quantity is excluded from order pricing", async () => {
    const db = makeDb({
        availableQuantity: 10,
        reservedQuantity: 9
    });

    const result = await calculateOrderPricing({
        db,
        productId: "product1",
        quantity: 2
    });

    assert.equal(result.pricingStatus, "pending_quote");
    assert.equal(result.totalAmount, null);
});

test("Pricing does not mutate FIFO stock batches", async () => {
    const db = makeDb({
        availableQuantity: 10,
        reservedQuantity: 2
    });

    const result = await calculateOrderPricing({
        db,
        productId: "product1",
        quantity: 1
    });

    assert.equal(result.pricingStatus, "priced");

    const batch = await db.collection("materialBatches")
        .doc("batch1")
        .get();

    assert.equal(batch.data().availableQuantity, 10);
    assert.equal(batch.data().reservedQuantity, 2);
});

test("Missing active recipe keeps order Pending Quote", async () => {
    const db = makeDb();
    const originalCollection = db.collection;

    db.collection = function(name) {
        const collection = originalCollection.call(this, name);

        if (name === "recipes") {
            return {
                where() {
                    return {
                        where() {
                            return this;
                        },
                        limit() {
                            return this;
                        },
                        async get() {
                            return { empty: true, docs: [] };
                        }
                    };
                }
            };
        }

        return collection;
    };

    const result = await calculateOrderPricing({
        db,
        productId: "product1",
        quantity: 1
    });

    assert.equal(result.pricingStatus, "pending_quote");
    assert.equal(result.totalAmount, null);
});
