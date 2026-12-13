const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

const router = express.Router();
const { db } = require("./firebase");
const { moveOrderToUniversalTrash } = require("./trash-helper");
const { ensureContact } = require("./contacts-routes");
const { archiveOrderAtomically } = require("./delivery-engine");
const calculator = require("./universal-calculator");
const { calculateOrderPricing } = require("./order-pricing-engine");
const {
    normalizeUnit,
    getUnitFamily
} = require("./units-converter-engine");

/* =========================================================
   YamGiftET AI — MASTER ORDERS ROUTES
   ========================================================= */

const uploadDir = path.join(__dirname, "uploads", "orders");

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

/* =========================================================
   PHOTO UPLOAD
   ========================================================= */

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },

    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase();

        const name =
            "order-" +
            Date.now() +
            "-" +
            Math.random().toString(36).slice(2, 8) +
            ext;

        cb(null, name);
    }
});

const upload = multer({
    storage,



    fileFilter: (req, file, cb) => {
        if (
            file &&
            file.mimetype &&
            file.mimetype.startsWith("image/")
        ) {
            cb(null, true);
        } else {
            cb(new Error("የምስል ፋይል ብቻ ይፈቀዳል።"));
        }
    }
});

/* =========================================================
   HELPERS
   ========================================================= */

