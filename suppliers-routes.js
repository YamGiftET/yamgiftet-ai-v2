const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { db } = require("./firebase");
const { ensureContact } = require("./contacts-routes");
const { moveToUniversalTrash } = require("./trash-helper");

const router = express.Router();

const supplierPaymentReceiptDir = path.join(
    __dirname,
    "uploads",
    "payment-receipts"
);

if (!fs.existsSync(supplierPaymentReceiptDir)) {
    fs.mkdirSync(supplierPaymentReceiptDir, { recursive: true });
}

const supplierPaymentReceiptUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) =>
            cb(null, supplierPaymentReceiptDir),
        filename: (_req, file, cb) => {
            const ext = path.extname(file.originalname || "").toLowerCase();
            cb(
                null,
                "supplier-payment-" +
                Date.now() +
                "-" +
                Math.random().toString(36).slice(2, 10) +
                ext
            );
        }
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (!String(file.mimetype || "").startsWith("image/")) {
            return cb(new Error("የክፍያ ደረሰኝ ፎቶ ብቻ ይፈቀዳል።"));
        }
        cb(null, true);
    }
});

function handleSupplierReceiptUpload(req, res, next) {
    supplierPaymentReceiptUpload.single("receipt")(req, res, error => {
        if (error) {
            const message = error.code === "LIMIT_FILE_SIZE"
                ? "የደረሰኝ ፎቶው ከ5 MB መብለጥ አይችልም።"
                : error.message || "የደረሰኝ ፎቶውን መቀበል አልተቻለም።";

            return res.status(400).json({
                success: false,
                error: message
            });
        }

        if (!req.file) return next();

        fs.readFile(req.file.path, (readError, buffer) => {
            if (readError) {
                return fs.unlink(req.file.path, () => {
                    return res.status(400).json({
                        success: false,
                        error: "የደረሰኝ ፎቶውን ማረጋገጥ አልተቻለም።"
                    });
                });
            }

            const isJpeg =
                buffer.length >= 3 &&
                buffer[0] === 0xFF &&
                buffer[1] === 0xD8 &&
                buffer[2] === 0xFF;

            const isPng =
                buffer.length >= 8 &&
                buffer.subarray(0, 8).equals(
                    Buffer.from("89504E470D0A1A0A", "hex")
                );

            const isGif =
                buffer.subarray(0, 6).toString("ascii") === "GIF87a" ||
                buffer.subarray(0, 6).toString("ascii") === "GIF89a";

            const isWebp =
                buffer.length >= 12 &&
                buffer.toString("ascii", 0, 4) === "RIFF" &&
                buffer.toString("ascii", 8, 12) === "WEBP";

            const isBmp =
                buffer.length >= 2 &&
                buffer.toString("ascii", 0, 2) === "BM";

            if (!(isJpeg || isPng || isGif || isWebp || isBmp)) {
                return fs.unlink(req.file.path, () => {
                    return res.status(400).json({
                        success: false,
                        error: "ትክክለኛ JPEG፣ PNG፣ GIF፣ WEBP ወይም BMP የምስል ፋይል ያስገቡ።"
                    });
                });
            }

            return next();
        });
    });
}

function clean(value) {
    return String(value ?? "").trim();
}

function nowISO() {
    return new Date().toISOString();
}

