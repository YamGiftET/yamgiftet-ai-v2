"use strict";

const {
    getAddisBusinessDate,
    getEthiopianDateFromGregorian,
    getEthiopianDayPeriod,
    getEthiopianReportPeriod,
    getEthiopianYearPeriod,
    ethiopianToJDN,
    jdnToEthiopian
} = require("./ethiopian-report-period");

const defaultBuilders = require("./monthly-report-engine");

const SETTINGS_COLLECTION = "financialReportSettings";
const SETTINGS_DOCUMENT = "ethiopianReports";
const ARCHIVE_COLLECTION = "financialReportArchives";
const SYSTEM_ACTOR = {
    uid: "system:ethiopian-report-scheduler",
    role: "system"
};

function assertDependencies({ db, activityAudit }) {
    if (!db || typeof db.collection !== "function") {
        throw new Error("REPORT_ARCHIVE_DATABASE_REQUIRED");
    }

    if (
        !activityAudit ||
        typeof activityAudit.writeInTransaction !== "function"
    ) {
        throw new Error("REPORT_ARCHIVE_AUDIT_REQUIRED");
    }
}

function periodDocumentId(period) {
    if (period.periodType === "daily") {
        return `daily_${period.startDate}`;
    }

    if (period.periodType === "monthly") {
        return `monthly_${period.year}-${String(period.month).padStart(2, "0")}`;
    }

    if (period.periodType === "yearly") {
        return `yearly_${period.year}`;
    }

    throw new Error("REPORT_PERIOD_TYPE_INVALID");
}

function compareDates(left, right) {
    return String(left).localeCompare(String(right));
}

function buildDuePeriods(activationDate, todayDate) {
    if (compareDates(activationDate, todayDate) > 0) {
        throw new Error("REPORT_ACTIVATION_DATE_INVALID");
    }

    const activation = getEthiopianDateFromGregorian(activationDate);
    const today = getEthiopianDateFromGregorian(todayDate);

    const activationJdn = ethiopianToJDN(
        activation.year,
        activation.month,
        activation.day
    );

    const todayJdn = ethiopianToJDN(
        today.year,
        today.month,
        today.day
    );

    const daily = [];

    for (let jdn = activationJdn; jdn < todayJdn; jdn += 1) {
        const date = jdnToEthiopian(jdn);
        daily.push(
            getEthiopianDayPeriod(date.year, date.month, date.day)
        );
    }

    const monthly = [];

    for (let year = activation.year; year <= today.year; year += 1) {
        for (let month = 1; month <= 13; month += 1) {
            const period = getEthiopianReportPeriod(year, month);

            if (
                compareDates(period.startDate, activationDate) >= 0 &&
                compareDates(period.endExclusiveDate, todayDate) <= 0
            ) {
                monthly.push(period);
            }
        }
    }

    const yearly = [];

    for (let year = activation.year; year <= today.year; year += 1) {
        const period = getEthiopianYearPeriod(year);

        if (
            compareDates(period.startDate, activationDate) >= 0 &&
            compareDates(period.endExclusiveDate, todayDate) <= 0
        ) {
            yearly.push(period);
        }
    }

    return { daily, monthly, yearly };
}

function reportArguments(period, sources) {
    if (period.periodType === "daily") {
        return {
            year: period.year,
            month: period.month,
            day: period.day,
            sources
        };
    }

    if (period.periodType === "monthly") {
        return {
            year: period.year,
            month: period.month,
            sources
        };
    }

    return {
        year: period.year,
        sources
    };
}