function number(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function clean(value) {
    return String(value ?? "").trim();
}

async function getOrderProductUnit(productId) {
    const id = clean(productId);

    if (!id) {
        return "pcs";
    }

    const productDoc = await db
        .collection("selfProducts")
        .doc(id)
        .get();

    if (!productDoc.exists) {
        const error = new Error("የተመረጠው Product Master አልተገኘም።");
        error.statusCode = 400;
        throw error;
    }

    const product = productDoc.data() || {};
    const unit = normalizeUnit(product.unit || "pcs");

    if (getUnitFamily(unit) !== "count") {
        const error = new Error(
            "የOrder Product Unit ብቻ Count / pcs መሆን አለበት።"
        );
        error.statusCode = 400;
        throw error;
    }

    return unit;
}

function normalizeStatus(value) {
    return clean(value).toLowerCase();
}

function isDeliveredStatus(value) {
    const status = normalizeStatus(value);

    return [
        "ተሰጥቷል",
        "ተረክቧል",
        "ተረከበ",
        "ተረክቧል።",
        "delivered",
        "delivery",
        "completed",
        "complete",
        "done",
        "delivered_order"
    ].includes(status);
}

function calculateOrder(totalAmount, deposit, workCost) {
    const total = Math.max(number(totalAmount), 0);
    const paid = Math.max(number(deposit), 0);
    const cost = Math.max(number(workCost), 0);

    const remaining = Math.max(
        calculator.subtract(total, paid),
        0
    );

    const profit = calculator.subtract(total, cost);

    return {
        totalAmount: total,
        deposit: paid,
        remaining,
        workCost: cost,
        profit
    };
}

function buildDeliveryFields(status, oldOrder = {}) {
    const delivered = isDeliveredStatus(status);

    if (delivered) {
        return {
            delivered: true,
            isDelivered: true,
            deliveryStatus: "delivered",
            deliveredAt:
                oldOrder.deliveredAt ||
                new Date().toISOString()
        };
    }

    return {
        delivered: false,
        isDelivered: false,
        deliveryStatus: "",
        deliveredAt: ""
    };
}

/* =========================================================
   LINKED CUSTOMER ACCOUNTS FOR ORDERS
   ========================================================= */
router.get("/orders/linked-customers", async (req, res) => {
    try {
        const linksSnap = await db.collection("customerAccountLinks")
            .where("status", "==", "active")
            .get();

        const linkedCustomers = await Promise.all(
            linksSnap.docs.map(async linkDoc => {
                const link = linkDoc.data() || {};
                const contactId = clean(link.contactId);
                if (!contactId) return null;

                const contactSnap = await db.collection("contacts").doc(contactId).get();
                if (!contactSnap.exists) return null;

                const contact = contactSnap.data() || {};
                if (clean(contact.customerUid) !== linkDoc.id) return null;

                return {
                    id: contactId,
                    name: clean(contact.name),
                    phone: clean(contact.phone)
                };
            })
        );

        const customers = linkedCustomers.filter(Boolean);
        return res.json({ success: true, count: customers.length, customers });
    } catch (error) {
        console.error("Linked Customers GET Error:", error);
        return res.status(500).json({
            success: false,
            error: "የተያያዙ Customer Accounts ማምጣት አልተቻለም።"
        });
    }
});

/* =========================================================
   CREATE ORDER
   ========================================================= */

router.post(
    "/orders",
    upload.fields([
        { name: "photo", maxCount: 1 },
        { name: "depositReceipt", maxCount: 1 }
    ]),
    async (req, res) => {
        try {
            const {
                customerName,
                phone,
                orderInfo,
                productId,
                productName,
                quantity,
                deposit,
                orderDate,
                pickupDate,
                status,
                notes,
                photoUrl
            } = req.body;

            if (
                !clean(customerName) ||
                !clean(phone) ||
                !clean(productName)
            ) {
                return res.status(400).json({
                    success: false,
                    error:
                        "የደንበኛ ስም፣ ስልክ እና ምርት ያስፈልጋሉ።"
                });
            }

            const orderQuantity = Number(quantity);

            if (!Number.isInteger(orderQuantity) || orderQuantity < 1) {
                return res.status(400).json({
                    success: false,
                    error: "የትዕዛዝ ብዛት ከ1 ጀምሮ ሙሉ ቁጥር መሆን አለበት።"
                });
            }

            const requestedDeposit =
                deposit === undefined || deposit === null ||
                String(deposit).trim() === ""
                    ? 0
                    : Number(deposit);

            const orderPhotoUpload = req.files?.photo?.[0] || null;
            const depositReceiptUpload = req.files?.depositReceipt?.[0] || null;

            if (!Number.isFinite(requestedDeposit) || requestedDeposit < 0) {
                for (const file of [orderPhotoUpload, depositReceiptUpload]) {
                    if (file?.path) {
                        try { fs.unlinkSync(file.path); } catch (_) {}
                    }
                }
                return res.status(400).json({
                    success: false,
                    error: "የቀብድ መጠን ትክክለኛ መሆን አለበት።"
                });
            }

            const pricing = await calculateOrderPricing({
                db,
                productId: clean(productId),
                quantity: orderQuantity
            });

            if (
                pricing.pricingStatus !== "priced" &&
                (requestedDeposit > 0 || depositReceiptUpload)
            ) {
                for (const file of [orderPhotoUpload, depositReceiptUpload]) {
                    if (file?.path) {
                        try { fs.unlinkSync(file.path); } catch (_) {}
                    }
                }
                return res.status(409).json({
                    success: false,
                    code: "ORDER_PENDING_QUOTE",
                    error: "የትዕዛዙ ዋጋ እስኪረጋገጥ ቀብድ መመዝገብ አይቻልም።"
                });
            }

            if (
                pricing.pricingStatus === "priced" &&
                requestedDeposit > Number(pricing.totalAmount)
            ) {
                for (const file of [orderPhotoUpload, depositReceiptUpload]) {
                    if (file?.path) {
                        try { fs.unlinkSync(file.path); } catch (_) {}
                    }
                }
                return res.status(400).json({
                    success: false,
                    error: "ቀብድ ከተሰላው የትዕዛዝ ዋጋ መብለጥ አይችልም።"
                });
            }

            const money = {
                ...pricing,
                deposit: pricing.pricingStatus === "priced" ? requestedDeposit : 0,
                remaining: pricing.pricingStatus === "priced"
                    ? Math.max(
                        calculator.subtract(pricing.totalAmount, requestedDeposit),
                        0
                    )
                    : null
            };

            const orderProductUnit =
                await getOrderProductUnit(productId);

            const finalStatus =
                clean(status) || "አዲስ";

            const delivery =
                buildDeliveryFields(finalStatus);

            const now = new Date().toISOString();

            const orderPhotoFile = req.files?.photo?.[0] || null;
    const depositReceiptFile = req.files?.depositReceipt?.[0] || null;

    if (orderPhotoFile && orderPhotoFile.size > 5 * 1024 * 1024) {
        if (orderPhotoFile.path) {
            try {
                fs.unlinkSync(orderPhotoFile.path);
            } catch (_) {}
        }
        if (depositReceiptFile?.path) {
            try {
                fs.unlinkSync(depositReceiptFile.path);
            } catch (_) {}
        }
        return res.status(400).json({
            success: false,
            error: "የOrder ፎቶ መጠን ከ5MB መብለጥ አይችልም።"
        });
    }


    const order = {
                customerName: clean(customerName),
                phone: clean(phone),

                orderInfo: clean(orderInfo),
                productId: clean(productId),
                productName: clean(productName),
                quantity: orderQuantity,
                unit: orderProductUnit,

                ...money,

                orderDate:
                    clean(orderDate) || now,

                pickupDate:
                    clean(pickupDate),

                status: finalStatus,

                notes: clean(notes),

                photoUrl:
                    orderPhotoFile
                        ? "/uploads/orders/" +
                          orderPhotoFile.filename
                        : clean(photoUrl),

                ...delivery,

                createdByUid: req.user?.uid || null,
                createdByRole: req.user?.role || null,
                createdAt: now,
                updatedAt: now
            };

        const selectedContactId = clean(req.body?.contactId);

        if (selectedContactId) {
            const contactSnap = await db.collection("contacts").doc(selectedContactId).get();

            if (!contactSnap.exists) {
                return res.status(400).json({
                    success: false,
                    error: "የተመረጠው Contact አልተገኘም።"
                });
            }

            const contactData = contactSnap.data() || {};
            const linkedUid = clean(contactData.customerUid);

            if (!linkedUid) {
                return res.status(400).json({
                    success: false,
                    error: "ይህ Contact ከCustomer Account ጋር አልተያያዘም።"
                });
            }

            const linkSnap = await db.collection("customerAccountLinks").doc(linkedUid).get();
            const linkData = linkSnap.exists ? (linkSnap.data() || {}) : {};

            if (!linkSnap.exists || linkData.status !== "active" ||
                clean(linkData.contactId) !== selectedContactId) {
                return res.status(400).json({
                    success: false,
                    error: "የCustomer Account Link ንቁ አይደለም።"
                });
            }

            order.contactId = selectedContactId;
            order.customerUid = linkedUid;
            order.customerName = clean(contactData.name) || order.customerName;
            order.phone = clean(contactData.phone) || order.phone;
        } else {
            let orderContact = null;
            try {
                orderContact = await ensureContact(order.customerName, order.phone);
                if (orderContact?.id) order.contactId = orderContact.id;
            } catch (contactError) {
                console.error("⚠️ Contact Auto-Sync Error:", contactError);
            }
        }

            if (depositReceiptFile) {
                if (number(order.deposit) <= 0) {
                    try {
                        fs.unlinkSync(depositReceiptFile.path);
                    } catch (_) {}
                    return res.status(400).json({
                        success: false,
                        error: "የቀብድ ደረሰኝ ለመጨመር የቀብድ መጠን ከ0 በላይ መሆን አለበት።"
                    });
                }

                const paymentFileName = "payment-" +
                    Date.now() + "-" +
                    Math.random().toString(36).slice(2, 10) +
                    path.extname(depositReceiptFile.originalname || "").toLowerCase();

                const paymentFilePath = path.join(paymentDir, paymentFileName);
                fs.renameSync(depositReceiptFile.path, paymentFilePath);

                depositReceiptFile.paymentFileName = paymentFileName;
                depositReceiptFile.paymentFilePath = paymentFilePath;
            }

            const doc = db.collection("orders").doc();
            const paymentRef = db.collection("paymentReceipts").doc();

            await db.runTransaction(async transaction => {
                transaction.set(doc, order);

                if (number(order.deposit) > 0) {
                    transaction.set(paymentRef, {
                        orderId: doc.id,
                        orderRecordId: doc.id,
                        orderCollection: "orders",
                        customerName: order.customerName,
                        phone: order.phone,
                        contactId: order.contactId || null,
                        customerUid: order.customerUid || null,
                        amount: number(order.deposit),
                        paymentType: "initial_deposit",
                        paymentDate: order.orderDate,
                        paymentInfo: "",
                        paymentMethod: "",
                        note: "Initial deposit",
                        receiptUrl: depositReceiptFile
                            ? "/uploads/payment-receipts/" + depositReceiptFile.paymentFileName
                            : "",
                        originalName: depositReceiptFile?.originalname || "",
                        mimeType: depositReceiptFile?.mimetype || "",
                        size: depositReceiptFile?.size || 0,
                        createdByUid: req.user?.uid || null,
                createdByRole: req.user?.role || null,
                createdAt: now,
                        updatedAt: now
                    });
                }
            });

            res.status(201).json({
                success: true,

                message:
                    "ትዕዛዙ በትክክል ተመዝግቧል።",

                orderId: doc.id,

                order: {
                    id: doc.id,
                    ...order
                }
            });

        } catch (error) {

            console.error(
                "Order Create Error:",
                error
            );

            res.status(500).json({
                success: false,
                error:
                    "ትዕዛዙን ማስመዝገብ አልተቻለም።"
            });
        }
    }
);

/* =========================================================
   GET ALL ORDERS
   ========================================================= */

router.get(
    "/orders",
    async (req, res) => {
        try {

            const isCustomer = req.user?.role === "customer";
            const customerUid = clean(req.user?.uid);

            if (isCustomer && !customerUid) {
                return res.status(403).json({
                    success: false,
                    error: "Customer UID አልተረጋገጠም።"
                });
            }

            const snapshot =
                await db
                    .collection("orders")
                    .orderBy(
                        "createdAt",
                        "desc"
                    )
                    .get();

            const visibleDocs = snapshot.docs.filter(doc => {
                const data = doc.data() || {};
                if (data.recordSection === "trash") return false;
                if (isCustomer) {
                    return clean(data.customerUid) === customerUid;
                }
                return true;
            });

            const orders =
                visibleDocs.map(doc => {

                    const data = doc.data() || {};

                    const money =
                        calculateOrder(
                            data.totalAmount,
                            data.deposit,
                            data.workCost
                        );

                    const status =
                        clean(data.status) ||
                        "አዲስ";

                    const delivery =
                        buildDeliveryFields(
                            status,
                            data
                        );

                    return {
                        id: doc.id,

                        ...data,

                        ...money,

                        status,

                        ...delivery
                    };
                });

            res.json({
                success: true,
                count: orders.length,
                orders
            });

        } catch (error) {

            console.error(
                "Orders Get Error:",
                error
            );

            res.status(500).json({
                success: false,
                error:
                    "ትዕዛዞችን ማምጣት አልተቻለም።"
            });
        }
    }
);

/* =========================================================
   GET ONE ORDER
   ========================================================= */

router.get(
    "/orders/:id",
    async (req, res) => {
        try {


            let doc =
                await db
                    .collection("orders")
                    .doc(req.params.id)
                    .get();

            if (!doc.exists) {
                doc = await db
                    .collection("orderHistory")
                    .doc(req.params.id)
                    .get();
            }

            if (!doc.exists) {
                return res.status(404).json({
                    success: false,
                    error:
                        "ትዕዛዙ አልተገኘም።"
                });
            }

            const data =
                doc.data() || {};

            if (data.recordSection === "trash" || data.universalTrashId) {
                return res.status(404).json({
                    success: false,
                    error: "ትዕዛዙ በTrash ውስጥ ነው።"
                });
            }

            if (
                req.user?.role === "customer" &&
                (
                    !clean(req.user?.uid) ||
                    clean(data.customerUid) !== clean(req.user.uid)
                )
            ) {
                return res.status(404).json({
                    success: false,
                    error: "ትዕዛዙ አልተገኘም።"
                });
            }

            const money =
                calculateOrder(
                    data.totalAmount,
                    data.deposit,
                    data.workCost
                );

            const status =
                clean(data.status) ||
                "አዲስ";

            const delivery =
                buildDeliveryFields(
                    status,
                    data
                );

            res.json({
                success: true,

                order: {
                    id: doc.id,

                    ...data,

                    ...money,

                    status,

                    ...delivery
                }
            });

        } catch (error) {

            console.error(
                "Order Get Error:",
                error
            );

            res.status(500).json({
                success: false,
                error:
                    "ትዕዛዙን ማምጣት አልተቻለም።"
            });
        }
    }
);

/* =========================================================
   UPDATE ORDER
   ========================================================= */

router.patch(
    "/orders/:id",
    async (req, res) => {
        try {
            const orderId = clean(req.params.id);

            if (!orderId) {
                return res.status(400).json({
                    success: false,
                    error: "የትዕዛዝ ID የለም።"
                });
            }

            let oldRef = db
                .collection("orders")
                .doc(orderId);

            let oldDoc = await oldRef.get();
            let sourceCollection = "orders";

            if (!oldDoc.exists) {
                oldRef = db
                    .collection("orderHistory")
                    .doc(orderId);

                oldDoc = await oldRef.get();
                sourceCollection = "orderHistory";
            }

            if (!oldDoc.exists) {
                return res.status(404).json({
                    success: false,
                    error: "ትዕዛዙ አልተገኘም።"
                });
            }

            const oldOrder = oldDoc.data() || {};
            const body = req.body || {};

            if (
                !body ||
                typeof body !== "object" ||
                Array.isArray(body)
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የትዕዛዝ መረጃው ትክክለኛ አይደለም።"
                });
            }

            const allowedPatchFields = [
                "customerName",
                "phone",
                "orderInfo",
                "deposit",
                "orderDate",
                "pickupDate",
                "status",
                "notes"
            ];

            const unexpectedFields = Object.keys(body).filter(
                key => !allowedPatchFields.includes(key)
            );

            if (unexpectedFields.length) {
                return res.status(400).json({
                    success: false,
                    error: "ያልተፈቀደ የትዕዛዝ መስክ ተልኳል።",
                    code: "ORDER_PATCH_FIELD_NOT_ALLOWED"
                });
            }

            /*
             * Deposit is payment-engine controlled.
             * Frontend may echo the existing value, but cannot change it here.
             */
            if (
                Object.prototype.hasOwnProperty.call(body, "deposit") &&
                (
                    !Number.isFinite(Number(body.deposit)) ||
                    Number(body.deposit) !== Number(oldOrder.deposit || 0)
                )
            ) {
                return res.status(403).json({
                    success: false,
                    error: "የተከፈለው ገንዘብ በPayment Engine ብቻ ይቀየራል።",
                    code: "ORDER_DEPOSIT_PAYMENT_ENGINE_ONLY"
                });
            }

            if (
                sourceCollection === "orderHistory" &&
                clean(body.status) !== "ተሰጥቷል"
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የHistory ትዕዛዝ ሊዘመን የሚችለው እንደተረከበ ሲመዘገብ ብቻ ነው።"
                });
            }

            /*
             * Preserve server-owned fields and update only approved client fields.
             * Never trust client-supplied actor, ownership, or system metadata.
             */
            const merged = { ...oldOrder };

            for (const key of allowedPatchFields) {
                if (
                    key !== "deposit" &&
                    Object.prototype.hasOwnProperty.call(body, key)
                ) {
                    merged[key] = body[key];
                }
            }

            const requestedProductId =
                clean(merged.productId);

            if (requestedProductId) {
                merged.unit =
                    await getOrderProductUnit(
                        requestedProductId
                    );
            } else if (oldOrder.unit) {
                merged.unit =
                    normalizeUnit(oldOrder.unit);
            } else {
                delete merged.unit;
            }

            const finalStatus =
                clean(merged.status) ||
                clean(oldOrder.status) ||
                "አዲስ";

            const delivery =
                buildDeliveryFields(
                    finalStatus,
                    oldOrder
                );

            const now =
                new Date().toISOString();

            const orderData = {
                ...merged,

                updatedByUid: req.user?.uid || null,
                updatedByRole: req.user?.role || null,

                customerName:
                    clean(merged.customerName),

                phone:
                    clean(merged.phone),

                orderInfo:
                    clean(merged.orderInfo),

                productId:
                    clean(merged.productId),

                productName:
                    clean(merged.productName),

                orderDate:
                    clean(merged.orderDate),

                pickupDate:
                    clean(merged.pickupDate),

                status:

                    finalStatus,

                notes:
                    clean(merged.notes),

                photoUrl:
                    clean(merged.photoUrl),

                ...delivery,

                updatedAt:
                    now
            };

            /*
             * =====================================================
             * 📦 DELIVERED
             *
             * 1. Copy the complete order to deliveredOrders
             * 2. Keep financial calculations
             * 3. Keep customer/product/photo information
             * 4. Delete the active order
             * =====================================================
             */
              let orderContact = null;
              try {
                  orderContact = await ensureContact(orderData.customerName, orderData.phone);
                  if (orderContact?.id) orderData.contactId = orderContact.id;
              } catch (contactError) {
                  console.error("⚠️ Contact Update Auto-Sync Error:", contactError);
              }

            if (isDeliveredStatus(finalStatus)) {
                const result = await archiveOrderAtomically({
                    orderId,
                    sourceCollection,
                    archiveData: {
                        ...orderData,
                        createdAt: oldOrder.createdAt || now,
                        deliveredAt: oldOrder.deliveredAt || now
                    },
                    expectedUpdatedAt: oldOrder.updatedAt ?? null,
                    actor: {
                        uid: req.user?.uid || null,
                        role: req.user?.role || null
                    }
                });

                return res.json({
                    success: true,
                    delivered: true,
                    alreadyDelivered: result.alreadyDelivered,
                    message: "📦 ስራው ተረክቧል። ወደ Delivered Archive ተዛውሯል።",
                    order: result.archive
                });
            }

            /*
             * =====================================================
             * NORMAL ORDER UPDATE
             * =====================================================
             */

            await oldRef.update(orderData);

            return res.json({
                success: true,

                delivered: false,

                message:
                    "የትዕዛዙ መረጃ ተዘምኗል።",

                order: {
                    id: orderId,
                    ...orderData
                }
            });

        } catch (error) {

            console.error(
                "Order Update / Delivery Archive Error:",
                error
            );

            return res.status(error.statusCode || 500).json({
                success: false,

                error:
                    error.message ||
                    "የትዕዛዙን መረጃ ማዘመን ወይም ወደ Delivered Archive ማስቀመጥ አልተቻለም።"
            });
        }
    }
);

