"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./productions-routes");

const store = {};
let nextId = 0;
let updateCounts = [];
let setCount = 0;

function resetStore() {
    for (const key of Object.keys(store)) delete store[key];

    store.productions = new Map([
        ["production-1", {
            status: "completed",
            quantity: 2,
            productId: "product-1",
            productName: "Test Product",
            sourceType: "production",
            unitCost: 50,
            totalCost: 100,
            materialsUsed: [
                {
                    materialId: "material-1",
                    materialName: "Test Material",
                    quantity: 2,
                    unit: "kg",
                    unitCost: 10,
                    totalValue: 20,
                    batchAllocations: [
                        {
                            batchId: "batch-1",
                            allocatedQuantity: 2,
                            unit: "kg",
                            unitCost: 10,
                            allocationCost: 20
                        }
                    ]
                },
                {
                    materialId: "material-1",
                    materialName: "Test Material",
                    quantity: 3,
                    unit: "kg",
                    unitCost: 10,
                    totalValue: 30,
                    batchAllocations: [
                        {
                            batchId: "batch-1",
                            allocatedQuantity: 3,
                            unit: "kg",
                            unitCost: 10,
                            allocationCost: 30
                        }
                    ]
                }
            ],
            movementIds: ["movement-1", "movement-2", "movement-3"]
        }]
    ]);

    store.selfProducts = new Map([
        ["product-1", {
            productName: "Test Product",
            stock: 5
        }]
    ]);

    store.rawMaterials = new Map([
        ["material-1", {
            stock: 10,
            unit: "kg"
        }]
    ]);

    store.materialBatches = new Map([
        ["batch-1", {
            batchId: "batch-1",
            materialId: "material-1",
            availableQuantity: 1,
            reservedQuantity: 4,
            status: "available"
        }]
    ]);

    store.stockMovements = new Map([
        ["movement-1", {
            referenceId: "production-1",
            movementType: "CONSUMPTION",
            itemId: "material-1"
        }],
        ["movement-2", {
            referenceId: "production-1",
            movementType: "CONSUMPTION",
            itemId: "material-1"
        }],
        ["movement-3", {
            referenceId: "production-1",
            movementType: "PRODUCTION",
            itemId: "product-1"
        }]
    ]);

    nextId = 0;
    updateCounts = [];
    setCount = 0;
}

function makeSnapshot(ref) {
    const value = store[ref.collection]?.get(ref.id);

    return {
        id: ref.id,
        exists: value !== undefined,
        data: () => value === undefined
            ? undefined
            : structuredClone(value)
    };
}

const fakeDb = {
    collection(name) {
        if (!store[name]) store[name] = new Map();

        return {
            doc(id) {
                return {
                    collection: name,
                    id: id || `generated-${++nextId}`
                };
            }
        };
    },

    async runTransaction(callback) {
        const writes = [];
        let writeStarted = false;

        const transaction = {
            async get(ref) {
                if (writeStarted) {
                    throw new Error("FAKE_FIRESTORE_READ_AFTER_WRITE");
                }

                return makeSnapshot(ref);
            },

            update(ref, data) {
                writeStarted = true;
                writes.push({ type: "update", ref, data });
            },

            set(ref, data) {
                writeStarted = true;
                writes.push({ type: "set", ref, data });
            }
        };

        const result = await callback(transaction);

        // Validate all writes before applying any, to simulate atomic commit.
        for (const write of writes) {
            if (
                write.type === "update" &&
                !store[write.ref.collection]?.has(write.ref.id)
            ) {
                throw new Error("FAKE_FIRESTORE_UPDATE_MISSING_DOCUMENT");
            }
        }

        for (const write of writes) {
            const collection = store[write.ref.collection];

            if (write.type === "update") {
                const previous = collection.get(write.ref.id);
                collection.set(write.ref.id, {
                    ...previous,
                    ...structuredClone(write.data)
                });

                updateCounts.push({
                    collection: write.ref.collection,
                    id: write.ref.id
                });
            } else {
                collection.set(
                    write.ref.id,
                    structuredClone(write.data)
                );
                setCount++;
            }
        }

        return result;
    }
};

const originalLoad = Module._load;

Module._load = function(request, parent, isMain) {
    if (parent && parent.filename === routesPath) {
        if (request === "./firebase") return { db: fakeDb };

        if (request === "./contacts-routes") {
            return {
                ensureContact: async () => ({
                    id: "test-contact"
                })
            };
        }
    }

    return originalLoad.call(this, request, parent, isMain);
};

