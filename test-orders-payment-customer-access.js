"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./orders-routes");

const records = {
    orders: [
        { id: "order-own", customerUid: "customer-1" },
        { id: "order-other", customerUid: "customer-2" }
    ],
    deliveredOrders: [],
    orderHistory: [],
    paymentReceipts: [
        { id: "receipt-own", orderId: "order-own", customerUid: "customer-1" },
        { id: "receipt-other-uid", orderId: "order-own", customerUid: "customer-2" },
        { id: "receipt-legacy", orderId: "order-own" },
        { id: "receipt-other-order", orderId: "order-other", customerUid: "customer-2" }
    ]
};

function makeDocs(items) {
    return items.map(item => ({
        id: item.id,
        data: () => ({ ...item })
    }));
}

const fakeDb = {
    collection(name) {
        const items = records[name] || [];

        return {
            doc(id) {
                return {
                    async get() {
                        const item = items.find(record => record.id === id);
                        return {
                            exists: Boolean(item),
                            id,
                            data: () => item ? { ...item } : undefined
                        };
                    }
                };
            },

            where(field, operator, value) {
                let matches = items.filter(item => {
                    if (operator !== "==") throw new Error("Unsupported operator");
                    return item[field] === value;
                });

                const query = {
                    limit(count) {
                        matches = matches.slice(0, count);
                        return query;
                    },
                    async get() {
                        const docs = makeDocs(matches);
                        return { docs, empty: docs.length === 0 };
                    }
                };

                return query;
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
            return {
                add: (a, b) => Number(a) + Number(b),
                subtract: (a, b) => Number(a) - Number(b)
            };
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

async function requestPayments({
    role = "customer",
    uid = "customer-1",
    orderId = "order-own"
} = {}) {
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
            `http://127.0.0.1:${server.address().port}/api/orders/${orderId}/payments`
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

test("Customer sees only receipts with their own UID", async () => {
    const result = await requestPayments();

    assert.equal(result.status, 200);
    assert.equal(result.body.orderId, "order-own");
    assert.deepEqual(
        result.body.payments.map(payment => payment.id),
        ["receipt-own"]
    );
});

test("Customer cannot read another customer's payment history", async () => {
    const result = await requestPayments({ orderId: "order-other" });
    assert.equal(result.status, 404);
});

test("Customer without UID is denied payment history", async () => {
    const result = await requestPayments({ uid: "" });
    assert.equal(result.status, 403);
});

test("Legacy receipts without customerUid are hidden from Customer", async () => {
    const result = await requestPayments();

    assert.equal(result.status, 200);
    assert.equal(
        result.body.payments.some(payment => payment.id === "receipt-legacy"),
        false
    );
});

test("Owner and Manager retain access to all receipts for the selected order", async t => {
    for (const role of ["owner", "manager"]) {
        await t.test(role, async () => {
            const result = await requestPayments({
                role,
                uid: `${role}-1`
            });

            assert.equal(result.status, 200);
            assert.deepEqual(
                result.body.payments.map(payment => payment.id).sort(),
                ["receipt-legacy", "receipt-other-uid", "receipt-own"].sort()
            );
        });
    }
});

console.log("Payment Receipts Customer Access test suite loaded.");
