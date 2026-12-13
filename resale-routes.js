"use strict";

const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const { db } = require("./firebase");
const path = require("path");
const fs = require("fs");
const { handleSupplierReceiptUpload } = require("./suppliers-routes");
const { allocateFIFO, allocateAvailableFIFO } = require("./fifo-engine");
const { calculatePricing, normalizePricingConfig, roundMoney } = require("./pricing-engine");
const { moveResaleHistoryToUniversalTrash } = require("./trash-helper");

/* =========================================================
   YamGiftET AI v2 — BUY & RESELL API
   Separate inventory from self-made products.
   Canonical stock unit: pcs.
   ========================================================= */

function clean(value) {
    return String(value ?? "").trim();
}

function positiveInteger(value, field) {
    if (
        typeof value === "boolean" ||
        value === null ||
        value === undefined ||
        (typeof value === "string" && value.trim() === "")
    ) {
        const error = new Error(`${field} ከ0 በላይ የሆነ ሙሉ ቁጥር መሆን አለበት።`);
        error.statusCode = 400;
        throw error;
    }

    const n = Number(value);

    if (!Number.isSafeInteger(n) || n <= 0) {
        const error = new Error(`${field} ከ0 በላይ የሆነ ሙሉ ቁጥር መሆን አለበት።`);
        error.statusCode = 400;
        throw error;
    }

    return n;
}

/* CREATE RESALE PRODUCT */
router.post("/resale-products", async (req, res) => {
    try {
        const body = req.body;
        if (body === null || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                error: "Request Body ትክክለኛ Object መሆን አለበት።"
            });
        }

        const allowedFields = ["productName", "category", "description", "packSize"];
        const unexpectedFields = Object.keys(body).filter(
            field => !allowedFields.includes(field)
        );

        if (unexpectedFields.length) {
            return res.status(400).json({
                success: false,
                error: "ያልተፈቀዱ የRequest መስኮች ተልከዋል።",
                fields: unexpectedFields
            });
        }

        const productName = clean(body.productName);
        const category = clean(body.category);
        const description = clean(body.description);
        const packSize = positiveInteger(body.packSize, "Pack Size");

        if (!productName) {
            return res.status(400).json({
                success: false,
                error: "የResale ምርት ስም ያስፈልጋል።"
            });
        }

        const now = new Date().toISOString();

        const product = {
            productName,
            category,
            description,
            unit: "pcs",
            packSize,
            stock: 0,
    reservedQuantity: 0,
            unitCost: 0,
            sellPrice: 0,
            status: "active",
            createdAt: now,
            updatedAt: now
        };

        const normalizedName = productName
            .normalize("NFKC")
            .replace(/\s+/g, " ")
            .toLowerCase();

        const nameKey = crypto
            .createHash("sha256")
            .update(normalizedName, "utf8")
            .digest("hex");

        const productRef = db.collection("resaleProducts").doc();
        const nameKeyRef = db.collection("resaleProductNameKeys").doc(nameKey);

        await db.runTransaction(async transaction => {
            const existingNameKey = await transaction.get(nameKeyRef);

            if (existingNameKey.exists) {
                const error = new Error("ይህ የResale ምርት ስም ቀድሞ አለ።");
                error.statusCode = 409;
                throw error;
            }

            transaction.create(productRef, product);
            transaction.create(nameKeyRef, {
                productId: productRef.id,
                productName,
                normalizedName,
                createdAt: now
            });
        });

        return res.status(201).json({
            success: true,
            product: {
                id: productRef.id,
                ...product
            }
        });
    } catch (error) {
        console.error("Resale Product CREATE Error:", error);

        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.statusCode
                ? error.message
                : "Resale ምርቱን መፍጠር አልተቻለም።"
        });
    }
});


/* LIST RESALE PRODUCTS */
router.get("/resale-products", async (req, res) => {
    try {
        const [snapshot, pricingConfigSnap] = await Promise.all([
            db.collection("resaleProducts").orderBy("createdAt", "desc").get(),
            db.collection("pricingSettings").doc("current").get()
        ]);

        const pricingConfig = normalizePricingConfig(
            pricingConfigSnap.exists ? pricingConfigSnap.data() : undefined
        );

        const products = snapshot.docs.map(doc => {
            const product = doc.data() || {};
            const unitCost = Number(product.unitCost);
            let calculatedSellPrice = null;

            if (Number.isFinite(unitCost) && unitCost > 0) {
                calculatedSellPrice = calculatePricing(
                    unitCost,
                    pricingConfig,
                    { productId: doc.id }
                ).finalPrice;
            }

            return {
                ...product,
                id: doc.id,
                calculatedSellPrice
            };
        });

        return res.json({
            success: true,
            count: products.length,
            products
        });
    } catch (error) {
        console.error("Resale Products GET Error:", error);
        return res.status(500).json({
            success: false,
            error: "የResale ምርቶችን ማምጣት አልተቻለም።"
        });
    }
});

/* GET ONE RESALE PRODUCT */
router.get("/resale-products/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);
        if (!id) {
            return res.status(400).json({
                success: false,
                error: "የምርት ID ያስፈልጋል።"
            });
        }

        const doc = await db.collection("resaleProducts").doc(id).get();
        if (!doc.exists) {
            return res.status(404).json({
                success: false,
                error: "የResale ምርቱ አልተገኘም።"
            });
        }

        return res.json({
            success: true,
            product: {
                ...doc.data(),
                id: doc.id
            }
        });
    } catch (error) {
        console.error("Resale Product GET Error:", error);
        return res.status(500).json({
            success: false,
            error: "የResale ምርቱን ማምጣት አልተቻለም።"
        });
    }
});



