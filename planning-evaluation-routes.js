const express = require("express");
const crypto = require("crypto");
const { db } = require("./firebase");
const { calculatePlanningEvaluation } = require("./planning-evaluation-engine");

const router = express.Router();

function clean(value) {
    return String(value ?? "").trim();
}

function isPurchaseMetric(metric) {
    return ["purchases", "raw_material_purchases"].includes(clean(metric));
}

function isValidISODate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
}

function nowISO() {
    return new Date().toISOString();
}


router.get("/planning", async (req, res) => {
    try {
        const snap = await db
            .collection("planning")
            .orderBy("createdAt", "desc")
            .get();

        const plans = snap.docs.map(doc => ({
            id: doc.id,
            ...doc.data()
        }));

        res.json({
            success: true,
            plans
        });
    } catch (error) {
        console.error("Planning LIST Error:", error);

        res.status(500).json({
            success: false,
            error: "Planning Plans ማንበብ አልተቻለም።"
        });
    }
});

router.get("/planning/:id/evaluation", async (req, res) => {
    try {
        const id = clean(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Planning ID ያስፈልጋል።"
            });
        }

        const doc = await db.collection("planning").doc(id).get();

        if (!doc.exists) {
            return res.status(404).json({
                success: false,
                error: "Planning Plan አልተገኘም።"
            });
        }

        const plan = {
            id: doc.id,
            ...doc.data()
        };

        const evaluation = await calculatePlanningEvaluation(db, plan);

        res.json({
            success: true,
            evaluation
        });
    } catch (error) {
        console.error("Planning EVALUATION Error:", error);

        res.status(500).json({
            success: false,
            error: "Planning Evaluation ማስላት አልተቻለም።"
        });
    }
});

router.post("/planning/check-duplicate", async (req, res) => {
    try {
        const body = req.body || {};
        const title = clean(body.title);
        const metric = clean(body.metric);
        const periodType = clean(body.periodType);
        const startDate = clean(body.startDate);
        const endDate = clean(body.endDate);
        const supplierId = isPurchaseMetric(metric) ? clean(body.supplierId) : "";

        if (!title || !metric || !periodType || !startDate || !endDate) {
            return res.status(400).json({
                success: false,
                error: "የPlanning ድግግሞሽ ለመፈተሽ አስፈላጊ መረጃ ይጎድላል።"
            });
        }

        if (!isValidISODate(startDate) || !isValidISODate(endDate) ||
            endDate < startDate) {
            return res.status(400).json({
                success: false,
                error: "Start Date እና End Date ትክክለኛና በቅደም ተከተል ያሉ ቀኖች መሆን አለባቸው።"
            });
        }

        const snap = await db.collection("planning").get();

        const matches = snap.docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(plan =>
                clean(plan.title).toLowerCase() === title.toLowerCase() &&
                clean(plan.metric).toLowerCase() === metric.toLowerCase() &&
                clean(plan.supplierId) === supplierId &&
                clean(plan.periodType).toLowerCase() === periodType.toLowerCase() &&
                clean(plan.startDate) === startDate &&
                clean(plan.endDate) === endDate
            )
            .map(plan => ({
                id: plan.id,
                title: plan.title,
                metric: plan.metric,
                supplierId: clean(plan.supplierId),
                target: plan.target,
                unit: plan.unit,
                periodType: plan.periodType,
                startDate: plan.startDate,
                endDate: plan.endDate
            }));

        return res.json({
            success: true,
            duplicate: matches.length > 0,
            warning: matches.length > 0
                ? "ተመሳሳይ ርዕስ፣ መለኪያና የጊዜ ወሰን ያለው Planning እቅድ አስቀድሞ አለ።"
                : null,
            matches
        });
    } catch (error) {
        console.error("Planning DUPLICATE CHECK Error:", error);

        return res.status(500).json({
            success: false,
            error: "Planning ድግግሞሽን ማረጋገጥ አልተቻለም።"
        });
    }
});

