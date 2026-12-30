// =====================================
// YamGiftET AI v2
// Appointment Manager — Firestore API
// =====================================

let appointments = [];

const APPOINTMENTS_API = "/api/appointments";

// -------------------------------------
// GET APPOINTMENTS
// -------------------------------------
async function loadAppointments(context) {
  try {
    const request = context && typeof context.fetch === "function" ? context.fetch : fetch;
    const response = await request(APPOINTMENTS_API);
    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "ቀጠሮዎችን ማምጣት አልተቻለም።");
    }

    appointments = Array.isArray(data.appointments)
      ? data.appointments
      : [];

    return appointments;
  } catch (error) {
    console.error("Appointments LOAD Error:", error);
    appointments = [];
    throw error;
  }
}

// -------------------------------------
window.yamAppointmentsLoad = loadAppointments;
// ADD APPOINTMENT
// -------------------------------------
async function addAppointment(name, phone, date, time, orderId = "", gregorianDate = "", notes = "") {
  const appointment = {
    name: String(name || "").trim(),
    phone: String(phone || "").trim(),
    date: String(date || "").trim(),
    gregorianDate: String(gregorianDate || "").trim(),
    time: String(time || "").trim(),
    orderId: String(orderId || "").trim(),
        notes: String(notes || "").trim()
  };

  if (
    !appointment.name ||
    !appointment.phone ||
    !appointment.date ||
    !appointment.time
  ) {
    throw new Error("ስም፣ ስልክ፣ ቀን እና ሰዓት ያስፈልጋሉ።");
  }

  try {
    const response = await fetch(APPOINTMENTS_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(appointment)
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "ቀጠሮውን ማስቀመጥ አልተቻለም።");
    }

    console.log("📅 Appointment Added:", data.appointment);

    await loadAppointments();

    return data.appointment;
  } catch (error) {
    console.error("Appointments CREATE Error:", error);
    throw error;
  }
}