/* UPDATE RESALE PRODUCT */
router.patch("/resale-products/:id", async (req, res) => {
    try {
        const body = req.body;

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                error: "Request Body ትክክለኛ Object መሆን አለበት።"
            });
        }

        const allowedFields = [
            "productName",
            "category",
            "description",
            "packSize"
        ];

        const unexpectedFields = Object.keys(body).filter(
            field => !allowedFields.includes(field)
        );

        if (unexpectedFields.length) {
            return res.status(400).json({
                success: false,
                error: "ያልተፈቀዱ የRequest መስኮች ተልከዋል።",
                fields: unexpectedFields
            });
        }

        if (Object.keys(body).length === 0) {
            return res.status(400).json({
                success: false,
                error: "ለማዘመን ቢያንስ አንድ መስክ ያስፈልጋል።"
            });
        }

        const id = clean(req.params.id);
        if (!id) {
            return res.status(400).json({
                success: false,
                error: "የምርት ID ያስፈልጋል።"
            });
        }

        const hasName = Object.prototype.hasOwnProperty.call(body, "productName");
        const hasCategory = Object.prototype.hasOwnProperty.call(body, "category");
        const hasDescription = Object.prototype.hasOwnProperty.call(body, "description");
        const hasPackSize = Object.prototype.hasOwnProperty.call(body, "packSize");

        const productName = hasName ? clean(body.productName) : undefined;
        const category = hasCategory ? clean(body.category) : undefined;
        const description = hasDescription ? clean(body.description) : undefined;
        const packSize = hasPackSize
            ? positiveInteger(body.packSize, "Pack Size")
            : undefined;

        if (hasName && !productName) {
            return res.status(400).json({
                success: false,
                error: "የResale ምርት ስም ባዶ መሆን አይችልም።"
            });
        }

        const productRef = db.collection("resaleProducts").doc(id);
        const now = new Date().toISOString();

        const updatedProduct = await db.runTransaction(async transaction => {
            const productSnap = await transaction.get(productRef);

            if (!productSnap.exists) {
                const error = new Error("የResale ምርቱ አልተገኘም።");
                error.statusCode = 404;
                throw error;
            }

            const current = productSnap.data() || {};
            const oldStock = Number(current.stock ?? 0);

            if (!Number.isSafeInteger(oldStock) || oldStock < 0) {
                const error = new Error("የResale Stock መረጃ ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            if (
                hasPackSize &&
                packSize !== Number(current.packSize) &&
                oldStock !== 0
            ) {
                const error = new Error(
                    "Stock ዜሮ ሳይሆን Pack Size መቀየር አይቻልም።"
                );
                error.statusCode = 409;
                throw error;
            }

            if (hasName) {
          const oldName = clean(current.productName);
          const normalize = value => value
            .normalize("NFKC")
            .replace(/\s+/g, " ")
            .toLowerCase();

          const newNormalized = normalize(productName);
          const oldNormalized = oldName ? normalize(oldName) : null;

          const makeKey = value => crypto
            .createHash("sha256")
            .update(value, "utf8")
            .digest("hex");

          const newKeyRef = db.collection("resaleProductNameKeys")
            .doc(makeKey(newNormalized));

          const oldKeyRef = oldNormalized
            ? db.collection("resaleProductNameKeys").doc(makeKey(oldNormalized))
            : null;

          const sameKey = Boolean(oldKeyRef && oldKeyRef.id === newKeyRef.id);
          const oldKeySnap = oldKeyRef
            ? await transaction.get(oldKeyRef)
            : null;
          const newKeySnap = sameKey
            ? oldKeySnap
            : await transaction.get(newKeyRef);

          if (
            oldKeySnap &&
            oldKeySnap.exists &&
            clean((oldKeySnap.data() || {}).productId) !== id
          ) {
            const error = new Error("የነባሩ Product Name Key ከምርቱ ጋር አይዛመድም።");
            error.statusCode = 409;
            throw error;
          }

          if (
            newKeySnap.exists &&
            clean((newKeySnap.data() || {}).productId) !== id
          ) {
            const error = new Error("ይህ የResale ምርት ስም ቀድሞ አለ።");
            error.statusCode = 409;
            throw error;
          }

          if (newKeySnap.exists) {
            transaction.update(newKeyRef, {
              productName,
              normalizedName: newNormalized,
              updatedAt: now
            });
          } else {
            transaction.create(newKeyRef, {
              productId: id,
              productName,
              normalizedName: newNormalized,
              createdAt: now
            });
          }

          if (!sameKey && oldKeySnap && oldKeySnap.exists) {
            transaction.delete(oldKeyRef);
          }
        }

        const changes = { updatedAt: now };

            if (hasName) changes.productName = productName;
            if (hasCategory) changes.category = category;
            if (hasDescription) changes.description = description;
            if (hasPackSize) changes.packSize = packSize;
        transaction.update(productRef, changes);

            return {
                ...current,
                ...changes,
                id
            };
        });

        return res.json({
            success: true,
            product: updatedProduct
        });
    } catch (error) {
        console.error("Resale Product UPDATE Error:", error);

        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.statusCode
                ? error.message
                : "የResale ምርቱን ማዘመን አልተቻለም።"
        });
    }
});

/* ACTIVATE / DEACTIVATE RESALE PRODUCT */
router.patch("/resale-products/:id/status", async (req, res) => {
    try {
        const body = req.body;

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                error: "Request Body ትክክለኛ Object መሆን አለበት።"
            });
        }

        const fields = Object.keys(body);
        if (fields.length !== 1 || fields[0] !== "status") {
            return res.status(400).json({
                success: false,
                error: "status ብቻ መላክ ይፈቀዳል።"
            });
        }

        const status = clean(body.status).toLowerCase();

        if (!["active", "inactive"].includes(status)) {
            return res.status(400).json({
                success: false,
                error: "Status active ወይም inactive መሆን አለበት።"
            });
        }

        const id = clean(req.params.id);
        if (!id) {
            return res.status(400).json({
                success: false,
                error: "የምርት ID ያስፈልጋል።"
            });
        }

        const productRef = db.collection("resaleProducts").doc(id);
        const now = new Date().toISOString();

        const product = await db.runTransaction(async transaction => {
            const snap = await transaction.get(productRef);

            if (!snap.exists) {
                const error = new Error("የResale ምርቱ አልተገኘም።");
                error.statusCode = 404;
                throw error;
            }

            transaction.update(productRef, {
                status,
                updatedAt: now
            });

            return {
                ...snap.data(),
                id,
                status,
                updatedAt: now
            };
        });

        return res.json({
            success: true,
            product
        });
    } catch (error) {
        console.error("Resale Product STATUS Error:", error);

        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.statusCode
                ? error.message
                : "የResale ምርት Status መቀየር አልተቻለም።"
        });
    }
});

