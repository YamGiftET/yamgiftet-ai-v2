"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const path = require("path");

function makeHarness({
    source = true,
    sourceData = {},
    archive = [],
    updatedAt = "v1"
} = {}) {
    const sources = new Map();
    const archives = new Map();
    let nextArchiveId = 0;
    let committedWrites = [];

    if (source) {
        sources.set("order-1", {
            updatedAt,
            customerName: "Test Customer",
            ...sourceData
        });
    }

    for (const item of archive) {
        archives.set(item.id, { ...item.data });
    }

    const database = {
        collection(name) {
            if (name === "orders" || name === "orderHistory") {
                return {
                    doc(id) {
                        return { collection: name, id };
                    }
                };
            }

            if (name === "deliveredOrders") {
                return {
                    where(field, operator, value) {
                        assert.equal(field, "originalOrderId");
                        assert.equal(operator, "==");
                        return {
                            limit(count) {
                                assert.equal(count, 2);
                                return { collection: name, value };
                            }
                        };
                    },
                    doc() {
                        return {
                            collection: name,
                            id: "archive-" + (++nextArchiveId)
                        };
                    }
                };
            }

            throw new Error("UNEXPECTED_COLLECTION:" + name);
        },

        async runTransaction(callback) {
            const writes = [];

            const transaction = {
                async get(ref) {
                    if (ref.collection === "orders" || ref.collection === "orderHistory") {
                        const data = sources.get(ref.id);
                        return {
                            exists: Boolean(data),
                            data: () => data
                        };
                    }

                    if (ref.collection === "deliveredOrders") {
                        const matches = [...archives.entries()]
                            .filter(([, data]) => data.originalOrderId === ref.value)
                            .slice(0, 2);

                        return {
                            size: matches.length,
                            docs: matches.map(([id, data]) => ({
                                id,
                                data: () => data
                            }))
                        };
                    }

                    throw new Error("UNEXPECTED_TRANSACTION_READ");
                },

                set(ref, data) {
                    writes.push({ type: "set", ref, data });
                },

                delete(ref) {
                    writes.push({ type: "delete", ref });
                }
            };

            const result = await callback(transaction);

            for (const write of writes) {
                if (write.type === "set") {
                    archives.set(write.ref.id, write.data);
                } else if (write.type === "delete") {
                    sources.delete(write.ref.id);
                }
            }

            committedWrites = writes;
            return result;
        }
    };

    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
        if (request === "./firebase" && parent && parent.filename === path.join(process.cwd(), "delivery-engine.js")) {
            return { db: database };
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    let engine;
    try {
        delete require.cache[require.resolve("./delivery-engine")];
        engine = require("./delivery-engine");
    } finally {
        Module._load = originalLoad;
    }

    return { engine, sources, archives, getWrites: () => committedWrites };
}

const validInput = {
    orderId: "order-1",
    sourceCollection: "orders",
    archiveData: { customerName: "Test Customer" },
    expectedUpdatedAt: "v1",
    actor: { uid: "owner-1", role: "owner" }
};

test("archives source order atomically and records delivery metadata", async () => {
    const h = makeHarness();
    const result = await h.engine.archiveOrderAtomically(validInput);

    assert.equal(result.alreadyDelivered, false);
    assert.equal(h.sources.has("order-1"), false);
    assert.equal(h.archives.size, 1);
    assert.equal(result.archive.originalOrderId, "order-1");
    assert.equal(result.archive.delivered, true);
    assert.equal(result.archive.isDelivered, true);
    assert.equal(result.archive.deliveryStatus, "delivered");
    assert.equal(result.archive.deliveredByUid, "owner-1");
    assert.equal(result.archive.deliveredByRole, "owner");
    assert.equal(h.getWrites().filter(w => w.type === "set").length, 1);
    assert.equal(h.getWrites().filter(w => w.type === "delete").length, 1);
});

test("retry returns existing archive without creating a duplicate", async () => {
    const existing = {
        id: "archive-existing",
        data: { originalOrderId: "order-1", delivered: true }
    };
    const h = makeHarness({ source: false, archive: [existing] });

    const result = await h.engine.archiveOrderAtomically({
        ...validInput,
        archiveData: {}
    });

    assert.equal(result.alreadyDelivered, true);
    assert.equal(result.id, "archive-existing");
    assert.equal(h.archives.size, 1);
    assert.equal(h.getWrites().length, 0);
});

test("rejects source and archive conflict", async () => {
    const h = makeHarness({
        source: true,
        archive: [{ id: "archive-existing", data: { originalOrderId: "order-1" } }]
    });

    await assert.rejects(
        h.engine.archiveOrderAtomically(validInput),
        error => error.code === "DELIVERY_SOURCE_ARCHIVE_CONFLICT" && error.statusCode === 409
    );

    assert.equal(h.sources.has("order-1"), true);
    assert.equal(h.archives.size, 1);
    assert.equal(h.getWrites().length, 0);
});

test("rejects multiple existing archives for the same order", async () => {
    const h = makeHarness({
        source: false,
        archive: [
            { id: "archive-1", data: { originalOrderId: "order-1" } },
            { id: "archive-2", data: { originalOrderId: "order-1" } }
        ]
    });

    await assert.rejects(
        h.engine.archiveOrderAtomically({ ...validInput, archiveData: {} }),
        error => error.code === "DELIVERY_DUPLICATE_ARCHIVES_EXIST" && error.statusCode === 409
    );
});

test("rejects concurrent source update", async () => {
    const h = makeHarness({ updatedAt: "v2" });

    await assert.rejects(
        h.engine.archiveOrderAtomically(validInput),
        error => error.code === "DELIVERY_ORDER_CHANGED_RETRY" && error.statusCode === 409
    );

    assert.equal(h.sources.has("order-1"), true);
    assert.equal(h.archives.size, 0);
    assert.equal(h.getWrites().length, 0);
});

test("rejects missing source order without an archive", async () => {
    const h = makeHarness({ source: false });

    await assert.rejects(
        h.engine.archiveOrderAtomically({ ...validInput, archiveData: {} }),
        error => error.code === "DELIVERY_ORDER_NOT_FOUND" && error.statusCode === 404
    );
});

test("rejects unsupported source collection", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.engine.archiveOrderAtomically({ ...validInput, sourceCollection: "customers" }),
        error => error.code === "DELIVERY_SOURCE_NOT_ALLOWED" && error.statusCode === 400
    );
});