/* =========================================================
   🗑️ TRASH / RESTORE / PERMANENT DELETE
   ========================================================= */

/*
 * DELETE ORDER
 * -------------------------
 * Order ን በቀጥታ አንሰርዘውም።
 * ወደ deletedOrders Trash እንወስደዋለን።
 */
router.delete("/orders/:id", async (req, res) => {
    try {
        const orderId = clean(req.params.id);

        if (!orderId) {
            return res.status(400).json({
                success: false,
                error: "የትዕዛዝ ID የለም።"
            });
        }

        let sourceCollection = "orders";

        let orderRef = db
            .collection("orders")
            .doc(orderId);

        let orderSnap = await orderRef.get();

        if (!orderSnap.exists) {
            sourceCollection = "orderHistory";

            orderRef = db
                .collection("orderHistory")
                .doc(orderId);

            orderSnap = await orderRef.get();
        }

        if (!orderSnap.exists) {
            return res.status(404).json({
                success: false,
                error: "ትዕዛዙ አልተገኘም።"
            });
        }

        const orderData = orderSnap.data() || {};

        const result = await moveOrderToUniversalTrash({
            id: orderId,
            sourceCollection,
            displayName:
                orderData.customerName ||
                orderData.name ||
                orderData.productName ||
                "Order",
            actor: {
                uid: req.user?.uid,
                role: req.user?.role
            }
        });

        return res.json({
            success: true,
            trashed: true,
            trashId: result.trashId,
            message:
                "🗑️ ትዕዛዙ ወደ Universal Trash ተወስዷል።",
            order: result
        });

    } catch (error) {
        console.error(
            "Order Universal Trash Error:",
            error
        );

        return res.status(500).json({
            success: false,
            error:
                error.message ||
                "ትዕዛዙን ወደ Universal Trash መውሰድ አልተቻለም።"
        });
    }
});

