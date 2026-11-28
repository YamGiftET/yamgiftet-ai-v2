const express = require("express");
const { db } = require("./firebase");
const { moveToUniversalTrash } = require("./trash-helper");
const { ensureContact } = require("./contacts-routes");

const router = express.Router();

function clean(value) {
    return String(value ?? "").trim();
}

async function resolveAppointmentOrderId(value, appointmentPhone) {
    const id = clean(value);
    if (!id) return null;

    let orderData = null;
    let canonicalId = id;

    const active = await db.collection("orders").doc(id).get();
    if (active.exists) {
        orderData = active.data() || {};
    } else {
        const delivered = await db.collection("deliveredOrders")
            .where("originalOrderId", "==", id).limit(1).get();

        if (!delivered.empty) {
            const doc = delivered.docs[0];
            orderData = doc.data() || {};
            canonicalId = clean(orderData.originalOrderId) || id;
        } else {
            const deliveredDirect = await db.collection("deliveredOrders").doc(id).get();

            if (deliveredDirect.exists) {
                orderData = deliveredDirect.data() || {};
                canonicalId = clean(orderData.originalOrderId) || id;
            } else {
                const history = await db.collection("orderHistory").doc(id).get();
                if (history.exists) orderData = history.data() || {};
            }
        }
    }

    if (!orderData) return false;

    const normalizeEthiopianPhone = value => {
        let digits = String(value ?? "").replace(/[^0-9]/g, "");

        if (digits.startsWith("0")) digits = "251" + digits.slice(1);
        else if (digits.startsWith("9") && digits.length === 9) digits = "251" + digits;
        else if (digits.startsWith("2510")) digits = "251" + digits.slice(4);

        return digits;
    };

    const orderPhone = normalizeEthiopianPhone(orderData.phone);
    const customerPhone = normalizeEthiopianPhone(appointmentPhone);

    if (!orderPhone || !customerPhone || orderPhone !== customerPhone) {
        return false;
    }

    return canonicalId;
}


/* GET ALL APPOINTMENTS */
router.get("/appointments", async (req, res) => {
    try {
        const snapshot = await db
            .collection("appointments")
            .orderBy("createdAt", "desc")
            .get();

        const appointments = snapshot.docs.map(doc => ({
            id: doc.id,
            ...doc.data()
        }));

        res.json({
            success: true,
            count: appointments.length,
            appointments
        });
    } catch (error) {
        console.error("Appointments GET Error:", error);

        res.status(500).json({
            success: false,
            error: "ቀጠሮዎችን ማምጣት አልተቻለም።"
        });
    }
});

/* GET APPOINTMENT HISTORY */
router.get("/appointments/history", async (req, res) => {
    try {
        const snapshot = await db
            .collection("appointmentHistory")
            .orderBy("archivedAt", "desc")
            .get();

        const history = snapshot.docs.map(doc => ({
            ...doc.data(),
            id: doc.id
        }));

        return res.json({
            success: true,
            count: history.length,
            history
        });
    } catch (error) {
        console.error("Appointment HISTORY GET Error:", error);
        return res.status(500).json({
            success: false,
            error: "የቀጠሮ ታሪክን ማምጣት አልተቻለም።"
        });
    }
});

/* GET ONE APPOINTMENT HISTORY RECORD */
router.get("/appointments/history/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "የHistory ID ያስፈልጋል።"
            });
        }

        const snap = await db
            .collection("appointmentHistory")
            .doc(id)
            .get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "የቀጠሮ ታሪኩ አልተገኘም።"
            });
        }

        return res.json({
            success: true,
            appointment: {
                ...snap.data(),
                id: snap.id
            }
        });
    } catch (error) {
        console.error("Appointment HISTORY GET ONE Error:", error);
        return res.status(500).json({
            success: false,
            error: "የቀጠሮ ታሪኩን ማምጣት አልተቻለም።"
        });
    }
});

/* UPDATE APPOINTMENT HISTORY NOTES */
router.patch("/appointments/history/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const body = req.body || {};

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "የHistory ID ያስፈልጋል።"
            });
        }

        if (!Object.prototype.hasOwnProperty.call(body, "notes")) {
            return res.status(400).json({
                success: false,
                error: "የማስታወሻ መረጃ ያስፈልጋል።"
            });
        }

        if (typeof body.notes !== "string" || body.notes.length > 2000) {
            return res.status(400).json({
                success: false,
                error: "ማስታወሻው ከ2000 ቁምፊ መብለጥ የለበትም።"
            });
        }

        const historyRef = db.collection("appointmentHistory").doc(id);
        const snap = await historyRef.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "የቀጠሮ ታሪኩ አልተገኘም።"
            });
        }

        const notes = clean(body.notes);
        const updatedAt = new Date().toISOString();

        await historyRef.update({ notes, updatedAt });

        return res.json({
            success: true,
            message: "የHistory ማስታወሻ ተቀምጧል።",
            id,
            notes,
            updatedAt
        });
    } catch (error) {
        console.error("Appointment HISTORY NOTES PATCH Error:", error);
        return res.status(500).json({
            success: false,
            error: "የHistory ማስታወሻን ማስቀመጥ አልተቻለም።"
        });
    }
});