router.post("/planning", async (req, res) => {
    try {
        const body = req.body || {};

        const title = clean(body.title);
        const metric = clean(body.metric);
        const unit = clean(body.unit);
        const periodType = clean(body.periodType);
        const startDate = clean(body.startDate);
        const endDate = clean(body.endDate);
        const notes = clean(body.notes);
        const requestedSupplierId = clean(body.supplierId);
        const supplierId = isPurchaseMetric(metric) ? requestedSupplierId : "";

        if (requestedSupplierId && !isPurchaseMetric(metric)) {
            return res.status(400).json({
                success: false,
                error: "አቅራቢ መምረጥ የሚቻለው ለግዢ ዕቅድ ብቻ ነው።"
            });
        }

        const target = Number(body.target);

        if (!title || !metric || !periodType || !startDate || !endDate) {
            return res.status(400).json({
                success: false,
                error: "የPlanning Target አስፈላጊ መረጃ ይጎድላል።"
            });
        }

        if (!Number.isFinite(target) || target < 0) {
            return res.status(400).json({
                success: false,
                error: "Target ትክክለኛ ቁጥር መሆን አለበት።"
            });
        }

        if (!isValidISODate(startDate) || !isValidISODate(endDate)) {
            return res.status(400).json({
                success: false,
                error: "Start Date እና End Date ትክክለኛ YYYY-MM-DD ቀኖች መሆን አለባቸው።"
            });
        }

        if (endDate < startDate) {
            return res.status(400).json({
                success: false,
                error: "End Date ከ Start Date በፊት መሆን አይችልም።"
            });
        }

        if (supplierId) {
            const supplierSnap = await db.collection("suppliers").doc(supplierId).get();
            if (!supplierSnap.exists) {
                return res.status(400).json({
                    success: false,
                    error: "የተመረጠው አቅራቢ አልተገኘም።"
                });
            }
        }

        const now = nowISO();

        const plan = {
            title,
            metric,
            supplierId,
            target,
            unit,
            periodType,
            startDate,
            endDate,
            notes,
            createdAt: now,
            updatedAt: now
        };

        const requestId = clean(body.requestId);

        // Preserve legacy behavior when no requestId is supplied.
        if (!requestId) {
            const ref = await db.collection("planning").add(plan);

            return res.status(201).json({
                success: true,
                plan: {
                    id: ref.id,
                    ...plan
                }
            });
        }

        const payloadHash = crypto
            .createHash("sha256")
            .update(JSON.stringify({
                title, metric, supplierId, target, unit, periodType,
                startDate, endDate, notes
            }))
            .digest("hex");

        const requestKey = crypto
            .createHash("sha256")
            .update(requestId)
            .digest("hex");

        const idempotencyRef = db
            .collection("planningIdempotency")
            .doc(requestKey);

        const result = await db.runTransaction(async (transaction) => {
            const existing = await transaction.get(idempotencyRef);

            if (existing.exists) {
                const previous = existing.data();

                if (previous.payloadHash !== payloadHash || !previous.result) {
                    return { conflict: true };
                }

                return {
                    duplicate: true,
                    plan: previous.result
                };
            }

            const planRef = db.collection("planning").doc();
            const savedPlan = {
                id: planRef.id,
                ...plan
            };

            transaction.set(planRef, plan);

            transaction.set(idempotencyRef, {
                payloadHash,
                result: savedPlan,
                createdAt: now
            });

            return {
                duplicate: false,
                plan: savedPlan
            };
        });

        if (result.conflict) {
            return res.status(409).json({
                success: false,
                error: "ይህ requestId ከተለየ Planning payload ጋር ቀድሞ ተጠቅሟል።"
            });
        }

        return res.status(result.duplicate ? 200 : 201).json({
            success: true,
            duplicate: result.duplicate,
            plan: result.plan
        });
    } catch (error) {
        console.error("Planning CREATE Error:", error);

        res.status(500).json({
            success: false,
            error: "Planning Target ማስቀመጥ አልተቻለም።"
        });
    }
});


