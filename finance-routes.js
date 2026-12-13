const express = require("express");
const router = express.Router();
const { db } = require("./firebase");
const calculator = require("./universal-calculator");
const { validateSummary } = require("./finance-calculation-controller");

const { buildDailyReport } = require("./monthly-report-engine");
const {
    getAddisBusinessDate,
    getEthiopianDateFromGregorian
} = require("./ethiopian-report-period");
const {
    createFinancialReportSourceLoader
} = require("./financial-report-source-loader");

const { loadSources: loadFinancialReportSources } =
    createFinancialReportSourceLoader({ db });


function number(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

router.get("/finance/health", async (req, res) => {
    res.json({
        success: true,
        module: "Universal Finance",
        status: "ready"
    });
});


router.get("/finance/summary", async (req, res) => {
    try {
        const [
            ordersSnap,
            deliveredSnap,
            purchasesSnap,
            expensesSnap,
            paymentReceiptsSnap,
            supplierPaymentsSnap
        ] = await Promise.all([
            db.collection("orders").get(),
            db.collection("deliveredOrders").get(),
            db.collection("materialPurchases").get(),
            db.collection("expenses").get(),
            db.collection("paymentReceipts").get(),
            db.collection("supplierPayments").get()
        ]);

        const resaleSalesSnap = await db.collection("resaleSales").get();
        let resaleSales = 0;
        let resaleReceived = 0;
        let resaleReceivable = 0;
        let resaleCost = 0;
        let resaleProfit = 0;

        resaleSalesSnap.forEach(doc => {
            const d = doc.data() || {};
            resaleSales += number(d.totalSales);
            resaleReceived += number(d.received);
            resaleReceivable += number(d.receivable);
            resaleCost += number(d.totalCost);
            resaleProfit += number(d.totalProfit);
        });

        const selfProductsSnap =
            await db.collection("selfProducts").get();

        let selfProductSales = 0;
        let selfProductCost = 0;
        let selfProductProfit = 0;
        let selfProductReceived = 0;
        let selfProductReceivable = 0;

        for (const productDoc of selfProductsSnap.docs) {
            const salesSnap = await db
                .collection("selfProducts")
                .doc(productDoc.id)
                .collection("sales")
                .get();

            salesSnap.forEach(doc => {
                const d = doc.data() || {};
                const saleTotal = number(d.totalSales);
                const saleReceived = number(
                    d.received ?? d.paidAmount ?? saleTotal
                );

                selfProductSales += saleTotal;
                selfProductCost += number(d.totalCost);
                selfProductProfit += number(d.totalProfit);
                selfProductReceived += saleReceived;
                selfProductReceivable += Math.max(
                    0,
                    saleTotal - saleReceived
                );
            });
        }


        let sales = 0;
        let received = 0;
        let receivable = 0;
        let workCost = 0;
        let materialCost = 0;
        let otherExpenses = 0;

        const deliveredOriginalIds = new Set();

        deliveredSnap.forEach(doc => {
            const d = doc.data() || {};
            if (d.originalOrderId) deliveredOriginalIds.add(String(d.originalOrderId));
        });

        ordersSnap.forEach(doc => {
            if (deliveredOriginalIds.has(String(doc.id))) return;
            const d = doc.data() || {};
            sales += number(d.totalAmount);
            received += number(d.deposit);
            receivable += number(d.remaining);
            workCost += number(d.workCost);
        });

        deliveredSnap.forEach(doc => {
            const d = doc.data() || {};
            sales += number(d.totalAmount);
            received += number(d.deposit);
            receivable += number(d.remaining);
            workCost += number(d.workCost);
        });

        purchasesSnap.forEach(doc => {
            materialCost += number((doc.data() || {}).totalCost);
        });

        expensesSnap.forEach(doc => {
            otherExpenses += number((doc.data() || {}).amount);
        });

        const totalExpenses = calculator.add(
            calculator.add(workCost, materialCost),
            calculator.add(
                calculator.add(otherExpenses, selfProductCost),
                resaleCost
            )
        );

        const universalSales = calculator.add(
            calculator.add(sales, selfProductSales),
            resaleSales
        );

        received = calculator.add(
            calculator.add(received, selfProductReceived),
            resaleReceived
        );

        receivable = calculator.add(
            calculator.add(receivable, selfProductReceivable),
            resaleReceivable
        );

        const netProfit = calculator.subtract(universalSales, totalExpenses);

        const profitMargin =
            universalSales > 0 ? calculator.multiply(calculator.divide(netProfit, universalSales), 100) : 0;

        let recordedCashIn = 0;
        paymentReceiptsSnap.forEach(doc => {
            recordedCashIn += number((doc.data() || {}).amount);
        });

        let recordedCashOut = 0;
        supplierPaymentsSnap.forEach(doc => {
            recordedCashOut += number((doc.data() || {}).amount);
        });

        const cashFlow = calculator.subtract(
            recordedCashIn,
            recordedCashOut
        );

        const cashFlowDetails = {
            recordedCashIn,
            recordedCashOut,
            orderReceipts: recordedCashIn,
            supplierPayments: recordedCashOut,
            unverifiedExpenseRecords: otherExpenses,
            unverifiedWorkCost: workCost,
            unverifiedResaleReceiptFields: resaleReceived,
            unverifiedSelfProductReceiptFields: selfProductReceived,
            coverageStatus: "partial",
            limitations: [
                "Cash In includes only paymentReceipts ledger entries",
                "Cash Out includes only supplierPayments ledger entries",
                "Expense records and work cost are not confirmed payment events",
                "Resale and self-product received fields are not verified receipt ledgers"
            ]
        };

        const financeResult = {
            sales: universalSales,
            received,
            receivable,
            expenses: {
                workCost,
                materialCost,
                otherExpenses,
                selfProductCost,
                resaleCost,
                total: totalExpenses
            },
            profit: {
                net: netProfit,
                margin: profitMargin
            }, 
            cashFlow,
            cashFlowDetails
        };

        const calculationControl = validateSummary(financeResult);

        res.json({
            success: true,
            calculationControl,
            sales: universalSales,
            received,
            sources: {
                orders: sales,
                selfProducts: {
                    sales: selfProductSales,
                    cost: selfProductCost,
                    profit: selfProductProfit,
                    received: selfProductReceived,
                    receivable: selfProductReceivable
                },
                resale: {
                    sales: resaleSales,
                    received: resaleReceived,
                    receivable: resaleReceivable,
                    cost: resaleCost,
                    profit: resaleProfit
                }
            },
            receivable,
            expenses: {
                workCost,
                materialCost,
                otherExpenses,
                selfProductCost,
                resaleCost,
                total: totalExpenses
            },
            profit: {
                net: netProfit,
                margin: profitMargin
            },
            cashFlow,
            cashFlowDetails
        });

    } catch (error) {
        console.error("Finance Engine Error:", error);
        res.status(500).json({
            success: false,
            error: "የፋይናንስ ስሌት ማስኬድ አልተቻለም።"
        });
    }
});


router.get("/finance/reports", async (req, res) => {
    try {

        const businessDate = getAddisBusinessDate();
        const ethiopianDate = getEthiopianDateFromGregorian(businessDate);
        const sources = await loadFinancialReportSources();

        const today = buildDailyReport({
            year: ethiopianDate.year,
            month: ethiopianDate.month,
            day: ethiopianDate.day,
            sources
        });

        const snapshot = await db
            .collection("financialReportArchives")
            .get();

        const reports = snapshot.docs
            .map(doc => ({
                id: doc.id,
                ...(doc.data() || {})
            }))
            .filter(report => report.status === "closed");

        const byDateDescending = (a, b) =>
            String(b.periodStartDate || "").localeCompare(
                String(a.periodStartDate || "")
            );

        const byEthiopianMonthDescending = (a, b) =>
            (Number(b.ethiopianYear) || 0) -
                (Number(a.ethiopianYear) || 0) ||
            (Number(b.ethiopianMonth) || 0) -
                (Number(a.ethiopianMonth) || 0);

        const byEthiopianYearDescending = (a, b) =>
            (Number(b.ethiopianYear) || 0) -
            (Number(a.ethiopianYear) || 0);

        const daily = reports
            .filter(report => report.periodType === "daily")
            .sort(byDateDescending);

        const monthly = reports
            .filter(report => report.periodType === "monthly")
            .sort(byEthiopianMonthDescending);

        const yearly = reports
            .filter(report => report.periodType === "yearly")
            .sort(byEthiopianYearDescending);

        return res.json({
            success: true,
            businessDate,
            ethiopianDate,
            today,
            count: reports.length,
            daily,
            monthly,
            yearly
        });
    } catch (error) {
        console.error("Financial Reports API Error:", error);
        return res.status(500).json({
            success: false,
            error: "የተዘጉ የፋይናንስ ሪፖርቶችን ማምጣት አልተቻለም።"
        });
    }
});

module.exports = router;


/* =========================================================
   STOCK MOVEMENT LEDGER API — PHASE 2
   Read-only viewer endpoint
   ========================================================= */

router.get("/stock-movements", async (req, res) => {
    try {
        const limitRaw = Number(req.query.limit);
        const limit = Number.isFinite(limitRaw)
            ? Math.min(Math.max(Math.floor(limitRaw), 1), 500)
            : 100;

        let cursor = null;

        if (req.query.cursor !== undefined) {
            if (
                typeof req.query.cursor !== "string" ||
                !req.query.cursor.trim()
            ) {
                return res.status(400).json({
                    success: false,
                    error: "የpagination cursor ትክክለኛ አይደለም።"
                });
            }

            try {
                const normalized = req.query.cursor
                    .replace(/-/g, "+")
                    .replace(/_/g, "/");

                const padded = normalized + "=".repeat(
                    (4 - (normalized.length % 4)) % 4
                );

                const decoded = Buffer
                    .from(padded, "base64")
                    .toString("utf8");

                cursor = JSON.parse(decoded);

                if (
                    !cursor ||
                    typeof cursor !== "object" ||
                    Array.isArray(cursor) ||
                    typeof cursor.createdAt !== "string" ||
                    !cursor.createdAt ||
                    typeof cursor.id !== "string" ||
                    !cursor.id
                ) {
                    throw new Error("Invalid cursor shape");
                }
            } catch (cursorError) {
                console.warn(
                    "Invalid stock movement cursor:",
                    cursorError.message
                );

                return res.status(400).json({
                    success: false,
                    error: "የpagination cursor ትክክለኛ አይደለም።"
                });
            }
        }

        let query = db
            .collection("stockMovements")
            .orderBy("createdAt", "desc")
            .orderBy("__name__", "desc");

        if (cursor) {
            query = query.startAfter(cursor.createdAt, cursor.id);
        }

        const snapshot = await query
            .limit(limit + 1)
            .get();

        const hasMore = snapshot.docs.length > limit;
        const pageDocs = hasMore
            ? snapshot.docs.slice(0, limit)
            : snapshot.docs;

        const movements = pageDocs.map(doc => ({
            id: doc.id,
            ...doc.data()
        }));

        let nextCursor = null;

        if (hasMore && pageDocs.length > 0) {
            const lastDoc = pageDocs[pageDocs.length - 1];
            const lastData = lastDoc.data() || {};

            if (typeof lastData.createdAt === "string" && lastData.createdAt) {
                const cursorPayload = JSON.stringify({
                    createdAt: lastData.createdAt,
                    id: lastDoc.id
                });

                nextCursor = Buffer
                    .from(cursorPayload, "utf8")
                    .toString("base64url");
            }
        }

        res.json({
            success: true,
            count: movements.length,
            movements,
            hasMore,
            nextCursor
        });

    } catch (error) {
        console.error("Stock Movement Ledger Error:", error);

        res.status(500).json({
            success: false,
            error: "የStock Movement Ledger መረጃን ማምጣት አልተቻለም።"
        });
    }
});
/* =========================================================
   UNIVERSAL FINANCE HISTORY
   ========================================================= */

router.get("/finance/history", async (req, res) => {
    try {
        const [
            ordersSnap,
            deliveredSnap,
            purchasesSnap,
            expensesSnap,
            resalePurchasesSnap,
            resaleSalesHistorySnap
        ] = await Promise.all([
            db.collection("orders").get(),
            db.collection("deliveredOrders").get(),
            db.collection("materialPurchases").get(),
            db.collection("expenses").get(),
            db.collection("resalePurchases").get(),
            db.collection("resaleSales").get()
        ]);

        const history = [];
        const deliveredOriginalIds = new Set();

        deliveredSnap.forEach(doc => {
            const d = doc.data() || {};
            if (d.originalOrderId) {
                deliveredOriginalIds.add(String(d.originalOrderId));
            }
        });

        ordersSnap.forEach(doc => {
            if (deliveredOriginalIds.has(String(doc.id))) return;

            const d = doc.data() || {};

            history.push({
                id: doc.id,
                type: "sale",
                typeLabel: "ሽያጭ",
                date: d.orderDate || d.createdAt || null,
                title: d.productName || d.orderInfo || "ትዕዛዝ",
                customerName: d.customerName || "",
                phone: d.phone || "",
                income: number(d.totalAmount),
                received: number(d.deposit),
                remaining: number(d.remaining),
                expense: 0,
                source: "orders"
            });
        });

        deliveredSnap.forEach(doc => {
            const d = doc.data() || {};

            history.push({
                id: doc.id,
                type: "sale",
                typeLabel: "የተረከበ ሽያጭ",
                date: d.deliveredAt || d.orderDate || d.createdAt || null,
                title: d.productName || d.orderInfo || "የተረከበ ትዕዛዝ",
                customerName: d.customerName || "",
                phone: d.phone || "",
                income: number(d.totalAmount),
                received: number(d.deposit),
                remaining: number(d.remaining),
                expense: 0,
                source: "deliveredOrders"
            });
        });

        purchasesSnap.forEach(doc => {
            const d = doc.data() || {};

            history.push({
                id: doc.id,
                type: "purchase",
                typeLabel: "ጥሬ እቃ ግዢ",
                date: d.purchaseDate || d.createdAt || null,
                title: d.materialName || "ጥሬ እቃ",
                supplierId: d.supplierId || "",
                supplierName: d.supplierName || d.supplier || "",
                customerName: "",
                phone: "",
                income: 0,
                received: 0,
                remaining: 0,
                expense: number(d.totalCost),
                source: "materialPurchases"
            });
        });

        resalePurchasesSnap.forEach(doc => {
            const d = doc.data() || {};

            history.push({
                id: doc.id,
                type: "purchase",
                typeLabel: "የዳግም ሽያጭ ምርት ግዢ",
                date: d.purchaseDate || d.createdAt || null,
                title: d.productName || "የResale ምርት",
                supplierId: d.supplierId || "",
                supplierName: d.supplierName || d.supplier || "",
                customerName: "",
                phone: "",
                income: 0,
                received: 0,
                remaining: 0,
                expense: number(d.totalCost),
                source: "resalePurchases"
            });
        });

        resaleSalesHistorySnap.forEach(doc => {
            const d = doc.data() || {};

            history.push({
                id: doc.id,
                type: "sale",
                typeLabel: "የዳግም ሽያጭ",
                date: d.saleDate || d.createdAt || null,
                title: d.productName || "የResale ምርት",
                customerName: d.customerName || "",
                phone: d.phone || "",
                income: number(d.totalSales),
                received: number(d.received),
                remaining: number(d.receivable),
                expense: number(d.totalCost),
                profit: number(d.totalProfit),
                source: "resaleSales",
                productId: d.productId || ""
            });
        });

        expensesSnap.forEach(doc => {
            const d = doc.data() || {};

            history.push({
                id: doc.id,
                type: "expense",
                typeLabel: "ሌላ ወጪ",
                date: d.expenseDate || d.createdAt || null,
                title: d.title || d.category || "ወጪ",
                customerName: "",
                phone: "",
                income: 0,
                received: 0,
                remaining: 0,
                expense: number(d.amount),
                source: "expenses"
            });
        });


        /* =========================================================
           SELF-PRODUCT SALES HISTORY
           Own accounting source only
           ========================================================= */
        const selfProductsSnap =
            await db.collection("selfProducts").get();

        for (const productDoc of selfProductsSnap.docs) {
            const product = productDoc.data() || {};
            const salesSnap = await db
                .collection("selfProducts")
                .doc(productDoc.id)
                .collection("sales")
                .get();

            salesSnap.forEach(doc => {
                const d = doc.data() || {};

                history.push({
                    id: doc.id,
                    type: "selfProductSale",
                    typeLabel: "የራስ ምርት ሽያጭ",
                    date: d.saleDate || d.createdAt || null,
                    title: d.productName || product.productName || "የራስ ምርት",
                    customerName: "",
                    phone: "",
                    income: number(d.totalSales),
                    received: number(d.totalSales),
                    remaining: 0,
                    expense: number(d.totalCost),
                    profit: number(d.totalProfit),
                    source: "selfProducts",
                    productId: productDoc.id
                });
            });
        }

        history.sort((a, b) => {
            const da = new Date(a.date || 0).getTime();
            const dbb = new Date(b.date || 0).getTime();
            return dbb - da;
        });

        res.json({
            success: true,
            count: history.length,
            history
        });

    } catch (error) {
        console.error("Finance History Error:", error);

        res.status(500).json({
            success: false,
            error: "የፋይናንስ History ማምጣት አልተቻለም።"
        });
    }
});
