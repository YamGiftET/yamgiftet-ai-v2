"use strict";

const express = require("express");
const {
  createCustomerAuthService,
  normalizeEthiopianPhone,
  getPhoneIndexKey
} = require("./customer-auth-service");

function createCustomerAuthRouter({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp,
  phoneIndexSecret
} = {}) {
  const router = express.Router();

  const service = createCustomerAuthService({
    db,
    adminAuth,
    phoneIndexSecret,
    serverTimestamp
  });

  async function consumeAttempt(phone, action) {
    const normalizedPhone = normalizeEthiopianPhone(phone);
    const phoneKey = getPhoneIndexKey(normalizedPhone, phoneIndexSecret);
    const ref = db.collection("customerAuthRateLimits")
      .doc(`${action}_${phoneKey}`);

    const now = Date.now();
    const windowMs = action === "register"
      ? 24 * 60 * 60 * 1000
      : 15 * 60 * 1000;
    const maxAttempts = action === "register" ? 3 : 6;

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const previous = snapshot.exists ? snapshot.data() : null;

      const stillInWindow = previous &&
        Number.isFinite(previous.windowStartedAt) &&
        now - previous.windowStartedAt < windowMs;

      const count = stillInWindow
        ? Number(previous.count || 0)
        : 0;

      if (count >= maxAttempts) {
        return false;
      }

      transaction.set(ref, {
        action,
        count: count + 1,
        windowStartedAt: stillInWindow
          ? previous.windowStartedAt
          : now,
        updatedAt: serverTimestamp()
      });

      return true;
    });
  }

  async function writeAudit(uid, eventType, result) {
    if (!activityAudit || typeof activityAudit.write !== "function") {
      return;
    }

    try {
      await activityAudit.write({
        actor: { uid, role: "customer" },
        eventType,
        module: "customer-auth",
        result,
        metadata: {}
      });
    } catch {
      // Authentication must not expose internal audit errors.
      console.warn("Customer authentication audit write failed");
    }
  }

  router.post("/customer-auth/register", async (req, res) => {
    try {
      const body = req.body || {};

      if (!phoneIndexSecret || phoneIndexSecret.length < 32) {
        return res.status(503).json({
          success: false,
          error: "CUSTOMER_AUTH_NOT_CONFIGURED"
        });
      }

      const allowed = await consumeAttempt(body.phone, "register");

      if (!allowed) {
        return res.status(429).json({
          success: false,
          error: "TOO_MANY_ATTEMPTS"
        });
      }

      const result = await service.register({
        fullName: body.fullName,
        phone: body.phone,
        password: body.password
      });

      await writeAudit(
        result.uid,
        "customer.auth.register",
        "success"
      );

      return res.status(201).json({
        success: true,
        uid: result.uid,
        customToken: result.customToken
      });
    } catch (error) {
      const code = error && error.message;

      // Use the same response for invalid details and an already-used phone.
      // Never reveal whether a phone number has an existing account.
      if (code === "INVALID_PHONE" || code === "INVALID_CUSTOMER_NAME" ||
          code === "INVALID_PASSWORD_LENGTH" ||
          code === "CUSTOMER_PHONE_ALREADY_REGISTERED") {
        return res.status(400).json({
          success: false,
          error: "REGISTRATION_NOT_AVAILABLE"
        });
      }

      console.error("Customer registration failed");
      return res.status(400).json({
        success: false,
        error: "REGISTRATION_NOT_AVAILABLE"
      });
    }
  });

  router.post("/customer-auth/login", async (req, res) => {
    try {
      const body = req.body || {};

      if (!phoneIndexSecret || phoneIndexSecret.length < 32) {
        return res.status(503).json({
          success: false,
          error: "CUSTOMER_AUTH_NOT_CONFIGURED"
        });
      }

      const allowed = await consumeAttempt(body.phone, "login");

      if (!allowed) {
        return res.status(429).json({
          success: false,
          error: "TOO_MANY_ATTEMPTS"
        });
      }

      const result = await service.login({
        phone: body.phone,
        password: body.password
      });

      await writeAudit(
        result.uid,
        "customer.auth.login",
        "success"
      );

      return res.json({
        success: true,
        uid: result.uid,
        customToken: result.customToken
      });
    } catch (error) {
      if (error && error.message === "INVALID_PHONE") {
        return res.status(401).json({
          success: false,
          error: "CUSTOMER_LOGIN_FAILED"
        });
      }

      if (error && error.message === "CUSTOMER_AUTH_NOT_CONFIGURED") {
        return res.status(503).json({
          success: false,
          error: "CUSTOMER_AUTH_NOT_CONFIGURED"
        });
      }

      if (error && error.message === "CUSTOMER_LOGIN_FAILED") {
        return res.status(401).json({
          success: false,
          error: "CUSTOMER_LOGIN_FAILED"
        });
      }

      console.error("Customer login failed");
      return res.status(401).json({
        success: false,
        error: "CUSTOMER_LOGIN_FAILED"
      });
    }
  });

  return router;
}

module.exports = { createCustomerAuthRouter };
