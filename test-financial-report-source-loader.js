"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    SOURCE_COLLECTIONS,
    createFinancialReportSourceLoader
} = require("./financial-report-source-loader");

function createMockFirestore(seed = {}) {
    const reads = [];

    const db = {
        collection(name) {
            return {
                get: async () => {
                    reads.push(name);
                    const rows = seed[name] || [];
                    return {
                        docs: rows.map(row => ({
                            id: row.id,
                            data: () => {
                                const { id, ...data } = row;
                                return structuredClone(data);
                            }
                        }))
                    };
                },
                doc(id) {
                    return {
                        collection(subcollection) {
                            return {
                                get: async () => {
                                    reads.push(`${name}/${id}/${subcollection}`);
                                    const key = `${name}/${id}/${subcollection}`;
                                    const rows = seed[key] || [];
                                    return {
                                        docs: rows.map(row => ({
                                            id: row.id,
                                            data: () => {
                                                const { id: rowId, ...data } = row;
                                                return structuredClone(data);
                                            }
                                        }))
                                    };
                                }
                            };
                        }
                    };
                }
            };
        }
    };

    return { db, reads };
}

test("source loader reads all configured collections and nested self-product sales", async () => {
    const seed = {
        orders: [{ id: "order-1", orderDate: "2024-09-11", total: 100 }],
        giftPackageSales: [{ id: "gift-1", saleDate: "2024-09-11", totalSales: 250 }],
        selfProducts: [
            { id: "product-1", productName: "Gift Box" },
            { id: "product-2", productName: "Mug" }
        ],
        "selfProducts/product-1/sales": [
            { id: "self-sale-1", totalSales: 80 }
        ],
        "selfProducts/product-2/sales": [
            { id: "self-sale-2", productName: "Custom Mug", totalSales: 60 }
        ]
    };

    const { db, reads } = createMockFirestore(seed);
    const { loadSources } = createFinancialReportSourceLoader({ db });
    const sources = await loadSources();

    for (const name of SOURCE_COLLECTIONS) {
        assert.ok(Array.isArray(sources[name]), `${name} should be an array`);
        assert.equal(reads.filter(item => item === name).length, 1);
    }

    assert.equal(sources.orders[0].id, "order-1");
    assert.equal(sources.giftPackageSales[0].totalSales, 250);

    assert.deepEqual(
        sources.selfProductSales.map(sale => ({
            id: sale.id,
            productId: sale.productId,
            productName: sale.productName
        })),
        [
            {
                id: "self-sale-1",
                productId: "product-1",
                productName: "Gift Box"
            },
            {
                id: "self-sale-2",
                productId: "product-2",
                productName: "Custom Mug"
            }
        ]
    );
});

test("source loader returns empty arrays when collections have no records", async () => {
    const { db } = createMockFirestore();
    const { loadSources } = createFinancialReportSourceLoader({ db });
    const sources = await loadSources();

    for (const name of [...SOURCE_COLLECTIONS, "selfProductSales"]) {
        assert.deepEqual(sources[name], []);
    }
});

test("source loader rejects missing database", () => {
    assert.throws(
        () => createFinancialReportSourceLoader(),
        { message: "REPORT_SOURCE_DATABASE_REQUIRED" }
    );
});

test("source loader propagates Firestore read errors", async () => {
    const db = {
        collection() {
            return {
                get: async () => {
                    throw new Error("FIRESTORE_READ_FAILED");
                }
            };
        }
    };

    const { loadSources } = createFinancialReportSourceLoader({ db });

    await assert.rejects(
        loadSources(),
        { message: "FIRESTORE_READ_FAILED" }
    );
});
