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
const { allocateAvailableFIFO } = require("./fifo-engine");
const {
  normalizePricingConfig,
  calculatePricing,
  roundMoney
} = require("./pricing-engine");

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
async function safeCatalogItem(doc, pricingConfig, includeStatus = false) {
  const data = doc.data() || {};
  const item = {
    id: doc.id,
    packageName: clean(data.packageName),
    description: clean(data.description),
    category: clean(data.category),
    photoUrl: clean(data.photoUrl),
    temporaryPrice: null,
    finalPrice: null,
    priceStage: "unavailable"
  };

  if (includeStatus) item.status = clean(data.status);

  try {
    const preparedStock = Number(data.preparedStock ?? 0);
    const packageReserved = Number(data.reservedQuantity);

    if (
      !Number.isSafeInteger(preparedStock) ||
      preparedStock < 0 ||
      !Object.prototype.hasOwnProperty.call(data, "reservedQuantity") ||
      !Number.isSafeInteger(packageReserved) ||
      packageReserved < 0 ||
      packageReserved > preparedStock
    ) {
      throw new Error("INVALID_PACKAGE_STOCK");
    }

    // Staff catalog stock visibility only; never expose these fields publicly.
    if (includeStatus) {
      item.preparedStock = preparedStock;
      item.reservedQuantity = packageReserved;
      item.availablePreparedStock = preparedStock - packageReserved;
    }

    // Validate package batch totals against aggregate package stock.
    const packageBatchSnap = await db.collection("giftPackageBatches")
      .where("packageId", "==", doc.id)
      .get();

    const seenPackageBatches = new Set();
    let packageBatchStock = 0;
    let packageBatchReserved = 0;

    const packageBatches = packageBatchSnap.docs.map(batchDoc => {
      const batch = batchDoc.data() || {};
      const batchId = clean(batch.batchId);
      const available = Number(batch.availableQuantity);
      const reserved = Number(batch.reservedQuantity);
      const unitCost = Number(batch.unitCost);

      if (
        !batchId ||
        batchId !== batchDoc.id ||
        seenPackageBatches.has(batchId) ||
        batch.unit !== "pcs" ||
        !Number.isSafeInteger(available) ||
        available < 0 ||
        !Object.prototype.hasOwnProperty.call(batch, "reservedQuantity") ||
        !Number.isSafeInteger(reserved) ||
        reserved < 0 ||
        reserved > available ||
        !Number.isFinite(unitCost) ||
        unitCost <= 0
      ) {
        throw new Error("INVALID_PACKAGE_FIFO_BATCH");
      }

      seenPackageBatches.add(batchId);
      packageBatchStock += available;
      packageBatchReserved += reserved;
      return { ...batch, id: batchDoc.id, batchId };
    });

    if (
      !Number.isSafeInteger(packageBatchStock) ||
      packageBatchStock !== preparedStock ||
      !Number.isSafeInteger(packageBatchReserved) ||
      packageBatchReserved !== packageReserved
    ) {
      throw new Error("PACKAGE_BATCH_TOTAL_MISMATCH");
    }

    // Once assembled, price only from the available assembled FIFO batches.
    // Never fall back to temporary component pricing after assembly.
    if (preparedStock > 0) {
      packageBatches.sort((a, b) => {
        const dateCompare = String(a.assemblyDate || "")
          .localeCompare(String(b.assemblyDate || ""));
        return dateCompare || a.batchId.localeCompare(b.batchId);
      });

      const fifo = allocateAvailableFIFO(packageBatches, 1);
      const pricing = calculatePricing(
        roundMoney(fifo.totalCost),
        pricingConfig,
        { productId: doc.id }
      );

      item.finalPrice = roundMoney(pricing.finalPrice);
      item.priceStage = "assembled";
      return item;
    }

    // Before assembly, calculate a temporary price from current component costs.
    const components = data.components;
    if (!Array.isArray(components) || components.length === 0) {
      throw new Error("PACKAGE_COMPONENTS_MISSING");
    }

    let totalComponentCost = 0;

    for (const component of components) {
      const itemId = clean(component?.itemId);
      const itemType = clean(component?.itemType);
      const quantity = Number(component?.quantity);

      if (
        !itemId ||
        !["resaleProduct", "selfProduct"].includes(itemType) ||
        !Number.isFinite(quantity) ||
        quantity <= 0
      ) {
        throw new Error("INVALID_PACKAGE_COMPONENT");
      }

      const collection = itemType === "resaleProduct"
        ? "resaleProducts"
        : "selfProducts";

      const productSnap = await db.collection(collection).doc(itemId).get();
      if (!productSnap.exists) throw new Error("COMPONENT_PRODUCT_MISSING");

      const product = productSnap.data() || {};
      let componentCost = 0;

      if (itemType === "resaleProduct") {
        if (
          clean(product.status) !== "active" ||
          clean(component.unit) !== "pcs"
        ) {
          throw new Error("INVALID_RESALE_COMPONENT");
        }

        const productStock = Number(product.stock);
        const productReserved = Number(product.reservedQuantity);

        if (
          !Number.isSafeInteger(productStock) ||
          productStock < 0 ||
          !Object.prototype.hasOwnProperty.call(product, "reservedQuantity") ||
          !Number.isSafeInteger(productReserved) ||
          productReserved < 0 ||
          productReserved > productStock
        ) {
          throw new Error("INVALID_RESALE_PRODUCT_STOCK");
        }

        const batchSnap = await db.collection("resaleBatches")
          .where("productId", "==", itemId)
          .get();

        const seen = new Set();
        let batchStock = 0;
        let batchReserved = 0;

        const batches = batchSnap.docs.map(batchDoc => {
          const batch = batchDoc.data() || {};
          const batchId = clean(batch.batchId);
          const available = Number(batch.availableQuantity);
          const reserved = Number(batch.reservedQuantity);
          const unitCost = Number(batch.unitCost);

          if (
            !batchId ||
            batchId !== batchDoc.id ||
            seen.has(batchId) ||
            batch.unit !== "pcs" ||
            !Number.isSafeInteger(available) ||
            available < 0 ||
            !Object.prototype.hasOwnProperty.call(batch, "reservedQuantity") ||
            !Number.isSafeInteger(reserved) ||
            reserved < 0 ||
            reserved > available ||
            !Number.isFinite(unitCost) ||
            unitCost <= 0
          ) {
            throw new Error("INVALID_RESALE_FIFO_BATCH");
          }

          seen.add(batchId);
          batchStock += available;
          batchReserved += reserved;
          return { ...batch, id: batchDoc.id, batchId };
        });

        if (
          !Number.isSafeInteger(batchStock) ||
          batchStock !== productStock ||
          !Number.isSafeInteger(batchReserved) ||
          batchReserved !== productReserved
        ) {
          throw new Error("RESALE_BATCH_TOTAL_MISMATCH");
        }

        batches.sort((a, b) => {
          const dateCompare = String(a.purchaseDate || "")
            .localeCompare(String(b.purchaseDate || ""));
          return dateCompare || a.batchId.localeCompare(b.batchId);
        });

        const fifo = allocateAvailableFIFO(batches, quantity);
        componentCost = fifo.totalCost;
      } else {
        const currentUnit = normalizeUnit(product.unit || "pcs");

        if (
          !currentUnit ||
          !getUnitFamily(currentUnit) ||
          !isCompatible(component.unit, currentUnit)
        ) {
          throw new Error("INVALID_SELF_PRODUCT_UNIT");
        }

        const required = convert(quantity, component.unit, currentUnit);
        const stock = Number(product.stock ?? 0);
        const unitCost = Number(product.unitCost ?? 0);

        if (
          !Number.isFinite(required) ||
          required <= 0 ||
          !Number.isFinite(stock) ||
          stock < 0 ||
          !Number.isFinite(unitCost) ||
          unitCost <= 0 ||
          required > stock
        ) {
          throw new Error("INVALID_SELF_PRODUCT_STOCK_OR_COST");
        }

        componentCost = roundMoney(required * unitCost);
      }

      if (!Number.isFinite(componentCost) || componentCost <= 0) {
        throw new Error("INVALID_COMPONENT_FIFO_COST");
      }

      totalComponentCost += componentCost;
    }

    totalComponentCost = roundMoney(totalComponentCost);
    if (!Number.isFinite(totalComponentCost) || totalComponentCost <= 0) {
      throw new Error("INVALID_PACKAGE_COMPONENT_COST");
    }

    const pricing = calculatePricing(
      totalComponentCost,
      pricingConfig,
      { productId: doc.id }
    );

    item.temporaryPrice = roundMoney(pricing.finalPrice);
    item.priceStage = "pre-assembly";
    return item;
  } catch (error) {
    console.warn("Gift Package Catalog Price Unavailable:", doc.id, error.message);
    return item;
  }
}