/* RESALE_PURCHASE_CREATE_V1 */
router.post(
    "/resale-products/:id/purchases",
    handleSupplierReceiptUpload,
    async (req, res) => {
        let receiptSaved = false;

        try {
            const body = req.body || {};

            if (
                body === null ||
                typeof body !== "object" ||
                Array.isArray(body)
            ) {
                return res.status(400).json({
                    success: false,
                    error: "Request Body ትክክለኛ Object መሆን አለበት።"
                });
            }

            const allowedFields = [
                "requestId",
                "enteredQuantity",
                "enteredUnit",
                "enteredUnitCost",
                "purchaseDate",
                "supplierId",
                "supplier",
                "notes",
                "initialPaymentAmount",
                "initialPaymentDate",
                "initialPaymentTime",
                "initialPaymentNotes"
            ];

            const unexpectedFields = Object.keys(body).filter(
                field => !allowedFields.includes(field)
            );

            if (unexpectedFields.length) {
                return res.status(400).json({
                    success: false,
                    error: "ያልተፈቀዱ የRequest መስኮች ተልከዋል።",
                    fields: unexpectedFields
                });
            }

            const requestId = clean(body.requestId);
            const productId = clean(req.params.id);

            if (!requestId || !productId) {
                return res.status(400).json({
                    success: false,
                    error: "Request ID እና Product ID ያስፈልጋሉ።"
                });
            }

            const enteredQuantity = positiveInteger(
                body.enteredQuantity,
                "የግዢ ብዛት"
            );

            const enteredUnit = clean(body.enteredUnit).toLowerCase();

            if (!["pcs", "pack"].includes(enteredUnit)) {
                return res.status(400).json({
                    success: false,
                    error: "የግዢ Unit pcs ወይም pack መሆን አለበት።"
                });
            }

            const enteredUnitCost = Number(body.enteredUnitCost);

            if (
                body.enteredUnitCost === undefined ||
                body.enteredUnitCost === null ||
                String(body.enteredUnitCost).trim() === "" ||
                !Number.isFinite(enteredUnitCost) ||
                enteredUnitCost <= 0
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የአንድ ግዢ Unit ዋጋ ከ0 በላይ መሆን አለበት።"
                });
            }

            const purchaseDate =
                clean(body.purchaseDate) ||
                new Date().toISOString().slice(0, 10);

            const dateMatch = purchaseDate.match(
                /^(\d{4})-(\d{2})-(\d{2})$/
            );

            const dateValue = dateMatch
                ? new Date(Date.UTC(
                    Number(dateMatch[1]),
                    Number(dateMatch[2]) - 1,
                    Number(dateMatch[3])
                ))
                : null;

            if (
                !dateMatch ||
                dateValue.getUTCFullYear() !== Number(dateMatch[1]) ||
                dateValue.getUTCMonth() !== Number(dateMatch[2]) - 1 ||
                dateValue.getUTCDate() !== Number(dateMatch[3])
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የግዢ ቀን ልክ አይደለም።"
                });
            }

            const supplierId = clean(body.supplierId);
            const supplierNameInput = clean(body.supplier);

            const paymentRaw = body.initialPaymentAmount;
            const paymentValue =
                paymentRaw === undefined || paymentRaw === ""
                    ? 0
                    : Number(paymentRaw);

            if (!Number.isFinite(paymentValue) || paymentValue < 0) {
                return res.status(400).json({
                    success: false,
                    error: "የመነሻ ክፍያ መጠን ልክ አይደለም።"
                });
            }

            const initialPaymentAmount = Math.round(
                (paymentValue + Number.EPSILON) * 100
            ) / 100;

            const initialPaymentDate = clean(body.initialPaymentDate);
            const initialPaymentTime = clean(body.initialPaymentTime);

            if (initialPaymentAmount > 0 && !supplierId) {
                return res.status(400).json({
                    success: false,
                    error: "የመነሻ ክፍያ ለመመዝገብ አቅራቢ መምረጥ ያስፈልጋል።"
                });
            }

            if (initialPaymentAmount === 0 && req.file) {
                return res.status(400).json({
                    success: false,
                    error: "የመነሻ ክፍያ ሳይኖር ደረሰኝ ማያያዝ አይቻልም።"
                });
            }

            if (initialPaymentAmount > 0) {
                const paymentDateMatch = initialPaymentDate.match(
                    /^(\d{4})-(\d{2})-(\d{2})$/
                );

                const paymentDateValue = paymentDateMatch
                    ? new Date(Date.UTC(
                        Number(paymentDateMatch[1]),
                        Number(paymentDateMatch[2]) - 1,
                        Number(paymentDateMatch[3])
                    ))
                    : null;

                if (
                    !paymentDateMatch ||
                    paymentDateValue.getUTCFullYear() !== Number(paymentDateMatch[1]) ||
                    paymentDateValue.getUTCMonth() !== Number(paymentDateMatch[2]) - 1 ||
                    paymentDateValue.getUTCDate() !== Number(paymentDateMatch[3]) ||
                    !/^([01]\d|2[0-3]):[0-5]\d$/.test(initialPaymentTime)
                ) {
                    return res.status(400).json({
                        success: false,
                        error: "የመነሻ ክፍያ ቀን ወይም ሰዓት ልክ አይደለም።"
                    });
                }
            }

            if (
                req.file &&
                (!String(req.file.mimetype || "").startsWith("image/") ||
                    req.file.size > 5 * 1024 * 1024)
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የደረሰኝ ፎቶ ልክ አይደለም።"
                });
            }

            const now = new Date().toISOString();
            const productRef = db.collection("resaleProducts").doc(productId);

            const safeRequestId = crypto
                .createHash("sha256")
                .update("RESALE_PURCHASE:" + requestId, "utf8")
                .digest("hex");

            const idempotencyRef = db
                .collection("stockIdempotency")
                .doc(safeRequestId);

            const idempotencyPayload = {
                operation: "RESALE_PURCHASE",
                productId,
                enteredQuantity,
                enteredUnit,
                enteredUnitCost,
                purchaseDate,
                supplierId,
                supplier: supplierNameInput,
                notes: clean(body.notes),
                initialPaymentAmount,
                initialPaymentDate,
                initialPaymentTime,
                initialPaymentNotes: clean(body.initialPaymentNotes)
            };

            const payloadHash = crypto
                .createHash("sha256")
                .update(JSON.stringify(idempotencyPayload), "utf8")
                .digest("hex");

            const supplierRef = supplierId
                ? db.collection("suppliers").doc(supplierId)
                : null;

            const purchaseRef = db.collection("resalePurchases").doc();
            const batchRef = db.collection("resaleBatches").doc();
            const movementRef = db.collection("stockMovements").doc();

            const paymentRef = initialPaymentAmount > 0
                ? db.collection("supplierPayments").doc()
                : null;

            const result = await db.runTransaction(async transaction => {
                const idempotencySnap = await transaction.get(idempotencyRef);
                const productSnap = await transaction.get(productRef);
                const supplierSnap = supplierRef
                    ? await transaction.get(supplierRef)
                    : null;

                if (idempotencySnap.exists) {
                    const previous = idempotencySnap.data() || {};

                    if (previous.payloadHash !== payloadHash && previous.payloadHash !== legacyPayloadHash) {
                        const error = new Error(
                            "ይህ requestId ቀድሞ በተለየ የResale ግዢ መረጃ ተጠቅሟል።"
                        );
                        error.statusCode = 409;
                        throw error;
                    }

                    if (!previous.result) {
                        const error = new Error(
                            "የቀድሞው idempotency result አልተገኘም።"
                        );
                        error.statusCode = 409;
                        throw error;
                    }

                    return {
                        ...previous.result,
                        idempotentReplay: true
                    };
                }

                if (!productSnap.exists) {
                    const error = new Error("የResale ምርቱ አልተገኘም።");
                    error.statusCode = 404;
                    throw error;
                }

                if (supplierRef && !supplierSnap.exists) {
                    const error = new Error("የተመረጠው አቅራቢ አልተገኘም።");
                    error.statusCode = 404;
                    throw error;
                }

                const product = productSnap.data() || {};

                if (product.status !== "active") {
                    const error = new Error("ይህ Resale ምርት ንቁ አይደለም።");
                    error.statusCode = 409;
                    throw error;
                }

                const packSize = positiveInteger(
                    product.packSize,
                    "Product Pack Size"
                );

                const canonicalQuantity = enteredUnit === "pack"
                    ? enteredQuantity * packSize
                    : enteredQuantity;

                if (!Number.isSafeInteger(canonicalQuantity) ||
                    canonicalQuantity <= 0) {
                    const error = new Error("የተቀየረው የpcs ብዛት ከSafe Integer ወሰን ውጭ ነው።");
                    error.statusCode = 400;
                    throw error;
                }

                const purchaseTotal = Math.round(
                    (enteredQuantity * enteredUnitCost + Number.EPSILON) * 100
                ) / 100;

                if (!Number.isFinite(purchaseTotal) || purchaseTotal <= 0) {
                    const error = new Error("የግዢ ጠቅላላ ዋጋ ልክ አይደለም።");
                    error.statusCode = 400;
                    throw error;
                }

                if (initialPaymentAmount > purchaseTotal) {
                    const error = new Error("የመነሻ ክፍያው ከግዢው ጠቅላላ ዋጋ መብለጥ አይችልም።");
                    error.statusCode = 400;
                    throw error;
                }

                const oldStock = Number(product.stock ?? 0);

                if (!Number.isSafeInteger(oldStock) || oldStock < 0) {
                    const error = new Error("የነባሩ Resale Stock መረጃ ልክ አይደለም።");
                    error.statusCode = 409;
                    throw error;
                }

                const newStock = oldStock + canonicalQuantity;

                if (!Number.isSafeInteger(newStock)) {
                    const error = new Error("የResale Stock ድምር ከSafe Integer ወሰን ውጭ ነው።");
                    error.statusCode = 400;
                    throw error;
                }

                const canonicalUnitCost = purchaseTotal / canonicalQuantity;
                const supplierName = supplierSnap
                    ? clean((supplierSnap.data() || {}).name)
                    : supplierNameInput;

                const initialPaymentDue = Math.round(
                    (purchaseTotal - initialPaymentAmount + Number.EPSILON) * 100
                ) / 100;

                const initialPaymentStatus = initialPaymentAmount <= 0
                    ? "unpaid"
                    : initialPaymentDue <= 0
                        ? "paid"
                        : "partial";

                const purchase = {
                    purchaseType: "RESALE",
                    productId,
                    productName: clean(product.productName),
                    enteredQuantity,
                    enteredUnit,
                    enteredUnitCost,
                    quantity: canonicalQuantity,
                    unit: "pcs",
                    unitCost: canonicalUnitCost,
                    totalCost: purchaseTotal,
                    supplier: supplierName,
                    ...(supplierId ? {
                        supplierId,
                        supplierName,
                        supplierPaidAmount: initialPaymentAmount,
                        supplierDueAmount: initialPaymentDue,
                        supplierPaymentStatus: initialPaymentStatus
                    } : {}),
                    purchaseDate,
                    notes: clean(body.notes),
                    createdAt: now,
                    updatedAt: now
                };

                const batch = {
                    batchId: batchRef.id,
                    purchaseId: purchaseRef.id,
                    productId,
                    productName: clean(product.productName),
                    unit: "pcs",
                    originalQuantity: canonicalQuantity,
                    availableQuantity: canonicalQuantity,
                    reservedQuantity: 0,
                    unitCost: canonicalUnitCost,
                    totalCost: purchaseTotal,
                    purchaseDate,
                    status: "available",
                    createdAt: now,
                    updatedAt: now
                };

                const movement = {
                    batchId: batchRef.id,
                    itemType: "resaleProduct",
                    itemId: productId,
                    itemName: clean(product.productName),
                    movementType: "PURCHASE",
                    quantity: canonicalQuantity,
                    unit: "pcs",
                    previousStock: oldStock,
                    remainingStock: newStock,
                    unitCost: canonicalUnitCost,
                    totalValue: purchaseTotal,
                    referenceId: purchaseRef.id,
                    movementDate: purchaseDate,
                    createdAt: now
                };

                const transactionResult = {
                    purchaseId: purchaseRef.id,
                    batchId: batchRef.id,
                    movementId: movementRef.id,
                    initialPaymentId: paymentRef ? paymentRef.id : null,
                    productId,
                    productName: clean(product.productName),
                    previousStock: oldStock,
                    added: canonicalQuantity,
                    remainingStock: newStock,
                    purchase
                };

                transaction.create(purchaseRef, purchase);
                transaction.create(batchRef, batch);
                transaction.create(movementRef, movement);

                transaction.update(productRef, {
                    stock: newStock,
                    unitCost: canonicalUnitCost,
                    updatedAt: now
                });

                if (paymentRef) {
                    transaction.create(paymentRef, {
                        purchaseType: "RESALE",
                        supplierId,
                        supplierName,
                        purchaseId: purchaseRef.id,
                        materialName: clean(product.productName),
                        productId,
                        purchaseTotal,
                        amount: initialPaymentAmount,
                        paymentDate: initialPaymentDate,
                        paymentTime: initialPaymentTime,
                        notes: clean(body.initialPaymentNotes),
                        receiptUrl: req.file
                            ? "/uploads/payment-receipts/" + path.basename(req.file.filename)
                            : "",
                        receiptFileName: req.file ? req.file.filename : "",
                        receiptMimeType: req.file ? req.file.mimetype : "",
                        receiptSize: req.file ? req.file.size : 0,
                        createdAt: now
                    });
                }

                transaction.create(idempotencyRef, {
                    operation: "RESALE_PURCHASE",
                    requestId,
                    payloadHash,
                    result: transactionResult,
                    createdAt: now,
                    updatedAt: now
                });

                return transactionResult;
            });

            if (req.file && !result.idempotentReplay) {
                receiptSaved = true;
            }

            return res.status(201).json({
                success: true,
                message: "የResale ግዢው በAtomic Transaction ተመዝግቦ Stock ተጨምሯል።",
                idempotentReplay: result.idempotentReplay === true,
                initialPaymentId: result.initialPaymentId || null,
                purchase: {
                    id: result.purchaseId,
                    ...result.purchase
                },
                stock: {
                    unit: "pcs",
                    previous: result.previousStock,
                    added: result.added,
                    remaining: result.remainingStock
                }
            });
        } catch (error) {
            console.error("Resale Purchase Error:", error);

            return res.status(error.statusCode || 500).json({
                success: false,
                error: error.statusCode
                    ? error.message
                    : "የResale ግዢን መመዝገብ አልተቻለም።"
            });
        } finally {
            if (!receiptSaved && req.file?.path) {
                try {
                    fs.unlinkSync(req.file.path);
                } catch (cleanupError) {
                    console.error(
                        "Resale Purchase Receipt Cleanup Error:",
                        cleanupError
                    );
                }
            }
        }
    }
);




