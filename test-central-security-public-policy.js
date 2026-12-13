"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  initializePublicAccessPolicy
} = require("./central-security-public-policy");

const {
  authorizePublicRoute
} = require("./security-engine");

test("Public policy initializes once with default-deny", () => {
  const result = initializePublicAccessPolicy();

  assert.deepEqual(result, {
    initialized: true,
    routeCount: 3
  });

  assert.equal(authorizePublicRoute("GET", "/api/health"), true);
  assert.equal(authorizePublicRoute("HEAD", "/api/health"), true);
  assert.equal(authorizePublicRoute("GET", "/api/status"), false);
  assert.equal(authorizePublicRoute("GET", "/api/public/gift-packages"), true);
  assert.equal(authorizePublicRoute("HEAD", "/api/public/gift-packages"), true);
  assert.equal(authorizePublicRoute("POST", "/api/public/gift-packages"), false);
  assert.equal(authorizePublicRoute("GET", "/api/public/self-products"), true);
  assert.equal(authorizePublicRoute("HEAD", "/api/public/self-products"), true);
  assert.equal(authorizePublicRoute("POST", "/api/public/self-products"), false);
  assert.equal(authorizePublicRoute("POST", "/api/health"), false);

  assert.equal(
    authorizePublicRoute("GET", "/api/not-approved"),
    false
  );

  assert.equal(
    authorizePublicRoute("POST", "/api/not-approved"),
    false
  );

  assert.throws(
    () => initializePublicAccessPolicy(),
    /PUBLIC_ACCESS_POLICY_ALREADY_INITIALIZED/
  );
});