const DETAIL_COLLECTIONS = Object.freeze({
    orders: {
        dates: ["orderDate", "createdAt"],
        fields: [
            "productName", "orderInfo", "quantity", "unit",
            "totalAmount", "deposit", "remaining", "workCost",
            "profit", "orderDate", "pickupDate", "status",
            "createdAt", "updatedAt"
        ]
    },
    deliveredOrders: {
        dates: ["deliveredAt", "orderDate", "createdAt"],
        fields: [
            "productName", "orderInfo", "quantity", "unit",
            "totalAmount", "deposit", "remaining", "workCost",
            "profit", "orderDate", "pickupDate", "deliveredAt",
            "createdAt", "updatedAt"
        ]
    },
    materialPurchases: {
        dates: ["purchaseDate", "createdAt"],
        fields: [
            "materialName", "category", "unit", "quantity",
            "unitCost", "totalCost", "supplierName",
            "supplierPaidAmount", "supplierDueAmount",
            "supplierPaymentStatus", "purchaseDate",
            "length", "width", "thickness", "dimensionUnit",
            "area", "areaUnit", "createdAt", "updatedAt"
        ]
    },
    resalePurchases: {
        dates: ["purchaseDate", "createdAt"],
        fields: [
            "productName", "enteredQuantity", "enteredUnit",
            "enteredUnitCost", "quantity", "unit", "unitCost",
            "totalCost", "supplierName", "supplierPaidAmount",
            "supplierDueAmount", "supplierPaymentStatus",
            "purchaseDate", "createdAt", "updatedAt"
        ]
    },
    expenses: {
        dates: ["expenseDate", "createdAt"],
        fields: [
            "title", "category", "amount", "expenseDate",
            "description", "paymentMethod", "createdAt", "updatedAt"
        ]
    },
    resaleSales: {
        dates: ["saleDate", "createdAt"],
        fields: [
            "productName", "quantity", "unit", "salePrice",
            "unitCost", "totalSales", "totalCost", "totalProfit",
            "received", "receivable", "paymentStatus", "saleDate",
            "notes", "createdAt", "updatedAt"
        ]
    },
    giftPackageSales: {
        dates: ["saleDate", "createdAt"],
        fields: [
            "mode", "packageName", "quantity", "unit", "salePrice",
            "unitCost", "totalSales", "totalCost", "totalProfit",
            "received", "receivable", "paymentStatus", "saleDate",
            "notes", "createdAt", "updatedAt"
        ]
    },
    selfProductSales: {
        dates: ["saleDate", "createdAt"],
        fields: [
            "productName", "quantity", "unit", "salePrice",
            "unitCost", "totalSales", "totalCost", "totalProfit",
            "received", "paidAmount", "saleDate", "notes",
            "createdAt", "updatedAt"
        ]
    },
    paymentReceipts: {
        dates: ["paymentDate", "createdAt"],
        fields: [
            "amount", "paymentType", "paymentDate",
            "paymentInfo", "paymentMethod", "note", "createdAt"
        ]
    },
    supplierPayments: {
        dates: ["paymentDate", "createdAt"],
        fields: [
            "supplierName", "materialName", "purchaseTotal",
            "amount", "paymentDate", "paymentTime", "notes",
            "createdAt"
        ]
    }
});

function archiveRecordData(record) {
    if (record && typeof record.data === "function") {
        return record.data() || {};
    }
    return record && typeof record === "object" ? record : {};
}

function sanitizeArchiveRecord(record, allowedFields) {
    const source = archiveRecordData(record);
    const clean = {};

    for (const field of allowedFields) {
        const value = source[field];
        if (
            value !== undefined &&
            value !== null &&
            ["string", "number", "boolean"].includes(typeof value)
        ) {
            clean[field] = value;
        }
    }

    return clean;
}

function buildArchiveDetails(period, sources) {
    const collections = {};

    for (const [name, config] of Object.entries(DETAIL_COLLECTIONS)) {
        const selected = defaultBuilders.selectPeriodRecords(
            sources[name],
            config.dates,
            period
        );

        collections[name] = selected.map(record =>
            sanitizeArchiveRecord(record, config.fields)
        );
    }

    const deliveredOriginalIds = new Set(
        (sources.deliveredOrders || [])
            .map(record => archiveRecordData(record).originalOrderId)
            .filter(Boolean)
            .map(String)
    );

    const activeOrders = defaultBuilders.selectPeriodRecords(
        sources.orders,
        DETAIL_COLLECTIONS.orders.dates,
        period
    ).filter(record => {
        const id = archiveRecordData(record).id;
        return !deliveredOriginalIds.has(String(id || ""));
    });

    collections.orders = activeOrders.map(record =>
        sanitizeArchiveRecord(record, DETAIL_COLLECTIONS.orders.fields)
    );

    return {
        schemaVersion: 1,
        available: true,
        collections
    };
}