/* GET ALL SUPPLIERS */
router.get("/suppliers", async (req, res) => {
    try {
        const snapshot = await db.collection("suppliers")
            .orderBy("createdAt", "desc")
            .get();

        const [materialPurchaseSnapshot, resalePurchaseSnapshot] = await Promise.all([
            db.collection("materialPurchases").get(),
            db.collection("resalePurchases").get()
        ]);
        const allPurchaseDocs = [
            ...materialPurchaseSnapshot.docs,
            ...resalePurchaseSnapshot.docs
        ];
        const totalsBySupplier = new Map();

        for (const doc of allPurchaseDocs) {
            const purchase = doc.data() || {};
            const supplierId = clean(purchase.supplierId);

            if (!supplierId) continue;

            const total = Number(purchase.totalCost);
            if (!Number.isFinite(total) || total < 0) continue;

            const paidRaw = Number(purchase.supplierPaidAmount || 0);
            const paid = Number.isFinite(paidRaw)
                ? Math.min(total, Math.max(0, paidRaw))
                : 0;
            const due = Math.max(0, Number((total - paid).toFixed(2)));

            const current = totalsBySupplier.get(supplierId) || {
                totalPurchases: 0,
                totalPaid: 0,
                totalDue: 0
            };

            current.totalPurchases += total;
            current.totalPaid += paid;
            current.totalDue += due;
            totalsBySupplier.set(supplierId, current);
        }

        const suppliers = snapshot.docs.map(doc => {
            const totals = totalsBySupplier.get(doc.id) || {
                totalPurchases: 0,
                totalPaid: 0,
                totalDue: 0
            };

            return {
                id: doc.id,
                ...doc.data(),
                totalPurchases: Number(totals.totalPurchases.toFixed(2)),
                totalPaid: Number(totals.totalPaid.toFixed(2)),
                totalDue: Number(totals.totalDue.toFixed(2))
            };
        });

        res.json({ success: true, suppliers });
    } catch (error) {
        console.error("Suppliers GET Error:", error);
        res.status(500).json({
            success: false,
            error: "የአቅራቢዎችን ዝርዝር ማምጣት አልተቻለም።"
        });
    }
});

/* GET ONE SUPPLIER */
router.get("/suppliers/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const snap = await db.collection("suppliers").doc(id).get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "አቅራቢው አልተገኘም።"
            });
        }

        res.json({
            success: true,
            supplier: { id: snap.id, ...snap.data() }
        });
    } catch (error) {
        console.error("Supplier GET Error:", error);
        res.status(500).json({
            success: false,
            error: "የአቅራቢውን መረጃ ማምጣት አልተቻለም።"
        });
    }
});

/* GET SUPPLIER PURCHASE HISTORY */
router.get("/suppliers/:id/purchases", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const supplierSnap = await db.collection("suppliers").doc(id).get();

        if (!supplierSnap.exists) {
            return res.status(404).json({
                success: false,
                error: "አቅራቢው አልተገኘም።"
            });
        }

        const [materialSnapshot, resaleSnapshot] = await Promise.all([
            db.collection("materialPurchases")
                .where("supplierId", "==", id)
                .get(),
            db.collection("resalePurchases")
                .where("supplierId", "==", id)
                .get()
        ]);

        const purchases = [
            ...materialSnapshot.docs.map(doc => ({
                ...doc.data(),
                id: doc.id,
                purchaseType: "MATERIAL"
            })),
            ...resaleSnapshot.docs.map(doc => ({
                ...doc.data(),
                id: doc.id,
                purchaseType: "RESALE"
            }))
        ].sort((a, b) =>
            clean(b.purchaseDate).localeCompare(clean(a.purchaseDate))
        );

        res.json({ success: true, purchases });
    } catch (error) {
        console.error("Supplier Purchase History Error:", error);
        res.status(500).json({
            success: false,
            error: "የአቅራቢውን የግዢ ታሪክ ማምጣት አልተቻለም።"
        });
    }
});


