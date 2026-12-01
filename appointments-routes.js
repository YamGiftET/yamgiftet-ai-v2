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
        const actorRole = clean(req.user?.role);
        const actorUid = clean(req.user?.uid);
        const isCustomer = actorRole === "customer";

        const date = clean(body.date);
        const gregorianDate = clean(body.gregorianDate);
        const time = clean(body.time);

        if (!date || !time) {
            return res.status(400).json({
                success: false,
                error: "ቀን እና ሰዓት ያስፈልጋሉ።"
            });
        }

        let name = "";
        let phone = "";
        let contact = null;
        let customerUid = null;
        let resolvedOrderId = null;

        if (isCustomer) {
            if (!actorUid) {
                return res.status(401).json({
                    success: false,
                    error: "የCustomer Account UID አልተገኘም።"
                });
            }

            const linkSnap = await db
                .collection("customerAccountLinks")
                .doc(actorUid)
                .get();

            if (!linkSnap.exists) {
                return res.status(403).json({
                    success: false,
                    error: "Active Customer Account Link አልተገኘም።"
                });
            }

            const link = linkSnap.data() || {};
            const contactId = clean(link.contactId);

            if (
                link.status !== "active" ||
                clean(link.uid) !== actorUid ||
                !contactId
            ) {
                return res.status(403).json({
                    success: false,
                    error: "Customer Account Link ንቁ አይደለም።"
                });
            }

            const contactSnap = await db
                .collection("contacts")
                .doc(contactId)
                .get();

            if (!contactSnap.exists) {
                return res.status(403).json({
                    success: false,
                    error: "የተያያዘው Customer Contact አልተገኘም።"
                });
            }

            const contactData = contactSnap.data() || {};

            if (clean(contactData.customerUid) !== actorUid) {
                return res.status(403).json({
                    success: false,
                    error: "Customer Contact Ownership አልተረጋገጠም።"
                });
            }

            name = clean(contactData.name);
            phone = clean(contactData.phone);
            customerUid = actorUid;
            contact = { id: contactId, ...contactData };

            if (!name || !phone) {
                return res.status(400).json({
                    success: false,
                    error: "በCustomer Contact ላይ ስምና ስልክ መሟላት አለባቸው።"
                });
            }
        } else {
            name = clean(body.name);
            phone = clean(body.phone);

            if (!name || !phone) {
                return res.status(400).json({
                    success: false,
                    error: "ስምና ስልክ ያስፈልጋሉ።"
                });
            }

            const requestedOrderId = clean(body.orderId);
            resolvedOrderId = requestedOrderId
                ? await resolveAppointmentOrderId(requestedOrderId, phone)
                : null;

            if (resolvedOrderId === false) {
                return res.status(404).json({
                    success: false,
                    error: "የተመረጠው Order አልተገኘም።"
                });
            }

            contact = await ensureContact(name, phone);
            if (!contact || !contact.id) {
                return res.status(500).json({
                    success: false,
                    error: "Contact ማገናኘት አልተቻለም።"
                });
            }
        }

        const now = new Date().toISOString();
        const appointment = {
            name,
            phone,
            contactId: contact.id,
            customerUid,
            orderId: resolvedOrderId,
            date,
            gregorianDate,
            time,
            notes: clean(body.notes),
            status: isCustomer ? "pending" : "scheduled",
            createdByUid: actorUid || null,
            createdByRole: actorRole || null,
            createdAt: now,
            updatedAt: now
        };

        const ref = await db
            .collection("appointments")
            .add(appointment);

        return res.status(201).json({
            success: true,
            message: isCustomer
                ? "የቀጠሮ ጥያቄዎ ተመዝግቧል። የOwner/Manager ማረጋገጫ ይጠብቁ።"
                : "ቀጠሮው ተመዝግቧል።",
            appointment: {
                id: ref.id,
                ...appointment
            }
        });
    } catch (error) {
        console.error("Appointments CREATE Error:", error);

        return res.status(500).json({
            success: false,
            error: "ቀጠሮውን ማስቀመጥ አልተቻለም።"
        });
    }
});

/* ASSIGN APPOINTMENT TO EMPLOYEE */
router.post("/appointments/:id/assign", async (req, res) => {
  try {
    const id = clean(req.params.id);
    const employeeUid = req.body?.employeeUid;

    if (!id || id.length > 128) {
      return res.status(400).json({
        success: false,
        error: "የቀጠሮ ID ትክክል አይደለም።"
      });
    }

    if (typeof employeeUid !== "string" || !employeeUid.trim() || employeeUid.trim().length > 128) {
      return res.status(400).json({
        success: false,
        error: "የሰራተኛ UID ያስፈልጋል።"
      });
    }

    const assignment = req.app.locals.recordAssignment;
    if (!assignment || typeof assignment.assign !== "function") {
      return res.status(503).json({
        success: false,
        error: "የAssignment አገልግሎት አሁን አይገኝም።"
      });
    }

    const result = await assignment.assign({
      actor: { uid: req.user?.uid, role: req.user?.role },
      module: "appointments",
      recordId: id,
      employeeUid
    });

    return res.json({
      success: true,
      changed: result.changed,
      assignment: result
    });
  } catch (error) {
    const statusByCode = {
      ASSIGNMENT_ACTOR_FORBIDDEN: 403,
      ASSIGNMENT_MODULE_PERMISSION_DENIED: 403,
      ASSIGNMENT_RECORD_ID_INVALID: 400,
      ASSIGNMENT_EMPLOYEE_UID_INVALID: 400,
      ASSIGNMENT_EMPLOYEE_NOT_FOUND: 404,
      ASSIGNMENT_TARGET_NOT_EMPLOYEE: 403,
      ASSIGNMENT_TARGET_DISABLED: 403,
      ASSIGNMENT_RECORD_NOT_FOUND: 404
    };

    const status = statusByCode[error?.code] || 500;
    console.error("Appointment ASSIGN Error:", error?.code || "UNKNOWN");
    return res.status(status).json({
      success: false,
      error: status === 500
        ? "ቀጠሮውን ለሰራተኛ መመደብ አልተቻለም።"
        : "የAssignment ጥያቄው አልተሳካም።"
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
