"use strict";

const DEFAULT_PRICING_CONFIG = Object.freeze({
    version: 2,
    expenseCategories: [
        { key: "rent", label: "ኪራይ", percent: 20 },
        { key: "internet", label: "ኢንተርኔት", percent: 4 },
        { key: "electricity", label: "መብራት", percent: 2 },
        { key: "cleaning", label: "ጽዳት", percent: 1 },
        { key: "transport", label: "ትራንስፖርት", percent: 10 },
        { key: "employee", label: "የሰራተኛ ወጪ", percent: 10 },
        { key: "expansion", label: "ማስፋፊያ", percent: 10 },
        { key: "water", label: "ውሃ", percent: 1 },
        { key: "packaging", label: "ማሸጊያ", percent: 5 },
        { key: "other", label: "ሌሎች ወጪዎች", percent: 2 },
        { key: "damage", label: "ብክነት / ጉዳት", percent: 2 },
        { key: "bankFees", label: "የባንክ ክፍያ", percent: 2 }
    ],
    profitPercent: 25,
    vatPercent: 15,
    tithePercent: 10,
    boxTypes: [
        { key: "small", label: "Small", price: 50 },
        { key: "medium", label: "Medium", price: 100 },
        { key: "large", label: "Large", price: 150 }
    ],
    boxPrices: { small: 50, medium: 100, large: 150 }
});

function roundMoney(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

function validPercent(value, field) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
        throw new Error("INVALID_PRICING_PERCENT:" + field);
    }
    return n;
}

function normalizePricingConfig(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("INVALID_PRICING_CONFIG");
    }

    const categories = input.expenseCategories === undefined
        ? DEFAULT_PRICING_CONFIG.expenseCategories
        : input.expenseCategories;

    if (!Array.isArray(categories) || categories.length > 50) {
        throw new Error("INVALID_EXPENSE_CATEGORIES");
    }

    const seen = new Set();

    const expenseCategories = categories.map((item) => {
        if (!item || typeof item !== "object") {
            throw new Error("INVALID_EXPENSE_CATEGORY");
        }

        const key = String(item.key || "").trim();
        const label = String(item.label || "").trim();

        if (
            !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(key) ||
            !label ||
            label.length > 100 ||
            seen.has(key)
        ) {
            throw new Error("INVALID_EXPENSE_CATEGORY");
        }

        seen.add(key);

        const mode = item.mode === undefined ? "percent" : item.mode;
        if (!["percent", "fixed"].includes(mode)) {
            throw new Error("INVALID_EXPENSE_MODE:" + key);
        }

        const scope = item.scope === undefined ? "all" : item.scope;
        if (!["all", "selected"].includes(scope)) {
            throw new Error("INVALID_EXPENSE_SCOPE:" + key);
        }

        const productIds = item.productIds === undefined ? [] : item.productIds;
        if (
            !Array.isArray(productIds) ||
            productIds.length > 500 ||
            productIds.some(id => typeof id !== "string" || !id.trim() || id.length > 150)
        ) {
            throw new Error("INVALID_EXPENSE_PRODUCT_IDS:" + key);
        }

        return {
            key,
            label,
            mode,
            percent: mode === "percent"
                ? validPercent(item.percent === undefined ? 0 : item.percent, key)
                : 0,
            fixedAmount: mode === "fixed"
                ? (() => {
                    const n = Number(item.fixedAmount === undefined ? 0 : item.fixedAmount);
                    if (!Number.isFinite(n) || n < 0 || n > 100000000) {
                        throw new Error("INVALID_FIXED_EXPENSE:" + key);
                    }
                    return roundMoney(n);
                })()
                : 0,
            scope,
            productIds: [...new Set(productIds.map(id => id.trim()))]
        };
    });

    let boxTypesInput = input.boxTypes;

    // የቀድሞ boxPrices መቼቶችን ወደ አዲሱ ቅርጽ ይቀይራል።
    if (boxTypesInput === undefined) {
        const oldPrices = input.boxPrices === undefined
            ? DEFAULT_PRICING_CONFIG.boxPrices
            : input.boxPrices;

        if (!oldPrices || typeof oldPrices !== "object" || Array.isArray(oldPrices)) {
            throw new Error("INVALID_BOX_PRICES");
        }

        boxTypesInput = ["small", "medium", "large"].map(key => ({
            key,
            label: key.charAt(0).toUpperCase() + key.slice(1),
            price: oldPrices[key]
        }));
    }

    if (!Array.isArray(boxTypesInput) || boxTypesInput.length > 100) {
        throw new Error("INVALID_BOX_TYPES");
    }

    const boxKeys = new Set();

    const boxTypes = boxTypesInput.map(item => {
        if (!item || typeof item !== "object") {
            throw new Error("INVALID_BOX_TYPE");
        }

        const key = String(item.key || "").trim();
        const label = String(item.label || "").trim();
        const price = Number(item.price);

        if (
            !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(key) ||
            !label ||
            label.length > 100 ||
            boxKeys.has(key) ||
            !Number.isFinite(price) ||
            price < 0 ||
            price > 100000000
        ) {
            throw new Error("INVALID_BOX_TYPE");
        }

        boxKeys.add(key);
        return { key, label, price: roundMoney(price) };
    });

    // የቀድሞ Dashboard ኮድ እንዳይበላሽ የሶስቱን ቁልፎች እንጠብቃለን።
    const boxPrices = {};
    for (const key of ["small", "medium", "large"]) {
        const found = boxTypes.find(item => item.key === key);
        boxPrices[key] = found
            ? found.price
            : Number(
                input.boxPrices && input.boxPrices[key] !== undefined
                    ? input.boxPrices[key]
                    : DEFAULT_PRICING_CONFIG.boxPrices[key]
            );
    }

    return {
        version: 2,
        expenseCategories,
        profitPercent: validPercent(
            input.profitPercent === undefined
                ? DEFAULT_PRICING_CONFIG.profitPercent
                : input.profitPercent,
            "profitPercent"
        ),
        vatPercent: validPercent(
            input.vatPercent === undefined
                ? DEFAULT_PRICING_CONFIG.vatPercent
                : input.vatPercent,
            "vatPercent"
        ),
        tithePercent: validPercent(
            input.tithePercent === undefined
                ? DEFAULT_PRICING_CONFIG.tithePercent
                : input.tithePercent,
            "tithePercent"
        ),
        boxTypes,
        boxPrices
    };
}

