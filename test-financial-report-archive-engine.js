"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildDuePeriods,
    createFinancialReportArchiveEngine,
    SETTINGS_COLLECTION,
    SETTINGS_DOCUMENT,
    ARCHIVE_COLLECTION
} = require("./financial-report-archive-engine");

function createMockFirestore() {
    const stores = new Map();
    let generatedId = 0;

    function getStore(collection) {
        if (!stores.has(collection)) {
            stores.set(collection, new Map());
        }
        return stores.get(collection);
    }

    function makeRef(collection, id) {
        return {
            id,
            collection,
            get key() {
                return `${collection}/${id}`;
            }
        };
    }

    const db = {
        collection(name) {
            return {
                doc(id) {
                    return makeRef(name, id || `generated-${++generatedId}`);
                }
            };
        },

        async runTransaction(callback) {
            const writes = [];

            const transaction = {
                async get(ref) {
                    const value = getStore(ref.collection).get(ref.id);

                    return {
                        exists: value !== undefined,
                        data: () => value === undefined
                            ? undefined
                            : structuredClone(value)
                    };
                },

                create(ref, data) {
                    writes.push({
                        type: "create",
                        ref,
                        data: structuredClone(data)
                    });
                },

                set(ref, data) {
                    writes.push({
                        type: "set",
                        ref,
                        data: structuredClone(data)
                    });
                }
            };

            const result = await callback(transaction);

            for (const write of writes) {
                const store = getStore(write.ref.collection);

                if (
                    write.type === "create" &&
                    store.has(write.ref.id)
                ) {
                    throw new Error("DOCUMENT_ALREADY_EXISTS");
                }

                store.set(write.ref.id, write.data);
            }

            return result;
        }
    };

    return {
        db,
        stores,
        getStore
    };
}

function createAudit(db) {
    return {
        writeInTransaction(transaction, event) {
            const ref = db.collection("activityAuditLogs").doc();

            transaction.set(ref, {
                actorUid: event.actor.uid,
                actorRole: event.actor.role,
                eventType: event.eventType,
                module: event.module,
                recordId: event.recordId,
                result: event.result,
                metadata: event.metadata
            });

            return { id: ref.id };
        }
    };
}

test("buildDuePeriods creates daily periods through yesterday", () => {
    const due = buildDuePeriods(
        "2024-09-11",
        "2024-09-13"
    );

    assert.deepEqual(
        due.daily.map(period => period.startDate),
        ["2024-09-11", "2024-09-12"]
    );

    assert.equal(due.monthly.length, 0);
    assert.equal(due.yearly.length, 0);
});

test("buildDuePeriods skips partial activation month and year", () => {
    const due = buildDuePeriods(
        "2024-09-12",
        "2024-10-12"
    );

    assert.equal(due.daily.length, 30);
    assert.equal(due.monthly.length, 0);
    assert.equal(due.yearly.length, 0);
});

test("buildDuePeriods closes completed Ethiopian month and year", () => {
    const due = buildDuePeriods(
        "2024-09-11",
        "2025-09-11"
    );

    assert.equal(due.monthly.length, 13);
    assert.equal(due.yearly.length, 1);
    assert.equal(due.yearly[0].year, 2017);
});

test("initialize stores activation date only once", async () => {
    const { db, getStore } = createMockFirestore();

    let currentTime = new Date("2024-09-11T08:00:00.000Z");

    const engine = createFinancialReportArchiveEngine({
        db,
        activityAudit: createAudit(db),
        clock: () => currentTime,
        loadSources: async () => ({})
    });

    const first = await engine.initialize();

    currentTime = new Date("2024-09-12T08:00:00.000Z");

    const second = await engine.initialize();

    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(first.activationDate, "2024-09-11");
    assert.equal(second.activationDate, "2024-09-11");

    const settings = getStore(SETTINGS_COLLECTION).get(SETTINGS_DOCUMENT);

    assert.equal(settings.activationDate, "2024-09-11");
    assert.equal(settings.timezone, "Africa/Addis_Ababa");
});

test("first activation day creates no closed reports", async () => {
    const { db, getStore } = createMockFirestore();

    const engine = createFinancialReportArchiveEngine({
        db,
        activityAudit: createAudit(db),
        clock: () => new Date("2024-09-11T08:00:00.000Z"),
        loadSources: async () => ({})
    });

    const result = await engine.closeDueReports();

    assert.equal(result.checked, 0);
    assert.equal(result.created, 0);
    assert.equal(getStore(ARCHIVE_COLLECTION).size, 0);
});