/* 
 * DELETE ORDER አሁን Universal Trash ይጠቀማል።
 */
/*
 * GET DELETED ORDERS
 * -------------------------
 * Trash ውስጥ ያሉ orders
 */
router.get(
    "/deleted-orders",
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("deletedOrders")
                .orderBy("deletedAt", "desc")
                .get();

            const orders = snapshot.docs.map(doc => {
                const data = doc.data() || {};

                const money = calculateOrder(
                    data.totalAmount,
                    data.deposit,
                    data.workCost
                );

                return {
                    id: doc.id,
                    ...data,
                    ...money,
                    trashStatus: "deleted"
                };
            });

            return res.json({
                success: true,
                count: orders.length,
                orders
            });

        } catch (error) {
            console.error(
                "Deleted Orders Get Error:",
                error
            );

            return res.status(500).json({
                success: false,
                error:
                    error.message ||
                    "የተሰረዙ ትዕዛዞችን ማምጣት አልተቻለም።"
            });
        }
    }
);


/*
 * RESTORE DELETED ORDER
 * -------------------------
 * deletedOrders → orders
 */
router.post(
    "/deleted-orders/:id/restore",
    async (req, res) => {
        try {
            const orderId = clean(req.params.id);

            if (!orderId) {
                return res.status(400).json({
                    success: false,
                    error: "የትዕዛዝ ID የለም።"
                });
            }

            const trashRef = db
                .collection("deletedOrders")
                .doc(orderId);

            const trashSnap = await trashRef.get();

            if (!trashSnap.exists) {
                return res.status(404).json({
                    success: false,
                    error:
                        "በTrash ውስጥ ይህ ትዕዛዝ አልተገኘም።"
                });
            }

            const deletedOrder = trashSnap.data() || {};

            const orderRef = db
                .collection("orders")
                .doc(orderId);

            const restoredOrder = {
                ...deletedOrder,

                id: undefined,

                deletedAt: undefined,
                trashStatus: undefined,
                deletedFrom: undefined,

                restoredAt:
                    new Date().toISOString(),

                updatedAt:
                    new Date().toISOString()
            };

            /*
             * Firestore undefined fields እንዳይገቡ
             */
            delete restoredOrder.id;
            delete restoredOrder.deletedAt;
            delete restoredOrder.trashStatus;
            delete restoredOrder.deletedFrom;

            const restoreResult = await db.runTransaction(async (transaction) => {
                const currentTrashSnap = await transaction.get(trashRef);
                if (!currentTrashSnap.exists) {
                    return "TRASH_MISSING";
                }

                const existingOrderSnap = await transaction.get(orderRef);
                if (existingOrderSnap.exists) {
                    return "ORDER_EXISTS";
                }

                transaction.set(
                    orderRef,
                    restoredOrder
                );

                transaction.delete(
                    trashRef
                );

                return "RESTORED";
            });

            if (restoreResult === "ORDER_EXISTS") {
                return res.status(409).json({
                    success: false,
                    restored: false,
                    error: "ይህ Order ID ቀድሞ አለ። Trash አልተሰረዘም።"
                });
            }

            if (restoreResult === "TRASH_MISSING") {
                return res.status(404).json({
                    success: false,
                    restored: false,
                    error: "በTrash ውስጥ ይህ ትዕዛዝ አልተገኘም።"
                });
            }

            return res.json({
                success: true,
                restored: true,
                message:
                    "♻️ ትዕዛዙ በትክክል ወደ Orders ተመልሷል።",
                order: {
                    id: orderId,
                    ...restoredOrder
                }
            });

        } catch (error) {
            console.error(
                "Order Restore Error:",
                error
            );

            return res.status(500).json({
                success: false,
                error:
                    error.message ||
                    "ትዕዛዙን Restore ማድረግ አልተቻለም።"
            });
        }
    }
);