function calculatePricing(
    baseCost,
    config = DEFAULT_PRICING_CONFIG,
    options = {}
) {
    const base = Number(baseCost);

    if (!Number.isFinite(base) || base < 0) {
        throw new Error("INVALID_PRICING_BASE_COST");
    }

    const settings = normalizePricingConfig(config);
    const productId = String(options.productId || "").trim();

    const applicableCategories = settings.expenseCategories.filter(category => {
        if (category.scope === "all") return true;
        return Boolean(productId && category.productIds.includes(productId));
    });

    const expenseLines = applicableCategories.map(category => {
        const amount = category.mode === "fixed"
            ? category.fixedAmount
            : roundMoney(base * category.percent / 100);

        return {
            key: category.key,
            label: category.label,
            mode: category.mode,
            percent: category.percent,
            fixedAmount: category.fixedAmount,
            scope: category.scope,
            amount: roundMoney(amount)
        };
    });

    const expenseTotal = roundMoney(
        expenseLines.reduce((sum, item) => sum + item.amount, 0)
    );

    const grossProfit = roundMoney(base * settings.profitPercent / 100);
    const vat = roundMoney(base * settings.vatPercent / 100);
    const tithe = roundMoney(grossProfit * settings.tithePercent / 100);
    const netProfit = roundMoney(grossProfit - tithe);

    const finalPrice = roundMoney(
        base + expenseTotal + grossProfit + vat
    );

    return {
        baseCost: roundMoney(base),
        expenseLines,
        expenseTotal,
        profitPercent: settings.profitPercent,
        grossProfit,
        vatPercent: settings.vatPercent,
        vat,
        finalPrice,
        tithePercent: settings.tithePercent,
        tithe,
        netProfit,
        totalExpensePercent: roundMoney(
            expenseLines.reduce(
                (sum, item) => sum + (item.mode === "percent" ? item.percent : 0),
                0
            )
        )
    };
}

function calculateProductionBaseCost({
    materialCost = 0,
    laborCost = 0,
    designCost = 0,
    specialCosts = 0
} = {}) {
    const values = {
        materialCost,
        laborCost,
        designCost,
        specialCosts
    };

    for (const [key, value] of Object.entries(values)) {
        const amount = Number(value);
        if (!Number.isFinite(amount) || amount < 0) {
            throw new Error("INVALID_PRODUCTION_COST:" + key);
        }
        values[key] = amount;
    }

    return {
        materialCost: roundMoney(values.materialCost),
        laborCost: roundMoney(values.laborCost),
        designCost: roundMoney(values.designCost),
        specialCosts: roundMoney(values.specialCosts),
        totalBaseCost: roundMoney(
            values.materialCost +
            values.laborCost +
            values.designCost +
            values.specialCosts
        )
    };
}

module.exports = {
    DEFAULT_PRICING_CONFIG,
    normalizePricingConfig,
    calculatePricing,
    calculateProductionBaseCost,
    roundMoney
};
