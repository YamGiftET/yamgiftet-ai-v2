"use strict";

const ETHIOPIAN_EPOCH = 1724221;

const ETHIOPIAN_MONTHS = [
    "መስከረም", "ጥቅምት", "ኅዳር", "ታኅሣሥ",
    "ጥር", "የካቲት", "መጋቢት", "ሚያዝያ",
    "ግንቦት", "ሰኔ", "ሐምሌ", "ነሐሴ", "ጳጉሜን"
];

function assertInteger(value, name, min, max) {
    if (
        !Number.isInteger(value) ||
        value < min ||
        (max !== undefined && value > max)
    ) {
        throw new TypeError(`${name} is invalid`);
    }
}

function getEthiopianMonthDays(year, month) {
    assertInteger(year, "year", 1);
    assertInteger(month, "month", 1, 13);

    if (month !== 13) return 30;
    return year % 4 === 3 ? 6 : 5;
}

function ethiopianToJDN(year, month, day) {
    assertInteger(year, "year", 1);
    assertInteger(month, "month", 1, 13);
    assertInteger(day, "day", 1, getEthiopianMonthDays(year, month));

    return (
        ETHIOPIAN_EPOCH +
        365 * (year - 1) +
        Math.floor(year / 4) +
        30 * (month - 1) +
        day - 1
    );
}

function gregorianToJDN(year, month, day) {
    assertInteger(year, "Gregorian year", 1);
    assertInteger(month, "Gregorian month", 1, 12);
    assertInteger(day, "Gregorian day", 1, 31);

    const check = new Date(Date.UTC(year, month - 1, day));
    if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() + 1 !== month ||
        check.getUTCDate() !== day
    ) {
        throw new TypeError("Gregorian date is invalid");
    }

    const a = Math.floor((14 - month) / 12);
    const y = year + 4800 - a;
    const m = month + 12 * a - 3;

    return (
        day +
        Math.floor((153 * m + 2) / 5) +
        365 * y +
        Math.floor(y / 4) -
        Math.floor(y / 100) +
        Math.floor(y / 400) -
        32045
    );
}

function jdnToEthiopian(jdn) {
    if (!Number.isInteger(jdn)) {
        throw new TypeError("JDN must be an integer");
    }

    let year = Math.max(
        1,
        Math.floor((4 * (jdn - ETHIOPIAN_EPOCH) + 1463) / 1461)
    );

    while (jdn < ethiopianToJDN(year, 1, 1)) {
        year--;
    }

    while (jdn >= ethiopianToJDN(year + 1, 1, 1)) {
        year++;
    }

    const firstDay = ethiopianToJDN(year, 1, 1);
    const dayOfYear = jdn - firstDay;
    const month = Math.floor(dayOfYear / 30) + 1;
    const day = (dayOfYear % 30) + 1;

    return { year, month, day };
}

function jdnToGregorian(jdn) {
    const a = jdn + 32044;
    const b = Math.floor((4 * a + 3) / 146097);
    const c = a - Math.floor((146097 * b) / 4);
    const d = Math.floor((4 * c + 3) / 1461);
    const e = c - Math.floor((1461 * d) / 4);
    const m = Math.floor((5 * e + 2) / 153);

    return {
        year: 100 * b + d - 4800 + Math.floor(m / 10),
        month: m + 3 - 12 * Math.floor(m / 10),
        day: e - Math.floor((153 * m + 2) / 5) + 1
    };
}

function formatGregorianDate(date) {
    return [
        String(date.year).padStart(4, "0"),
        String(date.month).padStart(2, "0"),
        String(date.day).padStart(2, "0")
    ].join("-");
}