// -------------------------------------
// UPDATE APPOINTMENT
// -------------------------------------
async function updateAppointment(id, name, phone, date, time, orderId = "", gregorianDate = "", notes = "") {
  const appointment = {
    name: String(name || "").trim(),
    phone: String(phone || "").trim(),
    date: String(date || "").trim(),
    gregorianDate: String(gregorianDate || "").trim(),
    time: String(time || "").trim(),
    orderId: String(orderId || "").trim(),
        notes: String(notes || "").trim()
  };

  if (
    !appointment.name ||
    !appointment.phone ||
    !appointment.date ||
    !appointment.time
  ) {
    throw new Error("ስም፣ ስልክ፣ ቀን እና ሰዓት ያስፈልጋሉ።");
  }

  try {
    const response = await fetch(
      `${APPOINTMENTS_API}/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(appointment)
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "ቀጠሮውን ማስተካከል አልተቻለም።");
    }

    console.log("✏️ Appointment Updated:", data.appointment);

    await loadAppointments();

    return data.appointment;
  } catch (error) {
    console.error("Appointments UPDATE Error:", error);
    throw error;
  }
}

// -------------------------------------
// DELETE → UNIVERSAL TRASH
// -------------------------------------
async function deleteAppointment(id) {
  if (!id) {
    throw new Error("Appointment ID ያስፈልጋል።");
  }

  try {
    const response = await fetch(
      `${APPOINTMENTS_API}/${encodeURIComponent(id)}`,
      {
        method: "DELETE"
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "ቀጠሮውን መሰረዝ አልተቻለም።");
    }

    console.log("🗑️ Appointment moved to Universal Trash:", data);

    await loadAppointments();

    return data;
  } catch (error) {
    console.error("Appointments DELETE Error:", error);
    throw error;
  }
}

// -------------------------------------
// COUNT
// -------------------------------------
function appointmentCount() {
  return appointments.length;
}

console.log("📅 Appointment Manager — Firestore API Ready");


// -------------------------------------
// APPOINTMENT ORDER SELECTOR
// -------------------------------------
let appointmentOrders = [];
let lastAutoFilledAppointmentName = "";

function renderAppointmentOrderDetails() {
    const select = document.getElementById("appointmentOrderId");
    const card = document.getElementById("appointmentOrderDetails");
    const body = document.getElementById("appointmentOrderDetailsBody");
    if (!select || !card || !body) return;

    const order = appointmentOrders.find(item => String(item.id) === select.value);
    body.replaceChildren();

    if (!order) {
        card.hidden = true;
        return;
    }

    const fields = [
        ["ደንበኛ", order.customerName],
        ["ስልክ", order.phone],
        ["ምርት", order.productName],
        ["የOrder መግለጫ", order.orderInfo],
        ["ብዛት", order.quantity],
        ["መለኪያ", order.unit],
        ["ጠቅላላ ዋጋ", order.totalAmount],
        ["ቅድሚያ ክፍያ", order.deposit],
        ["የሥራ ወጪ", order.workCost],
        ["የOrder ቀን", order.orderDate],
        ["የመረከቢያ ቀን", order.pickupDate],
        ["ሁኔታ", order.status],
        ["ማስታወሻ", order.notes]
    ];

    fields.forEach(([label, value]) => {
        if (value === undefined || value === null || value === "") return;
        const item = document.createElement("div");
        const title = document.createElement("strong");
        const detail = document.createElement("div");
        title.textContent = label;
        detail.textContent = String(value);
        item.append(title, detail);
        body.appendChild(item);
    });

    if (order.photoUrl) {
        const image = document.createElement("img");
        image.src = String(order.photoUrl);
        image.alt = "የOrder ፎቶ";
        image.style.cssText = "max-width:100%;max-height:180px;object-fit:contain;grid-column:1/-1;";
        body.appendChild(image);
    }

    card.hidden = false;
}

async function loadAppointmentOrders(context) {
    const select = document.getElementById("appointmentOrderId");
    const hint = document.getElementById("appointmentOrderHint");
    if (!select) return [];

    try {
        const request = context && typeof context.fetch === "function" ? context.fetch : fetch;
        const response = await request("/api/orders");
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || "Orders ማምጣት አልተቻለም።");
        }

        appointmentOrders = Array.isArray(data.orders) ? data.orders : [];
        filterAppointmentOrders();

        return appointmentOrders;
    } catch (error) {
        console.error("Appointment Orders LOAD Error:", error);
        select.innerHTML = '<option value="">ያለ Order / Standalone Appointment</option>';
        if (hint) hint.textContent = "Order ማምጣት አልተቻለም።";
        return [];
    }
}

window.yamAppointmentOrdersLoad = loadAppointmentOrders;
function normalizeAppointmentPhone(value) {
    let digits = String(value || "").replace(/[^0-9]/g, "");

    if (digits.startsWith("0")) digits = "251" + digits.slice(1);
    else if (digits.startsWith("9") && digits.length === 9) digits = "251" + digits;
    else if (digits.startsWith("2510")) digits = "251" + digits.slice(4);

    return digits;
}

function filterAppointmentOrders() {
    const select = document.getElementById("appointmentOrderId");
    const phoneInput = document.getElementById("appointmentPhone");
    const hint = document.getElementById("appointmentOrderHint");
    if (!select || !phoneInput) return;

    const phone = normalizeAppointmentPhone(phoneInput.value);
    const selected = select.value;
    const nameInput = document.getElementById("appointmentName");

    const matches = phone.length >= 7
        ? appointmentOrders.filter(order =>
            normalizeAppointmentPhone(order.phone) === phone
        )
        : [];

    const uniqueNames = [...new Set(
        matches.map(order => String(order.customerName || "").trim()).filter(Boolean)
    )];

    if (nameInput && uniqueNames.length === 1) {
        const currentName = nameInput.value.trim();
        if (!currentName || currentName === lastAutoFilledAppointmentName) {
            nameInput.value = uniqueNames[0];
            lastAutoFilledAppointmentName = uniqueNames[0];
        }
    }

    select.innerHTML = '<option value="">ያለ Order / Standalone Appointment</option>';

    matches.forEach(order => {
        const option = document.createElement("option");
        option.value = String(order.id || "");
        option.textContent =
            `${order.customerName || "ደንበኛ"} — ${order.productName || order.orderInfo || "Order"} (${order.status || "አዲስ"})`;
        select.appendChild(option);
    });

    if (matches.some(order => String(order.id) === selected)) {
        select.value = selected;
    } else if (matches.length === 1) {
        select.value = String(matches[0].id || "");
    } else {
        select.value = "";
    }

    if (hint) {
        hint.textContent = phone.length < 7
            ? "የደንበኛውን ስልክ ቢያንስ 7 ቁጥሮች ያስገቡ።"
            : matches.length
                ? `${matches.length} የዚህ ደንበኛ Order(ዎች) ተገኝተዋል።`
                : "ለዚህ ስልክ የተዛመደ Active Order የለም።";
    }

    renderAppointmentOrderDetails();
}

document.getElementById("appointmentOrderId")?.addEventListener(
    "change",
    renderAppointmentOrderDetails
);

// -------------------------------------
// UPDATE STATUS → APPOINTMENT HISTORY
// -------------------------------------
async function updateAppointmentStatus(id, status, outcomeNote = "") {
    const allowedStatuses = ["completed", "no_show", "cancelled"];

    if (!id) {
        throw new Error("Appointment ID ያስፈልጋል።");
    }

    if (!allowedStatuses.includes(status)) {
        throw new Error("ትክክለኛ Status ያስፈልጋል።");
    }

    const response = await fetch(
        `${APPOINTMENTS_API}/${encodeURIComponent(id)}/status`,
        {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                status,
                outcomeNote: String(outcomeNote || "").trim()
            })
        }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
        throw new Error(data.error || "የቀጠሮ Status ማዘመን አልተቻለም።");
    }

    await loadAppointments();
    return data;
}
