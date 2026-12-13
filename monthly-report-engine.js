"use strict";

const {
    getEthiopianReportPeriod,
    getEthiopianDayPeriod,
    getEthiopianYearPeriod
} = require("./ethiopian-report-period");

const CALCULATION_VERSION = "ethiopian-monthly-v1";

function number(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function unwrap(record) {
    if (!record || typeof record !== "object") return {};
    if (record.data && typeof record.data === "object") {
        return record.data;
    }
    return record;
}

function recordId(record) {
    return record && record.id != null ? String(record.id) : "";
}

function parseDate(value) {
    if (value == null || value === "") return null;

    let date = value;

    if (date && typeof date.toDate === "function") {
        date = date.toDate();
    } else if (
        date &&
        typeof date === "object" &&
        Number.isFinite(date.seconds)
    ) {
        date = new Date(date.seconds * 1000);
    }

    if (date instanceof Date) {
        return Number.isFinite(date.getTime()) ? date : null;
    }

    if (typeof date === "string" || typeof date === "number") {
        const parsed = new Date(date);
        return Number.isFinite(parsed.getTime()) ? parsed : null;
    }

    return null;
}

function isWithinPeriod(value, period) {
    const date = parseDate(value);
    if (!date) return false;

    const time = date.getTime();
    return (
        time >= Date.parse(period.startAt) &&
        time < Date.parse(period.endExclusiveAt)
    );
}

function selectPeriodRecords(records, dateFields, period) {
    return (Array.isArray(records) ? records : []).filter(record => {
        const data = unwrap(record);
        const date = dateFields
            .map(field => data[field])
            .find(value => value != null && value !== "");

        return isWithinPeriod(date, period);
    });
}

function sum(records, field) {
    return records.reduce(
        (total, record) => total + number(unwrap(record)[field]),
        0
    );
}

function buildReportForPeriod(period, sources = {}) {

    const orders = selectPeriodRecords(
        sources.orders,
        ["orderDate", "createdAt"],
        period
    );

    const deliveredOrders = selectPeriodRecords(
        sources.deliveredOrders,
        ["deliveredAt", "orderDate", "createdAt"],
        period
    );

    const deliveredOriginalIds = new Set(
        (sources.deliveredOrders || [])
            .map(record => unwrap(record).originalOrderId)
            .filter(Boolean)
            .map(String)
    );

    const activeOrders = orders.filter(record =>
        !deliveredOriginalIds.has(recordId(record))
    );

    const materialPurchases = selectPeriodRecords(
        sources.materialPurchases,
        ["purchaseDate", "createdAt"],
        period
    );

    const resalePurchases = selectPeriodRecords(
        sources.resalePurchases,
        ["purchaseDate", "createdAt"],
        period
    );

    const expenses = selectPeriodRecords(
        sources.expenses,
        ["expenseDate", "createdAt"],
        period
    );

    const resaleSales = selectPeriodRecords(
        sources.resaleSales,
        ["saleDate", "createdAt"],
        period
    );

    const giftPackageSales = selectPeriodRecords(
        sources.giftPackageSales,
        ["saleDate", "createdAt"],
        period
    );

    const selfProductSales = selectPeriodRecords(
        sources.selfProductSales,
        ["saleDate", "createdAt"],
        period
    );

    const paymentReceipts = selectPeriodRecords(
        sources.paymentReceipts,
        ["paymentDate", "createdAt"],
        period
    );

    const supplierPayments = selectPeriodRecords(
        sources.supplierPayments,
        ["paymentDate", "createdAt"],
        period
    );

    const orderSales =
        sum(activeOrders, "totalAmount") +
        sum(deliveredOrders, "totalAmount");

    const orderReceived =
        sum(activeOrders, "deposit") +
        sum(deliveredOrders, "deposit");

    const orderReceivable =
        sum(activeOrders, "remaining") +
        sum(deliveredOrders, "remaining");

    const resaleSalesTotal = sum(resaleSales, "totalSales");
    const resaleReceived = sum(resaleSales, "received");
    const resaleReceivable = sum(resaleSales, "receivable");
    const resaleCost = sum(resaleSales, "totalCost");

    const giftPackageSalesTotal = sum(giftPackageSales, "totalSales");
    const giftPackageReceived = sum(giftPackageSales, "received");
    const giftPackageReceivable = sum(giftPackageSales, "receivable");
    const giftPackageCost = sum(giftPackageSales, "totalCost");

    const selfProductSalesTotal = sum(selfProductSales, "totalSales");
    const selfProductCost = sum(selfProductSales, "totalCost");

    const selfProductReceived = selfProductSales.reduce(
        (total, record) => {
            const data = unwrap(record);
            return total + number(
                data.received ?? data.paidAmount ?? data.totalSales
            );
        },
        0
    );

    const selfProductReceivable = selfProductSales.reduce(
        (total, record) => {
            const data = unwrap(record);
            const received = number(
                data.received ?? data.paidAmount ?? data.totalSales
            );
            return total + Math.max(
                0,
                number(data.totalSales) - received
            );
        },
        0
    );

    const sales =
        orderSales + selfProductSalesTotal + resaleSalesTotal +
        giftPackageSalesTotal;

    const received =
        orderReceived + selfProductReceived + resaleReceived +
        giftPackageReceived;

    const receivable =
        orderReceivable + selfProductReceivable + resaleReceivable +
        giftPackageReceivable;

    const workCost =
        sum(activeOrders, "workCost") +
        sum(deliveredOrders, "workCost");

    const materialCost = sum(materialPurchases, "totalCost");
    const otherExpenses = sum(expenses, "amount");

    // Actual recorded expenses only; pricing add-ons and VAT are not included.
    const otherExpenseItems = expenses.map(record => {
        const data = unwrap(record);
        return {
            title: String(data.title || "ያልተሰየመ ወጪ"),
            category: String(data.category || "ሌላ"),
            amount: number(data.amount),
            expenseDate: data.expenseDate || data.createdAt || null
        };
    });

    const expenseCategoryMap = new Map();
    otherExpenseItems.forEach(item => {
        expenseCategoryMap.set(
            item.category,
            (expenseCategoryMap.get(item.category) || 0) + item.amount
        );
    });

    const otherExpenseCategories = Array.from(
        expenseCategoryMap,
        ([category, total]) => ({
            category,
            total
        })
    );

    const totalExpenses =
        workCost +
        materialCost +
        otherExpenses +
        selfProductCost +
        resaleCost +
        giftPackageCost;

    const netProfit = sales - totalExpenses;
    const profitMargin = sales > 0
        ? (netProfit / sales) * 100
        : 0;

    const recordedCashIn = sum(paymentReceipts, "amount");
    const recordedCashOut = sum(supplierPayments, "amount");

    return {
        calculationVersion:
            period.periodType === "daily"
                ? "ethiopian-daily-v1"
                : period.periodType === "yearly"
                    ? "ethiopian-yearly-v1"
                    : CALCULATION_VERSION,
        period,
        status: "open",
        totals: {
            sales,
            received,
            receivable,
            expenses: {
                workCost,
                materialCost,
                otherExpenses,
                otherExpenseDetails: {
                    items: otherExpenseItems,
                    categories: otherExpenseCategories,
                    recordedTotal: otherExpenses
                },
                selfProductCost,
                resaleCost,
                giftPackageCost,
                total: totalExpenses
            },
            profit: {
                net: netProfit,
                margin: profitMargin
            },
            cashFlow: {
                recordedCashIn,
                recordedCashOut,
                net: recordedCashIn - recordedCashOut,
                coverageStatus: "partial",
                limitations: [
                    "Cash In includes only paymentReceipts ledger entries",
                    "Cash Out includes only supplierPayments ledger entries",
                    "Expense records and work cost are not confirmed payment events",
                    "Resale and self-product received fields are not verified receipt ledgers"
                ]
            }
        },
        recordCounts: {
            orders: activeOrders.length,
            deliveredOrders: deliveredOrders.length,
            materialPurchases: materialPurchases.length,
            resalePurchases: resalePurchases.length,
            expenses: expenses.length,
            resaleSales: resaleSales.length,
            giftPackageSales: giftPackageSales.length,
            selfProductSales: selfProductSales.length,
            paymentReceipts: paymentReceipts.length,
            supplierPayments: supplierPayments.length
        },
        carryForward: {
            stockReset: false,
            reservationsReset: false,
            customerReceivablesReset: false,
            supplierPayablesReset: false
        }
    };
}

function buildMonthlyReport({ year, month, sources = {} }) {
    return buildReportForPeriod(
        getEthiopianReportPeriod(year, month),
        sources
    );
}

function buildDailyReport({ year, month, day, sources = {} }) {
    return buildReportForPeriod(
        getEthiopianDayPeriod(year, month, day),
        sources
    );
}

function buildYearlyReport({ year, sources = {} }) {
    return buildReportForPeriod(
        getEthiopianYearPeriod(year),
        sources
    );
}

module.exports = {
    CALCULATION_VERSION,
    parseDate,
    isWithinPeriod,
    selectPeriodRecords,
    buildDailyReport,
    buildMonthlyReport,
    buildYearlyReport
};
