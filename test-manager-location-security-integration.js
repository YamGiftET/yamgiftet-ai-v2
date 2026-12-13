"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const tokens = {
  owner: { uid: "test-owner", role: "owner" },
  manager: { uid: "test-manager", role: "manager" },
  employee: { uid: "test-employee", role: "employee" },
  customer: { uid: "test-customer", role: "customer" }
};

const firebasePath = require.resolve("./firebase");
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    adminAuth: {
      async verifyIdToken(token, checkRevoked) {
        assert.equal(checkRevoked, true);
        if (!tokens[token]) throw new Error("INVALID_TEST_TOKEN");
        return tokens[token];
      }
    }
  }
};

const security = require("./security-engine");
const router = express.Router();

router.post("/manager-location/update", (req, res) => res.json({ success: true }));
router.get("/manager-location/latest", (req, res) => res.json({ success: true }));

security.registerExpressRouter("manager-location-integration-test", router, "/api", [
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
]);

const { requireCentralSecurity } = require("./auth-middleware");

async function request(method, path, token) {
  const req = {
    method,
    originalUrl: path,
    headers: token ? { authorization: `Bearer ${token}` } : {}
  };

  let statusCode = 200;
  let body = null;
  let nextCalled = false;

  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    }
  };

  await requireCentralSecurity(req, res, () => {
    nextCalled = true;
  });

  return { statusCode, body, nextCalled };
}

test("Manager can submit location", async () => {
  const result = await request(
    "POST", "/api/manager-location/update", "manager"
  );
  assert.equal(result.nextCalled, true);
});

test("Owner can read latest manager location", async () => {
  const result = await request(
    "GET", "/api/manager-location/latest", "owner"
  );
  assert.equal(result.nextCalled, true);
});

test("Owner retains central owner access to location update", async () => {
  const result = await request(
    "POST", "/api/manager-location/update", "owner"
  );
  assert.equal(result.nextCalled, true);
});

for (const role of ["manager", "employee", "customer"]) {
  test(`${role} cannot read latest location`, async () => {
    const result = await request(
      "GET", "/api/manager-location/latest", role
    );
    assert.equal(result.statusCode, 403);
    assert.equal(result.nextCalled, false);
  });
}

for (const role of ["employee", "customer"]) {
  test(`${role} cannot submit manager location`, async () => {
    const result = await request(
      "POST", "/api/manager-location/update", role
    );
    assert.equal(result.statusCode, 403);
    assert.equal(result.nextCalled, false);
  });
}

test("Unauthenticated location request is rejected", async () => {
  const result = await request(
    "GET", "/api/manager-location/latest", null
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

test("Invalid Firebase token is rejected", async () => {
  const result = await request(
    "GET", "/api/manager-location/latest", "invalid"
  );
  assert.equal(result.statusCode, 401);
});