/*
 * PERMANENT DELETE
 * -------------------------
 * deletedOrders → permanently deleted
 */
router.delete(
    "/deleted-orders/:id/permanent",
    async (_req, res) => {
        return res.status(403).json({
            success: false,
            permanentlyDeleted: false,
            error: "የቆየው Permanent Delete መንገድ ተዘግቷል። Universal Trash እና የእቃው ግልጽ ፈቃድ ይጠቀሙ።"
        });
    }
);

/* =========================================================
   💰 PAYMENT ENGINE
   Initial Deposit + Later Payments + Receipt Photo
   ========================================================= */

const paymentDir = path.join(__dirname, "uploads", "payment-receipts");
if (!fs.existsSync(paymentDir)) {
    fs.mkdirSync(paymentDir, { recursive: true });
}

const paymentStorage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, paymentDir),
    filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase();
        cb(
            null,
            "payment-" +
                Date.now() +
                "-" +
                Math.random().toString(36).slice(2, 10) +
                ext
        );
    }
});

const paymentUpload = multer({
    storage: paymentStorage,
    fileFilter: (_req, file, cb) => {
        if (!String(file.mimetype || "").startsWith("image/")) {
            return cb(new Error("የክፍያ ደረሰኝ ፎቶ ብቻ ይፈቀዳል።"));
        }
        cb(null, true);
    }
});