/* MOVE RESALE PURCHASE HISTORY TO UNIVERSAL TRASH — OWNER ONLY */
router.post("/resale-purchases/:id/trash", async (req, res) => {
    try {
        const result = await moveResaleHistoryToUniversalTrash({
            id: req.params.id,
            recordKind: "purchase",
            actor: { uid: req.user?.uid, role: req.user?.role }
        });
        return res.json(result);
    } catch (error) {
        console.error("Resale Purchase History Trash Error:", error);
        const status = error.message === "RESALE_HISTORY_TRASH_OWNER_ONLY" ? 403
            : error.message?.includes("አልተገኘም") ? 404
            : error.message?.includes("አስቀድሞ") ? 409
            : error.message?.includes("ትክክል") ? 400
            : 500;
        return res.status(status).json({
            success: false,
            error: status === 500 ? "የግዢ ታሪኩን ወደ Trash ማስገባት አልተቻለም።" : error.message
        });
    }
});


/* LIST RESALE PURCHASE HISTORY — READ ONLY */
router.get("/resale-purchases", async (req, res) => {
    try {
        const snapshot = await db.collection("resalePurchases")
            .orderBy("createdAt", "desc")
            .get();

        const purchases = snapshot.docs
            .filter(doc => (doc.data() || {}).historyHidden !== true)
            .map(doc => ({
                ...doc.data(),
                id: doc.id
            }));

        return res.json({
            success: true,
            count: purchases.length,
            purchases
        });
    } catch (error) {
        console.error("Resale Purchase History GET Error:", error);
        return res.status(500).json({
            success: false,
            error: "የResale የግዢ ታሪክን ማምጣት አልተቻለም።"
        });
    }
});


