"use strict";

const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const { db } = require("./firebase");
const { createActivityAudit } = require("./activity-audit");
const activityAudit = createActivityAudit({ db });
const {
  normalizeUnit,
  getUnitFamily,
  isCompatible,
  convert
} = require("./units-converter-engine");

/*
 * YamGiftET AI v2 — GIFT PACKAGE API
 * Package definitions only.
 * No stock mutation in this section.
 */

function clean(value) {
  return String(value ?? "").trim();
}

function fail(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function positiveNumber(value, field) {
  if (
    typeof value === "boolean" ||
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  ) {
    fail(`${field} ከ0 በላይ መሆን አለበት።`);
  }

  const number = Number(value);

  if (!Number.isFinite(number) || number <= 0) {
    fail(`${field} ከ0 በላይ የሆነ ቁጥር መሆን አለበት።`);
  }

  return number;
}

function packageNameKey(name) {
  return crypto
    .createHash("sha256")
    .update(name.normalize("NFKC").replace(/\s+/g, " ").toLowerCase())
    .digest("hex");
}

/* SAFE PUBLIC AND STAFF PACKAGE CATALOGS */
function safeCatalogItem(doc, includeStatus = false) {
  const data = doc.data() || {};
  const price = Number(data.defaultSalePrice);

  const item = {
    id: doc.id,
    packageName: clean(data.packageName),
    description: clean(data.description),
    category: clean(data.category),
    defaultSalePrice: Number.isFinite(price) && price >= 0 ? price : null
  };

  if (includeStatus) {
    item.status = clean(data.status);
  }

  return item;
}

/* PUBLIC CATALOG — ACTIVE PACKAGES ONLY */
router.get("/public/gift-packages", async (req, res) => {
  try {
    const snapshot = await db
      .collection("giftPackages")
      .orderBy("createdAt", "desc")
      .limit(200)
      .get();

    const packages = snapshot.docs
      .filter(doc => clean(doc.data()?.status) === "active")
      .map(doc => safeCatalogItem(doc));

    return res.json({
      success: true,
      count: packages.length,
      packages
    });
  } catch (error) {
    console.error("Public Gift Package Catalog Error:", error);
    return res.status(500).json({
      success: false,
      error: "የGift Package ዝርዝር ማምጣት አልተቻለም።"
    });
  }
});

/* STAFF CATALOG — SAFE FIELDS ONLY */
router.get("/gift-package-catalog", async (req, res) => {
  try {
    const snapshot = await db
      .collection("giftPackages")
      .orderBy("createdAt", "desc")
      .limit(200)
      .get();

    const packages = snapshot.docs.map(doc =>
      safeCatalogItem(doc, true)
    );

    return res.json({
      success: true,
      count: packages.length,
      packages
    });
  } catch (error) {
    console.error("Staff Gift Package Catalog Error:", error);
    return res.status(500).json({
      success: false,
      error: "የGift Package ዝርዝር ማምጣት አልተቻለም።"
    });
  }
});

/* OWNER-ONLY GIFT PACKAGE HISTORY */
router.get("/gift-package-history", async (req, res) => {
  if (req.user?.role !== "owner") {
    return res.status(403).json({
      success: false,
      error: "የGift Package History የOwner ፈቃድ ብቻ ይፈልጋል።"
    });
  }

  try {
    const snapshot = await db
      .collection("giftPackageHistory")
      .orderBy("eventAt", "desc")
      .limit(200)
      .get();

    const events = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    return res.json({
      success: true,
      count: events.length,
      events
    });
  } catch (error) {
    console.error("Gift Package History Error:", error);
    return res.status(500).json({
      success: false,
      error: "የPackage History ማምጣት አልተቻለም።"
    });
  }
});

/* MOVE GIFT PACKAGE TO UNIVERSAL TRASH — OWNER ONLY */
router.post("/gift-packages/:id/trash", async (req, res) => {
  const actorUid = clean(req.user?.uid);
  const actorRole = clean(req.user?.role);

  if (!actorUid || actorRole !== "owner") {
    return res.status(403).json({
      success: false,
      error: "Package ወደ Trash ማስገባት Owner ብቻ ይችላል።"
    });
  }

  const id = clean(req.params.id);
  if (!id) {
    return res.status(400).json({
      success: false,
      error: "Package ID ያስፈልጋል።"
    });
  }

  try {
    const packageRef = db.collection("giftPackages").doc(id);
    const trashRef = db.collection("universalTrash").doc();
    const historyRef = db.collection("giftPackageHistory").doc();

    await db.runTransaction(async transaction => {
      const packageSnap = await transaction.get(packageRef);
      if (!packageSnap.exists) {
        fail("Package አልተገኘም።", 404);
      }

      const packageData = packageSnap.data() || {};
      const packageName = clean(packageData.packageName);
      if (!packageName) {
        fail("Package Name አልተረጋገጠም።", 409);
      }

      const keyId = packageNameKey(packageName);
      const nameKeyRef = db.collection("giftPackageNameKeys").doc(keyId);
      const nameKeySnap = await transaction.get(nameKeyRef);

      if (
        !nameKeySnap.exists ||
        clean(nameKeySnap.data()?.packageId) !== id
      ) {
        fail("Package Name Key አልተረጋገጠም፤ Trash ተከልክሏል።", 409);
      }

      const now = new Date().toISOString();

      transaction.create(trashRef, {
        ...packageData,
        originalId: id,
        sourceCollection: "giftPackages",
        trashType: "giftPackage",
        displayName: packageName,
        deletedAt: now,
        trashStatus: "deleted",
        nameKeyId: keyId
      });

      transaction.delete(packageRef);
      transaction.delete(nameKeyRef);

      transaction.create(historyRef, {
        packageId: id,
        packageName,
        eventType: "trashed",
        eventAt: now,
        actorUid,
        actorRole
      });

      activityAudit.writeInTransaction(transaction, {
        actor: { uid: actorUid, role: actorRole },
        eventType: "gift-package.trashed",
        module: "gift-packages",
        recordId: id,
        metadata: {
          packageName,
          sourceCollection: "giftPackages"
        }
      });
    });

    return res.json({
      success: true,
      id,
      message: "Package ወደ Universal Trash ተወስዷል።"
    });
  } catch (error) {
    console.error("Gift Package Trash Error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode
        ? error.message
        : "Package ወደ Trash ማስገባት አልተቻለም።"
    });
  }
});