async function resolvePaymentOrder(orderId) {
    const cleanId = clean(orderId);

    if (!cleanId) {
        return null;
    }

    const activeRef = db.collection("orders").doc(cleanId);
    const activeSnap = await activeRef.get();

    if (activeSnap.exists) {
        return {
            ref: activeRef,
            collection: "orders",
            id: cleanId,
            data: activeSnap.data() || {},
            canonicalOrderId: cleanId
        };
    }

    const deliveredSnap = await db
        .collection("deliveredOrders")
        .where("originalOrderId", "==", cleanId)
        .limit(1)
        .get();

    if (!deliveredSnap.empty) {
        const doc = deliveredSnap.docs[0];

        return {
            ref: doc.ref,
            collection: "deliveredOrders",
            id: doc.id,
            data: doc.data() || {},
            canonicalOrderId:
                clean(doc.data()?.originalOrderId) || doc.id
        };
    }

    const deliveredRef = db.collection("deliveredOrders").doc(cleanId);
    const deliveredById = await deliveredRef.get();

    if (deliveredById.exists) {
        const data = deliveredById.data() || {};

        return {
            ref: deliveredRef,
            collection: "deliveredOrders",
            id: cleanId,
            data,
            canonicalOrderId:
                clean(data.originalOrderId) || cleanId
        };
    }

    const historyRef = db.collection("orderHistory").doc(cleanId);
    const historySnap = await historyRef.get();

    if (historySnap.exists) {
        return {
            ref: historyRef,
            collection: "orderHistory",
            id: cleanId,
            data: historySnap.data() || {},
            canonicalOrderId: cleanId
        };
    }

    return null;
}

