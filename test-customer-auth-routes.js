"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const {
  authorizeCustomerAuthPublicRoute,
  initializeCustomerAuthPublicPolicy
} = require("./central-security-customer-auth-policy");

const {
  createCustomerAuthRouter
} = require("./customer-auth-routes");

async function main() {
  const policy = initializeCustomerAuthPublicPolicy();

  assert.equal(policy.initialized, true);
  assert.equal(policy.routeCount, 2);

  assert.equal(
    authorizeCustomerAuthPublicRoute("POST", "/api/customer-auth/register"),
    true
  );
  assert.equal(
    authorizeCustomerAuthPublicRoute("POST", "/api/customer-auth/login"),
    true
  );

  assert.equal(
    authorizeCustomerAuthPublicRoute("GET", "/api/customer-auth/register"),
    false
  );
  assert.equal(
    authorizeCustomerAuthPublicRoute("DELETE", "/api/customer-auth/login"),
    false
  );
  assert.equal(
    authorizeCustomerAuthPublicRoute("POST", "/api/customer-auth/other"),
    false
  );

  console.log("PASS: Exact Customer Auth public-route allowlist");

  const app = express();
  app.use(express.json());

  const storedRateLimits = new Map();

  const mockDb = {
    collection(name) {
      return {
        doc(id) {
          return { collectionName: name, id };
        }
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(ref) {
          const key = `${ref.collectionName}/${ref.id}`;
          const stored = storedRateLimits.get(key);
          const exists =
            ref.collectionName === "customerPhoneIndexes" ||
            storedRateLimits.has(key);

          return {
            exists,
            data: () => stored || { status: "active" }
          };
        },
        set(ref, data) {
          storedRateLimits.set(
            `${ref.collectionName}/${ref.id}`,
            data
          );
        },
        create() {},
        update() {},
        delete() {}
      });
    }
  };

  app.use("/api", createCustomerAuthRouter({
    db: mockDb,
    adminAuth: {},
    activityAudit: null,
    serverTimestamp: () => new Date(),
    phoneIndexSecret: "test-customer-auth-secret-at-least-32-chars"
  }));

  const server = http.createServer(app);

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;

    const register = await fetch(`${base}/api/customer-auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Test Customer",
        phone: "12345",
        password: "SecureCustomerPass123"
      })
    });

    assert.equal(register.status, 400);
    assert.equal(
      (await register.json()).error,
      "REGISTRATION_NOT_AVAILABLE"
    );
    console.log("PASS: Invalid registration input safely rejected");

    const duplicatePhone = await fetch(
      `${base}/api/customer-auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fullName: "Test Customer",
          phone: "0912345678",
          password: "SecureCustomerPass123"
        })
      }
    );

    assert.equal(duplicatePhone.status, 400);
    assert.equal(
      (await duplicatePhone.json()).error,
      "REGISTRATION_NOT_AVAILABLE"
    );
    console.log("PASS: Existing phone receives generic registration response");

    const login = await fetch(`${base}/api/customer-auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        phone: "12345",
        password: "SecureCustomerPass123"
      })
    });

    assert.equal(login.status, 401);
    assert.equal(
      (await login.json()).error,
      "CUSTOMER_LOGIN_FAILED"
    );
    console.log("PASS: Invalid login input safely rejected");

    for (let attempt = 1; attempt <= 6; attempt++) {
      const response = await fetch(`${base}/api/customer-auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          phone: "0912345678",
          password: "WrongCustomerPassword123"
        })
      });

      assert.equal(response.status, 401);
      assert.equal(
        (await response.json()).error,
        "CUSTOMER_LOGIN_FAILED"
      );
    }

    const blockedLogin = await fetch(
      `${base}/api/customer-auth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          phone: "0912345678",
          password: "WrongCustomerPassword123"
        })
      }
    );

    assert.equal(blockedLogin.status, 429);
    assert.equal(
      (await blockedLogin.json()).error,
      "TOO_MANY_ATTEMPTS"
    );
    console.log("PASS: Customer login limit — 6 attempts allowed, 7th blocked");

    const wrongMethod = await fetch(
      `${base}/api/customer-auth/register`
    );
    assert.equal(wrongMethod.status, 404);
    console.log("PASS: GET cannot invoke registration");

    console.log("CUSTOMER AUTH ROUTER TESTS: PASSED");
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

main().catch(error => {
  console.error("CUSTOMER AUTH ROUTER TESTS: FAILED");
  console.error(error);
  process.exitCode = 1;
});
