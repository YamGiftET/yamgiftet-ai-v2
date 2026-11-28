"use strict";

const ROLES = Object.freeze(["owner", "manager", "employee", "customer"]);
const ACTIONS = Object.freeze(["view", "create", "edit", "delete", "approve", "manage"]);
const registry = new Map();

function registerModule(name, routes) {
  if (typeof name !== "string" || !name.trim()) throw new Error("INVALID_MODULE_NAME");
  if (!Array.isArray(routes) || !routes.length) throw new Error("INVALID_MODULE_ROUTES");
  if (registry.has(name)) throw new Error("MODULE_ALREADY_REGISTERED");

  const seenRoutes = new Set();

  const safeRoutes = routes.map(route => {
    if (!route || typeof route.method !== "string" ||
        typeof route.path !== "string" || !Array.isArray(route.permissions) ||
        !route.permissions.length) throw new Error("INVALID_ROUTE_POLICY");

    const method = route.method.toUpperCase();
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      throw new Error("INVALID_ROUTE_METHOD");
    }

    if (
      !route.path ||
      route.path.trim() !== route.path ||
      !route.path.startsWith("/") ||
      /[\s?#]/.test(route.path) ||
      route.path.includes("//")
    ) {
      throw new Error("INVALID_ROUTE_PATH");
    }

    const normalizedPath = route.path.length > 1
      ? route.path.replace(/\/+$/, "")
      : route.path;

    const segments = normalizedPath === "/"
      ? []
      : normalizedPath.slice(1).split("/");

    const parameterNames = new Set();

    for (const segment of segments) {
      if (segment.startsWith(":")) {
        if (!/^:[A-Za-z][A-Za-z0-9_]*$/.test(segment)) {
          throw new Error("INVALID_ROUTE_PATH");
        }

        const parameterName = segment.slice(1);
        if (parameterNames.has(parameterName)) {
          throw new Error("INVALID_ROUTE_PATH");
        }
        parameterNames.add(parameterName);
      } else if (
        segment === "." ||
        segment === ".." ||
        !/^[A-Za-z0-9._~-]+$/.test(segment)
      ) {
        throw new Error("INVALID_ROUTE_PATH");
      }
    }

    const routeKey = JSON.stringify([
      method,
      normalizedPath.split("/").map(segment =>
        segment.startsWith(":") ? ":" : segment
      )
    ]);

    if (seenRoutes.has(routeKey)) {
      throw new Error("DUPLICATE_ROUTE_POLICY");
    }
    seenRoutes.add(routeKey);

    const permissions = route.permissions.map(p => {
      if (!p || !ROLES.includes(p.role) || !ACTIONS.includes(p.action)) {
        throw new Error("INVALID_ROUTE_PERMISSION");
      }
      return Object.freeze({ role: p.role, action: p.action });
    });

    return Object.freeze({ method, path: normalizedPath, permissions: Object.freeze(permissions) });
  });

  // Reject route-shape collisions across modules before registration.
  for (const [existingModule, existingRoutes] of registry.entries()) {
    for (const existingRoute of existingRoutes) {
      const existingKey = JSON.stringify([
        existingRoute.method,
        existingRoute.path.split("/").map(segment =>
          segment.startsWith(":") ? ":" : segment
        )
      ]);

      if (safeRoutes.some(route => {
        const candidateKey = JSON.stringify([
          route.method,
          route.path.split("/").map(segment =>
            segment.startsWith(":") ? ":" : segment
          )
        ]);
        return candidateKey === existingKey;
      })) {
        throw new Error("CROSS_MODULE_ROUTE_COLLISION:" + existingModule);
      }
    }
  }

  registry.set(name, Object.freeze(safeRoutes));
  return true;
}

function getModulePolicy(name) {
  return registry.get(name) || null;
}

function isRegistered(name) {
  return registry.has(name);
}

function routePathMatches(pattern, actualPath) {
  if (typeof pattern !== "string" || typeof actualPath !== "string") {
    return false;
  }

  const normalize = value =>
    value.length > 1 ? value.replace(/\/+$/, "") : value;

  const expected = normalize(pattern).split("/");
  const actual = normalize(actualPath).split("/");

  if (expected.length !== actual.length) return false;

  return expected.every((segment, index) => {
    if (segment.startsWith(":")) {
      return segment.length > 1 && actual[index].length > 0;
    }
    return segment === actual[index];
  });
}

function authorizeRoute(moduleName, method, path, user, action) {
  if (!isRegistered(moduleName)) return false;
  if (!user || !ROLES.includes(user.role)) return false;
  if (!ACTIONS.includes(action)) return false;

  const routes = getModulePolicy(moduleName);
  const normalizedMethod = String(method || "").toUpperCase();

  // Exact static routes take priority over dynamic parameter routes.
  const route =
    routes.find(r =>
      r.method === normalizedMethod &&
      !r.path.split("/").some(segment => segment.startsWith(":")) &&
      routePathMatches(r.path, path)
    ) ||
    routes.find(r =>
      r.method === normalizedMethod &&
      routePathMatches(r.path, path)
    );

  if (!route) return false;
  return route.permissions.some(p => p.role === user.role && p.action === action);
}



