"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);

const PHONE_INDEX_COLLECTION = "customerPhoneIndexes";
const CREDENTIAL_COLLECTION = "customerAuthCredentials";

const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;

function normalizeEthiopianPhone(value) {
  if (typeof value !== "string") {
    throw new Error("INVALID_PHONE");
  }

  const input = value.trim().replace(/[\s()-]/g, "");

  let digits;

  if (/^09\d{8}$/.test(input)) {
    digits = "251" + input.slice(1);
  } else if (/^9\d{8}$/.test(input)) {
    digits = "251" + input;
  } else if (/^\+2519\d{8}$/.test(input)) {
    digits = input.slice(1);
  } else if (/^2519\d{8}$/.test(input)) {
    digits = input;
  } else {
    throw new Error("INVALID_PHONE");
  }

  return "+" + digits;
}

function getPhoneIndexKey(phone, secret) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("CUSTOMER_PHONE_INDEX_SECRET_NOT_CONFIGURED");
  }

  return crypto
    .createHmac("sha256", secret)
    .update(phone)
    .digest("hex");
}

function validatePassword(password) {
  if (
    typeof password !== "string" ||
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH
  ) {
    throw new Error("INVALID_PASSWORD_LENGTH");
  }
}

async function hashPassword(password) {
  validatePassword(password);

  const salt = crypto.randomBytes(16);
  const derivedKey = await scrypt(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024
  });

  return {
    algorithm: "scrypt",
    salt: salt.toString("hex"),
    hash: derivedKey.toString("hex"),
    parameters: {
      N: 16384,
      r: 8,
      p: 1,
      keyLength: 64
    }
  };
}

async function verifyPassword(password, stored) {
  if (
    typeof password !== "string" ||
    !stored ||
    stored.algorithm !== "scrypt" ||
    typeof stored.salt !== "string" ||
    typeof stored.hash !== "string"
  ) {
    return false;
  }

  try {
    const salt = Buffer.from(stored.salt, "hex");
    const expected = Buffer.from(stored.hash, "hex");

    if (salt.length !== 16 || expected.length !== 64) {
      return false;
    }

    const actual = await scrypt(password, salt, 64, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024
    });

    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function createCustomerAuthService({
  db,
  adminAuth,
  phoneIndexSecret,
  serverTimestamp
} = {}) {
  if (!db || !adminAuth) {
    throw new Error("CUSTOMER_AUTH_DEPENDENCIES_REQUIRED");
  }

  if (typeof serverTimestamp !== "function") {
    throw new Error("CUSTOMER_AUTH_TIMESTAMP_REQUIRED");
  }

  function getCollections() {
    return {
      indexes: db.collection(PHONE_INDEX_COLLECTION),
      credentials: db.collection(CREDENTIAL_COLLECTION)
    };
  }

  async function register({ fullName, phone, password } = {}) {
    const name = typeof fullName === "string" ? fullName.trim() : "";

    if (!name || name.length > 100) {
      throw new Error("INVALID_CUSTOMER_NAME");
    }

    validatePassword(password);

    const normalizedPhone = normalizeEthiopianPhone(phone);
    const phoneKey = getPhoneIndexKey(
      normalizedPhone,
      phoneIndexSecret
    );

    const { indexes, credentials } = getCollections();
    const indexRef = indexes.doc(phoneKey);

    const credential = await hashPassword(password);

    // Reserve the phone number transactionally before creating an account.
    await db.runTransaction(async transaction => {
      const existing = await transaction.get(indexRef);

      if (existing.exists) {
        throw new Error("CUSTOMER_PHONE_ALREADY_REGISTERED");
      }

      transaction.create(indexRef, {
        status: "pending",
        createdAt: serverTimestamp()
      });
    });

    let createdUser = null;
    let credentialRef = null;

    try {
      createdUser = await adminAuth.createUser({
        displayName: name,
        disabled: true
      });

      await adminAuth.setCustomUserClaims(createdUser.uid, {
        role: "customer"
      });

      credentialRef = credentials.doc(createdUser.uid);

      await credentialRef.create({
        uid: createdUser.uid,
        fullName: name,
        phone: normalizedPhone,
        passwordHash: credential,
        createdAt: serverTimestamp(),
        status: "active"
      });

      await adminAuth.updateUser(createdUser.uid, {
        disabled: false
      });

      await db.runTransaction(async transaction => {
        const current = await transaction.get(indexRef);

        if (
          !current.exists ||
          current.data().status !== "pending"
        ) {
          throw new Error("CUSTOMER_PHONE_RESERVATION_INVALID");
        }

        transaction.update(indexRef, {
          uid: createdUser.uid,
          status: "active",
          activatedAt: serverTimestamp()
        });
      });

      const customToken = await adminAuth.createCustomToken(
        createdUser.uid,
        { role: "customer" }
      );

      return {
        uid: createdUser.uid,
        customToken
      };
    } catch (error) {
      let safeToCleanup = !createdUser;

      if (createdUser) {
        try {
          await adminAuth.deleteUser(createdUser.uid);
          safeToCleanup = true;
        } catch {
          // Keep credentials and phone reservation if user deletion fails.
        }
      }

      if (safeToCleanup) {
        try {
          if (credentialRef) {
            await credentialRef.delete();
          }

          await db.runTransaction(async transaction => {
            const current = await transaction.get(indexRef);

            if (!current.exists) return;

            const data = current.data() || {};
            const isPending = data.status === "pending";
            const belongsToCreatedUser =
              Boolean(createdUser) && data.uid === createdUser.uid;

            if (isPending || belongsToCreatedUser) {
              transaction.delete(indexRef);
            }
          });
        } catch {
          // Incomplete cleanup remains blocked; never remove another account.
        }
      }

      throw error;
    }
  }

  async function login({ phone, password } = {}) {
    const normalizedPhone = normalizeEthiopianPhone(phone);

    if (
      typeof password !== "string" ||
      password.length > PASSWORD_MAX_LENGTH
    ) {
      throw new Error("CUSTOMER_LOGIN_FAILED");
    }

    const phoneKey = getPhoneIndexKey(
      normalizedPhone,
      phoneIndexSecret
    );

    const { indexes, credentials } = getCollections();

    const indexSnapshot = await indexes.doc(phoneKey).get();

    if (
      !indexSnapshot.exists ||
      indexSnapshot.data().status !== "active" ||
      typeof indexSnapshot.data().uid !== "string"
    ) {
      throw new Error("CUSTOMER_LOGIN_FAILED");
    }

    const uid = indexSnapshot.data().uid;
    const credentialSnapshot = await credentials.doc(uid).get();

    if (!credentialSnapshot.exists) {
      throw new Error("CUSTOMER_LOGIN_FAILED");
    }

    const record = credentialSnapshot.data();

    if (
      record.status !== "active" ||
      record.phone !== normalizedPhone ||
      !(await verifyPassword(password, record.passwordHash))
    ) {
      throw new Error("CUSTOMER_LOGIN_FAILED");
    }

    const user = await adminAuth.getUser(uid);

    if (user.disabled || user.customClaims?.role !== "customer") {
      throw new Error("CUSTOMER_LOGIN_FAILED");
    }

    const customToken = await adminAuth.createCustomToken(uid, {
      role: "customer"
    });

    return {
      uid,
      customToken
    };
  }

  return Object.freeze({
    register,
    login
  });
}

module.exports = {
  createCustomerAuthService,
  normalizeEthiopianPhone,
  getPhoneIndexKey,
  hashPassword,
  verifyPassword
};