/* LIST PAYMENTS FOR ONE RESALE PURCHASE — READ ONLY */
router.get("/resale-purchases/:id/payments", async (req, res) => {
    try {
        const purchaseId = clean(req.params.id);
        if (!purchaseId) {
            return res.status(400).json({
                success: false,
                error: "የግዢ መለያው ትክክለኛ አይደለም።"
            });
        }

        const purchaseRef = db.collection("resalePurchases").doc(purchaseId);
        const purchaseSnap = await purchaseRef.get();

        if (!purchaseSnap.exists) {
            return res.status(404).json({
                success: false,
                error: "የResale ግዢው አልተገኘም።"
            });
        }

        const snapshot = await db.collection("supplierPayments")
            .where("purchaseId", "==", purchaseId)
            .get();

        const payments = snapshot.docs
            .filter(doc => (doc.data() || {}).purchaseType === "RESALE")
            .map(doc => {
                const payment = doc.data() || {};
                return {
                    id: doc.id,
                    amount: payment.amount,
                    paymentDate: payment.paymentDate || "",
                    paymentTime: payment.paymentTime || "",
                    notes: payment.notes || "",
                    receiptUrl: payment.receiptUrl || "",
                    receiptFileName: payment.receiptFileName || "",
                    createdAt: payment.createdAt || ""
                };
            })
            .sort((a, b) => {
                const aKey = `${a.paymentDate} ${a.paymentTime} ${a.createdAt}`;
                const bKey = `${b.paymentDate} ${b.paymentTime} ${b.createdAt}`;
                return bKey.localeCompare(aKey);
            });

        return res.json({
            success: true,
            purchaseId,
            count: payments.length,
            payments
        });
    } catch (error) {
        console.error("Resale Purchase Payments GET Error:", error);
        return res.status(500).json({
            success: false,
            error: "የግዢውን የክፍያ ታሪክ ማምጣት አልተቻለም።"
        });
    }
});

