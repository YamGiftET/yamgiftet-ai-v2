"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const {
  createCentralSecurityMiddleware
} = require("./auth-middleware");

async function main() {
  const app = express();

  app.use(createCentralSecurityMiddleware());

  app.use((req, res) => {
    res.status(204).end();
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    for (const path of [
      "/api/customer-auth/register",
      "/api/customer-auth/login"
    ]) {
      const response = await fetch(`${base}${path}`, {
        method: "POST"
      });
      assert.equal(response.status, 204, `${path} must pass`);
      console.log(`PASS: Approved public POST ${path}`);
    }

    const deniedRequests = [
      ["GET", "/api/customer-auth/register"],
      ["DELETE", "/api/customer-auth/login"],
      ["POST", "/api/customer-auth/other"],
      ["POST", "/api/customer-auth/register/"],
      ["POST", "/api/customer-auth/register/extra"]
    ];

    for (const [method, path] of deniedRequests) {
      const response = await fetch(`${base}${path}`, { method });
      assert.equal(
        response.status,
        401,
        `${method} ${path} must require authentication`
      );
      console.log(`PASS: Blocked unapproved ${method} ${path}`);
    }

    console.log("CENTRAL SECURITY CUSTOMER AUTH MIDDLEWARE TESTS: PASSED");
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

main().catch(error => {
  console.error("CENTRAL SECURITY CUSTOMER AUTH MIDDLEWARE TESTS: FAILED");
  console.error(error);
  process.exitCode = 1;
});
