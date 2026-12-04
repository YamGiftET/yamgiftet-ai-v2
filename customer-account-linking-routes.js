"use strict";

const express = require("express");
const { createCustomerAccountLinking } = require("./customer-account-linking");

function createCustomerAccountLinkingRouter({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp,
  linkService
} = {}) {
  const router = express.Router();

  const linker = linkService || createCustomerAccountLinking({
    db,
    adminAuth,
    activityAudit,
    serverTimestamp
  });

  function ownerOnly(req, res, next) {
    if (!req.user || req.user.role !== "owner" || !req.user.uid) {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCESS_REQUIRED"
      });
    }
    return next();
  }

  router.post(
    "/security/users/:uid/link-customer-account",
    ownerOnly,
    async (req, res) => {
      const uid = typeof req.params.uid === "string"
        ? req.params.uid.trim()
        : "";

      if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
        return res.status(400).json({
          success: false,
          error: "INVALID_UID"
        });
      }

      const body = req.body || {};

      if (
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        !Object.prototype.hasOwnProperty.call(body, "contactId") ||
        typeof body.contactId !== "string" ||
        !body.contactId.trim() ||
        body.contactId.trim().length > 128 ||
        body.contactId.includes("/")
      ) {
        return res.status(400).json({
          success: false,
          error: "INVALID_LINK_REQUEST"
        });
      }

      try {
        const result = await linker.link({
          actor: {
            uid: req.user.uid,
            role: req.user.role
          },
          uid,
          contactId: body.contactId.trim()
        });

        return res.status(200).json({
          success: true,
          data: result
        });
      } catch (error) {
        const code = error && error.code
          ? error.code
          : "CUSTOMER_LINK_FAILED";

        const statusMap = {
          CUSTOMER_LINK_OWNER_REQUIRED: 403,
          CUSTOMER_LINK_UID_INVALID: 400,
          CUSTOMER_LINK_CONTACT_ID_INVALID: 400,
          CUSTOMER_LINK_USER_NOT_FOUND: 404,
          CUSTOMER_LINK_CONTACT_NOT_FOUND: 404,
          CUSTOMER_LINK_ALREADY_LINKED: 409,
          CUSTOMER_LINK_UID_ALREADY_RESERVED: 409,
          CUSTOMER_LINK_CONTACT_ALREADY_LINKED: 409,
          CUSTOMER_LINK_STATE_INCONSISTENT: 409,
          CUSTOMER_LINK_STATE_INVALID: 409,
          CUSTOMER_LINK_ROLE_NOT_ELIGIBLE: 409,
          CUSTOMER_LINK_OWNER_ACCOUNT_PROTECTED: 409,
          CUSTOMER_LINK_TARGET_DISABLED: 409,
          CUSTOMER_LINK_SESSION_REVOCATION_FAILED: 503
        };

        if (!statusMap[code]) {
          console.error("CUSTOMER_ACCOUNT_LINK_ROUTE_ERROR:", code);
        }

        return res.status(statusMap[code] || 500).json({
          success: false,
          error: code
        });
      }
    }
  );

  return router;
}

module.exports = { createCustomerAccountLinkingRouter };