/* GET ONE APPOINTMENT */
router.get("/appointments/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Appointment ID ያስፈልጋል።"
            });
        }

        const ref = db.collection("appointments").doc(id);
        const snap = await ref.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "ቀጠሮው አልተገኘም።"
            });
        }

        res.json({
            success: true,
            appointment: {
                id: snap.id,
                ...snap.data()
            }
        });
    } catch (error) {
        console.error("Appointment GET ONE Error:", error);

        res.status(500).json({
            success: false,
            error: "ቀጠሮውን ማምጣት አልተቻለም።"
        });
    }
});

/* CREATE APPOINTMENT */
router.post("/appointments", async (req, res) => {
    try {
        const body = req.body || {};

        const name = clean(body.name);
        const phone = clean(body.phone);
        const date = clean(body.date);
        const gregorianDate = clean(body.gregorianDate);
        const time = clean(body.time);

        if (!name || !phone || !date || !time) {
            return res.status(400).json({
                success: false,
                error: "ስም፣ ስልክ፣ ቀን እና ሰዓት ያስፈልጋሉ።"
            });
        }

        const requestedOrderId = clean(body.orderId);
        const resolvedOrderId = requestedOrderId
            ? await resolveAppointmentOrderId(requestedOrderId, phone)
            : null;

        if (resolvedOrderId === false) {
            return res.status(404).json({
                success: false,
                error: "የተመረጠው Order አልተገኘም።"
            });
        }

        const contact = await ensureContact(name, phone);
        if (!contact || !contact.id) {
            return res.status(500).json({
                success: false,
                error: "Contact ማገናኘት አልተቻለም።"
            });
        }

        const now = new Date().toISOString();
        const appointment = {
            name,
            phone,
            contactId: contact.id,
            orderId: resolvedOrderId,
            date,
            gregorianDate,
            time,
            notes: clean(body.notes),
            status: "scheduled",
            createdAt: now,
            updatedAt: now
        };
        const ref = await db
            .collection("appointments")
            .add(appointment);

        res.status(201).json({
            success: true,
            message: "ቀጠሮው ተመዝግቧል።",
            appointment: {
                id: ref.id,
                ...appointment
            }
        });
    } catch (error) {
        console.error("Appointments CREATE Error:", error);

        res.status(500).json({
            success: false,
            error: "ቀጠሮውን ማስቀመጥ አልተቻለም።"
        });
    }
});

/* UPDATE APPOINTMENT */
router.patch("/appointments/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Appointment ID ያስፈልጋል።"
            });
        }

        const ref = db.collection("appointments").doc(id);
        const snap = await ref.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "ቀጠሮው አልተገኘም።"
            });
        }

        const body = req.body || {};

        const update = {
            name: clean(body.name),
            phone: clean(body.phone),
            date: clean(body.date),
            gregorianDate: clean(body.gregorianDate),
            time: clean(body.time),
            notes: Object.prototype.hasOwnProperty.call(body, "notes") ? clean(body.notes) : snap.data().notes || "",
            updatedAt: new Date().toISOString()
        };

        if (!update.name || !update.phone || !update.date || !update.time) {
            return res.status(400).json({
                success: false,
                error: "ስም፣ ስልክ፣ ቀን እና ሰዓት ያስፈልጋሉ።"
            });
        }

        const bodyHasOrderId = Object.prototype.hasOwnProperty.call(body, "orderId");
        if (bodyHasOrderId) {
            const requestedOrderId = clean(body.orderId);
            const resolvedOrderId = requestedOrderId
                ? await resolveAppointmentOrderId(requestedOrderId, update.phone)
                : null;

            if (resolvedOrderId === false) {
                return res.status(404).json({
                    success: false,
                    error: "የተመረጠው Order አልተገኘም።"
                });
            }
            update.orderId = resolvedOrderId;
        }

        const contact = await ensureContact(update.name, update.phone);
        if (!contact || !contact.id) {
            return res.status(500).json({
                success: false,
                error: "Contact ማገናኘት አልተቻለም።"
            });
        }
        update.contactId = contact.id;

        await ref.update(update);

        res.json({
            success: true,
            message: "ቀጠሮው ተስተካክሏል።",
            appointment: {
                id,
                ...snap.data(),
                ...update
            }
        });
    } catch (error) {
        console.error("Appointments UPDATE Error:", error);

        res.status(500).json({
            success: false,
            error: "ቀጠሮውን ማስተካከል አልተቻለም።"
        });
    }
});