// Planning change history is stored separately from the plan document.
router.get("/planning/:id/history", async (req, res) => {
    try {
        const id = clean(req.params.id);
        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Planning ID ያስፈልጋል።"
            });
        }

        const planSnap = await db.collection("planning").doc(id).get();
        if (!planSnap.exists) {
            return res.status(404).json({
                success: false,
                error: "Planning Plan አልተገኘም።"
            });
        }

        const snap = await db.collection("planningHistory")
            .where("planId", "==", id)
            .get();

        const history = snap.docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .sort((a, b) =>
                clean(b.createdAt).localeCompare(clean(a.createdAt))
            );

        return res.json({ success: true, planId: id, history });
    } catch (error) {
        console.error("Planning HISTORY Error:", error);
        return res.status(500).json({
            success: false,
            error: "የPlanning History ማንበብ አልተቻለም።"
        });
    }
});

// Update plan fields and save before/after snapshots atomically.
router.patch("/planning/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const body = req.body || {};

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Planning ID ያስፈልጋል።"
            });
        }

        const textFields = [
            "title", "metric", "unit", "periodType",
            "startDate", "endDate", "notes", "supplierId"
        ];
        const allowedFields = [...textFields, "target"];
        const updates = {};

        for (const field of allowedFields) {
            if (!Object.prototype.hasOwnProperty.call(body, field)) continue;

            if (textFields.includes(field)) {
                updates[field] = clean(body[field]);
            } else {
                const target = Number(body.target);
                if (!Number.isFinite(target) || target < 0) {
                    return res.status(400).json({
                        success: false,
                        error: "Target ዜሮ ወይም ከዚያ በላይ የሆነ ቁጥር መሆን አለበት።"
                    });
                }
                updates.target = target;
            }
        }

        if (updates.supplierId) {
            const supplierSnap = await db.collection("suppliers").doc(updates.supplierId).get();
            if (!supplierSnap.exists) {
                return res.status(400).json({
                    success: false,
                    error: "የተመረጠው አቅራቢ አልተገኘም።"
                });
            }
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({
                success: false,
                error: "ለማስተካከል ቢያንስ አንድ መስክ ያስፈልጋል።"
            });
        }

        const planRef = db.collection("planning").doc(id);
        const historyRef = db.collection("planningHistory").doc();
        const now = nowISO();

        const result = await db.runTransaction(async transaction => {
            const snap = await transaction.get(planRef);
            if (!snap.exists) return { notFound: true };

            const before = snap.data() || {};
            const after = { ...before, ...updates };

            if (
                isPurchaseMetric(before.metric) &&
                !isPurchaseMetric(after.metric)
            ) {
                updates.supplierId = "";
                after.supplierId = "";
            }

            if (
                Object.prototype.hasOwnProperty.call(updates, "supplierId") &&
                clean(updates.supplierId) &&
                !isPurchaseMetric(after.metric)
            ) {
                const error = new Error("አቅራቢ መምረጥ የሚቻለው ለግዢ ዕቅድ ብቻ ነው።");
                error.statusCode = 400;
                throw error;
            }

            if (
                !clean(after.title) ||
                !clean(after.metric) ||
                !clean(after.periodType) ||
                !isValidISODate(clean(after.startDate)) ||
                !isValidISODate(clean(after.endDate)) ||
                clean(after.endDate) < clean(after.startDate)
            ) {
                const error = new Error(
                    "Title, Metric, Period Type እና ትክክለኛ የቀን ወሰን ያስፈልጋሉ።"
                );
                error.statusCode = 400;
                throw error;
            }

            after.updatedAt = now;

            transaction.set(historyRef, {
                planId: id,
                action: "updated",
                changedFields: Object.keys(updates),
                before,
                after,
                createdAt: now
            });

            transaction.update(planRef, {
                ...updates,
                updatedAt: now
            });

            return {
                plan: { id, ...after },
                historyId: historyRef.id
            };
        });

        if (result.notFound) {
            return res.status(404).json({
                success: false,
                error: "Planning Plan አልተገኘም።"
            });
        }

        return res.json({
            success: true,
            plan: result.plan,
            historyId: result.historyId
        });
    } catch (error) {
        console.error("Planning UPDATE Error:", error);
        return res.status(error.statusCode || 500).json({
            success: false,
            error: error.statusCode === 400
                ? error.message
                : "Planning እቅድን ማስተካከል አልተቻለም።"
        });
    }
});

module.exports = router;
