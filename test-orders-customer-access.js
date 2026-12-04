"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./orders-routes");

const records = {
    orders: [
        { id: "order-own", customerUid: "customer-1", customerName: "Own Customer", createdAt: "2" },
        { id: "order-other", customerUid: "customer-2", customerName: "Other Customer", createdAt: "1" },
        { id: "order-guest", customerName: "Guest Customer", createdAt: "0" },
        { id: "order-trash", customerUid: "customer-1", recordSection: "trash" }
    ],
    orderHistory: [
        { id: "history-own", customerUid: "customer-1", customerName: "Own History" },
        { id: "history-other", customerUid: "customer-2", customerName: "Other History" },
        { id: "history-guest", customerName: "Guest History" },
        { id: "history-trash", customerUid: "customer-1", recordSection: "trash" }
    ]
};

const fakeDb = {
    collection(name) {
        const collectionRecords = records[name] || [];

        return {
            orderBy() {
                return {
                    async get() {
                        return {
                            docs: collectionRecords.map(item => ({
                                id: item.id,
                                data: () => ({ ...item })
                            }))
                        };
                    }
                };
            },

            doc(id) {
                return {
                    async get() {
                        const item = collectionRecords.find(record => record.id === id);
                        return {
                            exists: Boolean(item),
                            id,
                            data: () => item ? { ...item } : undefined
                        };
                    }
                };
            }
        };
    }
};

const originalLoad = Module._load;

Module._load = function(request, parent, isMain) {
    if (parent && parent.filename === routesPath) {
        if (request === "./firebase") return { db: fakeDb };
        if (request === "./trash-helper") {
            return { moveOrderToUniversalTrash: async () => ({}) };
        }
        if (request === "./contacts-routes") {
            return { ensureContact: async () => null };
        }
        if (request === "./delivery-engine") {
            return { archiveOrderAtomically: async () => ({}) };
        }
        if (request === "./universal-calculator") {
            return { subtract: (a, b) => Number(a) - Number(b) };
        }
        if (request === "./units-converter-engine") {
            return {
                normalizeUnit: value => value,
                getUnitFamily: () => "count"
            };
        }
    }

    return originalLoad.call(this, request, parent, isMain);
};

let router;

try {
    delete require.cache[routesPath];
    router = require("./orders-routes");
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
}

async function requestRoute({ role = "customer", uid = "customer-1", path }) {
    const app = express();

    app.use((req, res, next) => {
        if (role !== null) req.user = { role, uid };
        next();
    });

    app.use("/api", router);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/api${path}`
        );

        return {
            status: response.status,
            body: await response.json()
        };
    } finally {
        await new Promise((resolve, reject) =>
            server.close(error => error ? reject(error) : resolve())
        );
    }
}

test("Customer sees only their own orders", async () => {
    const result = await requestRoute({ path: "/orders" });

    assert.equal(result.status, 200);
    assert.deepEqual(
        result.body.orders.map(order => order.id),
        ["order-own"]
    );
});

test("Customer cannot read another customer's order by ID", async () => {
    const result = await requestRoute({ path: "/orders/order-other" });

    assert.equal(result.status, 404);
});

test("Customer can read their own order by ID", async () => {
    const result = await requestRoute({ path: "/orders/order-own" });

    assert.equal(result.status, 200);
    assert.equal(result.body.order.customerUid, "customer-1");
});

test("Customer without UID is denied order list", async () => {
    const result = await requestRoute({ uid: "", path: "/orders" });

    assert.equal(result.status, 403);
});

test("Customer sees only their own order history", async () => {
    const result = await requestRoute({ path: "/order-history" });

    assert.equal(result.status, 200);
    assert.deepEqual(
        result.body.orders.map(order => order.id),
        ["history-own"]
    );
});

test("Owner and Manager retain access to all non-trash orders", async t => {
    for (const role of ["owner", "manager"]) {
        await t.test(role, async () => {
            const result = await requestRoute({
                role,
                uid: `${role}-1`,
                path: "/orders"
            });

            assert.equal(result.status, 200);
            assert.deepEqual(
                result.body.orders.map(order => order.id),
                ["order-own", "order-other", "order-guest"]
            );
        });
    }
});

test("Owner and Manager retain access to all non-trash order history", async t => {
    for (const role of ["owner", "manager"]) {
        await t.test(role, async () => {
            const result = await requestRoute({
                role,
                uid: `${role}-1`,
                path: "/order-history"
            });

            assert.equal(result.status, 200);
            assert.deepEqual(
                result.body.orders.map(order => order.id),
                ["history-own", "history-other", "history-guest"]
            );
        });
    }
});

console.log("Orders Customer Access test suite loaded.");