/* COMPLETE / NO-SHOW / CANCEL APPOINTMENT → HISTORY */
router.patch("/appointments/:id/status", async (req, res) => {
    try {
        const id = clean(req.params.id);
        const body = req.body || {};
        const status = clean(body.status).toLowerCase();
        const outcomeNote = clean(body.outcomeNote);

        const allowedStatuses = ["completed", "no_show", "cancelled"];

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Appointment ID ያስፈልጋል።"
            });
        }

        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                error: "ትክክለኛ Status ያስፈልጋል።"
            });
        }

        const appointmentRef = db.collection("appointments").doc(id);
        const historyRef = db.collection("appointmentHistory").doc();
        const now = new Date().toISOString();

        const result = await db.runTransaction(async (transaction) => {
            const snap = await transaction.get(appointmentRef);

            if (!snap.exists) {
                return { notFound: true };
            }

            const appointment = snap.data() || {};

            const historyRecord = {
                ...appointment,
                id,
                status,
                outcomeNote,
                historyAction: status,
                sourceCollection: "appointments",
                archivedAt: now,
                updatedAt: now
            };

            transaction.set(historyRef, historyRecord);
            transaction.delete(appointmentRef);

            return {
                historyId: historyRef.id,
                appointment: historyRecord
            };
        });

        if (result.notFound) {
            return res.status(404).json({
                success: false,
                error: "ቀጠሮው አልተገኘም።"
            });
        }

        return res.json({
            success: true,
            message: "ቀጠሮው ወደ Appointment History ተዛውሯል።",
            historyId: result.historyId,
            appointment: result.appointment
        });

    } catch (error) {
        console.error("Appointment STATUS Error:", error);
        return res.status(500).json({
            success: false,
            error: "የቀጠሮ Status ማዘመን አልተቻለም።"
        });
    }
});

/* DELETE APPOINTMENT HISTORY → UNIVERSAL TRASH */
router.delete("/appointments/history/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "የHistory ID ያስፈልጋል።"
            });
        }

        const ref = db.collection("appointmentHistory").doc(id);
        const snap = await ref.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "የቀጠሮ ታሪኩ አልተገኘም።"
            });
        }

        const data = snap.data() || {};
        const result = await moveToUniversalTrash({
            actor: { uid: req.user?.uid, role: req.user?.role },
            collection: "appointmentHistory",
            id,
            data,
            type: "appointment-history",
            displayName: data.name || "Appointment History",
            extra: {
                deletedFrom: "appointmentHistory"
            }
        });

        return res.json({
            success: true,
            trashed: true,
            trashId: result.trashId,
            message: "የቀጠሮ ታሪኩ ወደ Universal Trash ተወስዷል።"
        });
    } catch (error) {
        console.error("Appointment History DELETE Error:", error);
        return res.status(500).json({
            success: false,
            error: "የቀጠሮ ታሪኩን ወደ Trash መውሰድ አልተቻለም።"
        });
    }
});

/* DELETE → UNIVERSAL TRASH */
router.delete("/appointments/:id", async (req, res) => {
    try {
        const id = clean(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                error: "Appointment ID ያስፈልጋል።"
            });
        }

        const ref = db.collection("appointments").doc(id);
        const snap = await ref.get();

        if (!snap.exists) {
            return res.status(404).json({
                success: false,
                error: "ቀጠሮው አልተገኘም።"
            });
        }

        const data = snap.data() || {};

        const result = await moveToUniversalTrash({
            actor: { uid: req.user?.uid, role: req.user?.role },
            collection: "appointments",
            id,
            data,
            type: "appointment",
            displayName: data.name || "Appointment",
            extra: {
                deletedFrom: "appointments"
            }
        });

        res.json({
            success: true,
            trashed: true,
            trashId: result.trashId,
            message: "🗑️ ቀጠሮው ወደ Universal Trash ተወስዷል።"
        });
    } catch (error) {
        console.error("Appointments DELETE Error:", error);

        res.status(500).json({
            success: false,
            error: "ቀጠሮውን ወደ Trash መውሰድ አልተቻለም።"
        });
    }
});

module.exports = router;