test("rejects invalid order id and archive data", async () => {
    const h = makeHarness();

    await assert.rejects(
        h.engine.archiveOrderAtomically({ ...validInput, orderId: "  " }),
        error => error.code === "DELIVERY_ORDER_ID_REQUIRED" && error.statusCode === 400
    );

    await assert.rejects(
        h.engine.archiveOrderAtomically({ ...validInput, archiveData: [] }),
        error => error.code === "DELIVERY_ARCHIVE_DATA_INVALID" && error.statusCode === 400
    );
});


test("archive inherits customer identity from source and ignores forged archive UID", async () => {
    const h = makeHarness({
        sourceData: {
            customerUid: "customer-source",
            contactId: "contact-source"
        }
    });

    const result = await h.engine.archiveOrderAtomically({
        ...validInput,
        archiveData: {
            customerName: "Test Customer",
            customerUid: "customer-forged",
            contactId: "contact-forged"
        }
    });

    assert.equal(result.archive.customerUid, "customer-source");
    assert.equal(result.archive.contactId, "contact-source");
});

test("archive keeps legacy and guest orders unowned", async () => {
    const h = makeHarness();

    const result = await h.engine.archiveOrderAtomically({
        ...validInput,
        archiveData: {
            customerName: "Guest Customer",
            customerUid: "forged-customer"
        }
    });

    assert.equal(result.archive.customerUid, null);
});
