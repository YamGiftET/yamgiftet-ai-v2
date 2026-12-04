"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./delivered-routes");

const records = [
    { id: "delivered-own", customerUid: "customer-1" },
    { id: "delivered-other", customerUid: "customer-2" },
    { id: "delivered-legacy" },
    { id: "delivered-guest", customerUid: null }
];

const fakeDb = {
    collection(name) {
        assert.equal(name, "deliveredOrders");

        return {
            orderBy(field, direction) {
                assert.equal(field, "deliveredAt");
                assert.equal(direction, "desc");

                return {
                    async get() {
                        return {
                            docs: records.map(item => ({
                                id: item.id,
                                data: () => ({ ...item })
                            }))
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
            return { moveToUniversalTrash: async () => ({}) };
        }
        if (request === "./contacts-routes") {
            return { ensureContact: async () => null };
        }
        if (request === "./delivery-engine") {
            return { archiveOrderAtomically: async () => ({}) };
        }
    }

    return originalLoad.call(this, request, parent, isMain);
};

let router;

try {
    delete require.cache[routesPath];
    router = require("./delivered-routes");
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
}

async function requestDelivered({ role = "customer", uid = "customer-1" } = {}) {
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
            `http://127.0.0.1:${server.address().port}/api/delivered-orders`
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

test("Customer sees only their own delivered orders", async () => {
    const result = await requestDelivered();

    assert.equal(result.status, 200);
    assert.deepEqual(
        result.body.orders.map(order => order.id),
        ["delivered-own"]
    );
});

test("Customer without UID is denied", async () => {
    const result = await requestDelivered({ uid: "" });

    assert.equal(result.status, 403);
});

test("Owner and Manager retain all delivered orders", async t => {
    for (const role of ["owner", "manager"]) {
        await t.test(role, async () => {
            const result = await requestDelivered({
                role,
                uid: `${role}-1`
            });

            assert.equal(result.status, 200);
            assert.deepEqual(
                result.body.orders.map(order => order.id),
                records.map(order => order.id)
            );
        });
    }
});