/* PUBLIC CATALOG — ACTIVE PACKAGES ONLY */
router.get("/public/gift-packages", async (req, res) => {
  try {
    const snapshot = await db
      .collection("giftPackages")
      .orderBy("createdAt", "desc")
      .limit(200)
      .get();

    const configSnap = await db.collection("pricingSettings").doc("current").get();
    const pricingConfig = normalizePricingConfig(
      configSnap.exists ? configSnap.data() : undefined
    );

    const activeDocs = snapshot.docs.filter(
      doc => clean(doc.data()?.status) === "active"
    );
    const packages = await Promise.all(
      activeDocs.map(doc => safeCatalogItem(doc, pricingConfig))
    );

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

    const configSnap = await db.collection("pricingSettings").doc("current").get();
    const pricingConfig = normalizePricingConfig(
      configSnap.exists ? configSnap.data() : undefined
    );

    const packages = await Promise.all(
      snapshot.docs.map(doc => safeCatalogItem(doc, pricingConfig, true))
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

/* SAFE EDIT DATA — OWNER ONLY */
router.get("/gift-packages/:id/edit-data", async (req, res) => {
  const actorUid = clean(req.user?.uid);
  const actorRole = clean(req.user?.role);

  if (!actorUid || actorRole !== "owner") {
    return res.status(403).json({
      success: false,
      error: "Package Edit Data Owner ብቻ ማየት ይችላል።"
    });
  }

  try {
    const id = clean(req.params.id);
    if (!id) fail("Package ID ያስፈልጋል።");

    const snap = await db.collection("giftPackages").doc(id).get();
    if (!snap.exists) fail("Package አልተገኘም።", 404);

    const data = snap.data() || {};
    const components = Array.isArray(data.components)
      ? data.components.map(item => ({
          itemType: clean(item.itemType),
          itemId: clean(item.itemId),
          quantity: Number(item.quantity),
          unit: clean(item.unit || "pcs"),
          productName: clean(item.productName)
        }))
      : [];

    return res.json({
      success: true,
      package: {
        id: snap.id,
        packageName: clean(data.packageName),
        description: clean(data.description),
        category: clean(data.category),
        photoUrl: clean(data.photoUrl),
        status: clean(data.status || "active"),
        components
      }
    });
  } catch (error) {
    console.error("Gift Package EDIT DATA Error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode ? error.message : "Package Edit Data ማምጣት አልተቻለም።"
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
      "photoUrl",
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
    const photoUrl = clean(body.photoUrl);
    if (description.length > 2000 || category.length > 80 || photoUrl.length > 2048) {
      return res.status(400).json({
        success: false,
        error: "Description፣ Category ወይም Photo URL ከተፈቀደው ርዝመት በላይ ነው።"
      });
    }
    if (photoUrl) {
      try {
        const parsedPhotoUrl = new URL(photoUrl);
        if (parsedPhotoUrl.protocol !== "https:" || parsedPhotoUrl.username || parsedPhotoUrl.password) {
          throw new Error("INVALID_PHOTO_URL");
        }
      } catch {
        return res.status(400).json({
          success: false,
          error: "Photo URL ትክክለኛ HTTPS URL መሆን አለበት።"
        });
      }
    }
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
        photoUrl,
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


/* EDIT GIFT PACKAGE — OWNER ONLY */
router.patch("/gift-packages/:id", async (req, res) => {
  const actorUid = clean(req.user?.uid);
  const actorRole = clean(req.user?.role);

  if (!actorUid || actorRole !== "owner") {
    return res.status(403).json({
      success: false,
      error: "Gift Package ማሻሻል Owner ብቻ ይችላል።"
    });
  }

  try {
    const id = clean(req.params.id);
    const body = req.body;

    if (!id || !body || typeof body !== "object" || Array.isArray(body)) {
      fail("Package ID እና ትክክለኛ Request Body ያስፈልጋሉ።");
    }

    const allowed = ["packageName", "description", "category", "photoUrl", "components"];
    const unexpected = Object.keys(body).filter(key => !allowed.includes(key));
    if (unexpected.length) fail("ያልተፈቀዱ የRequest መስኮች ተልከዋል።");

    if (!Object.keys(body).length) fail("የሚቀየር መረጃ ያስፈልጋል።");

    const updates = {};
    if (Object.prototype.hasOwnProperty.call(body, "packageName")) {
      const value = clean(body.packageName);
      if (!value || value.length > 120) fail("Package Name ከ1 እስከ 120 ቁምፊ መሆን አለበት።");
      updates.packageName = value;
    }
    if (Object.prototype.hasOwnProperty.call(body, "description")) {
      const value = clean(body.description);
      if (value.length > 2000) fail("Description ከ2000 ቁምፊ መብለጥ የለበትም።");
      updates.description = value;
    }
    if (Object.prototype.hasOwnProperty.call(body, "category")) {
      const value = clean(body.category);
      if (value.length > 80) fail("Category ከ80 ቁምፊ መብለጥ የለበትም።");
      updates.category = value;
    }
    if (Object.prototype.hasOwnProperty.call(body, "photoUrl")) {
      const value = clean(body.photoUrl);
      if (value.length > 2048) fail("Photo URL ከ2048 ቁምፊ መብለጥ የለበትም።");
      if (value) {
        let parsed;
        try { parsed = new URL(value); } catch { fail("Photo URL ትክክለኛ HTTPS URL መሆን አለበት።"); }
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
          fail("Photo URL ትክክለኛ HTTPS URL መሆን አለበት።");
        }
      }
      updates.photoUrl = value;
    }

    let verifiedComponents;
    if (Object.prototype.hasOwnProperty.call(body, "components")) {
      if (!Array.isArray(body.components) || body.components.length < 1 || body.components.length > 100) {
        fail("Components ከ1 እስከ 100 መሆን አለባቸው።");
      }

      const components = body.components.map((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          fail(`Component ${index + 1} ትክክለኛ Object መሆን አለበት።`);
        }
        const extra = Object.keys(item).filter(key =>
          !["itemType", "itemId", "quantity", "unit"].includes(key)
        );
        if (extra.length) fail(`Component ${index + 1} ያልተፈቀዱ መስኮች አሉት።`);

        const itemType = clean(item.itemType);
        const itemId = clean(item.itemId);
        const quantity = positiveNumber(item.quantity, `Component ${index + 1} Quantity`);
        const unit = normalizeUnit(item.unit || "pcs");

        if (!["resaleProduct", "selfProduct"].includes(itemType) || !itemId) {
          fail(`Component ${index + 1} Product መረጃ ልክ አይደለም።`);
        }
        if (!unit || !getUnitFamily(unit)) fail(`Component ${index + 1} Unit ልክ አይደለም።`);
        return { itemType, itemId, quantity, unit };
      });

      const unique = new Set(components.map(x => x.itemType + ":" + x.itemId));
      if (unique.size !== components.length) fail("ተመሳሳይ Product ከአንድ ጊዜ በላይ ተደግሟል።");

      const refs = components.map(item =>
        item.itemType === "resaleProduct"
          ? db.collection("resaleProducts").doc(item.itemId)
          : db.collection("selfProducts").doc(item.itemId)
      );
      const snapshots = await Promise.all(refs.map(ref => ref.get()));

      verifiedComponents = components.map((item, index) => {
        const snap = snapshots[index];
        if (!snap.exists) fail(`Component Product አልተገኘም: ${item.itemId}`, 404);

        const product = snap.data() || {};
        const productName = clean(product.productName);
        if (!productName) fail(`Component Product Name አልተገኘም: ${item.itemId}`);

        const productUnit = normalizeUnit(
          item.itemType === "resaleProduct" ? "pcs" : product.unit || "pcs"
        );
        if (!productUnit || !getUnitFamily(productUnit) || !isCompatible(item.unit, productUnit)) {
          fail(`Component ${productName} Unit ከProduct Unit ጋር አይጣጣምም።`);
        }

        let convertedQuantity;
        try {
          convertedQuantity = convert(item.quantity, item.unit, productUnit);
        } catch {
          fail(`Component ${productName} Unit Conversion አልተሳካም።`);
        }
        if (!Number.isFinite(convertedQuantity) || convertedQuantity <= 0) {
          fail(`Component ${productName} Quantity ልክ አይደለም።`);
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
      updates.components = verifiedComponents;
    }

    const packageRef = db.collection("giftPackages").doc(id);
    const historyRef = db.collection("giftPackageHistory").doc();
    const now = new Date().toISOString();
    const changedFields = Object.keys(updates);

    await db.runTransaction(async transaction => {
      const packageSnap = await transaction.get(packageRef);
      if (!packageSnap.exists) fail("Package አልተገኘም።", 404);

      const current = packageSnap.data() || {};
      const oldName = clean(current.packageName);
      const newName = updates.packageName || oldName;
      if (!oldName) fail("የቀድሞ Package Name አልተረጋገጠም።", 409);

      const oldKeyRef = db.collection("giftPackageNameKeys").doc(packageNameKey(oldName));
      const newKeyRef = db.collection("giftPackageNameKeys").doc(packageNameKey(newName));

      const oldKeySnap = await transaction.get(oldKeyRef);
      if (!oldKeySnap.exists || clean(oldKeySnap.data()?.packageId) !== id) {
        fail("Package Name Key አልተረጋገጠም።", 409);
      }

      const sameKey = oldKeyRef.id === newKeyRef.id;
      const newKeySnap = sameKey ? oldKeySnap : await transaction.get(newKeyRef);
      if (!sameKey && newKeySnap.exists) {
        fail("ይህ Package Name ቀድሞ ተመዝግቧል።", 409);
      }

      if (Object.prototype.hasOwnProperty.call(updates, "components")) {
        const preparedStock = Number(current.preparedStock ?? 0);
        const reservedQuantity = Number(current.reservedQuantity);

        if (
          !Number.isSafeInteger(preparedStock) || preparedStock !== 0 ||
          !Object.prototype.hasOwnProperty.call(current, "reservedQuantity") ||
          !Number.isSafeInteger(reservedQuantity) || reservedQuantity !== 0
        ) {
          fail("Stock ወይም Reservation ካለ Components ማሻሻል አይቻልም።", 409);
        }

        const batchQuery = db.collection("giftPackageBatches").where("packageId", "==", id);
        const assemblyQuery = db.collection("giftPackageAssemblies").where("packageId", "==", id);
        const saleQuery = db.collection("giftPackageSales").where("packageId", "==", id);

        const [batches, assemblies, sales] = await Promise.all([
          transaction.get(batchQuery),
          transaction.get(assemblyQuery),
          transaction.get(saleQuery)
        ]);

        if (!batches.empty || !assemblies.empty || !sales.empty) {
          fail("Assembly፣ Batch ወይም Sale History ካለ Components መቀየር አይቻልም።", 409);
        }
      }

      // All transaction reads are complete before writes.
      if (sameKey) {
        transaction.update(oldKeyRef, { packageName: newName, updatedAt: now });
      } else {
        transaction.create(newKeyRef, {
          packageId: id,
          packageName: newName,
          createdAt: now
        });
        transaction.delete(oldKeyRef);
      }

      transaction.update(packageRef, { ...updates, updatedAt: now });

      transaction.create(historyRef, {
        packageId: id,
        packageName: newName,
        eventType: "updated",
        changedFields,
        eventAt: now,
        actorUid,
        actorRole
      });

      activityAudit.writeInTransaction(transaction, {
        actor: { uid: actorUid, role: actorRole },
        eventType: "gift-package.updated",
        module: "gift-packages",
        recordId: id,
        metadata: { packageName: newName, changedFields }
      });
    });

    return res.json({ success: true, id, message: "Gift Package ተሻሽሏል።" });
  } catch (error) {
    console.error("Gift Package EDIT Error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode ? error.message : "Gift Package ማሻሻል አልተቻለም።"
    });
  }
});

/* ACTIVATE / DEACTIVATE PACKAGE — OWNER ONLY */
router.patch("/gift-packages/:id/status", async (req, res) => {
  const actorUid = clean(req.user?.uid);
  const actorRole = clean(req.user?.role);
  if (!actorUid || actorRole !== "owner") {
    return res.status(403).json({ success: false, error: "Package Status መቀየር Owner ብቻ ይችላል።" });
  }

  try {
    const id = clean(req.params.id);
    const status = clean(req.body?.status);
    if (!id || !["active", "inactive"].includes(status)) {
      fail("Package ID እና active/inactive Status ያስፈልጋሉ።");
    }

    const packageRef = db.collection("giftPackages").doc(id);
    const historyRef = db.collection("giftPackageHistory").doc();
    const now = new Date().toISOString();

    await db.runTransaction(async transaction => {
      const snap = await transaction.get(packageRef);
      if (!snap.exists) fail("Package አልተገኘም።", 404);

      const packageName = clean(snap.data()?.packageName);
      transaction.update(packageRef, { status, updatedAt: now });
      transaction.create(historyRef, {
        packageId: id,
        packageName,
        eventType: "status_changed",
        status,
        eventAt: now,
        actorUid,
        actorRole
      });

      activityAudit.writeInTransaction(transaction, {
        actor: { uid: actorUid, role: actorRole },
        eventType: "gift-package.status-changed",
        module: "gift-packages",
        recordId: id,
        metadata: { packageName, status }
      });
    });

    return res.json({ success: true, id, status });
  } catch (error) {
    console.error("Gift Package STATUS Error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode ? error.message : "Package Status መቀየር አልተቻለም።"
    });
  }
});


module.exports = router;
