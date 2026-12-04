"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

const {
  createCustomerAccountLinkingRouter
} = require("./customer-account-linking-routes");

const calls = [];

const router = createCustomerAccountLinkingRouter({
  linkService: {
    async link(input) {
      calls.push(input);

      if (input.uid === "missing-user") {
        const error = new Error("CUSTOMER_LINK_USER_NOT_FOUND");
        error.code = "CUSTOMER_LINK_USER_NOT_FOUND";
        throw error;
      }

      return {
        changed: true,
        uid: input.uid,
        contactId: input.contactId,
        status: "active"
      };
    }
  }
});

async function requestApi({
  role = "owner",
  uid = "customer-1",
  method = "POST",
  body,
  path = "/security/users/customer-1/link-customer-account"
} = {}) {
  const app = express();
  app.use(express.json());

  app.use((req, res, next) => {
    req.user = { uid: "owner-1", role };
    next();
  });

  app.use("/api", router);

  const server = http.createServer(app);
  await new Promise(resolve =>
    server.listen(0, "127.0.0.1", resolve)
  );

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api${path}`,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined
          ? { body: JSON.stringify(body) }
          : {})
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

test.beforeEach(() => {
  calls.length = 0;
});

test("Owner can link a customer account", async () => {
  const result = await requestApi({
    body: { contactId: "contact-1" }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.data.status, "active");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].actor.role, "owner");
  assert.equal(calls[0].uid, "customer-1");
});

test("Non-owner cannot link a customer account", async () => {
  const result = await requestApi({
    role: "manager",
    body: { contactId: "contact-1" }
  });

  assert.equal(result.status, 403);
  assert.equal(result.body.error, "OWNER_ACCESS_REQUIRED");
  assert.equal(calls.length, 0);
});

test("Invalid request body is rejected", async () => {
  const result = await requestApi({
    body: {
      contactId: "contact-1",
      role: "customer"
    }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "INVALID_LINK_REQUEST");
  assert.equal(calls.length, 0);
});

test("Invalid UID is rejected", async () => {
  const result = await requestApi({
    path: "/security/users/invalid%2Fuid/link-customer-account",
    body: { contactId: "contact-1" }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "INVALID_UID");
  assert.equal(calls.length, 0);
});

test("Service errors are mapped to safe HTTP responses", async () => {
  const result = await requestApi({
    uid: "missing-user",
    path: "/security/users/missing-user/link-customer-account",
    body: { contactId: "contact-1" }
  });

  assert.equal(result.status, 404);
  assert.equal(result.body.error, "CUSTOMER_LINK_USER_NOT_FOUND");
});
