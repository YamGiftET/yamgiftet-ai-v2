"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const { createManagerLocationRouter } =
  require("./manager-location-routes");
const {
  registerExpressRouter,
  authorizeRegisteredRoute
} = require("./security-engine");

const records = new Map();
const auditEntries = [];

const db = {
  collection(name) {
    assert.equal(name, "managerLiveLocations");
    return {
      doc(uid) {
        return {
          async set(data) {
            records.set(uid, {
              ...(records.get(uid) || {}),
              ...data
            });
          }
        };
      },
      async get() {
        return {
          docs: [...records.entries()].map(([id, data]) => ({
            id,
            data: () => data
          }))
        };
      }
    };
  }
};

const router = createManagerLocationRouter({
  db,
  activityAudit: {
    async write(entry) {
      auditEntries.push(entry);
      return { id: "audit-test" };
    }
  },
  serverTimestamp: () => ({
    toDate: () => new Date()
  })
});

const policies = [
  {
    method: "POST",
    path: "/api/manager-location/update",
    permissions: [{ role: "manager", action: "create" }]
  },
  {
    method: "GET",
    path: "/api/manager-location/latest",
    permissions: [{ role: "owner", action: "view" }]
  }
];

registerExpressRouter(
  "manager-location-policy-test",
  router,
  "/api",
  policies
);

test("Central Security allows only intended roles", () => {
  assert.equal(
    authorizeRegisteredRoute(
      "POST",
      "/api/manager-location/update",
      { uid: "m1", role: "manager" },
      "create"
    ),
    true
  );

  assert.equal(
    authorizeRegisteredRoute(
      "POST",
      "/api/manager-location/update",
      { uid: "o1", role: "owner" },
      "create"
    ),
    true
  );

  assert.equal(
    authorizeRegisteredRoute(
      "GET",
      "/api/manager-location/latest",
      { uid: "o1", role: "owner" },
      "view"
    ),
    true
  );

  for (const role of ["manager", "employee", "customer"]) {
    assert.equal(
      authorizeRegisteredRoute(
        "GET",
        "/api/manager-location/latest",
        { uid: "u1", role },
        "view"
      ),
      false
    );
  }

  for (const role of ["employee", "customer"]) {
    assert.equal(
      authorizeRegisteredRoute(
        "POST",
        "/api/manager-location/update",
        { uid: "u1", role },
        "create"
      ),
      false
    );
  }
});

test("Manager can update location; Owner can read; others are denied", async () => {
  records.clear();
  auditEntries.length = 0;

  const app = express();
  app.use(express.json());

  app.use((req, _res, next) => {
    const roles = {
      manager: { uid: "manager-test", role: "manager" },
      owner: { uid: "owner-test", role: "owner" },
      employee: { uid: "employee-test", role: "employee" },
      customer: { uid: "customer-test", role: "customer" }
    };
    req.user = roles[req.headers["x-test-role"]];
    next();
  });

  app.use("/api", router);

  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));

  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const update = await fetch(`${base}/api/manager-location/update`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-role": "manager"
      },
      body: JSON.stringify({
        latitude: 8.75,
        longitude: 38.98,
        accuracy: 12
      })
    });

    assert.equal(update.status, 200);
    assert.equal((await update.json()).success, true);
    assert.equal(records.has("manager-test"), true);
    assert.equal(auditEntries.length, 1);
    assert.equal(
      auditEntries[0].eventType,
      "manager.location.update"
    );
    assert.equal(
      Object.hasOwn(auditEntries[0].metadata, "latitude"),
      false
    );

    const ownerRead = await fetch(
      `${base}/api/manager-location/latest`,
      { headers: { "x-test-role": "owner" } }
    );

    assert.equal(ownerRead.status, 200);
    const ownerBody = await ownerRead.json();
    assert.equal(ownerBody.locations.length, 1);
    assert.equal(ownerBody.locations[0].status, "active");
    assert.equal(ownerBody.locations[0].latitude, 8.75);

    for (const role of ["manager", "employee", "customer"]) {
      const denied = await fetch(
        `${base}/api/manager-location/latest`,
        { headers: { "x-test-role": role } }
      );
      assert.equal(denied.status, 403);
    }

    for (const role of ["employee", "customer"]) {
      const denied = await fetch(
        `${base}/api/manager-location/update`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-test-role": role
          },
          body: JSON.stringify({
            latitude: 8.75,
            longitude: 38.98
          })
        }
      );
      assert.equal(denied.status, 403);
    }

    const invalid = await fetch(
      `${base}/api/manager-location/update`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-role": "manager"
        },
        body: JSON.stringify({
          latitude: 999,
          longitude: 38.98
        })
      }
    );

    assert.equal(invalid.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
