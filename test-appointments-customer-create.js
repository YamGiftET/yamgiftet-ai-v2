"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./appointments-routes");

const records = {
    customerAccountLinks: {},
    contacts: {},
    appointments: []
};

let nextId = 0;

function resetRecords() {
    records.customerAccountLinks = {
        "customer-1": {
            uid: "customer-1",
            contactId: "contact-1",
            status: "active"
        }
    };

    records.contacts = {
        "contact-1": {
            name: "Own Customer",
            phone: "0911000000",
            customerUid: "customer-1"
        }
    };

    records.appointments = [];
    nextId = 0;
}

const fakeDb = {
    collection(name) {
        return {
            doc(id) {
                return {
                    async get() {
                        const item = records[name]?.[id];

                        return {
                            exists: Boolean(item),
                            id,
                            data: () => item ? { ...item } : undefined
                        };
                    }
                };
            },

            async add(data) {
                const id = `appointment-${++nextId}`;
                records.appointments.push({ id, ...data });
                return { id };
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
            return {
                ensureContact: async (name, phone) => ({
                    id: "staff-contact",
                    name,
                    phone
                })
            };
        }
    }

    return originalLoad.call(this, request, parent, isMain);
};

let router;

try {
    delete require.cache[routesPath];
    router = require("./appointments-routes");
} finally {
    Module._load = originalLoad;
    delete require.cache[routesPath];
}

async function createAppointment({
    role = "customer",
    uid = "customer-1",
    body = {
        date: "2026-12-10",
        time: "10:00"
    }
} = {}) {
    const app = express();
    app.use(express.json());

    app.use((req, res, next) => {
        if (role !== null) req.user = { role, uid };
        next();
    });

    app.use("/api", router);

    const server = http.createServer(app);
    await new Promise(resolve =>
        server.listen(0, "127.0.0.1", resolve)
    );

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/api/appointments`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
            }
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

test("Customer creates own pending appointment using linked Contact", async () => {
    resetRecords();

    const result = await createAppointment({
        body: {
            name: "Forged Name",
            phone: "0999999999",
            customerUid: "customer-2",
            orderId: "forged-order",
            date: "2026-12-10",
            time: "10:00",
            notes: "Appointment request"
        }
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.appointment.name, "Own Customer");
    assert.equal(result.body.appointment.phone, "0911000000");
    assert.equal(result.body.appointment.customerUid, "customer-1");
    assert.equal(result.body.appointment.contactId, "contact-1");
    assert.equal(result.body.appointment.orderId, null);
    assert.equal(result.body.appointment.status, "pending");
    assert.equal(result.body.appointment.createdByUid, "customer-1");
    assert.equal(records.appointments.length, 1);
});

test("Customer without UID is denied", async () => {
    resetRecords();

    const result = await createAppointment({ uid: "" });

    assert.equal(result.status, 401);
    assert.equal(records.appointments.length, 0);
});

test("Customer without Account Link is denied", async () => {
    resetRecords();
    delete records.customerAccountLinks["customer-1"];

    const result = await createAppointment();

    assert.equal(result.status, 403);
    assert.equal(records.appointments.length, 0);
});

test("Inactive Account Link is denied", async () => {
    resetRecords();
    records.customerAccountLinks["customer-1"].status = "pending_claim";

    const result = await createAppointment();

    assert.equal(result.status, 403);
    assert.equal(records.appointments.length, 0);
});

test("Contact belonging to another UID is denied", async () => {
    resetRecords();
    records.contacts["contact-1"].customerUid = "customer-2";

    const result = await createAppointment();

    assert.equal(result.status, 403);
    assert.equal(records.appointments.length, 0);
});

test("Missing linked Contact is denied", async () => {
    resetRecords();
    delete records.contacts["contact-1"];

    const result = await createAppointment();

    assert.equal(result.status, 403);
    assert.equal(records.appointments.length, 0);
});

test("Owner retains scheduled appointment creation", async () => {
    resetRecords();

    const result = await createAppointment({
        role: "owner",
        uid: "owner-1",
        body: {
            name: "Staff Customer",
            phone: "0922000000",
            date: "2026-12-10",
            time: "11:00"
        }
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.appointment.status, "scheduled");
    assert.equal(result.body.appointment.customerUid, null);
});

test("Manager retains scheduled appointment creation", async () => {
    resetRecords();

    const result = await createAppointment({
        role: "manager",
        uid: "manager-1",
        body: {
            name: "Staff Customer",
            phone: "0922000000",
            date: "2026-12-10",
            time: "11:00"
        }
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.appointment.status, "scheduled");
});

console.log("Appointment Customer Create test suite loaded.");