/* ---------------------------------------------------------
   POST /orders/:id/payments
   --------------------------------------------------------- */

router.post(
    "/orders/:id/payments",
    paymentUpload.single("receipt"),
    async (req, res) => {
        let uploadedFilePath = "";

        try {
            const orderId = clean(req.params.id);
            const amount = number(req.body?.amount);
            const paymentDate =
                clean(req.body?.paymentDate) ||
                new Date().toISOString();
            const paymentInfo = clean(req.body?.paymentInfo);
            const note = clean(req.body?.note);
            const paymentMethod = clean(req.body?.paymentMethod);

            if (req.file?.path) {
                uploadedFilePath = req.file.path;
            }

            if (!orderId) {
                return res.status(400).json({
                    success: false,
                    error: "የትዕዛዝ ID አልተገኘም።"
                });
            }

            if (!Number.isFinite(amount) || amount <= 0) {
                return res.status(400).json({
                    success: false,
                    error: "የክፍያ መጠን ከ0 በላይ መሆን አለበት።"
                });
            }

            const resolved = await resolvePaymentOrder(orderId);

            if (!resolved) {
                return res.status(404).json({
                    success: false,
                    error: "ትዕዛዙ አልተገኘም።"
                });
            }

            const paymentRef = db.collection("paymentReceipts").doc();
            const orderRef = resolved.ref;
            const now = new Date().toISOString();

            let result;

            await db.runTransaction(async transaction => {
                const freshSnap = await transaction.get(orderRef);

                if (!freshSnap.exists) {
                    throw new Error("ORDER_NOT_FOUND");
                }

                const order = freshSnap.data() || {};

                if (
                    order.pricingStatus === "pending_quote" ||
                    !Number.isFinite(Number(order.totalAmount)) ||
                    Number(order.totalAmount) <= 0
                ) {
                    throw new Error("ORDER_PENDING_QUOTE");
                }

                const total = Math.max(
                    number(order.totalAmount),
                    0
                );

                const currentPaid = Math.max(
                    number(order.deposit),
                    0
                );

                const currentRemaining = Math.max(
                    calculator.subtract(total, currentPaid),
                    0
                );

                if (amount > currentRemaining) {
                    throw new Error("PAYMENT_EXCEEDS_REMAINING");
                }

                const newPaid = calculator.add(
                    currentPaid,
                    amount
                );

                const newRemaining = Math.max(
                    calculator.subtract(total, newPaid),
                    0
                );

                const payment = {
                    orderId: resolved.canonicalOrderId,
                    orderRecordId: resolved.id,
                    orderCollection: resolved.collection,
                    customerName: clean(order.customerName),
                    phone: clean(order.phone),
                    contactId: clean(order.contactId) || null,
                    customerUid: clean(order.customerUid) || null,
                    amount,
                    paymentType: "additional",
                    paymentDate,
                    paymentInfo,
                    paymentMethod,
                    note,
                    receiptUrl: req.file
                        ? "/uploads/payment-receipts/" +
                          req.file.filename
                        : "",
                    originalName: req.file?.originalname || "",
                    mimeType: req.file?.mimetype || "",
                    size: req.file?.size || 0,
                    createdAt: now,
                    updatedAt: now
                };

                transaction.update(orderRef, {
                    deposit: newPaid,
                    remaining: newRemaining,
                    updatedAt: now
                });

                transaction.set(paymentRef, payment);

                if (
                    newRemaining <= 0 &&
                    resolved.collection === "orders"
                ) {
                    const historyRef = db
                        .collection("orderHistory")
                        .doc(resolved.canonicalOrderId);

                    transaction.set(historyRef, {
                        ...order,
                        id: resolved.canonicalOrderId,
                        deposit: newPaid,
                        remaining: 0,
                        paymentCompleted: true,
                        paymentCompletedAt: now,
                        historySource: "payment_completed",
                        historyArchivedAt: now,
                        updatedAt: now
                    });

                    transaction.delete(orderRef);
                }

                result = {
                    deposit: newPaid,
                    remaining: newRemaining,
                    payment,
                    movedToHistory:
                        newRemaining <= 0 &&
                        resolved.collection === "orders"
                };
            });

            return res.status(201).json({
                success: true,
                message: "ክፍያው በትክክል ተመዝግቧል።",
                paymentId: paymentRef.id,
                ...result
            });
        } catch (error) {
            if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
                try {
                    fs.unlinkSync(uploadedFilePath);
                } catch (_) {}
            }

            if (error.message === "ORDER_NOT_FOUND") {
                return res.status(404).json({
                    success: false,
                    error: "ትዕዛዙ አልተገኘም።"
                });
            }

            if (error.message === "ORDER_PENDING_QUOTE") {


                return res.status(409).json({


                    success: false,


                    code: "ORDER_PENDING_QUOTE",


                    error: "የትዕዛዙ ዋጋ እስኪረጋገጥ ክፍያ መመዝገብ አይቻልም።"


                });


            }



            if (error.message === "PAYMENT_EXCEEDS_REMAINING") {
                return res.status(400).json({
                    success: false,
                    error: "የክፍያው መጠን ከቀሪ ክፍያው መብለጥ አይችልም።"
                });
            }

            console.error("❌ Payment Engine Error:", error);

            return res.status(500).json({
                success: false,
                error:
                    error.message ||
                    "ክፍያውን መመዝገብ አልተቻለም።"
            });
        }
    }
);

