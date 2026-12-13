"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    buildDailyReport,
    buildMonthlyReport,
    buildYearlyReport,
    parseDate
} = require("./monthly-report-engine");

test("includes only records inside the Ethiopian month", () => {
    const report = buildMonthlyReport({
        year: 2017,
        month: 1,
        sources: {
            orders: [
                {
                    id: "in",
                    orderDate: "2024-09-11",
                    totalAmount: 100,
                    deposit: 30,
                    remaining: 70,
                    workCost: 20
                },
                {
                    id: "out",
                    orderDate: "2024-10-11",
                    totalAmount: 900
                }
            ]
        }
    });

    assert.equal(report.totals.sales, 100);
    assert.equal(report.totals.received, 30);
    assert.equal(report.totals.receivable, 70);
    assert.equal(report.totals.expenses.workCost, 20);
});

test("does not double count an order archived as delivered", () => {
    const report = buildMonthlyReport({
        year: 2017,
        month: 1,
        sources: {
            orders: [
                {
                    id: "order-1",
                    orderDate: "2024-09-12",
                    totalAmount: 500,
                    deposit: 100,
                    remaining: 400,
                    workCost: 50
                }
            ],
            deliveredOrders: [
                {
                    id: "delivered-1",
                    originalOrderId: "order-1",
                    deliveredAt: "2024-09-13",
                    totalAmount: 500,
                    deposit: 100,
                    remaining: 400,
                    workCost: 50
                }
            ]
        }
    });

    assert.equal(report.totals.sales, 500);
    assert.equal(report.totals.received, 100);
    assert.equal(report.totals.expenses.workCost, 50);
    assert.equal(report.recordCounts.orders, 0);
    assert.equal(report.recordCounts.deliveredOrders, 1);
});

test("keeps sales and verified cash flow separate", () => {
    const report = buildMonthlyReport({
        year: 2017,
        month: 1,
        sources: {
            resaleSales: [{
                saleDate: "2024-09-12",
                totalSales: 200,
                received: 80,
                receivable: 120,
                totalCost: 100
            }],
            paymentReceipts: [{
                paymentDate: "2024-09-12",
                amount: 25
            }],
            supplierPayments: [{
                paymentDate: "2024-09-12",
                amount: 10
            }]
        }
    });

    assert.equal(report.totals.sales, 200);
    assert.equal(report.totals.received, 80);
    assert.equal(report.totals.cashFlow.recordedCashIn, 25);
    assert.equal(report.totals.cashFlow.recordedCashOut, 10);
    assert.equal(report.totals.cashFlow.net, 15);
    assert.equal(report.totals.cashFlow.coverageStatus, "partial");
});

test("includes gift package sales without treating received as verified cash flow", () => {
    const report = buildMonthlyReport({
        year: 2017,
        month: 1,
        sources: {
            giftPackageSales: [{
                saleDate: "2024-09-12",
                totalSales: 300,
                totalCost: 180,
                received: 100,
                receivable: 200
            }],
            paymentReceipts: [{
                paymentDate: "2024-09-12",
                amount: 40
            }],
            supplierPayments: [{
                paymentDate: "2024-09-12",
                amount: 15
            }]
        }
    });

    assert.equal(report.totals.sales, 300);
    assert.equal(report.totals.received, 100);
    assert.equal(report.totals.receivable, 200);
    assert.equal(report.totals.expenses.giftPackageCost, 180);
    assert.equal(report.totals.expenses.total, 180);
    assert.equal(report.totals.profit.net, 120);
    assert.equal(report.totals.cashFlow.recordedCashIn, 40);
    assert.equal(report.totals.cashFlow.recordedCashOut, 15);
    assert.equal(report.totals.cashFlow.net, 25);
    assert.equal(report.recordCounts.giftPackageSales, 1);
});

test("includes Pagume sixth day in a six-day leap month", () => {
    const report = buildMonthlyReport({
        year: 2015,
        month: 13,
        sources: {
            expenses: [
                { expenseDate: "2023-09-11", amount: 60 },
                { expenseDate: "2023-09-12", amount: 900 }
            ]
        }
    });

    assert.equal(report.period.days, 6);
    assert.equal(report.totals.expenses.otherExpenses, 60);
});

test("supports Firestore Timestamp-like date values", () => {
    const date = parseDate({
        toDate: () => new Date("2024-09-12T12:00:00.000Z")
    });

    assert.equal(date.toISOString(), "2024-09-12T12:00:00.000Z");
});

test("marks stock, reservations and balances as carried forward", () => {
    const report = buildMonthlyReport({
        year: 2017,
        month: 1
    });

    assert.equal(report.carryForward.stockReset, false);
    assert.equal(report.carryForward.reservationsReset, false);
    assert.equal(report.carryForward.customerReceivablesReset, false);
    assert.equal(report.carryForward.supplierPayablesReset, false);
});


test("daily report includes only the requested Addis business date", () => {
    const report = buildDailyReport({
        year: 2017,
        month: 1,
        day: 1,
        sources: {
            expenses: [
                { expenseDate: "2024-09-10", amount: 900 },
                { expenseDate: "2024-09-11", amount: 60 },
                { expenseDate: "2024-09-12", amount: 700 }
            ]
        }
    });

    assert.equal(report.period.periodType, "daily");
    assert.equal(report.totals.expenses.otherExpenses, 60);
    assert.equal(report.recordCounts.expenses, 1);
    assert.equal(report.calculationVersion, "ethiopian-daily-v1");
});

test("yearly report includes the full Ethiopian year", () => {
    const report = buildYearlyReport({
        year: 2017,
        sources: {
            expenses: [
                { expenseDate: "2024-09-11", amount: 10 },
                { expenseDate: "2025-09-10", amount: 20 },
                { expenseDate: "2025-09-11", amount: 900 }
            ]
        }
    });

    assert.equal(report.period.periodType, "yearly");
    assert.equal(report.period.startDate, "2024-09-11");
    assert.equal(report.period.endExclusiveDate, "2025-09-11");
    assert.equal(report.totals.expenses.otherExpenses, 30);
    assert.equal(report.recordCounts.expenses, 2);
    assert.equal(report.calculationVersion, "ethiopian-yearly-v1");
});


test("provides recorded expense items and category totals without double counting", () => {
    const report = buildMonthlyReport({
        year: 2017,
        month: 1,
        sources: {
            expenses: [
                {
                    title: "የሱቅ ኪራይ",
                    category: "ኪራይ",
                    amount: 100,
                    expenseDate: "2024-09-12"
                },
                {
                    title: "ግብር",
                    category: "ታክስ",
                    amount: 25,
                    expenseDate: "2024-09-13"
                },
                {
                    title: "ሌላ ክፍያ",
                    amount: 5,
                    expenseDate: "2024-09-14"
                },
                {
                    title: "ከወሩ ውጭ",
                    category: "ኪራይ",
                    amount: 900,
                    expenseDate: "2024-10-12"
                }
            ]
        }
    });

    const expenses = report.totals.expenses;
    const detail = expenses.otherExpenseDetails;

    assert.equal(expenses.otherExpenses, 130);
    assert.equal(expenses.total, 130);
    assert.equal(detail.recordedTotal, 130);
    assert.equal(detail.items.length, 3);
    assert.equal(detail.items[2].category, "ሌላ");
    assert.deepEqual(
        detail.categories.map(item => [item.category, item.total]),
        [["ኪራይ", 100], ["ታክስ", 25], ["ሌላ", 5]]
    );
    assert.equal(
        detail.items.reduce((total, item) => total + item.amount, 0),
        expenses.otherExpenses
    );
});