/* GET SUPPLIER PAYMENT HISTORY */
router.get("/suppliers/:id/payments", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const supplierRef = db.collection("suppliers").doc(id);
        const supplierSnap = await supplierRef.get();

        if (!supplierSnap.exists) {
            return res.status(404).json({
                success: false,
                error: "አቅራቢው አልተገኘም።"
            });
        }

        const snapshot = await db.collection("supplierPayments")
            .where("supplierId", "==", id)
            .get();

        const payments = snapshot.docs
            .map(doc => ({ id: doc.id, ...doc.data() }));

        const purchaseIds = [...new Set(
            payments.map(payment => clean(payment.purchaseId)).filter(Boolean)
        )];

        const purchaseTypesById = new Map();
        payments.forEach(payment => {
            const purchaseId = clean(payment.purchaseId);
            if (!purchaseId) return;

            const type = clean(payment.purchaseType).toUpperCase() || "MATERIAL";
            if (!["MATERIAL", "RESALE"].includes(type)) return;

            const existing = purchaseTypesById.get(purchaseId);
            if (existing && existing !== type) {
                purchaseTypesById.set(purchaseId, "CONFLICT");
            } else if (!existing) {
                purchaseTypesById.set(purchaseId, type);
            }
        });

        const purchaseEntries = await Promise.all(
            purchaseIds.map(async purchaseId => {
                const type = purchaseTypesById.get(purchaseId);
                if (!type || type === "CONFLICT") {
                    return { purchaseId, total: undefined };
                }

                const collection = type === "RESALE"
                    ? "resalePurchases"
                    : "materialPurchases";
                const purchaseSnap = await db.collection(collection)
                    .doc(purchaseId)
                    .get();

                if (!purchaseSnap.exists) {
                    return { purchaseId, total: undefined };
                }

                const total = Number(purchaseSnap.data().totalCost);
                return {
                    purchaseId,
                    total: Number.isFinite(total) && total >= 0
                        ? total
                        : undefined
                };
            })
        );

        const purchaseTotals = new Map();
        purchaseEntries.forEach(entry => {
            if (entry.total !== undefined) {
                purchaseTotals.set(entry.purchaseId, entry.total);
            }
        });

        const groupedPayments = new Map();
        payments.forEach(payment => {
            const purchaseId = clean(payment.purchaseId);
            if (!groupedPayments.has(purchaseId)) {
                groupedPayments.set(purchaseId, []);
            }
            groupedPayments.get(purchaseId).push(payment);
        });

        const enrichedPayments = [];
        groupedPayments.forEach((group, purchaseId) => {
            group.sort((a, b) =>
                clean(a.paymentDate).localeCompare(clean(b.paymentDate)) ||
                clean(a.paymentTime).localeCompare(clean(b.paymentTime)) ||
                clean(a.createdAt).localeCompare(clean(b.createdAt)) ||
                clean(a.id).localeCompare(clean(b.id))
            );

            const purchaseTotal = purchaseTotals.get(purchaseId);
            let cumulativePaid = 0;

            group.forEach(payment => {
                const amount = Number(payment.amount);
                if (Number.isFinite(amount) && amount >= 0) {
                    cumulativePaid = Number((cumulativePaid + amount).toFixed(2));
                }

                if (purchaseTotal !== undefined) {
                    const remainingDueAfter = Math.max(
                        0,
                        Number((purchaseTotal - cumulativePaid).toFixed(2))
                    );

                    enrichedPayments.push({
                        ...payment,
                        remainingDueAfter,
                        paymentStatusAfter: remainingDueAfter <= 0
                            ? "paid"
                            : cumulativePaid > 0 ? "partial" : "unpaid"
                    });
                } else {
                    enrichedPayments.push({
                        ...payment,
                        remainingDueAfter: null,
                        paymentStatusAfter: "unknown"
                    });
                }
            });
        });

        enrichedPayments.sort((a, b) =>
            clean(b.paymentDate).localeCompare(clean(a.paymentDate)) ||
            clean(b.paymentTime).localeCompare(clean(a.paymentTime)) ||
            clean(b.createdAt).localeCompare(clean(a.createdAt))
        );

        res.json({ success: true, payments: enrichedPayments });
    } catch (error) {
        console.error("Supplier Payment History Error:", error);
        res.status(500).json({
            success: false,
            error: "የአቅራቢውን የክፍያ ታሪክ ማምጣት አልተቻለም።"
        });
    }
});

