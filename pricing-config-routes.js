"use strict";

const express = require("express");
const router = express.Router();
const { db } = require("./firebase");
const {
    DEFAULT_PRICING_CONFIG,
    normalizePricingConfig
} = require("./pricing-engine");

const configRef = db.collection("pricingSettings").doc("current");

// GET current pricing configuration
router.get("/pricing-config", async (req, res) => {
    try {
        const snapshot = await configRef.get();

        const config = snapshot.exists
            ? normalizePricingConfig(snapshot.data())
            : normalizePricingConfig(DEFAULT_PRICING_CONFIG);

        return res.json({
            success: true,
            config,
            configured: snapshot.exists
        });
    } catch (error) {
        console.error("GET /pricing-config error:", error);

        return res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// OWNER ONLY: update pricing configuration
router.put("/pricing-config", async (req, res) => {
    try {
        const config = normalizePricingConfig(req.body || {});
        const now = new Date().toISOString();

        await configRef.set({
            ...config,
            updatedAt: now
        });

        return res.json({
            success: true,
            message: "Pricing configuration updated",
            config
        });
    } catch (error) {
        console.error("PUT /pricing-config error:", error);

        return res.status(400).json({
            success: false,
            error: error.message
        });
    }
});

module.exports = router;
