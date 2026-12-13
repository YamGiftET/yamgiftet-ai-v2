"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const calendar = require("./ethiopian-report-period");

test("Ethiopian New Year 2017 maps to Gregorian 2024-09-11", () => {
    assert.deepEqual(
        calendar.getEthiopianDateFromGregorian("2024-09-11"),
        { year: 2017, month: 1, day: 1 }
    );
});

test("Gregorian 2024-09-10 is the final day of Ethiopian 2016", () => {
    assert.deepEqual(
        calendar.getEthiopianDateFromGregorian("2024-09-10"),
        { year: 2016, month: 13, day: 5 }
    );
});

test("Pagume has five or six days according to Ethiopian leap rule", () => {
    assert.equal(calendar.getEthiopianMonthDays(2016, 13), 5);
    assert.equal(calendar.getEthiopianMonthDays(2015, 13), 6);
});

test("Meskerem 2017 period boundaries are correct", () => {
    const period = calendar.getEthiopianReportPeriod(2017, 1);

    assert.equal(period.startDate, "2024-09-11");
    assert.equal(period.endDate, "2024-10-10");
    assert.equal(period.endExclusiveDate, "2024-10-11");
    assert.equal(period.days, 30);
});

test("Pagume 2015 period includes all six days", () => {
    const period = calendar.getEthiopianReportPeriod(2015, 13);

    assert.equal(period.monthName, "ጳጉሜን");
    assert.equal(period.days, 6);
    assert.equal(period.endDate, "2023-09-11");
    assert.equal(period.endExclusiveDate, "2023-09-12");
});

test("Addis business date helper uses the local date, not UTC date", () => {
    assert.equal(
        calendar.getAddisBusinessDate(new Date("2024-09-10T22:00:00.000Z")),
        "2024-09-11"
    );

    assert.equal(
        calendar.getAddisBusinessDate("2024-09-10T20:59:59.000Z"),
        "2024-09-10"
    );

    assert.equal(
        calendar.getAddisBusinessDate("2024-09-10"),
        "2024-09-10"
    );
});

test("ISO timestamp uses Addis Ababa business date", () => {
    assert.deepEqual(
        calendar.getEthiopianDateFromGregorian("2024-09-10T22:00:00.000Z"),
        { year: 2017, month: 1, day: 1 }
    );
});

test("Date-only values remain unchanged business dates", () => {
    assert.deepEqual(
        calendar.getEthiopianDateFromGregorian("2024-09-10"),
        { year: 2016, month: 13, day: 5 }
    );
});

test("Date objects use Addis Ababa business date", () => {
    assert.deepEqual(
        calendar.getEthiopianDateFromGregorian(new Date("2024-09-10T22:00:00.000Z")),
        { year: 2017, month: 1, day: 1 }
    );
});

test("Firestore Timestamp-like values use Addis Ababa business date", () => {
    const timestamp = { toDate: () => new Date("2024-09-10T22:00:00.000Z") };
    assert.deepEqual(
        calendar.getEthiopianDateFromGregorian(timestamp),
        { year: 2017, month: 1, day: 1 }
    );
});

test("Daily period uses Addis midnight boundaries", () => {
    const period = calendar.getEthiopianDayPeriod(2017, 1, 1);
    assert.equal(period.startDate, "2024-09-11");
    assert.equal(period.endExclusiveDate, "2024-09-12");
    assert.equal(period.startAt, "2024-09-10T21:00:00.000Z");
    assert.equal(period.endExclusiveAt, "2024-09-11T21:00:00.000Z");
    assert.equal(period.periodType, "daily");
});

test("Yearly period covers Ethiopian New Year to next New Year", () => {
    const period = calendar.getEthiopianYearPeriod(2017);
    assert.equal(period.startDate, "2024-09-11");
    assert.equal(period.endExclusiveDate, "2025-09-11");
    assert.equal(period.periodType, "yearly");
    assert.equal(period.days, 365);
});

test("Invalid Ethiopian dates are rejected", () => {
    assert.throws(
        () => calendar.getEthiopianReportPeriod(2016, 14),
        TypeError
    );

    assert.throws(
        () => calendar.ethiopianToJDN(2016, 13, 6),
        TypeError
    );
});

test("Invalid Gregorian dates are rejected", () => {
    assert.throws(
        () => calendar.getEthiopianDateFromGregorian("2024-02-30"),
        TypeError
    );
});

test("Gregorian and Ethiopian conversion round-trip", () => {
    const dates = [
        "2024-09-11",
        "2024-10-10",
        "2025-01-01",
        "2025-09-10"
    ];

    for (const date of dates) {
        const ethiopian = calendar.getEthiopianDateFromGregorian(date);
        const jdn = calendar.ethiopianToJDN(
            ethiopian.year,
            ethiopian.month,
            ethiopian.day
        );

        assert.equal(
            calendar.jdnToGregorian(jdn) &&
            [
                String(calendar.jdnToGregorian(jdn).year).padStart(4, "0"),
                String(calendar.jdnToGregorian(jdn).month).padStart(2, "0"),
                String(calendar.jdnToGregorian(jdn).day).padStart(2, "0")
            ].join("-"),
            date
        );
    }
});
