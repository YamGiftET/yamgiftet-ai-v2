"use strict";

const express = require("express");
const router = express.Router();
const { db } = require("./firebase");
const calculator = require("./universal-calculator");

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function positive(value) {
  return Math.max(0, num(value));
}

function statusFor(actual, expected, expectedDifference) {
  if (
    !Number.isFinite(actual) ||
    !Number.isFinite(expected) ||
    !Number.isFinite(expectedDifference)
  ) {
    return "NOT_VERIFIED";
  }

  const actualDifference = actual - expected;

  if (Math.abs(actualDifference) < 0.01) {
    return Math.abs(expectedDifference) < 0.01
      ? "VERIFIED"
      : "CONFLICT";
  }

  return Math.abs(actualDifference - expectedDifference) < 0.01
    ? "DIFFERENCE_EXPLAINED"
    : "CONFLICT";
}

function compare(name, actual, expected, expectedDifference, explanation, source) {
  return {
    name,
    actual,
    expected,
    difference: calculator.subtract(actual, expected),
    expectedDifference,
    status: statusFor(actual, expected, expectedDifference),
    explanation,
    source
  };
}

router.get("/finance/reconciliation", async (req, res) => {
  try {
    const [
      ordersSnap,
      deliveredSnap,
      purchasesSnap,
      expensesSnap,
      receiptsSnap,
      supplierPaymentsSnap,
      resaleSalesSnap,
      selfProductsSnap
    ] = await Promise.all([
      db.collection("orders").get(),
      db.collection("deliveredOrders").get(),
      db.collection("materialPurchases").get(),
      db.collection("expenses").get(),
      db.collection("paymentReceipts").get(),
      db.collection("supplierPayments").get(),
      db.collection("resaleSales").get(),
      db.collection("selfProducts").get()
    ]);

    // Exclude active-order copies already represented in deliveredOrders.
    const deliveredOriginalIds = new Set();
    deliveredSnap.forEach(doc => {
      const id = doc.data()?.originalOrderId;
      if (id) deliveredOriginalIds.add(String(id));
    });

    const activeOrders = ordersSnap.docs.filter(
      doc => !deliveredOriginalIds.has(String(doc.id))
    );

    let activeSales = 0;
    let activeReceived = 0;
    let activeReceivable = 0;
    let activeWorkCost = 0;

    let deliveredSales = 0;
    let deliveredReceived = 0;
    let deliveredReceivable = 0;
    let deliveredWorkCost = 0;

    function sumOrder(doc, target) {
      const d = doc.data() || {};
      target.sales += num(d.totalAmount);
      target.received += num(d.deposit);
      target.receivable += num(d.remaining);
      target.workCost += num(d.workCost);
    }

    const activeTotals = {
      sales: 0, received: 0, receivable: 0, workCost: 0
    };
    const deliveredTotals = {
      sales: 0, received: 0, receivable: 0, workCost: 0
    };

    activeOrders.forEach(doc => sumOrder(doc, activeTotals));
    deliveredSnap.forEach(doc => sumOrder(doc, deliveredTotals));

    activeSales = activeTotals.sales;
    activeReceived = activeTotals.received;
    activeReceivable = activeTotals.receivable;
    activeWorkCost = activeTotals.workCost;

    deliveredSales = deliveredTotals.sales;
    deliveredReceived = deliveredTotals.received;
    deliveredReceivable = deliveredTotals.receivable;
    deliveredWorkCost = deliveredTotals.workCost;

    let materialCost = 0;
    let otherExpenses = 0;
    let recordedCashIn = 0;
    let recordedCashOut = 0;

    purchasesSnap.forEach(doc => {
      materialCost += num((doc.data() || {}).totalCost);
    });

    expensesSnap.forEach(doc => {
      otherExpenses += num((doc.data() || {}).amount);
    });

    receiptsSnap.forEach(doc => {
      recordedCashIn += num((doc.data() || {}).amount);
    });

    supplierPaymentsSnap.forEach(doc => {
      recordedCashOut += num((doc.data() || {}).amount);
    });

    let selfProductSales = 0;
    let selfProductCost = 0;
    let selfProductReceived = 0;
    let selfProductReceivable = 0;

    let managementSelfProductSales = 0;
    let managementSelfProductCost = 0;
    let managementSelfProductReceived = 0;
    let managementSelfProductReceivable = 0;

    for (const productDoc of selfProductsSnap.docs) {
      const salesSnap = await db.collection("selfProducts")
        .doc(productDoc.id)
        .collection("sales")
        .get();

      salesSnap.forEach(doc => {
        const d = doc.data() || {};
        const saleTotal = num(d.totalSales);
        const saleReceived = num(
          d.received ?? d.paidAmount ?? saleTotal
        );

        selfProductSales += saleTotal;
        selfProductCost += num(d.totalCost);
        selfProductReceived += saleReceived;
        selfProductReceivable += Math.max(0, saleTotal - saleReceived);

        const managementSaleTotal = positive(d.totalSales);
        const managementSaleReceived = positive(
          d.received ?? d.paidAmount ?? managementSaleTotal
        );

        managementSelfProductSales += managementSaleTotal;
        managementSelfProductCost += positive(d.totalCost);
        managementSelfProductReceived += managementSaleReceived;
        managementSelfProductReceivable += Math.max(
          0,
          managementSaleTotal - managementSaleReceived
        );
      });
    }

    let resaleSales = 0;
    let resaleReceived = 0;
    let resaleReceivable = 0;
    let resaleCost = 0;

    resaleSalesSnap.forEach(doc => {
      const d = doc.data() || {};
      resaleSales += num(d.totalSales);
      resaleReceived += num(d.received);
      resaleReceivable += num(d.receivable);
      resaleCost += num(d.totalCost);
    });

    const orderSales = calculator.add(activeSales, deliveredSales);
    const orderReceived = calculator.add(activeReceived, deliveredReceived);
    const orderReceivable = calculator.add(activeReceivable, deliveredReceivable);
    const workCost = calculator.add(activeWorkCost, deliveredWorkCost);

    const financeSales = calculator.add(
      calculator.add(orderSales, selfProductSales),
      resaleSales
    );

    const financeReceived = calculator.add(
      calculator.add(orderReceived, selfProductReceived),
      resaleReceived
    );

    const financeReceivable = calculator.add(
      calculator.add(orderReceivable, selfProductReceivable),
      resaleReceivable
    );

    const totalExpenses =
      workCost + materialCost + otherExpenses +
      selfProductCost + resaleCost;

    const netProfit = calculator.subtract(financeSales, totalExpenses);
    const actualLedgerCashFlow = calculator.subtract(
      recordedCashIn,
      recordedCashOut
    );

    // Management AI's current finance formula excludes resale.
    // Its "cashFlow" is received minus recorded costs, not ledger cash flow.
    const managementSales = calculator.add(
      orderSales,
      managementSelfProductSales
    );
    const managementReceived = calculator.add(
      orderReceived,
      managementSelfProductReceived
    );
    const managementReceivable = calculator.add(
      orderReceivable,
      managementSelfProductReceivable
    );
    const managementExpenses =
      workCost + materialCost + otherExpenses + managementSelfProductCost;

    const managementNet = calculator.subtract(
      managementSales,
      managementExpenses
    );

    const managementOperatingDifference = calculator.subtract(
      managementReceived,
      managementExpenses
    );

    const expectedSalesDifference =
      resaleSales + (selfProductSales - managementSelfProductSales);
    const expectedReceivedDifference =
      resaleReceived +
      (selfProductReceived - managementSelfProductReceived);
    const expectedReceivableDifference =
      resaleReceivable +
      (selfProductReceivable - managementSelfProductReceivable);
    const expectedExpenseDifference =
      resaleCost + (selfProductCost - managementSelfProductCost);
    const expectedNetDifference =
      expectedSalesDifference - expectedExpenseDifference;

    const checks = [
      compare(
        "Finance Sales vs Management AI Sales",
        financeSales,
        managementSales,
        expectedSalesDifference,
        "Expected difference includes Resale and Self Product normalization differences.",
        ["orders", "deliveredOrders", "selfProducts.sales", "resaleSales"]
      ),
      compare(
        "Finance Received vs Management AI Received",
        financeReceived,
        managementReceived,
        expectedReceivedDifference,
        "Expected difference includes Resale and Self Product normalization differences.",
        ["orders", "deliveredOrders", "selfProducts.sales", "resaleSales"]
      ),
      compare(
        "Finance Receivable vs Management AI Receivable",
        financeReceivable,
        managementReceivable,
        expectedReceivableDifference,
        "Expected difference includes Resale and Self Product normalization differences.",
        ["orders", "deliveredOrders", "selfProducts.sales", "resaleSales"]
      ),
      compare(
        "Finance Net Profit vs Management AI Net Profit",
        netProfit,
        managementNet,
        expectedNetDifference,
        "Expected difference accounts for Resale and Self Product cost normalization.",
        ["Finance summary formula", "Management AI evidence formula"]
      )
    ];

    const dashboard = {
      scope: "ACTIVE_ORDERS_ONLY",
      orderCount: activeOrders.length,
      sales: activeSales,
      received: activeReceived,
      receivable: activeReceivable,
      workCost: activeWorkCost,
      note: "Dashboard main totals use active orders only; delivered orders are shown separately."
    };

    const finance = {
      scope: "ALL_AVAILABLE_RECORDS",
      sales: financeSales,
      received: financeReceived,
      receivable: financeReceivable,
      expenses: {
        workCost,
        materialCost,
        otherExpenses,
        selfProductCost,
        resaleCost,
        total: totalExpenses
      },
      netProfit,
      cashFlow: actualLedgerCashFlow,
      cashFlowDefinition: "paymentReceipts.amount minus supplierPayments.amount",
      cashFlowCoverage: "PARTIAL",
      cashFlowLimitations: [
        "Cash In uses paymentReceipts ledger entries only.",
        "Cash Out uses supplierPayments ledger entries only.",
        "Expense records and work costs are not confirmed payment events.",
        "Self-product and resale received fields are not verified receipt ledgers."
      ]
    };

    const managementAI = {
      scope: "ORDERS_DELIVERED_AND_SELF_PRODUCTS_ONLY",
      sales: managementSales,
      received: managementReceived,
      receivable: managementReceivable,
      expenses: managementExpenses,
      netProfit: managementNet,
      existingCashFlowField: managementOperatingDifference,
      existingCashFlowFieldMeaning:
        "Received minus recorded cost totals; not verified ledger cash flow."
    };

    return res.json({
      success: true,
      module: "Financial Truth & Reconciliation Engine",
      mode: "READ_ONLY",
      generatedAt: new Date().toISOString(),
      overallStatus: "REVIEW_REQUIRED",
      explanation: {
        am: "ይህ ሪፖርት የተለያዩ ሞጁሎችን የስሌት ወሰንና ምንጭ ያነጻጽራል። ልዩነት ብቻውን የተደገመ መዝገብ መኖሩን አያረጋግጥም።",
        en: "This report compares calculation scopes and source totals. A difference alone does not prove duplicate records."
      },
      sources: {
        activeOrders: {
          count: activeOrders.length,
          sales: activeSales,
          received: activeReceived,
          receivable: activeReceivable,
          workCost: activeWorkCost
        },
        deliveredOrders: {
          count: deliveredSnap.size,
          sales: deliveredSales,
          received: deliveredReceived,
          receivable: deliveredReceivable,
          workCost: deliveredWorkCost
        },
        selfProducts: {
          sales: selfProductSales,
          received: selfProductReceived,
          receivable: selfProductReceivable,
          cost: selfProductCost
        },
        managementAISelfProducts: {
          sales: managementSelfProductSales,
          received: managementSelfProductReceived,
          receivable: managementSelfProductReceivable,
          cost: managementSelfProductCost,
          normalization: "positive()"
        },
        resale: {
          sales: resaleSales,
          received: resaleReceived,
          receivable: resaleReceivable,
          cost: resaleCost
        },
        materialPurchases: {
          recordCount: purchasesSnap.size,
          totalCost: materialCost
        },
        otherExpenses: {
          recordCount: expensesSnap.size,
          total: otherExpenses
        },
        paymentLedgers: {
          receiptRecordCount: receiptsSnap.size,
          supplierPaymentRecordCount: supplierPaymentsSnap.size,
          recordedCashIn,
          recordedCashOut,
          ledgerNet: actualLedgerCashFlow
        }
      },
      dashboard,
      finance,
      managementAI,
      checks,
      limitations: [
        "This first version uses all available records; it does not apply a date filter.",
        "Missing or non-numeric amounts are currently normalized to zero to match existing Finance route behavior.",
        "The endpoint does not write, repair, delete, or modify business records.",
        "No duplicate-record conclusion is made without record-level evidence."
      ]
    });
  } catch (error) {
    console.error("Financial Truth Reconciliation Error:", error);
    return res.status(500).json({
      success: false,
      module: "Financial Truth & Reconciliation Engine",
      error: "RECONCILIATION_FAILED"
    });
  }
});

module.exports = router;
