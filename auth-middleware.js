const { authorizeCustomerAuthPublicRoute } = require("./central-security-customer-auth-policy");
const { resolveTrustedRole, ROLES, resolveRegisteredRoute, authorizeRegisteredRoute, authorizePublicRoute } = require("./security-engine");

const OWNER_UID = String(process.env.YAM_OWNER_UID || "").trim();
const OWNER_EMAIL = String(process.env.YAM_OWNER_EMAIL || "").trim().toLowerCase();

async function requireFirebaseOwner(req, res, next) {
  const pathname = String(req.originalUrl || "").split("?")[0];

  if (req.method === "OPTIONS") {
    return next();
  }

  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      success: false,
      error: "AUTHENTICATION_REQUIRED"
    });
  }

  try {
    const { adminAuth } = require("./firebase");
    const decoded = await adminAuth.verifyIdToken(match[1], true);

    const role = resolveTrustedRole(decoded, OWNER_UID, OWNER_EMAIL);

    if (role !== "owner") {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCESS_REQUIRED"
      });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || null,
      role
    };

    return next();
  } catch (error) {
    const code = error && error.code;

    console.warn("Firebase token verification failed:", code || "INVALID_TOKEN");

    return res.status(401).json({
      success: false,
      error: "INVALID_OR_EXPIRED_TOKEN"
    });
  }
}


async function requireFirebaseUser(req, res, next) {
  const pathname = String(req.originalUrl || "").split("?")[0];

  if (req.method === "OPTIONS") {
    return next();
  }

  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      success: false,
      error: "AUTHENTICATION_REQUIRED"
    });
  }

  try {
    const { adminAuth } = require("./firebase");
    const decoded = await adminAuth.verifyIdToken(match[1], true);
    const role = resolveTrustedRole(decoded, OWNER_UID, OWNER_EMAIL);

    if (!role || (!ROLES.includes(role) && role !== "guest")) {
      return res.status(403).json({
        success: false,
        error: "ROLE_NOT_ASSIGNED"
      });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || null,
      role
    };

    return next();
  } catch (error) {
    console.warn(
      "Firebase user token verification failed:",
      error && error.code ? error.code : "INVALID_TOKEN"
    );

    return res.status(401).json({
      success: false,
      error: "INVALID_OR_EXPIRED_TOKEN"
    });
  }
}

function requireRoles(...allowedRoles) {
  const roles = allowedRoles.flat();

  if (!roles.length || !roles.every(role => ROLES.includes(role))) {
    throw new Error("INVALID_ALLOWED_ROLES");
  }

  return function roleGuard(req, res, next) {
    if (!req.user || !req.user.uid) {
      return res.status(401).json({
        success: false,
        error: "AUTHENTICATION_REQUIRED"
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: "ROLE_ACCESS_DENIED"
      });
    }

    return next();
  };
}

function createCentralSecurityMiddleware({ activityAudit, permissionService } = {}) {
  return function centralSecurityMiddleware(req, res, next) {
    const pathname = String(req.originalUrl || "").split("?")[0];
    const method = String(req.method || "").toUpperCase();

    if (method === "OPTIONS") return next();

    if (
      authorizePublicRoute(method, pathname) ||
      authorizeCustomerAuthPublicRoute(method, pathname)
    ) return next();

    return requireFirebaseUser(req, res, async () => {
      const actionByMethod = {
        GET: "view",
        HEAD: "view",
        POST: "create",
        PUT: "edit",
        PATCH: "edit",
        DELETE: "delete"
      };

      const action = actionByMethod[method];
      const resolvedRoute = resolveRegisteredRoute(method, pathname);
      let allowed = false;
      let permissionCheckFailed = false;

      if (req.user.role === "employee") {
        const routeAllowsEmployee = Boolean(
          action &&
          resolvedRoute &&
          Array.isArray(resolvedRoute.route.permissions) &&
          resolvedRoute.route.permissions.some(permission =>
            permission.role === "employee" && permission.action === action
          )
        );

        if (
          routeAllowsEmployee &&
          method === "GET" &&
          pathname === "/api/security/dashboard-access"
        ) {
          // Preserve the authenticated Employee bootstrap exception.
          allowed = true;
        } else if (
          routeAllowsEmployee &&
          permissionService &&
          typeof permissionService.hasEmployeePermission === "function"
        ) {
          try {
            allowed = await permissionService.hasEmployeePermission({
              employeeUid: req.user.uid,
              module: resolvedRoute.moduleName,
              action
            });
          } catch {
            allowed = false;
            permissionCheckFailed = true;
          }
        }
      } else {
        allowed =
          (action && authorizeRegisteredRoute(method, pathname, req.user, action)) ||
          (method === "POST" &&
            authorizeRegisteredRoute(method, pathname, req.user, "manage"));
      }

      if (allowed) return next();

      let denialReason;
      if (!action) {
        denialReason = "unsupported_http_method";
      } else if (!resolvedRoute) {
        denialReason = "route_not_registered";
      } else if (req.user.role === "employee") {
        const employeeRouteAllowed =
          Array.isArray(resolvedRoute.route.permissions) &&
          resolvedRoute.route.permissions.some(permission =>
            permission.role === "employee" && permission.action === action
          );

        if (!employeeRouteAllowed) {
          denialReason = "employee_route_permission_missing";
        } else if (!permissionService ||
            typeof permissionService.hasEmployeePermission !== "function") {
          denialReason = "employee_permission_service_unavailable";
        } else if (permissionCheckFailed) {
          denialReason = "employee_permission_check_failed";
        } else {
          denialReason = "employee_permission_denied";
        }
      } else {
        denialReason = "role_permission_missing";
      }

      if (activityAudit && req.user) {
        try {
          await activityAudit.write({
            actor: { uid: req.user.uid, role: req.user.role },
            eventType: "authorization.denied",
            module: "central-security",
            result: "denied",
            metadata: {
              method,
              reason: denialReason,
              pathname,
              role: req.user.role,
              action: action || "",
              routeModule: resolvedRoute ? resolvedRoute.moduleName : ""
            }
          });
        } catch (error) {
          console.warn(
            "Authorization deny audit failed:",
            error && error.code ? error.code : "AUDIT_WRITE_FAILED"
          );
        }
      }

      return res.status(403).json({
        success: false,
        error: resolvedRoute && action
          ? "PERMISSION_DENIED"
          : "SECURITY_POLICY_NOT_REGISTERED"
      });
    });
  };
}

const requireCentralSecurity = createCentralSecurityMiddleware();

module.exports = {
  requireFirebaseOwner,
  requireFirebaseUser,
  requireRoles,
  requireCentralSecurity,
  createCentralSecurityMiddleware
};
