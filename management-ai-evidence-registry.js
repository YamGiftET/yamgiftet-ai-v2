"use strict";

const express = require("express");
const router = express.Router();

const providers = new Map();

const VALID_STATUSES = new Set([
  "VERIFIED",
  "DIFFERENCE_EXPLAINED",
  "CONFLICT",
  "INCOMPLETE",
  "NOT_VERIFIED"
]);

function validModuleId(value) {
  return (
    typeof value === "string" &&
    /^[a-z0-9][a-z0-9-]{1,63}$/.test(value)
  );
}

/**
 * Register a read-only evidence provider.
 * Each module must explicitly register itself.
 */
function registerEvidenceProvider(config) {
  if (!config || typeof config !== "object") {
    throw new Error("INVALID_PROVIDER_CONFIG");
  }

  const { moduleId, version, getEvidence } = config;

  if (!validModuleId(moduleId)) {
    throw new Error("INVALID_MODULE_ID");
  }

  if (providers.has(moduleId)) {
    throw new Error("DUPLICATE_EVIDENCE_PROVIDER:" + moduleId);
  }

  if (
    typeof version !== "string" ||
    !version.trim() ||
    typeof getEvidence !== "function"
  ) {
    throw new Error("INVALID_PROVIDER_CONTRACT:" + moduleId);
  }

  providers.set(moduleId, Object.freeze({
    moduleId,
    version,
    getEvidence
  }));

  return true;
}

function normalizeEvidence(moduleId, version, result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("INVALID_EVIDENCE_RESPONSE");
  }

  const status = VALID_STATUSES.has(result.status)
    ? result.status
    : "NOT_VERIFIED";

  const records = Array.isArray(result.records)
    ? result.records.slice(0, 500)
    : [];

  const metrics =
    result.metrics &&
    typeof result.metrics === "object" &&
    !Array.isArray(result.metrics)
      ? result.metrics
      : {};

  return {
    moduleId,
    version,
    status,
    source: result.source || "NOT_PROVIDED",
    scope: result.scope || "NOT_PROVIDED",
    generatedAt: new Date().toISOString(),
    recordCount: records.length,
    records,
    metrics,
    limitations: Array.isArray(result.limitations)
      ? result.limitations
      : ["Evidence limitations were not provided."]
  };
}

/**
 * Collect evidence from explicitly registered modules.
 * Providers must only read existing business records.
 */
async function collectModuleEvidence(context = {}) {
  const evidence = [];

  for (const provider of providers.values()) {
    try {
      const result = await provider.getEvidence({
        requestId: context.requestId || null,
        requestedAt: new Date().toISOString()
      });

      evidence.push(
        normalizeEvidence(
          provider.moduleId,
          provider.version,
          result
        )
      );
    } catch (error) {
      evidence.push({
        moduleId: provider.moduleId,
        version: provider.version,
        status: "NOT_VERIFIED",
        source: "UNKNOWN",
        scope: "UNKNOWN",
        generatedAt: new Date().toISOString(),
        recordCount: 0,
        records: [],
        metrics: {},
        limitations: [
          "Evidence provider failed.",
          String(error.message || "UNKNOWN_ERROR").slice(0, 200)
        ]
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    moduleCount: evidence.length,
    evidence
  };
}

/**
 * Owner authentication is inherited from the global /api middleware
 * already mounted in server.js.
 */
router.get("/management-ai-v2/module-evidence", async (req, res) => {
  try {
    const result = await collectModuleEvidence({
      requestId: req.headers["x-request-id"] || null
    });

    return res.json({
      success: true,
      readOnly: true,
      ...result
    });
  } catch (error) {
    console.error(
      "MANAGEMENT_AI_EVIDENCE_REGISTRY_ERROR:",
      error.message
    );

    return res.status(500).json({
      success: false,
      error: "EVIDENCE_COLLECTION_FAILED",
      status: "NOT_VERIFIED"
    });
  }
});

module.exports = {
  router,
  registerEvidenceProvider,
  collectModuleEvidence
};