/* =========================================================
   RESALE SALES — FIFO + ATOMIC STOCK MOVEMENT
   Canonical stock unit: pcs.
   ========================================================= */

router.post("/resale-products/:id/sales", async (req, res) => {
    try {
        const body = req.body;

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                error: "Request Body ትክክለኛ Object መሆን አለበት።"
            });
        }

        const allowedFields = [
            "requestId", "quantity", "salePrice",
            "saleDate", "received", "notes"
        ];

        const unexpectedFields = Object.keys(body).filter(
            field => !allowedFields.includes(field)
        );

        if (unexpectedFields.length) {
            return res.status(400).json({
                success: false,
                error: "ያልተፈቀዱ የሽያጭ Request መስኮች ተልከዋል።",
                fields: unexpectedFields
            });
        }

        const productId = clean(req.params.id);
        const requestId = clean(body.requestId);

        if (!productId || !requestId || requestId.length > 128) {
            return res.status(400).json({
                success: false,
                error: "Product ID እና ትክክለኛ requestId ያስፈልጋሉ።"
            });
        }

        const quantity = positiveInteger(body.quantity, "የሽያጭ ብዛት");

        let legacySalePrice = null;
        let legacyTotalSales = null;

        if (Object.prototype.hasOwnProperty.call(body, "salePrice")) {
            if (
                typeof body.salePrice === "boolean" ||
                body.salePrice === null ||
                body.salePrice === undefined ||
                (typeof body.salePrice === "string" && !body.salePrice.trim())
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የቀድሞ የሽያጭ ጥያቄ ዋጋ መረጃ ልክ አይደለም።"
                });
            }

            const legacyPriceInput = Number(body.salePrice);
            if (!Number.isFinite(legacyPriceInput) || legacyPriceInput <= 0) {
                return res.status(400).json({
                    success: false,
                    error: "የቀድሞ የሽያጭ ዋጋ መረጃ ልክ አይደለም።"
                });
            }

            legacySalePrice = roundMoney(legacyPriceInput);
            legacyTotalSales = roundMoney(quantity * legacySalePrice);

            if (!Number.isFinite(legacyTotalSales) || legacyTotalSales <= 0) {
                return res.status(400).json({
                    success: false,
                    error: "የቀድሞ የሽያጭ ጠቅላላ ዋጋ ልክ አይደለም።"
                });
            }
        }

        const saleDate = body.saleDate === undefined
            ? new Date().toISOString().slice(0, 10)
            : clean(body.saleDate);

        const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(saleDate);
        if (!dateMatch) {
            return res.status(400).json({
                success: false,
                error: "የሽያጭ ቀን YYYY-MM-DD መሆን አለበት።"
            });
        }

        const dateCheck = new Date(Date.UTC(
            Number(dateMatch[1]),
            Number(dateMatch[2]) - 1,
            Number(dateMatch[3])
        ));

        if (
            dateCheck.getUTCFullYear() !== Number(dateMatch[1]) ||
            dateCheck.getUTCMonth() !== Number(dateMatch[2]) - 1 ||
            dateCheck.getUTCDate() !== Number(dateMatch[3])
        ) {
            return res.status(400).json({
                success: false,
                error: "የሽያጭ ቀን ትክክለኛ አይደለም።"
            });
        }

        const notes = clean(body.notes);
        const receivedWasProvided = Object.prototype.hasOwnProperty.call(
            body, "received"
        );

        if (
            receivedWasProvided &&
            (
                typeof body.received === "boolean" ||
                body.received === null ||
                body.received === undefined ||
                (typeof body.received === "string" && !body.received.trim())
            )
        ) {
            return res.status(400).json({
                success: false,
                error: "የተቀበለው ክፍያ ቁጥር መሆን አለበት።"
            });
        }

        const receivedInput = receivedWasProvided ? Number(body.received) : null;

        if (
            receivedWasProvided &&
            (!Number.isFinite(receivedInput) || receivedInput < 0)
        ) {
            return res.status(400).json({
                success: false,
                error: "የተቀበለው ክፍያ ከ0 በታች መሆን አይችልም።"
            });
        }

        const receivedInputRounded = receivedWasProvided
            ? roundMoney(receivedInput)
            : null;

        const now = new Date().toISOString();
        const productRef = db.collection("resaleProducts").doc(productId);

        const safeRequestId = crypto
            .createHash("sha256")
            .update("RESALE_SALE:" + requestId, "utf8")
            .digest("hex");

        const idempotencyRef = db
            .collection("stockIdempotency")
            .doc(safeRequestId);

        const payload = {
            operation: "RESALE_SALE",
            productId,
            quantity,
            saleDate,
            received: receivedWasProvided ? receivedInputRounded : null,
            notes
        };

        const payloadHash = crypto
            .createHash("sha256")
            .update(JSON.stringify(payload), "utf8")
            .digest("hex");

        let legacyPayloadHash = null;
        if (legacySalePrice !== null) {
            const legacyReceived = receivedWasProvided
                ? receivedInputRounded
                : legacyTotalSales;

            const legacyPayload = {
                operation: "RESALE_SALE",
                productId,
                quantity,
                salePrice: legacySalePrice,
                saleDate,
                received: legacyReceived,
                notes
            };

            legacyPayloadHash = crypto
                .createHash("sha256")
                .update(JSON.stringify(legacyPayload), "utf8")
                .digest("hex");
        }

        const saleRef = db.collection("resaleSales").doc();
        const movementRef = db.collection("stockMovements").doc();

        const result = await db.runTransaction(async transaction => {
            const idempotencySnap = await transaction.get(idempotencyRef);
            const productSnap = await transaction.get(productRef);

            if (idempotencySnap.exists) {
                const previous = idempotencySnap.data() || {};

                if (
                    previous.payloadHash !== payloadHash &&
                    previous.payloadHash !== legacyPayloadHash
                ) {
                    const error = new Error(
                        "ይህ requestId ቀድሞ በተለየ የResale ሽያጭ መረጃ ተጠቅሟል።"
                    );
                    error.statusCode = 409;
                    throw error;
                }

                if (!previous.result) {
                    const error = new Error(
                        "የቀድሞው idempotency result አልተገኘም።"
                    );
                    error.statusCode = 409;
                    throw error;
                }

                return {
                    ...previous.result,
                    idempotentReplay: true
                };
            }

            if (!productSnap.exists) {
                const error = new Error("የResale ምርቱ አልተገኘም።");
                error.statusCode = 404;
                throw error;
            }

            const product = productSnap.data() || {};

            if (product.status !== "active") {
                const error = new Error("ይህ Resale ምርት ንቁ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const pricingBaseCost = Number(product.unitCost);
            if (!Number.isFinite(pricingBaseCost) || pricingBaseCost <= 0) {
                const error = new Error("የResale ምርቱ የመጨረሻ የግዢ ወጪ ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const pricingConfigSnap = await transaction.get(
                db.collection("pricingSettings").doc("current")
            );
            const pricingConfig = normalizePricingConfig(
                pricingConfigSnap.exists ? pricingConfigSnap.data() : undefined
            );
            const pricingResult = calculatePricing(
                pricingBaseCost,
                pricingConfig,
                { productId }
            );

            const salePrice = roundMoney(pricingResult.finalPrice);
            const totalSales = roundMoney(quantity * salePrice);

            if (!Number.isFinite(totalSales) || totalSales <= 0) {
                const error = new Error("የተሰላው የሽያጭ ጠቅላላ ዋጋ ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const received = receivedWasProvided
                ? receivedInputRounded
                : totalSales;

            if (!Number.isFinite(received) || received < 0 || received > totalSales) {
                const error = new Error("የተቀበለው ክፍያ ከሽያጩ ጠቅላላ ዋጋ መብለጥ አይችልም።");
                error.statusCode = 400;
                throw error;
            }

            const receivable = roundMoney(totalSales - received);
            if (!Number.isFinite(receivable) || receivable < 0) {
                const error = new Error("የሚቀረው ክፍያ ስሌት ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const oldStock = Number(product.stock ?? 0);
            if (!Number.isSafeInteger(oldStock) || oldStock < 0) {
                const error = new Error("የResale Stock መረጃ ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            if (!Object.prototype.hasOwnProperty.call(product, "reservedQuantity")) {
            const error = new Error("CONFLICT: Product reservedQuantity መስክ አልተመዘገበም።");
            error.statusCode = 409;
            throw error;
        }

        const aggregateReserved = Number(product.reservedQuantity);

        if (
            !Number.isSafeInteger(aggregateReserved) ||
            aggregateReserved < 0 ||
            aggregateReserved > oldStock
        ) {
            const error = new Error("CONFLICT: Product reservedQuantity መረጃ ልክ አይደለም።");
            error.statusCode = 409;
            throw error;
        }

        if (quantity > oldStock) {
                const error = new Error("በቂ Resale Stock የለም።");
                error.statusCode = 409;
                throw error;
            }

            const batchesQuery = db.collection("resaleBatches")
                .where("productId", "==", productId);

            const batchesSnap = await transaction.get(batchesQuery);

            const batches = batchesSnap.docs.map(doc => {
                const data = doc.data() || {};
                return {
                    ...data,
                    id: doc.id,
                    batchId: clean(data.batchId) || doc.id
                };
            });

            let batchStockTotal = 0;
        let batchReservedTotal = 0;

            for (const batch of batches) {
                const available = Number(batch.availableQuantity);

                if (!Number.isSafeInteger(available) || available < 0) {
                    const error = new Error(
                        "የResale Batch availableQuantity መረጃ ልክ አይደለም።"
                    );
                    error.statusCode = 409;
                    throw error;
                }

                if (batch.unit !== "pcs") {
                    const error = new Error(
                        "የResale Batch የStock Unit ከpcs ጋር አይጣጣምም።"
                    );
                    error.statusCode = 409;
                    throw error;
                }

                if (!Object.prototype.hasOwnProperty.call(batch, "reservedQuantity")) {
                const error = new Error("CONFLICT: Resale Batch reservedQuantity መስክ አልተመዘገበም።");
                error.statusCode = 409;
                throw error;
            }

            const batchReserved = Number(batch.reservedQuantity);

            if (
                !Number.isSafeInteger(batchReserved) ||
                batchReserved < 0 ||
                batchReserved > available
            ) {
                const error = new Error("CONFLICT: Resale Batch reservedQuantity መረጃ ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            batchReservedTotal += batchReserved;
            batchStockTotal += available;

            if (
                !Number.isSafeInteger(batchReservedTotal) ||
                !Number.isSafeInteger(batchStockTotal)
            ) {
                const error = new Error("CONFLICT: Resale Batch Stock ድምር Safe Integer ገደብን አልፏል።");
                error.statusCode = 409;
                throw error;
            }
            }

            if (!Number.isSafeInteger(batchStockTotal) || batchStockTotal !== oldStock) {
                const error = new Error(
                    "የProduct Stock እና Batch Stock አይጣጣሙም፤ ሽያጩ ተከልክሏል።"
                );
                error.statusCode = 409;
                throw error;
            }

            if (
            !Number.isSafeInteger(batchReservedTotal) ||
            batchReservedTotal !== aggregateReserved
        ) {
            const error = new Error(
                "የProduct reservedQuantity እና Batch reservedQuantity አይጣጣሙም፤ ሽያጩ ተከልክሏል።"
            );
            error.statusCode = 409;
            throw error;
        }

        batches.sort((a, b) => {
                const dateCompare = String(a.purchaseDate ?? "")
                    .localeCompare(String(b.purchaseDate ?? ""));
                if (dateCompare !== 0) return dateCompare;
                return String(a.batchId).localeCompare(String(b.batchId));
            });

            let fifo;
            try {
                fifo = allocateAvailableFIFO(batches, quantity);
            } catch (fifoError) {
                fifoError.statusCode = fifoError.statusCode || 409;
                throw fifoError;
            }

            const newStock = oldStock - quantity;
            const totalCost = Math.round(
                (fifo.totalCost + Number.EPSILON) * 100
            ) / 100;

            if (!Number.isFinite(totalCost) || totalCost <= 0) {
                const error = new Error("የFIFO Total Cost ከrounding በኋላ ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const totalProfit = Math.round(
                (totalSales - totalCost + Number.EPSILON) * 100
            ) / 100;

            if (!Number.isFinite(totalProfit)) {
                const error = new Error("የResale Total Profit ስሌት ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const weightedUnitCost = totalCost / quantity;

            if (!Number.isFinite(weightedUnitCost) || weightedUnitCost <= 0) {
                const error = new Error("የResale Weighted Unit Cost ስሌት ልክ አይደለም።");
                error.statusCode = 409;
                throw error;
            }

            const batchById = new Map(
                batches.map(batch => [batch.batchId, batch])
            );

            const saleAllocations = fifo.allocations.map(allocation => {
                const batch = batchById.get(allocation.batchId);
                if (!batch) {
                    const error = new Error(
                        "FIFO Batch ማጣቀሻ አልተገኘም።"
                    );
                    error.statusCode = 409;
                    throw error;
                }

                const remainingBatchQuantity =
                    Number(batch.availableQuantity) - allocation.allocatedQuantity;

                if (
                    !Number.isSafeInteger(remainingBatchQuantity) ||
                    remainingBatchQuantity < 0
                ) {
                    const error = new Error(
                        "የBatch Stock ቅነሳ ስሌት ልክ አይደለም።"
                    );
                    error.statusCode = 409;
                    throw error;
                }

                return {
                    batch,
                    allocation,
                    remainingBatchQuantity
                };
            });

            const sale = {
                saleType: "RESALE",
                productId,
                productName: clean(product.productName),
                quantity,
                unit: "pcs",
                salePrice,
                unitCost: weightedUnitCost,
                totalSales,
                totalCost,
                totalProfit,
                received,
                receivable,
                paymentStatus: receivable <= 0
                    ? "paid"
                    : received <= 0
                        ? "unpaid"
                        : "partial",
                saleDate,
                allocations: fifo.allocations.map(allocation => ({
                    batchId: allocation.batchId,
                    allocatedQuantity: allocation.allocatedQuantity,
                    unit: allocation.unit,
                    unitCost: allocation.unitCost,
                    allocationCost: allocation.allocationCost
                })),
                notes,
                createdAt: now,
                updatedAt: now
            };

            const transactionResult = {
                saleId: saleRef.id,
                movementId: movementRef.id,
                productId,
                productName: sale.productName,
                previousStock: oldStock,
                sold: quantity,
                remainingStock: newStock,
                sale
            };

            for (const item of saleAllocations) {
                const batchRef = db.collection("resaleBatches").doc(item.batch.id);

                transaction.update(batchRef, {
                    availableQuantity: item.remainingBatchQuantity,
                    status: item.remainingBatchQuantity === 0 &&
                        Number(item.batch.reservedQuantity ?? 0) === 0
                        ? "depleted"
                        : "available",
                    updatedAt: now
                });
            }

            transaction.create(saleRef, sale);

            transaction.create(movementRef, {
                itemType: "resaleProduct",
                itemId: productId,
                itemName: sale.productName,
                movementType: "SALE",
                quantity,
                unit: "pcs",
                previousStock: oldStock,
                remainingStock: newStock,
                unitCost: weightedUnitCost,
                totalValue: totalCost,
                referenceId: saleRef.id,
                movementDate: saleDate,
                createdAt: now
            });

            transaction.update(productRef, {
                stock: newStock,
                updatedAt: now
            });

            transaction.create(idempotencyRef, {
                operation: "RESALE_SALE",
                requestId,
                payloadHash,
                result: transactionResult,
                createdAt: now,
                updatedAt: now
            });

            return transactionResult;
        });

        return res.status(result.idempotentReplay ? 200 : 201).json({
            success: true,
            message: result.idempotentReplay
                ? "የቀድሞው የResale ሽያጭ ውጤት ተመልሷል።"
                : "የResale ሽያጭ FIFO እና Stock Movement በአንድ Transaction ተመዝግቧል።",
            ...result
        });

    } catch (error) {
        console.error("Resale Sale POST Error:", error);

        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.statusCode
                ? error.message
                : "የResale ሽያጭን መመዝገብ አልተቻለም።"
        });
    }
});



/* MOVE RESALE SALE HISTORY TO UNIVERSAL TRASH — OWNER ONLY */
router.post("/resale-sales/:id/trash", async (req, res) => {
    try {
        const result = await moveResaleHistoryToUniversalTrash({
            id: req.params.id,
            recordKind: "sale",
            actor: { uid: req.user?.uid, role: req.user?.role }
        });
        return res.json(result);
    } catch (error) {
        console.error("Resale Sales History Trash Error:", error);
        const status = error.message === "RESALE_HISTORY_TRASH_OWNER_ONLY" ? 403
            : error.message?.includes("አልተገኘም") ? 404
            : error.message?.includes("አስቀድሞ") ? 409
            : error.message?.includes("ትክክል") ? 400
            : 500;
        return res.status(status).json({
            success: false,
            error: status === 500 ? "የሽያጭ ታሪኩን ወደ Trash ማስገባት አልተቻለም።" : error.message
        });
    }
});


/* LIST RESALE SALES FOR ONE PRODUCT — READ ONLY */
router.get("/resale-products/:id/sales", async (req, res) => {
    try {
        const productId = clean(req.params.id);

        if (!productId) {
            return res.status(400).json({
                success: false,
                error: "Product ID ያስፈልጋል።"
            });
        }

        const snapshot = await db.collection("resaleSales")
            .where("productId", "==", productId)
            .get();

        const sales = snapshot.docs
            .filter(doc => (doc.data() || {}).historyHidden !== true)
            .map(doc => ({
                ...doc.data(),
                id: doc.id
            }));

        sales.sort((a, b) =>
            String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
        );

        return res.json({
            success: true,
            count: sales.length,
            sales
        });

    } catch (error) {
        console.error("Resale Sales History GET Error:", error);

        return res.status(500).json({
            success: false,
            error: "የResale ሽያጭ ታሪክን ማምጣት አልተቻለም።"
        });
    }
});


module.exports = router;