function createFinancialReportArchiveEngine({
    db,
    activityAudit,
    clock = () => new Date(),
    loadSources,
    builders = defaultBuilders
} = {}) {
    assertDependencies({ db, activityAudit });

    if (typeof loadSources !== "function") {
        throw new Error("REPORT_ARCHIVE_SOURCE_LOADER_REQUIRED");
    }

    const settingsRef = db
        .collection(SETTINGS_COLLECTION)
        .doc(SETTINGS_DOCUMENT);

    const archiveCollection = db.collection(ARCHIVE_COLLECTION);

    function now() {
        const value = clock();

        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
            throw new Error("REPORT_ARCHIVE_CLOCK_INVALID");
        }

        return value;
    }

    async function initialize() {
        const initializedAt = now();
        const activationDate = getAddisBusinessDate(initializedAt);

        return db.runTransaction(async transaction => {
            const snapshot = await transaction.get(settingsRef);

            if (snapshot.exists) {
                const existing = snapshot.data() || {};

                if (
                    typeof existing.activationDate !== "string" ||
                    !/^\d{4}-\d{2}-\d{2}$/.test(existing.activationDate)
                ) {
                    throw new Error("REPORT_ARCHIVE_SETTINGS_INVALID");
                }

                return {
                    activationDate: existing.activationDate,
                    created: false
                };
            }

            transaction.create(settingsRef, {
                activationDate,
                timezone: "Africa/Addis_Ababa",
                calendar: "ethiopian",
                status: "active",
                createdAt: initializedAt.toISOString(),
                createdBy: SYSTEM_ACTOR.uid
            });

            return {
                activationDate,
                created: true
            };
        });
    }

    async function archiveOne(period, sources, archivedAt) {
        const id = periodDocumentId(period);
        const ref = archiveCollection.doc(id);
        const builderName = period.periodType === "daily"
            ? "buildDailyReport"
            : period.periodType === "monthly"
                ? "buildMonthlyReport"
                : "buildYearlyReport";

        const builder = builders[builderName];

        if (typeof builder !== "function") {
            throw new Error("REPORT_ARCHIVE_BUILDER_MISSING");
        }

        const report = builder(reportArguments(period, sources));
        const details = buildArchiveDetails(period, sources);

        return db.runTransaction(async transaction => {
            const existing = await transaction.get(ref);

            if (existing.exists) {
                return {
                    id,
                    created: false
                };
            }

            const archivedReport = {
                ...report,
                detailsSchemaVersion: details.schemaVersion,
                details,
                periodType: period.periodType,
                periodStartDate: period.startDate,
                periodEndDate: period.endDate,
                periodEndExclusiveDate: period.endExclusiveDate,
                ethiopianYear: period.year,
                ethiopianMonth: period.month,
                ethiopianDay: period.day ?? null,
                ethiopianMonthName: period.monthName,
                status: "closed",
                archiveId: id,
                archivedAt: archivedAt.toISOString(),
                archivePolicy: "immutable-v1",
                timezone: "Africa/Addis_Ababa"
            };

            transaction.create(ref, archivedReport);

            activityAudit.writeInTransaction(transaction, {
                actor: SYSTEM_ACTOR,
                eventType: "financial_report.closed",
                module: "financial_reports",
                recordId: id,
                result: "success",
                metadata: {
                    periodType: period.periodType,
                    periodStart: period.startDate,
                    periodEnd: period.endDate,
                    calculationVersion: report.calculationVersion
                }
            });

            return {
                id,
                created: true
            };
        });
    }

    async function closeDueReports() {
        const initialized = await initialize();
        const closedAt = now();
        const todayDate = getAddisBusinessDate(closedAt);

        const due = buildDuePeriods(
            initialized.activationDate,
            todayDate
        );

        const periods = [
            ...due.daily,
            ...due.monthly,
            ...due.yearly
        ];

        if (periods.length === 0) {
            return {
                activationDate: initialized.activationDate,
                businessDate: todayDate,
                checked: 0,
                created: 0,
                skipped: 0,
                results: []
            };
        }

        const sources = await loadSources();
        const results = [];

        for (const period of periods) {
            results.push(
                await archiveOne(period, sources, closedAt)
            );
        }

        return {
            activationDate: initialized.activationDate,
            businessDate: todayDate,
            checked: results.length,
            created: results.filter(item => item.created).length,
            skipped: results.filter(item => !item.created).length,
            results
        };
    }

    return {
        initialize,
        closeDueReports
    };
}

module.exports = {
    SETTINGS_COLLECTION,
    SETTINGS_DOCUMENT,
    ARCHIVE_COLLECTION,
    SYSTEM_ACTOR,
    periodDocumentId,
    buildDuePeriods,
    createFinancialReportArchiveEngine
};