/* CREATE SUPPLIER PAYMENT */
router.post("/suppliers/:id/payments", handleSupplierReceiptUpload, async (req, res) => {
    let receiptSaved = false;

    try {
        const supplierId = clean(req.params.id);
        const body = req.body || {};
        const requestId = clean(body.requestId);
        const purchaseId = clean(body.purchaseId);
        const purchaseType = clean(body.purchaseType).toUpperCase();
        const amount = Number(body.amount);
        const paymentDate = clean(body.paymentDate) ||
            new Date().toISOString().slice(0, 10);
        const paymentTime = clean(body.paymentTime);
        const notes = clean(body.notes);

        if (!/^[A-Za-z0-9._:-]{8,200}$/.test(requestId)) {
            return res.status(400).json({
                success: false,
                error: "የክፍያ ጥያቄ መለያ (requestId) የለም ወይም ትክክለኛ አይደለም።"
            });
        }

        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(paymentTime)) {
            return res.status(400).json({
                success: false,
                error: "የክፍያ ሰዓቱን በትክክል ያስገቡ።"
            });
        }

        if (!purchaseId) {
            return res.status(400).json({
                success: false,
                error: "የግዢ መለያ ያስፈልጋል።"
            });
        }

        if (!["MATERIAL", "RESALE"].includes(purchaseType)) {
            return res.status(400).json({
                success: false,
                error: "የግዢው አይነት ትክክለኛ አይደለም።"
            });
        }

        if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({
                success: false,
                error: "ትክክለኛ የክፍያ መጠን ያስገቡ።"
            });
        }

        const paymentDateParts = paymentDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const paymentDateValue = paymentDateParts
            ? new Date(Date.UTC(
                Number(paymentDateParts[1]),
                Number(paymentDateParts[2]) - 1,
                Number(paymentDateParts[3])
            ))
            : null;

        if (
            !paymentDateParts ||
            paymentDateValue.getUTCFullYear() !== Number(paymentDateParts[1]) ||
            paymentDateValue.getUTCMonth() !== Number(paymentDateParts[2]) - 1 ||
            paymentDateValue.getUTCDate() !== Number(paymentDateParts[3])
        ) {
            return res.status(400).json({
                success: false,
                error: "የክፍያ ቀኑ ትክክለኛ አይደለም።"
            });
        }

        const paymentAmount = Number(amount.toFixed(2));
        if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
            return res.status(400).json({
                success: false,
                error: "የክፍያ መጠኑ ከ0 በላይ መሆን አለበት።"
            });
        }

        const supplierRef = db.collection("suppliers").doc(supplierId);
        const purchaseCollection = purchaseType === "RESALE"
            ? "resalePurchases"
            : "materialPurchases";
        const purchaseRef = db.collection(purchaseCollection).doc(purchaseId);
        const paymentRef = db.collection("supplierPayments").doc();

        const idempotencyId = crypto.createHash("sha256")
            .update("SUPPLIER_PAYMENT:" + requestId)
            .digest("hex");
        const idempotencyRef = db.collection("stockIdempotency").doc(idempotencyId);

        const payload = {
            supplierId,
            purchaseId,
            purchaseType,
            amount: paymentAmount,
            paymentDate,
            paymentTime,
            notes,
            receipt: req.file ? {
                originalname: clean(req.file.originalname),
                mimetype: clean(req.file.mimetype),
                size: Number(req.file.size) || 0
            } : null
        };
        const payloadHash = crypto.createHash("sha256")
            .update(JSON.stringify(payload))
            .digest("hex");

        const now = nowISO();

        const outcome = await db.runTransaction(async transaction => {
            // Firestore requires all transaction reads before writes.
            const idempotencySnap = await transaction.get(idempotencyRef);
            const supplierSnap = await transaction.get(supplierRef);
            const purchaseSnap = await transaction.get(purchaseRef);

            if (idempotencySnap.exists) {
                const previous = idempotencySnap.data() || {};

                if (previous.payloadHash !== payloadHash) {
                    const error = new Error("IDEMPOTENCY_PAYLOAD_MISMATCH");
                    error.statusCode = 409;
                    throw error;
                }

                if (!previous.result || !previous.result.payment) {
                    const error = new Error("IDEMPOTENCY_RESULT_MISSING");
                    error.statusCode = 409;
                    throw error;
                }

                return {
                    result: previous.result,
                    idempotentReplay: true
                };
            }

            if (!supplierSnap.exists) {
                const error = new Error("SUPPLIER_NOT_FOUND");
                error.statusCode = 404;
                throw error;
            }

            if (!purchaseSnap.exists) {
                const error = new Error("PURCHASE_NOT_FOUND");
                error.statusCode = 404;
                throw error;
            }

            const supplier = supplierSnap.data() || {};
            const purchase = purchaseSnap.data() || {};

            if (clean(purchase.supplierId) !== supplierId) {
                const error = new Error("PURCHASE_SUPPLIER_MISMATCH");
                error.statusCode = 400;
                throw error;
            }

            const purchaseTotal = Number(purchase.totalCost);
            if (!Number.isFinite(purchaseTotal) || purchaseTotal <= 0) {
                const error = new Error("INVALID_PURCHASE_TOTAL");
                error.statusCode = 400;
                throw error;
            }

            const paidBefore = Number(purchase.supplierPaidAmount ?? 0);
            if (
                !Number.isFinite(paidBefore) ||
                paidBefore < 0 ||
                paidBefore > purchaseTotal
            ) {
                const error = new Error("INVALID_EXISTING_PAYMENT_TOTAL");
                error.statusCode = 400;
                throw error;
            }

            const remainingBefore = Number((purchaseTotal - paidBefore).toFixed(2));
            if (paymentAmount > remainingBefore) {
                const error = new Error("PAYMENT_EXCEEDS_DUE");
                error.statusCode = 400;
                error.remainingDue = remainingBefore;
                throw error;
            }

            const paidAfter = Number((paidBefore + paymentAmount).toFixed(2));
            const dueAfter = Math.max(
                0,
                Number((purchaseTotal - paidAfter).toFixed(2))
            );
            const paymentStatus = dueAfter === 0 ? "paid" : "partial";

            const payment = {
                supplierId,
                supplierName: clean(supplier.name),
                purchaseId,
                purchaseType,
                materialName: clean(purchase.materialName || purchase.productName),
                productName: purchaseType === "RESALE"
                    ? clean(purchase.productName)
                    : "",
                purchaseTotal,
                amount: paymentAmount,
                paymentDate,
                paymentTime,
                notes,
                receiptUrl: req.file
                    ? "/uploads/payment-receipts/" + path.basename(req.file.filename)
                    : "",
                receiptFileName: req.file ? req.file.filename : "",
                receiptMimeType: req.file ? req.file.mimetype : "",
                receiptSize: req.file ? req.file.size : 0,
                createdByUid: req.user?.uid || null,
                createdByRole: req.user?.role || null,
                createdAt: now
            };

            const result = {
                payment: { id: paymentRef.id, ...payment },
                purchase: {
                    id: purchaseId,
                    totalCost: purchaseTotal,
                    supplierPaidAmount: paidAfter,
                    supplierDueAmount: dueAfter,
                    supplierPaymentStatus: paymentStatus
                }
            };

            transaction.update(purchaseRef, {
                supplierPaidAmount: paidAfter,
                supplierDueAmount: dueAfter,
                supplierPaymentStatus: paymentStatus,
                updatedAt: now
            });
            transaction.create(paymentRef, payment);
            transaction.create(idempotencyRef, {
                operation: "SUPPLIER_PAYMENT",
                requestId,
                payloadHash,
                result,
                createdAt: now,
                updatedAt: now
            });

            return { result, idempotentReplay: false };
        });

        if (!outcome.idempotentReplay && req.file) {
            receiptSaved = true;
        }

        res.status(outcome.idempotentReplay ? 200 : 201).json({
            success: true,
            message: outcome.idempotentReplay
                ? "ይህ ክፍያ ቀድሞ ተመዝግቧል።"
                : "የአቅራቢው ክፍያ ተመዝግቧል።",
            idempotentReplay: outcome.idempotentReplay,
            ...outcome.result
        });
    } catch (error) {
        if (error.statusCode) {
            const messages = {
                SUPPLIER_NOT_FOUND: "አቅራቢው አልተገኘም።",
                PURCHASE_NOT_FOUND: "ግዢው አልተገኘም።",
                PURCHASE_SUPPLIER_MISMATCH: "ይህ ግዢ ከተመረጠው አቅራቢ ጋር አይዛመድም።",
                INVALID_PURCHASE_TOTAL: "የግዢው ጠቅላላ ዋጋ ትክክለኛ አይደለም።",
                INVALID_EXISTING_PAYMENT_TOTAL: "በግዢው ላይ ያለው የቀድሞ ክፍያ መረጃ ትክክለኛ አይደለም።",
                PAYMENT_EXCEEDS_DUE: "የክፍያው መጠን ከቀሪ ዕዳው በላይ ነው።",
                IDEMPOTENCY_PAYLOAD_MISMATCH: "ይህ requestId ከተለየ የክፍያ መረጃ ጋር ቀድሞ ተጠቅሟል።",
                IDEMPOTENCY_RESULT_MISSING: "የቀድሞው የክፍያ መዝገብ ውጤት አልተሟላም፤ እባክዎ ያረጋግጡ።"
            };

            return res.status(error.statusCode).json({
                success: false,
                error: messages[error.message] || "ክፍያውን ማስመዝገብ አልተቻለም።",
                ...(error.remainingDue !== undefined
                    ? { remainingDue: error.remainingDue }
                    : {})
            });
        }

        console.error("Supplier Payment CREATE Error:", error);
        res.status(500).json({
            success: false,
            error: "የአቅራቢውን ክፍያ ማስመዝገብ አልተቻለም።"
        });
    } finally {
        if (!receiptSaved && req.file?.path) {
            try {
                fs.unlinkSync(req.file.path);
            } catch (cleanupError) {
                console.error("Supplier Receipt Cleanup Error:", cleanupError);
            }
        }
    }
});