test("archives due reports once and writes matching audit events", async () => {
    const { db, getStore } = createMockFirestore();

    let sourceLoads = 0;
    let currentTime = new Date("2024-09-11T08:00:00.000Z");

    const engine = createFinancialReportArchiveEngine({
        db,
        activityAudit: createAudit(db),
        clock: () => currentTime,
        loadSources: async () => {
            sourceLoads += 1;
            return {
                expenses: [
                    {
                        expenseDate: "2024-09-11",
                        amount: 50
                    }
                ]
            };
        }
    });

    await engine.initialize();
    currentTime = new Date("2024-09-13T08:00:00.000Z");

    const first = await engine.closeDueReports();

    assert.equal(first.checked, 2);
    assert.equal(first.created, 2);
    assert.equal(first.skipped, 0);
    assert.equal(sourceLoads, 1);

    const archives = getStore(ARCHIVE_COLLECTION);
    const auditLogs = getStore("activityAuditLogs");

    assert.equal(archives.size, 2);
    assert.equal(auditLogs.size, 2);

    for (const archive of archives.values()) {
        assert.equal(archive.status, "closed");
        assert.equal(archive.archivePolicy, "immutable-v1");
        assert.equal(archive.detailsSchemaVersion, 1);
        assert.equal(archive.details.available, true);
        assert.ok(Array.isArray(archive.details.collections.expenses));
        assert.equal(archive.timezone, "Africa/Addis_Ababa");
        assert.equal(archive.periodType, archive.period.periodType);
        assert.equal(archive.periodStartDate, archive.period.startDate);
        assert.equal(archive.periodEndDate, archive.period.endDate);
        assert.equal(
            archive.periodEndExclusiveDate,
            archive.period.endExclusiveDate
        );
        assert.equal(archive.ethiopianYear, archive.period.year);
        assert.equal(archive.ethiopianMonth, archive.period.month);
        assert.equal(archive.ethiopianDay, archive.period.day ?? null);
        assert.equal(
            archive.ethiopianMonthName,
            archive.period.monthName
        );
    }

    for (const audit of auditLogs.values()) {
        assert.equal(audit.eventType, "financial_report.closed");
        assert.equal(audit.actorRole, "system");
        assert.equal(audit.result, "success");
    }

    const second = await engine.closeDueReports();

    assert.equal(second.checked, 2);
    assert.equal(second.created, 0);
    assert.equal(second.skipped, 2);
    assert.equal(archives.size, 2);
    assert.equal(auditLogs.size, 2);
    assert.equal(sourceLoads, 2);
});


test("archive details are period-filtered and omit private identifiers and receipt URLs", async () => {
    const { db, getStore } = createMockFirestore();
    let currentTime = new Date("2024-09-11T08:00:00.000Z");

    const engine = createFinancialReportArchiveEngine({
        db,
        activityAudit: createAudit(db),
        clock: () => currentTime,
        loadSources: async () => ({
            expenses: [
                {
                    id: "private-expense-id",
                    title: "Rent",
                    category: "Rent",
                    amount: 100,
                    expenseDate: "2024-09-11",
                    reference: "private-reference"
                },
                {
                    id: "next-day-id",
                    title: "Later",
                    amount: 200,
                    expenseDate: "2024-09-12"
                }
            ],
            paymentReceipts: [
                {
                    id: "private-receipt-id",
                    amount: 75,
                    paymentDate: "2024-09-11",
                    receiptUrl: "https://private.example/receipt"
                }
            ]
        })
    });

    await engine.initialize();
    currentTime = new Date("2024-09-12T08:00:00.000Z");
    await engine.closeDueReports();

    const archive = getStore(ARCHIVE_COLLECTION).get("daily_2024-09-11");
    assert.ok(archive);
    assert.equal(archive.details.collections.expenses.length, 1);
    assert.equal(archive.details.collections.expenses[0].title, "Rent");
    assert.equal(archive.details.collections.expenses[0].amount, 100);
    assert.equal("id" in archive.details.collections.expenses[0], false);
    assert.equal("reference" in archive.details.collections.expenses[0], false);

    assert.equal(archive.details.collections.paymentReceipts.length, 1);
    assert.equal(archive.details.collections.paymentReceipts[0].amount, 75);
    assert.equal("receiptUrl" in archive.details.collections.paymentReceipts[0], false);
    assert.equal("id" in archive.details.collections.paymentReceipts[0], false);
});

test("does not load sources when no report period is due", async () => {
    const { db } = createMockFirestore();

    let sourceLoads = 0;

    const engine = createFinancialReportArchiveEngine({
        db,
        activityAudit: createAudit(db),
        clock: () => new Date("2024-09-11T08:00:00.000Z"),
        loadSources: async () => {
            sourceLoads += 1;
            return {};
        }
    });

    await engine.closeDueReports();

    assert.equal(sourceLoads, 0);
});