let router;

try {
    delete require.cache[routesPath];
    router = require("./productions-routes");
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
}

async function voidProduction({
    id = "production-1",
    reason = "Test void"
} = {}) {
    const app = express();
    app.use(express.json());
    app.use("/api", router);

    const server = http.createServer(app);

    await new Promise(resolve =>
        server.listen(0, "127.0.0.1", resolve)
    );

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/api/productions/${id}/void`,
            {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ reason })
            }
        );

        return {
            status: response.status,
            body: await response.json()
        };
    } finally {
        await new Promise((resolve, reject) =>
            server.close(error =>
                error ? reject(error) : resolve()
            )
        );
    }
}

test("Void restores duplicate material lines and duplicate FIFO allocations", async () => {
    resetStore();

    const result = await voidProduction();

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);

    assert.equal(store.rawMaterials.get("material-1").stock, 15);
    assert.equal(store.selfProducts.get("product-1").stock, 3);

    const batch = store.materialBatches.get("batch-1");
    assert.equal(batch.availableQuantity, 6);
    assert.equal(batch.reservedQuantity, 4);
    assert.equal(batch.status, "available");

    const production = store.productions.get("production-1");
    assert.equal(production.status, "voided");
    assert.equal(production.voidReason, "Test void");
    assert.equal(production.reversalMovementIds.length, 3);

    const materialUpdates = updateCounts.filter(
        item => item.collection === "rawMaterials" &&
            item.id === "material-1"
    );
    const batchUpdates = updateCounts.filter(
        item => item.collection === "materialBatches" &&
            item.id === "batch-1"
    );

    assert.equal(materialUpdates.length, 1);
    assert.equal(batchUpdates.length, 1);

    const reversals = [...store.stockMovements.values()].filter(
        movement => movement.reversalOfProductionId === "production-1"
    );

    assert.equal(reversals.length, 3);
    assert.equal(
        reversals.filter(m => m.movementType === "VOID_REVERSAL_IN").length,
        2
    );
    assert.equal(
        reversals.filter(m => m.movementType === "VOID_REVERSAL_OUT").length,
        1
    );
});

test("Already voided production is idempotent", async () => {
    resetStore();
    store.productions.get("production-1").status = "voided";

    const result = await voidProduction();

    assert.equal(result.status, 200);
    assert.equal(result.body.alreadyVoided, true);
    assert.equal(store.rawMaterials.get("material-1").stock, 10);
    assert.equal(store.selfProducts.get("product-1").stock, 5);
    assert.equal(store.materialBatches.get("batch-1").availableQuantity, 1);
    assert.equal(updateCounts.length, 0);
    assert.equal(setCount, 0);
});

test("Invalid original movement rejects void without writes", async () => {
    resetStore();
    store.stockMovements.get("movement-1").itemId = "wrong-material";

    const result = await voidProduction();

    assert.equal(result.status, 409);
    assert.equal(result.body.success, false);
    assert.equal(store.productions.get("production-1").status, "completed");
    assert.equal(store.rawMaterials.get("material-1").stock, 10);
    assert.equal(store.selfProducts.get("product-1").stock, 5);
    assert.equal(store.materialBatches.get("batch-1").availableQuantity, 1);
    assert.equal(updateCounts.length, 0);
    assert.equal(setCount, 0);
});

test("Insufficient finished product stock rejects void without writes", async () => {
    resetStore();
    store.selfProducts.get("product-1").stock = 1;

    const result = await voidProduction();

    assert.equal(result.status, 409);
    assert.match(result.body.error, /insufficient/i);
    assert.equal(store.productions.get("production-1").status, "completed");
    assert.equal(store.rawMaterials.get("material-1").stock, 10);
    assert.equal(store.materialBatches.get("batch-1").availableQuantity, 1);
    assert.equal(updateCounts.length, 0);
    assert.equal(setCount, 0);
});

test("Missing FIFO batch rejects void without writes", async () => {
    resetStore();
    store.materialBatches.delete("batch-1");

    const result = await voidProduction();

    assert.equal(result.status, 409);
    assert.match(result.body.error, /FIFO batch not found/i);
    assert.equal(store.productions.get("production-1").status, "completed");
    assert.equal(store.rawMaterials.get("material-1").stock, 10);
    assert.equal(store.selfProducts.get("product-1").stock, 5);
    assert.equal(updateCounts.length, 0);
    assert.equal(setCount, 0);
});
