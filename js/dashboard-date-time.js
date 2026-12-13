(function (window) {
    "use strict";

    const TIME_ZONE = "Africa/Addis_Ababa";

    function isDateOnly(value) {
        return typeof value === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(value);
    }

    function parseDate(value) {
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value;
        }

        if (typeof value === "number" || typeof value === "string") {
            const parsed = new Date(value);
            return Number.isNaN(parsed.getTime()) ? null : parsed;
        }

        return null;
    }

    function formatDate(value) {
        if (value === null || value === undefined || value === "") return "-";

        if (isDateOnly(value)) {
            const parts = value.split("-").map(Number);
            const [year, month, day] = parts;

            if (
                !Number.isInteger(year) || year < 1 ||
                !Number.isInteger(month) || month < 1 || month > 13 ||
                !Number.isInteger(day) || day < 1 ||
                typeof getEthiopianMonthDays !== "function" ||
                day > getEthiopianMonthDays(year, month) ||
                typeof formatEthiopianDate !== "function"
            ) {
                return String(value);
            }

            return formatEthiopianDate(year, month, day);
        }

        const date = parseDate(value);
        if (!date) return String(value);

        if (typeof gregorianToEthiopian !== "function" ||
            typeof formatEthiopianDate !== "function") {
            return String(value);
        }

        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: TIME_ZONE,
            year: "numeric",
            month: "numeric",
            day: "numeric"
        }).formatToParts(date);

        const values = Object.fromEntries(
            parts.filter(part => part.type !== "literal")
                .map(part => [part.type, Number(part.value)])
        );

        const ethiopian = gregorianToEthiopian(
            new Date(Date.UTC(values.year, values.month - 1, values.day, 12))
        );

        return formatEthiopianDate(
            ethiopian.year,
            ethiopian.month,
            ethiopian.day
        );
    }

    function formatTime(value) {
        const date = parseDate(value);
        if (!date) return "-";

        return new Intl.DateTimeFormat("en-US", {
            timeZone: TIME_ZONE,
            hour: "numeric",
            minute: "2-digit",
            hour12: true
        }).format(date);
    }

    function formatDateTime(value) {
        if (value === null || value === undefined || value === "") return "-";
        if (isDateOnly(value)) return formatDate(value);

        const date = parseDate(value);
        if (!date) return String(value);

        return formatDate(date) + " " + formatTime(date);
    }

    window.YamDashboardDateTime = Object.freeze({
        formatDate,
        formatTime,
        formatDateTime
    });
})(window);