function registerExpressRouter(name, router, mountPath = "/api", policyOverrides = []) {
  if (!router || !Array.isArray(router.stack)) {
    throw new Error("INVALID_EXPRESS_ROUTER");
  }
  if (!Array.isArray(policyOverrides)) {
    throw new Error("INVALID_ROUTE_POLICY_OVERRIDES");
  }

  const prefix = String(mountPath || "").replace(/\/+$/, "");
  if (!prefix.startsWith("/") || prefix.includes("//")) {
    throw new Error("INVALID_ROUTER_MOUNT_PATH");
  }

  const overrideMap = new Map();

  for (const override of policyOverrides) {
    if (
      !override ||
      typeof override.method !== "string" ||
      typeof override.path !== "string" ||
      !Array.isArray(override.permissions)
    ) {
      throw new Error("INVALID_ROUTE_POLICY_OVERRIDE");
    }

    const method = override.method.toUpperCase();
    const path = override.path;
    if (!path.startsWith("/") || path.includes("//")) {
      throw new Error("INVALID_ROUTE_POLICY_OVERRIDE_PATH");
    }

    const key = JSON.stringify([method, path]);
    if (overrideMap.has(key)) {
      throw new Error("DUPLICATE_ROUTE_POLICY_OVERRIDE");
    }

    overrideMap.set(key, override.permissions);
  }

  const matchedOverrides = new Set();
  const routes = [];

  for (const layer of router.stack) {
    if (!layer || !layer.route) continue;

    const routePaths = Array.isArray(layer.route.path)
      ? layer.route.path
      : [layer.route.path];

    const methods = Object.keys(layer.route.methods || {})
      .filter(method => layer.route.methods[method])
      .map(method => method.toUpperCase())
      .filter(method => method !== "HEAD");

    for (const routePath of routePaths) {
      if (typeof routePath !== "string") {
        throw new Error("UNSUPPORTED_EXPRESS_ROUTE_PATH");
      }

      const fullPath = prefix + (routePath === "/" ? "" : routePath);

      for (const method of methods) {
        const actionByMethod = {
          GET: "view",
          POST: "create",
          PUT: "edit",
          PATCH: "edit",
          DELETE: "delete"
        };

        const action = actionByMethod[method];
        if (!action) {
          throw new Error("UNSUPPORTED_EXPRESS_ROUTE_METHOD:" + method);
        }

        const key = JSON.stringify([method, fullPath]);
        const permissions = overrideMap.has(key)
          ? (matchedOverrides.add(key), overrideMap.get(key))
          : [{ role: "owner", action }];

        routes.push({
          method,
          path: fullPath || "/",
          permissions
        });
      }
    }
  }

  if (!routes.length) {
    throw new Error("EXPRESS_ROUTER_HAS_NO_REGISTERABLE_ROUTES:" + name);
  }

  if (matchedOverrides.size !== overrideMap.size) {
    throw new Error("UNMATCHED_ROUTE_POLICY_OVERRIDE:" + name);
  }

  registerModule(name, routes);
  return routes.length;
}
function authorizeRegisteredRoute(method, path, user, action) {
  if (!user || !ROLES.includes(user.role)) return false;
  if (!ACTIONS.includes(action)) return false;

  const normalizedMethod =
    String(method || "").toUpperCase() === "HEAD"
      ? "GET"
      : String(method || "").toUpperCase();

  const allRoutes = [];
  for (const routes of registry.values()) {
    allRoutes.push(...routes);
  }

  // Static paths take priority across the complete registry.
  const route =
    allRoutes.find(r =>
      r.method === normalizedMethod &&
      !r.path.split("/").some(segment => segment.startsWith(":")) &&
      routePathMatches(r.path, path)
    ) ||
    allRoutes.find(r =>
      r.method === normalizedMethod &&
      routePathMatches(r.path, path)
    );

  if (!route) return false;

  return route.permissions.some(
    permission =>
      permission.role === user.role &&
      permission.action === action
  );
}

function resolveTrustedRole(decoded, ownerUid, ownerEmail) {
  if (!decoded || typeof decoded.uid !== "string" || !decoded.uid) {
    return null;
  }

  const configuredUid = String(ownerUid || "").trim();
  const configuredEmail = String(ownerEmail || "").trim().toLowerCase();
  const tokenEmail = String(decoded.email || "").trim().toLowerCase();

  const ownerClaim =
    decoded.owner === true ||
    decoded.admin === true ||
    decoded.role === "owner" ||
    decoded.role === "admin";

  const configuredOwner =
    (configuredUid && decoded.uid === configuredUid) ||
    (configuredEmail &&
      decoded.email_verified === true &&
      tokenEmail === configuredEmail);

  if (ownerClaim || configuredOwner) return "owner";

  const role = String(decoded.role || "").trim().toLowerCase();
  if (["manager", "employee", "customer"].includes(role)) {
    return role;
  }

  return null;
}

module.exports = {
  ROLES,
  ACTIONS,
  registerModule,
  getModulePolicy,
  isRegistered,
  authorizeRoute,
  authorizeRegisteredRoute,
  registerExpressRouter,
  routePathMatches,
  resolveTrustedRole
};
