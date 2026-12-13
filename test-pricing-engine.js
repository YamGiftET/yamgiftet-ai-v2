"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    DEFAULT_PRICING_CONFIG,
    normalizePricingConfig,
    calculatePricing,
    calculateProductionBaseCost
} = require("./pricing-engine");

test("Default pricing percentages equal approved values", () => {
    const config = normalizePricingConfig();

    assert.equal(
        config.expenseCategories.reduce((sum, item) => sum + item.percent, 0),
        69
    );

    assert.equal(config.profitPercent, 25);
    assert.equal(config.vatPercent, 15);
    assert.equal(config.tithePercent, 10);
});

test("Base cost 100 produces final price 209 Birr", () => {
    const result = calculatePricing(100);

    assert.equal(result.baseCost, 100);
    assert.equal(result.expenseTotal, 69);
    assert.equal(result.grossProfit, 25);
    assert.equal(result.vat, 15);
    assert.equal(result.finalPrice, 209);
});

test("Tithe is calculated from gross profit only", () => {
    const result = calculatePricing(100);

    assert.equal(result.tithe, 2.5);
    assert.equal(result.netProfit, 22.5);
    assert.equal(result.finalPrice, 209);
});

test("Tithe is not added to customer price", () => {
    const result = calculatePricing(100);

    assert.equal(
        result.finalPrice,
        result.baseCost +
        result.expenseTotal +
        result.grossProfit +
        result.vat
    );

    assert.notEqual(
        result.finalPrice,
        result.baseCost +
        result.expenseTotal +
        result.grossProfit +
        result.vat +
        result.tithe
    );
});

test("Owner can change expense percentages", () => {
    const config = {
        ...DEFAULT_PRICING_CONFIG,
        expenseCategories: [
            { key: "rent", label: "ኪራይ", percent: 10 },
            { key: "custom", label: "ልዩ ወጪ", percent: 5 }
        ]
    };

    const result = calculatePricing(100, config);

    assert.equal(result.expenseTotal, 15);
    assert.equal(result.finalPrice, 155);
});

test("Owner can remove expense categories", () => {
    const config = {
        ...DEFAULT_PRICING_CONFIG,
        expenseCategories: []
    };

    const result = calculatePricing(100, config);

    assert.equal(result.expenseTotal, 0);
    assert.equal(result.finalPrice, 140);
});

test("Production base includes only actual material and work costs", () => {
    const result = calculateProductionBaseCost({
        materialCost: 100,
        laborCost: 20,
        designCost: 10,
        specialCosts: 5
    });

    assert.equal(result.totalBaseCost, 135);
});

test("Invalid base cost is rejected", () => {
    assert.throws(
        () => calculatePricing(-100),
        /INVALID_PRICING_BASE_COST/
    );
});

test("Invalid percentage is rejected", () => {
    assert.throws(
        () => normalizePricingConfig({
            ...DEFAULT_PRICING_CONFIG,
            profitPercent: 150
        }),
        /INVALID_PRICING_PERCENT/
    );
});

test("Duplicate expense category keys are rejected", () => {
    assert.throws(
        () => normalizePricingConfig({
            ...DEFAULT_PRICING_CONFIG,
            expenseCategories: [
                { key: "rent", label: "Rent", percent: 10 },
                { key: "rent", label: "Other", percent: 5 }
            ]
        }),
        /INVALID_EXPENSE_CATEGORY/
    );
});

test("Fixed Birr expense is added per product unit", () => {
    const config = {
        ...DEFAULT_PRICING_CONFIG,
        expenseCategories: [
            {
                key: "transportFixed",
                label: "ቋሚ ትራንስፖርት",
                mode: "fixed",
                fixedAmount: 12,
                scope: "all"
            }
        ]
    };

    const result = calculatePricing(100, config);
    assert.equal(result.expenseTotal, 12);
    assert.equal(result.finalPrice, 152);
});

test("Selected-product expense applies only to selected product IDs", () => {
    const config = {
        ...DEFAULT_PRICING_CONFIG,
        expenseCategories: [
            {
                key: "special",
                label: "ልዩ ወጪ",
                mode: "fixed",
                fixedAmount: 20,
                scope: "selected",
                productIds: ["product-a"]
            }
        ]
    };

    assert.equal(calculatePricing(100, config, {
        productId: "product-a"
    }).expenseTotal, 20);

    assert.equal(calculatePricing(100, config, {
        productId: "product-b"
    }).expenseTotal, 0);
});

test("Legacy boxPrices are converted to dynamic boxTypes", () => {
    const config = normalizePricingConfig({
        ...DEFAULT_PRICING_CONFIG,
        boxTypes: undefined,
        boxPrices: { small: 30, medium: 60, large: 90 }
    });

    assert.deepEqual(config.boxTypes, [
        { key: "small", label: "Small", price: 30 },
        { key: "medium", label: "Medium", price: 60 },
        { key: "large", label: "Large", price: 90 }
    ]);
});

test("Owner can add custom box types", () => {
    const config = normalizePricingConfig({
        ...DEFAULT_PRICING_CONFIG,
        boxTypes: [
            { key: "giftPremium", label: "Premium Gift Box", price: 250 }
        ]
    });

    assert.equal(config.boxTypes.length, 1);
    assert.equal(config.boxTypes[0].price, 250);
});

test("Invalid duplicate box type keys are rejected", () => {
    assert.throws(() => normalizePricingConfig({
        ...DEFAULT_PRICING_CONFIG,
        boxTypes: [
            { key: "custom", label: "Custom A", price: 10 },
            { key: "custom", label: "Custom B", price: 20 }
        ]
    }), /INVALID_BOX_TYPE/);
});