/* LIST PACKAGE DEFINITIONS */
router.get("/gift-packages", async (req, res) => {
  try {
    const snapshot = await db
      .collection("giftPackages")
      .orderBy("createdAt", "desc")
      .limit(200)
      .get();

    const packages = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    return res.json({
      success: true,
      count: packages.length,
      packages
    });
  } catch (error) {
    console.error("Gift Package LIST Error:", error);
    return res.status(500).json({
      success: false,
      error: "የPackage ዝርዝር ማምጣት አልተቻለም።"
    });
  }
});

/* GET ONE PACKAGE */
router.get("/gift-packages/:id", async (req, res) => {
  try {
    const id = clean(req.params.id);

    if (!id) {
      return res.status(400).json({
        success: false,
        error: "Package ID ያስፈልጋል።"
      });
    }

    const doc = await db.collection("giftPackages").doc(id).get();

    if (!doc.exists) {
      return res.status(404).json({
        success: false,
        error: "Package አልተገኘም።"
      });
    }

    return res.json({
      success: true,
      package: { id: doc.id, ...doc.data() }
    });
  } catch (error) {
    console.error("Gift Package GET Error:", error);
    return res.status(500).json({
      success: false,
      error: "Package ማምጣት አልተቻለም።"
    });
  }
});

/* CREATE PACKAGE DEFINITION */
router.post("/gift-packages", async (req, res) => {
  try {
    const body = req.body;

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({
        success: false,
        error: "Request Body Object መሆን አለበት።"
      });
    }

    const allowedFields = [
      "packageName",
      "description",
      "category",
      "defaultSalePrice",
      "components"
    ];

    const unexpected = Object.keys(body).filter(
      key => !allowedFields.includes(key)
    );

    if (unexpected.length) {
      return res.status(400).json({
        success: false,
        error: "ያልተፈቀዱ የRequest መስኮች ተልከዋል።",
        fields: unexpected
      });
    }

    const packageName = clean(body.packageName);
    const description = clean(body.description);
    const category = clean(body.category);
    const defaultSalePrice = positiveNumber(body.defaultSalePrice, "Default Sale Price");

    if (!packageName || packageName.length > 120) {
      return res.status(400).json({
        success: false,
        error: "Package Name ከ1 እስከ 120 ቁምፊ መሆን አለበት።"
      });
    }

    if (!Array.isArray(body.components) || body.components.length === 0) {
      return res.status(400).json({
        success: false,
        error: "ቢያንስ አንድ Package Component ያስፈልጋል።"
      });
    }

    if (body.components.length > 100) {
      return res.status(400).json({
        success: false,
        error: "ከ100 በላይ Components መጨመር አይቻልም።"
      });
    }

    const components = body.components.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        fail(`Component ${index + 1} ትክክለኛ Object መሆን አለበት።`);
      }

      const allowed = ["itemType", "itemId", "quantity", "unit"];
      const extra = Object.keys(item).filter(key => !allowed.includes(key));

      if (extra.length) {
        fail(`Component ${index + 1} ያልተፈቀዱ መስኮች አሉት።`);
      }

      const itemType = clean(item.itemType);
      const itemId = clean(item.itemId);
      const quantity = positiveNumber(item.quantity, `Component ${index + 1} Quantity`);
      const unit = normalizeUnit(item.unit || "pcs");

      if (!["resaleProduct", "selfProduct"].includes(itemType)) {
        fail(`Component ${index + 1} itemType ልክ አይደለም።`);
      }

      if (!itemId) {
        fail(`Component ${index + 1} itemId ያስፈልጋል።`);
      }

      if (!unit || !getUnitFamily(unit)) {
        fail(`Component ${index + 1} Unit ልክ አይደለም።`);
      }

      return { itemType, itemId, quantity, unit };
    });

    const unique = new Set(
      components.map(item => `${item.itemType}:${item.itemId}`)
    );

    if (unique.size !== components.length) {
      return res.status(400).json({
        success: false,
        error: "ተመሳሳይ Product በአንድ Package ውስጥ ከአንድ ጊዜ በላይ ተደግሟል።"
      });
    }

    const refs = components.map(item =>
      item.itemType === "resaleProduct"
        ? db.collection("resaleProducts").doc(item.itemId)
        : db.collection("selfProducts").doc(item.itemId)
    );

    const productSnapshots = await Promise.all(refs.map(ref => ref.get()));

    const verifiedComponents = components.map((item, index) => {
      const snapshot = productSnapshots[index];

      if (!snapshot.exists) {
        fail(`Component Product አልተገኘም: ${item.itemId}`, 404);
      }

      const product = snapshot.data();
      const productName = clean(
        item.itemType === "resaleProduct"
          ? product.productName
          : product.productName
      );

      if (!productName) {
        fail(`Component Product Name አልተገኘም: ${item.itemId}`);
      }

      const productUnit = normalizeUnit(
        item.itemType === "resaleProduct" ? "pcs" : product.unit || "pcs"
      );

      if (
        !productUnit ||
        !getUnitFamily(productUnit) ||
        !isCompatible(item.unit, productUnit)
      ) {
        fail(`Component ${productName} Unit ከProduct Unit ጋር አይጣጣምም።`);
      }

      let convertedQuantity;

      try {
        convertedQuantity = convert(
          item.quantity,
          item.unit,
          productUnit
        );
      } catch (error) {
        fail(`Component ${productName} Unit Conversion አልተሳካም።`);
      }

      if (!Number.isFinite(convertedQuantity) || convertedQuantity <= 0) {
        fail(`Component ${productName} የተቀየረ Quantity ትክክል አይደለም።`);
      }

      return {
        ...item,
        enteredQuantity: item.quantity,
        enteredUnit: item.unit,
        quantity: convertedQuantity,
        productName,
        unit: productUnit,
        itemUnitCost: Number(product.unitCost) || 0
      };
    });

    const now = new Date().toISOString();
    const packageRef = db.collection("giftPackages").doc();
    const nameKeyRef = db.collection("giftPackageNameKeys")
      .doc(packageNameKey(packageName));
    const historyRef = db.collection("giftPackageHistory").doc();
    const actorUid = clean(req.user?.uid);
    const actorRole = clean(req.user?.role);

    if (!actorUid || actorRole !== "owner") {
      return res.status(403).json({
        success: false,
        error: "Gift Package መፍጠር Owner ብቻ ይችላል።"
      });
    }

    await db.runTransaction(async transaction => {
      const existingKey = await transaction.get(nameKeyRef);

      if (existingKey.exists) {
        fail("ይህ Package Name ቀድሞ ተመዝግቧል።", 409);
      }

      transaction.create(packageRef, {
        packageName,
        description,
        category,
        defaultSalePrice,
        components: verifiedComponents,
        preparedStock: 0,
        reservedQuantity: 0,
        status: "active",
        createdAt: now,
        updatedAt: now
      });

      transaction.create(nameKeyRef, {
        packageId: packageRef.id,
        packageName,
        createdAt: now
      });

      transaction.create(historyRef, {
        packageId: packageRef.id,
        packageName,
        eventType: "created",
        eventAt: now,
        actorUid,
        actorRole
      });

      activityAudit.writeInTransaction(transaction, {
        actor: { uid: actorUid, role: actorRole },
        eventType: "gift-package.created",
        module: "gift-packages",
        recordId: packageRef.id,
        metadata: { packageName }
      });
    });

    return res.status(201).json({
      success: true,
      message: "Package Definition ተፈጥሯል።",
      package: {
        id: packageRef.id,
        packageName,
        description,
        category,
        defaultSalePrice,
        components: verifiedComponents,
        preparedStock: 0,
        status: "active",
        createdAt: now
      }
    });
  } catch (error) {
    console.error("Gift Package CREATE Error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode
        ? error.message
        : "Package መፍጠር አልተቻለም።"
    });
  }
});

module.exports = router;