/* ---------------------------------------------------------
   GET /orders/:id/payments
   --------------------------------------------------------- */

router.get(
    "/orders/:id/payments",
    async (req, res) => {
        try {
            const orderId = clean(req.params.id);
            const resolved = await resolvePaymentOrder(orderId);

            if (!resolved) {
                return res.status(404).json({
                    success: false,
                    error: "ትዕዛዙ አልተገኘም።"
                });
            }

            const isCustomer = req.user?.role === "customer";
            const customerUid = clean(req.user?.uid);

            if (isCustomer && !customerUid) {
                return res.status(403).json({
                    success: false,
                    error: "Customer UID አልተረጋገጠም።"
                });
            }

            if (
                isCustomer &&
                clean(resolved.data?.customerUid) !== customerUid
            ) {
                return res.status(404).json({
                    success: false,
                    error: "የክፍያ ታሪኩ አልተገኘም።"
                });
            }

            const canonicalId = resolved.canonicalOrderId;

            const snap = await db
                .collection("paymentReceipts")
                .where("orderId", "==", canonicalId)
                .get();

            const payments = snap.docs
                .map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
                .filter(payment =>
                    !isCustomer ||
                    clean(payment.customerUid) === customerUid
                )
                .sort((a, b) =>
                    String(a.paymentDate || a.createdAt || "")
                        .localeCompare(
                            String(b.paymentDate || b.createdAt || "")
                        )
                );

            return res.json({
                success: true,
                orderId: canonicalId,
                payments
            });
        } catch (error) {
            console.error(
                "❌ Payment History Error:",
                error
            );

            return res.status(500).json({
                success: false,
                error:
                    error.message ||
                    "የክፍያ ታሪክ መጫን አልተቻለም።"
            });
        }
    }
);


router.get("/order-history", async (req, res) => {
    try {
        const snap = await db
            .collection("orderHistory")
            .orderBy("historyArchivedAt", "desc")
            .get();

        const isCustomer = req.user?.role === "customer";
        const customerUid = clean(req.user?.uid);

        if (isCustomer && !customerUid) {
            return res.status(403).json({
                success: false,
                error: "Customer UID አልተረጋገጠም።"
            });
        }

        const orders = snap.docs
            .filter(doc => {
                const data = doc.data() || {};
                if (data.recordSection === "trash") return false;
                if (isCustomer) {
                    return clean(data.customerUid) === customerUid;
                }
                return true;
            })
            .map(doc => ({
                ...doc.data(),
                id: doc.id
            }));

        return res.json({
            success: true,
            orders
        });
    } catch (error) {
        console.error("❌ Order History Error:", error);

        return res.status(500).json({
            success: false,
            error: error.message || "የትዕዛዝ ሂስትሪ መጫን አልተቻለም።"
        });
    }
});


module.exports = router;