function parseGregorianDate(value) {
    let year;
    let month;
    let day;

    if (value instanceof Date) {
        if (!Number.isFinite(value.getTime())) {
            throw new TypeError("Date is invalid");
        }
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Africa/Addis_Ababa",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(value);
        const get = (type) => parts.find((part) => part.type === type)?.value;
        year = Number(get("year"));
        month = Number(get("month"));
        day = Number(get("day"));
    } else if (typeof value === "string") {
        const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

        if (dateOnly) {
            year = Number(dateOnly[1]);
            month = Number(dateOnly[2]);
            day = Number(dateOnly[3]);
        } else {
            const timestamp = new Date(value);
            if (!Number.isFinite(timestamp.getTime())) {
                throw new TypeError("Date string is invalid");
            }
            const parts = new Intl.DateTimeFormat("en-CA", {
                timeZone: "Africa/Addis_Ababa",
                year: "numeric",
                month: "2-digit",
                day: "2-digit"
            }).formatToParts(timestamp);
            const get = (type) => parts.find((part) => part.type === type)?.value;
            year = Number(get("year"));
            month = Number(get("month"));
            day = Number(get("day"));
        }
    } else if (value && typeof value.toDate === "function") {
        return parseGregorianDate(value.toDate());
    } else {
        throw new TypeError("Date must be a Date object, string, or Firestore Timestamp");
    }

    gregorianToJDN(year, month, day);
    return { year, month, day };
}

function addisMidnightISO(date) {
    const parts = parseGregorianDate(date);
    return new Date(
        Date.UTC(parts.year, parts.month - 1, parts.day) - (3 * 60 * 60 * 1000)
    ).toISOString();
}

function buildPeriodBounds(startJdn, endExclusiveJdn, metadata) {
    const startGregorian = jdnToGregorian(startJdn);
    const endGregorian = jdnToGregorian(endExclusiveJdn - 1);
    const nextGregorian = jdnToGregorian(endExclusiveJdn);
    const startDate = formatGregorianDate(startGregorian);
    const endDate = formatGregorianDate(endGregorian);
    const endExclusiveDate = formatGregorianDate(nextGregorian);

    return {
        calendar: "ethiopian",
        ...metadata,
        startDate,
        endDate,
        endExclusiveDate,
        startAt: addisMidnightISO(startDate),
        endExclusiveAt: addisMidnightISO(endExclusiveDate)
    };
}

function getAddisBusinessDate(value = new Date()) {
    const date = parseGregorianDate(value);
    return formatGregorianDate(date);
}

function getEthiopianDateFromGregorian(value) {
    const date = parseGregorianDate(value);
    return jdnToEthiopian(
        gregorianToJDN(date.year, date.month, date.day)
    );
}

function getEthiopianReportPeriod(year, month) {
    assertInteger(year, "year", 1);
    assertInteger(month, "month", 1, 13);

    const firstJdn = ethiopianToJDN(year, month, 1);
    const days = getEthiopianMonthDays(year, month);

    return buildPeriodBounds(firstJdn, firstJdn + days, {
        periodType: "monthly",
        year,
        month,
        monthName: ETHIOPIAN_MONTHS[month - 1],
        days
    });
}

function getEthiopianDayPeriod(year, month, day) {
    assertInteger(year, "year", 1);
    assertInteger(month, "month", 1, 13);
    assertInteger(day, "day", 1, getEthiopianMonthDays(year, month));

    const startJdn = ethiopianToJDN(year, month, day);
    return buildPeriodBounds(startJdn, startJdn + 1, {
        periodType: "daily",
        year,
        month,
        day,
        monthName: ETHIOPIAN_MONTHS[month - 1],
        days: 1
    });
}

function getEthiopianYearPeriod(year) {
    assertInteger(year, "year", 1);

    const startJdn = ethiopianToJDN(year, 1, 1);
    const endExclusiveJdn = ethiopianToJDN(year + 1, 1, 1);

    return buildPeriodBounds(startJdn, endExclusiveJdn, {
        periodType: "yearly",
        year,
        month: null,
        monthName: "ዓመት",
        days: endExclusiveJdn - startJdn
    });
}

function getEthiopianReportPeriodForDate(value) {
    const date = getEthiopianDateFromGregorian(value);
    return getEthiopianReportPeriod(date.year, date.month);
}

module.exports = {
    ETHIOPIAN_MONTHS,
    getEthiopianMonthDays,
    ethiopianToJDN,
    jdnToEthiopian,
    gregorianToJDN,
    jdnToGregorian,
    parseGregorianDate,
    getAddisBusinessDate,
    getEthiopianDateFromGregorian,
    getEthiopianReportPeriod,
    getEthiopianDayPeriod,
    getEthiopianYearPeriod,
    getEthiopianReportPeriodForDate
};
