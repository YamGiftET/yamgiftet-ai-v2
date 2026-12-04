"use strict";

const APPROVED_ROUTES = new Set([
  "POST /api/customer-auth/register",
  "POST /api/customer-auth/login"
]);

function authorizeCustomerAuthPublicRoute(method, path) {
  const key = `${String(method || "").toUpperCase()} ${String(path || "")}`;
  return APPROVED_ROUTES.has(key);
}

function initializeCustomerAuthPublicPolicy() {
  return Object.freeze({
    initialized: true,
    routeCount: APPROVED_ROUTES.size
  });
}

module.exports = {
  authorizeCustomerAuthPublicRoute,
  initializeCustomerAuthPublicPolicy
};
