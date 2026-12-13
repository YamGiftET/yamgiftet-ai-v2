"use strict";

const { registerPublicRoute } = require("./security-engine");

const APPROVED_PUBLIC_ROUTES = Object.freeze([
  { method: "GET", path: "/api/health" },
  { method: "GET", path: "/api/public/gift-packages" },
  { method: "GET", path: "/api/public/self-products" }
]);

let initialized = false;

function initializePublicAccessPolicy() {
  if (initialized) {
    throw new Error("PUBLIC_ACCESS_POLICY_ALREADY_INITIALIZED");
  }

  for (const route of APPROVED_PUBLIC_ROUTES) {
    if (!route || typeof route.method !== "string" ||
        typeof route.path !== "string") {
      throw new Error("INVALID_PUBLIC_ACCESS_POLICY_ROUTE");
    }

    registerPublicRoute(route.method, route.path);
  }

  initialized = true;

  return Object.freeze({
    initialized: true,
    routeCount: APPROVED_PUBLIC_ROUTES.length
  });
}

module.exports = { initializePublicAccessPolicy };