/* CREATE SUPPLIER */
router.post("/suppliers", async (req, res) => {
    try {
        const body = req.body || {};
        const name = clean(body.name);
        const phone = clean(body.phone);
        const email = clean(body.email);
        const address = clean(body.address);

        if (!name) {
            return res.status(400).json({
                success: false,
                error: "የአቅራቢው ስም ያስፈልጋል።"
            });
        }

        const contact = phone ? await ensureContact(name, phone) : null;
        const now = nowISO();

        const supplier = {
            name,
            phone,
            email,
            address,
            contactId: contact?.id || null,
            createdAt: now,
            updatedAt: now
        };

        const ref = await db.collection("suppliers").add(supplier);

        res.status(201).json({
            success: true,
            message: "አቅራቢው ተመዝግቧል።",
            supplier: { id: ref.id, ...supplier }
        });
    } catch (error) {
        console.error("Supplier CREATE Error:", error);
        res.status(500).json({
            success: false,
            error: "አቅራቢውን መመዝገብ አልተቻለም።"
        });
    }
});

/* UPDATE SUPPLIER */
router.patch("/suppliers/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const ref = db.collection("suppliers").doc(id);
        const snap = await ref.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "አቅራቢው አልተገኘም።"
            });
        }

        const body = req.body || {};
        const current = snap.data() || {};
        const name = body.name === undefined
            ? clean(current.name)
            : clean(body.name);
        const phone = body.phone === undefined
            ? clean(current.phone)
            : clean(body.phone);
        const email = body.email === undefined
            ? clean(current.email)
            : clean(body.email);
        const address = body.address === undefined
            ? clean(current.address)
            : clean(body.address);

        if (!name) {
            return res.status(400).json({
                success: false,
                error: "የአቅራቢው ስም ያስፈልጋል።"
            });
        }

        let contactId = current.contactId || null;

        if (body.phone !== undefined) {
            const contact = phone ? await ensureContact(name, phone) : null;
            contactId = contact?.id || null;
        } else if (phone && !contactId) {
            const contact = await ensureContact(name, phone);
            contactId = contact?.id || null;
        }

        const update = {
            name,
            phone,
            email,
            address,
            contactId,
            updatedAt: nowISO()
        };

        await ref.update(update);

        res.json({
            success: true,
            message: "የአቅራቢው መረጃ ተስተካክሏል።",
            supplier: { id, ...current, ...update }
        });
    } catch (error) {
        console.error("Supplier UPDATE Error:", error);
        res.status(500).json({
            success: false,
            error: "የአቅራቢውን መረጃ ማስተካከል አልተቻለም።"
        });
    }
});

/* DELETE → UNIVERSAL TRASH */
router.delete("/suppliers/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const ref = db.collection("suppliers").doc(id);
        const snap = await ref.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "አቅራቢው አልተገኘም።"
            });
        }

        const data = snap.data() || {};
        const result = await moveToUniversalTrash({
            actor: { uid: req.user?.uid, role: req.user?.role },
            collection: "suppliers",
            id,
            data,
            type: "supplier",
            displayName: data.name || "Supplier"
        });

        res.json({
            success: true,
            message: "አቅራቢው ወደ ቆሻሻ መያዣ ተወስዷል።",
            trashId: result.trashId
        });
    } catch (error) {
        console.error("Supplier DELETE Error:", error);
        res.status(500).json({
            success: false,
            error: "አቅራቢውን ወደ ቆሻሻ መያዣ መውሰድ አልተቻለም።"
        });
    }
});

router.handleSupplierReceiptUpload = handleSupplierReceiptUpload;

module.exports = router;
