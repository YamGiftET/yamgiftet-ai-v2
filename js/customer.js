// =====================================
// YamGiftET AI v2
// Firebase Customer Manager
// =====================================

function clean(value) {
    return String(value ?? "").trim();
}
function formatBirr(amount) {
    return Number(amount || 0).toLocaleString("en-US") + " ብር";
}

function escapeHTML(value) {
    return String(value || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function formatDate(value) {
    if (!value) return "—";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return escapeHTML(value);

    return date.toLocaleString("am-ET-u-ca-ethiopic", {
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}


console.log("👥 Firebase Customer Manager ተጀምሯል።");


// =====================================
// Firebase Orders → Customers
// =====================================

async function loadFirebaseCustomers(context) {
    const request = context && typeof context.fetch === "function" ? context.fetch : fetch;

    try {

        const [ordersResponse, deliveredResponse, historyResponse, contactsResponse] = await Promise.all([
            request("/api/orders"),
            request("/api/delivered-orders"),
            request("/api/order-history"),
            request("/api/contacts")
        ]);

        const data = await ordersResponse.json();
        const deliveredData = await deliveredResponse.json();
        const historyData = await historyResponse.json();
        const contactsData = await contactsResponse.json();

        if (!ordersResponse.ok || !data.success) {
            throw new Error(data.error || "የትዕዛዝ መረጃ ማምጣት አልተቻለም።");
        }

        if (!deliveredResponse.ok || !deliveredData.success) {
            throw new Error(
                deliveredData.error ||
                "የተረከቡ ትዕዛዞች መረጃ ማምጣት አልተቻለም።"
            );
        }

        if (!contactsResponse.ok || !contactsData.success) {
            throw new Error(contactsData.error || "የContact መረጃ ማምጣት አልተቻለም።");
        }

        const orders = data.orders || [];
        const deliveredOrders = deliveredData.orders || [];
        const historyOrders = historyData.orders || [];
        const allOrders = [...orders, ...deliveredOrders, ...historyOrders];
        const contacts = contactsData.contacts || [];

        console.log(
            "📦 Firebase Orders:",
            orders.length
        );

        if (
            typeof buildCustomers === "function" &&
            typeof renderCustomers === "function"
        ) {

            customersData =
                buildCustomers(allOrders, contacts);

            renderCustomers(
                customersData
            );

        }

        return orders;

    } catch (error) {

        console.error(
            "❌ Firebase Customers Error:",
            error
        );

        return [];

    }

}


// =====================================
window.yamCustomerLoad = loadFirebaseCustomers;

// Customer Search
// =====================================


document.addEventListener(
    "DOMContentLoaded",
    () => {

        const search =
            document.getElementById(
                "customerSearch"
            );

        if (search) {

            search.addEventListener(
                "input",
                () => {

                    if (
                        typeof filterCustomers ===
                        "function"
                    ) {
                        filterCustomers();
                    }

                }
            );

        }

    }
);
let customersData = [];
let currentCustomerOrders = [];


// =====================================
// 👥 Customers ከ Orders መፍጠር
// =====================================

function normalizeCustomerPhone(value) {
  return String(value || "").replace(/[^0-9+]/g, "").replace(/^00/, "+");
}

function buildCustomers(orders, contacts = []) {

    const customers = new Map();

    (orders || []).forEach(order => {

        const phone = normalizeCustomerPhone(order.phone);

        const name =
            String(order.customerName || "").trim();

        if (!phone && !name) {
            return;
        }

        const key =
            phone || name.toLowerCase();

        if (!customers.has(key)) {

            customers.set(key, {
                name: name || "ያልተጠቀሰ",
                phone: phone || "-",
                orders: [],
                totalIncome: 0,
                totalRemaining: 0
            });

        }

        const customer =
            customers.get(key);

        customer.orders.push(order);

        customer.totalIncome +=
            Number(order.totalAmount || 0);

        customer.totalRemaining +=
            Number(order.remaining || 0);

        if (
            name &&
            customer.name === "ያልተጠቀሰ"
        ) {
            customer.name = name;
        }

    });

    (contacts || []).forEach(contact => {
        const phone = normalizeCustomerPhone(contact.phone);
        const name = String(contact.name || "").trim();
        if (!phone && !name) return;

        const key = phone || name.toLowerCase();

        if (!customers.has(key)) {
            customers.set(key, {
                name: name || "ያልተጠቀሰ",
                phone: phone || "-",
                contactId: contact.id || null,
                contactPhotoUrl: contact.photoUrl || "",
                orders: [],
                totalIncome: 0,
                totalRemaining: 0
            });
        } else {
            const customer = customers.get(key);
            if (contact.id && !customer.contactId) {
                customer.contactId = contact.id;
            }
            if (contact.photoUrl && !customer.contactPhotoUrl) {
                customer.contactPhotoUrl = contact.photoUrl;
            }
            if (name && customer.name === "ያልተጠቀሰ") {
                customer.name = name;
            }
        }
    });

    return Array.from(customers.values());

}


// =====================================
// 👥 Customers Table
// =====================================

function renderCustomers(customers) {

    const tbody =
        document.getElementById(
            "customersBody"
        );

    const totalElement =
        document.getElementById(
            "customersTotal"
        );

    if (!tbody) {
        return;
    }

    if (totalElement) {
        totalElement.textContent =
            customers.length;
    }

    tbody.innerHTML = "";

    if (!customers.length) {

        tbody.innerHTML = `
            <tr>
                <td colspan="6">
                    ምንም ደንበኛ አልተገኘም።
                </td>
            </tr>
        `;

        return;
    }


    customers.forEach(customer => {

        const row =
            document.createElement("tr");

        const lastOrder =
            customer.orders.length
                ? customer.orders[0]
                : null;

        const lastDate =
            lastOrder
                ? (
                    lastOrder.orderDate ||
                    lastOrder.createdAt ||
                    "-"
                )
                : "-";


        row.innerHTML = `

            <td>
                <strong>
                    ${escapeHTML(customer.name)}
                </strong>
            </td>

            <td>
                ${escapeHTML(customer.phone)}
            </td>

            <td>
                ${customer.orders.length}
            </td>

            <td>
                ${formatBirr(
                    customer.totalIncome
                )}
            </td>

            <td>
                ${escapeHTML(lastDate)}
            </td>

            <td>

                <button
                    type="button"
                    class="customer-view-btn"
                    onclick='openCustomerDetails(
                        ${JSON.stringify(customer.phone)}
                    )'
                >
                    👁️ ዝርዝር
                </button>

            </td>

        `;

        tbody.appendChild(row);

    });

}


// =====================================
// 🔎 Customer Search
// =====================================

function filterCustomers() {

    const input =
        document.getElementById(
            "customerSearch"
        );

    const search =
        String(input?.value || "")
            .trim()
            .toLowerCase();


    if (!search) {

        renderCustomers(
            customersData
        );

        return;

    }


    const filtered =
        customersData.filter(customer => {

            const name =
                String(customer.name || "")
                    .toLowerCase();

            const phone =
                String(customer.phone || "")
                    .toLowerCase();

            return (
                name.includes(search) ||
                phone.includes(search)
            );

        });


    renderCustomers(filtered);

}


// =====================================
// 👤 Customer Details
// =====================================



function openCustomerDetails(phone) {

    const customer =
        customersData.find(
            item =>
                String(item.phone) ===
                String(phone)
        );


    if (!customer) {

        alert(
            "❌ ደንበኛው አልተገኘም።"
        );

        return;

    }


    currentCustomerOrders =
        customer.orders || [];


    const modal =
        document.getElementById(
            "customerDetailsModal"
        );


    const nameElement =
        document.getElementById(
            "customerDetailsName"
        );

    const phoneElement =
        document.getElementById(
            "customerDetailsPhone"
        );

    const photoElement =
        document.getElementById(
            "customerDetailsPhoto"
        );

    const ordersElement =
        document.getElementById(
            "customerDetailsOrders"
        );

    const incomeElement =
        document.getElementById(
            "customerDetailsIncome"
        );

    const remainingElement =
        document.getElementById(
            "customerDetailsRemaining"
        );


    if (nameElement) {
        nameElement.textContent =
            "👤 " + customer.name;
    }

    if (phoneElement) {
        phoneElement.textContent =
            "📞 " + customer.phone;
    }

    if (photoElement) {
        if (customer.contactPhotoUrl) {
            photoElement.innerHTML =
                '<img src="' +
                escapeHTML(customer.contactPhotoUrl) +
                '" alt="የደንበኛ ፎቶ">';
        } else {
            photoElement.innerHTML = "<span>👤</span>";
        }
    }

    const callButton =
        document.getElementById("customerCallBtn");

    const smsButton =
        document.getElementById("customerSmsBtn");

    const recordingUploadButton =
        document.getElementById(
            "customerRecordingUploadBtn"
        );

    if (callButton) {
        callButton.href =
            "tel:" +
            encodeURIComponent(customer.phone || "");
    }

    if (smsButton) {
        smsButton.href =
            "sms:" +
            encodeURIComponent(customer.phone || "");
    }

    if (recordingUploadButton) {
        recordingUploadButton.onclick = async () => {
            recordingUploadButton.disabled = true;

            try {
                await uploadCustomerRecording(
                    customer.contactId
                );
            } catch (error) {
                alert(
                    "❌ " +
                    (error.message ||
                    "ሪከርድ ማስገባት አልተቻለም።")
                );
            } finally {
                recordingUploadButton.disabled = false;
            }
        };
    }

    if (ordersElement) {
        ordersElement.textContent =
            customer.orders.length;
    }

    if (incomeElement) {
        incomeElement.textContent =
            formatBirr(
                customer.totalIncome
            );
    }

    if (remainingElement) {
        remainingElement.textContent =
            formatBirr(
                customer.totalRemaining
            );
    }


    renderCustomerHistory(
        customer.orders
    );

    renderCustomerOrderPhotos(
        customer.orders
    );

    loadCustomerPayments(
        customer.orders,
        window.yamCustomerSmartDataContext
    );
    loadCustomerRecordings(
        customer.contactId,
        window.yamCustomerSmartDataContext
    );
    loadCustomerTimeline(customer, window.yamCustomerSmartDataContext);


    if (modal) {

        modal.style.display =
            "flex";

    }

}


// =====================================
// 🕒 Customer Timeline
// =====================================
async function loadCustomerTimeline(customer, context) {
    const activeContext = context || window.yamCustomerSmartDataContext;
    const request = activeContext && typeof activeContext.fetch === "function" ? activeContext.fetch : fetch;
    const box = document.getElementById("customerTimelineBody");
    if (!box) return;

    box.innerHTML = "<p>⏳ የጊዜ መስመርን በመጫን ላይ...</p>";

    try {
        const phone = normalizeCustomerPhone(customer.phone);

        if (!phone || phone === "-") {
            box.innerHTML = "<p>📞 የደንበኛው ስልክ ቁጥር ስለሌለ የጊዜ መስመሩን ማዛመድ አልተቻለም።</p>";
            return;
        }

        const responses = await Promise.all([
            request("/api/orders"),
            request("/api/delivered-orders"),
            request("/api/appointments")
        ]);

        const results = await Promise.all(
            responses.map(async response => ({
                ok: response.ok,
                data: await response.json()
            }))
        );

        const failed = results.find(
            result => !result.ok || !result.data.success
        );

        if (failed) {
            throw new Error(
                failed.data.error || "የTimeline API መረጃ መጫን አልተቻለም።"
            );
        }

        const orders = Array.isArray(results[0].data.orders)
            ? results[0].data.orders : [];

        const delivered = Array.isArray(results[1].data.orders)
            ? results[1].data.orders : [];

        const appointments = Array.isArray(results[2].data.appointments)
            ? results[2].data.appointments : [];

        const matches = item =>
            normalizeCustomerPhone(item.phone) === phone;

        const timeline = [];

        orders.filter(matches).forEach(item => {
            timeline.push({
                date: item.orderDate || item.createdAt,
                title: "🛒 አዲስ ትዕዛዝ",
                detail: item.productName || "ምርት"
            });
        });

        appointments.filter(matches).forEach(item => {
            timeline.push({
                date: item.createdAt,
                title: "📅 ቀጠሮ",
                detail: (item.date || "") +
                    (item.time ? " — " + item.time : "")
            });
        });

        delivered.filter(matches).forEach(item => {
            timeline.push({
                date: item.deliveredAt || item.createdAt,
                title: "🎁 ስራ ተረከበ",
                detail: item.productName || "ስራ"
            });
        });

        const toDate = value => {
            if (value && typeof value.toDate === "function") {
                return value.toDate();
            }
            if (value && typeof value.seconds === "number") {
                return new Date(value.seconds * 1000);
            }
            if (value && typeof value._seconds === "number") {
                return new Date(value._seconds * 1000);
            }
            return new Date(value);
        };

        timeline.sort((a, b) => {
            const aDate = toDate(a.date).getTime();
            const bDate = toDate(b.date).getTime();
            return (Number.isFinite(bDate) ? bDate : 0) -
                   (Number.isFinite(aDate) ? aDate : 0);
        });

        if (!timeline.length) {
            box.innerHTML = "<p>🕒 የጊዜ መስመር መረጃ የለም።</p>";
            return;
        }

        box.innerHTML = timeline.map(item => {
            const date = toDate(item.date);
            const displayDate = Number.isNaN(date.getTime())
                ? "—"
                : formatDate(date);

            return `
                <div class="contact-timeline-item">
                    <div class="contact-timeline-dot">●</div>
                    <div class="contact-timeline-content">
                        <strong>${escapeHTML(item.title)}</strong>
                        <span>${escapeHTML(displayDate)}</span>
                        <p>${escapeHTML(item.detail)}</p>
                    </div>
                </div>
            `;
        }).join("");

    } catch (error) {
        console.error("Customer Timeline Error:", error);
        box.innerHTML = "<p>❌ የደንበኛ Timeline መረጃ መጫን አልተቻለም።</p>";
    }
}

// =====================================
// 📦 Customer Order History
// =====================================

function renderCustomerHistory(orders) {
  const tbody = document.getElementById("customerHistoryBody");
  if (!tbody) return;

  tbody.innerHTML = "";

  if (!orders || !orders.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8">የትዕዛዝ ታሪክ የለም።</td>
      </tr>
    `;
    return;
  }

  orders.forEach(order => {
    const row = document.createElement("tr");

    row.innerHTML = `
      <td><strong>${escapeHTML(order.productName || "-")}</strong></td>
      <td>${escapeHTML(String(order.quantity || 0))} ${escapeHTML(order.unit || "pcs")}</td>
      <td>${escapeHTML(order.orderDate || order.createdAt || "-")}</td>
      <td>${formatBirr(order.totalAmount)}</td>
      <td>${formatBirr(order.deposit)}</td>
      <td>${formatBirr(order.remaining)}</td>
      <td>${formatBirr(order.profit)}</td>
      <td>
        ${
            order.photoUrl
                ? `<button type="button" class="customer-order-photo-btn" data-photo-url="${escapeHTML(order.photoUrl)}">🖼️ አሳይ</button>`
                : "—"
        }
      </td>
      <td><span class="order-status">${escapeHTML(order.status || "አዲስ")}</span></td>
    `;

    tbody.appendChild(row);
  });
}




// =====================================
// 🖼️ Customer Order Photos
// =====================================

function renderCustomerOrderPhotos(orders) {
    const box =
        document.getElementById(
            "customerOrderPhotosBody"
        );

    if (!box) return;

    const photos = (orders || []).filter(
        order =>
            order &&
            order.photoUrl
    );

    if (!photos.length) {
        box.innerHTML =
            "<p>ምንም የትዕዛዝ ፎቶ የለም።</p>";
        return;
    }

    box.innerHTML = photos.map(order => `
        <button
            type="button"
            class="customer-order-photo-card customer-order-photo-btn"
            data-photo-url="${escapeHTML(order.photoUrl)}"
        >
            <img
                src="${escapeHTML(order.photoUrl)}"
                alt="${escapeHTML(order.productName || "የትዕዛዝ ፎቶ")}"
                loading="lazy"
            >
            <span>
                ${escapeHTML(order.productName || "ያልተጠቀሰ ምርት")}
            </span>
        </button>
    `).join("");
}


// =====================================
// 🎙️ Customer Call Recordings
// =====================================

async function loadCustomerRecordings(contactId, context) {
    const activeContext = context || window.yamCustomerSmartDataContext;
    const request = activeContext && typeof activeContext.fetch === "function" ? activeContext.fetch : fetch;
    const box = document.getElementById("customerRecordingsBody");
    if (!box) return;

    if (!contactId) {
        box.innerHTML = "<p>🎙️ ይህ ደንበኛ Contact ID የለውም።</p>";
        return;
    }

    try {
        const response = await request(
            "/api/contacts/" +
            encodeURIComponent(contactId) +
            "/recordings"
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(
                data.error || "ሪከርዶች ማምጣት አልተቻለም።"
            );
        }

        const recordings = Array.isArray(data.recordings)
            ? data.recordings
            : [];

        if (!recordings.length) {
            box.innerHTML = "<p>🎙️ እስካሁን ሪከርድ የለም።</p>";
            return;
        }

        box.innerHTML = recordings.map(recording => `
            <div class="contact-recording-item customer-recording-item">
                <input
                    class="contact-recording-name-input"
                    data-recording-id="${escapeHTML(recording.id)}"
                    value="${escapeHTML(recording.name || "የጥሪ ሪከርድ")}"
                >

                <audio
                    controls
                    preload="metadata"
                    src="${escapeHTML(recording.url)}"
                ></audio>

                <div class="contact-recording-meta">
                    <small>
                        📅 ${escapeHTML(formatDate(recording.createdAt))}
                    </small>

                    <div class="contact-recording-actions">
                        <button
                            type="button"
                            class="customer-recording-save"
                            data-recording-id="${escapeHTML(recording.id)}"
                        >💾 Save</button>

                        <button
                            type="button"
                            class="customer-recording-delete"
                            data-recording-id="${escapeHTML(recording.id)}"
                        >🗑️ Delete</button>
                    </div>
                </div>
            </div>
        `).join("");

        box.querySelectorAll(".customer-recording-save").forEach(btn => {
            btn.onclick = async () => {
                btn.disabled = true;

                try {
                    await editCustomerRecording(
                        contactId,
                        btn.dataset.recordingId
                    );
                } catch (error) {
                    alert(
                        "❌ " +
                        (error.message || "ማስተካከል አልተቻለም።")
                    );
                } finally {
                    btn.disabled = false;
                }
            };
        });

        box.querySelectorAll(".customer-recording-delete").forEach(btn => {
            btn.onclick = async () => {
                btn.disabled = true;

                try {
                    await deleteCustomerRecording(
                        contactId,
                        btn.dataset.recordingId
                    );
                } catch (error) {
                    alert(
                        "❌ " +
                        (error.message || "መሰረዝ አልተቻለም።")
                    );
                } finally {
                    btn.disabled = false;
                }
            };
        });

    } catch (error) {
        console.error(
            "Customer Recordings Error:",
            error
        );

        box.innerHTML =
            "<p>❌ " +
            escapeHTML(error.message) +
            "</p>";
    }
}


async function loadCustomerPayments(orders, context) {
    const activeContext = context || window.yamCustomerSmartDataContext;
    const request = activeContext && typeof activeContext.fetch === "function" ? activeContext.fetch : fetch;
    const box = document.getElementById("customerReceiptsBody");
    const paidElement = document.getElementById("customerDetailsPaid");

    if (!box) return;

    const orderList = Array.isArray(orders) ? orders : [];

    if (!orderList.length) {
        box.innerHTML = "<p>🧾 የክፍያ ታሪክ የለም።</p>";
        if (paidElement) paidElement.textContent = formatBirr(0);
        return;
    }

    try {
        const results = await Promise.all(
            orderList.map(async order => {
                if (!order || !order.id) return [];
                const response = await request(
                    "/api/orders/" + encodeURIComponent(order.id) + "/payments"
                );
                const data = await response.json();

                if (!response.ok || !data.success) {
                    throw new Error(
                        data.error || "የክፍያ ታሪክ መጫን አልተቻለም።"
                    );
                }

                return (Array.isArray(data.payments) ? data.payments : []).map(
                    payment => ({
                        ...payment,
                        productName:
                            order.productName || order.product || "ያልተጠቀሰ ምርት"
                    })
                );
            })
        );

        const payments = results
            .flat()
            .sort((a, b) =>
                String(a.paymentDate || a.createdAt || "").localeCompare(
                    String(b.paymentDate || b.createdAt || "")
                )
            );

        const totalPaid = payments.reduce(
            (sum, payment) => sum + Number(payment.amount || 0),
            0
        );

        if (paidElement) {
            paidElement.textContent = formatBirr(totalPaid);
        }

        if (!payments.length) {
            box.innerHTML = "<p>🧾 እስካሁን የተመዘገበ ክፍያ የለም።</p>";
            return;
        }

        box.innerHTML = payments.map(payment => {
            const receiptUrl = String(payment.receiptUrl || "").trim();
            const paymentType =
                payment.paymentType === "initial_deposit"
                    ? "ቀብድ"
                    : "ተጨማሪ ክፍያ";

            return `
                <div class="customer-payment-card">
                    <div class="customer-payment-info">
                        <strong>${escapeHTML(paymentType)}</strong>
                        <span>${escapeHTML(payment.productName || "")}</span>
                        <b>${escapeHTML(formatBirr(payment.amount))}</b>
                        <small>📅 ${escapeHTML(formatDate(payment.paymentDate || payment.createdAt))}</small>
                        ${
                            payment.paymentMethod
                                ? `<small>💳 ${escapeHTML(payment.paymentMethod)}</small>`
                                : ""
                        }
                        ${
                            payment.paymentInfo
                                ? `<small>ℹ️ ${escapeHTML(payment.paymentInfo)}</small>`
                                : ""
                        }
                        ${
                            payment.note
                                ? `<small>📝 ${escapeHTML(payment.note)}</small>`
                                : ""
                        }
                    </div>
                    ${
                        receiptUrl
                            ? `
                                <button
                                    type="button"
                                    class="customer-order-photo-card customer-payment-receipt-btn"
                                    data-receipt-url="${escapeHTML(receiptUrl)}"
                                >
                                    <img
                                        src="${escapeHTML(receiptUrl)}"
                                        alt="የክፍያ ደረሰኝ"
                                        loading="lazy"
                                    >
                                    <span>🧾 ደረሰኝ ፎቶ</span>
                                </button>
                            `
                            : `<span>🧾 ደረሰኝ ፎቶ የለም</span>`
                    }
                </div>
            `;
        }).join("");

        box.querySelectorAll(".customer-payment-receipt-btn").forEach(btn => {
            btn.onclick = () => {
                const url = btn.dataset.receiptUrl;
                if (!url) return;

                const modal = document.getElementById("customerPhotoModal");
                const image = document.getElementById("customerPhotoImage");

                if (image) {
                    image.src = url;
                    image.alt = "የክፍያ ደረሰኝ";
                }

                if (modal) {
                    modal.style.display = "flex";
                }
            };
        });
    } catch (error) {
        console.error("Customer Payments Error:", error);
        box.innerHTML =
            "<p>❌ " + escapeHTML(error.message) + "</p>";
    }
}

async function editCustomerRecording(
    contactId,
    recordingId
) {
    const input =
        document.querySelector(
            ".contact-recording-name-input[data-recording-id=\"" +
            recordingId +
            "\"]"
        );

    const name = clean(input?.value);

    if (!name) {
        alert("የሪከርዱ ስም ያስፈልጋል።");
        return;
    }

    const response = await fetch(
        "/api/contacts/" +
        encodeURIComponent(contactId) +
        "/recordings/" +
        encodeURIComponent(recordingId),
        {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ name })
        }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
        throw new Error(
            data.error ||
            "ሪከርዱን ማስተካከል አልተቻለም።"
        );
    }

    alert("✅ የሪከርዱ ስም ተስተካክሏል።");

    await loadCustomerRecordings(contactId);
}

async function deleteCustomerRecording(
    contactId,
    recordingId
) {
    if (!confirm(
        "ይህን ሪከርድ ወደ Universal Trash ማስገባት ይፈልጋሉ?"
    )) {
        return;
    }

    const response = await fetch(
        "/api/contacts/" +
        encodeURIComponent(contactId) +
        "/recordings/" +
        encodeURIComponent(recordingId),
        {
            method: "DELETE"
        }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
        throw new Error(
            data.error ||
            "ሪከርዱን መሰረዝ አልተቻለም።"
        );
    }

    alert(
        "🗑️ ሪከርዱ Universal Trash ውስጥ ገብቷል።"
    );

    await loadCustomerRecordings(contactId);
}

async function uploadCustomerRecording(contactId) {
    const fileInput =
        document.getElementById("customerRecordingFile");

    const nameInput =
        document.getElementById("customerRecordingName");

    const file = fileInput?.files?.[0];

    if (!file) {
        alert("🎙️ የሪከርድ ፋይል ይምረጡ።");
        return;
    }

    if (!contactId) {
        alert("❌ Contact ID አልተገኘም።");
        return;
    }

    const formData = new FormData();

    formData.append(
        "recording",
        file
    );

    formData.append(
        "name",
        clean(nameInput?.value) || file.name
    );

    const response = await fetch(
        "/api/contacts/" +
        encodeURIComponent(contactId) +
        "/recordings",
        {
            method: "POST",
            body: formData
        }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
        throw new Error(
            data.error ||
            "ሪከርድ ማስገባት አልተቻለም።"
        );
    }

    if (fileInput) fileInput.value = "";
    if (nameInput) nameInput.value = "";

    await loadCustomerRecordings(contactId);
}

// =====================================
// ❌ Close Customer Details
// =====================================

window.openCustomerDetails = openCustomerDetails;

function closeCustomerDetails() {
window.closeCustomerDetails = closeCustomerDetails;

    const modal =
        document.getElementById(
            "customerDetailsModal"
        );

    if (modal) {

        modal.style.display =
            "none";

    }

}


// =====================================
// 🖼️ Customer Order Photo Viewer
// =====================================

document.addEventListener(
    "click",
    event => {
        const photoButton =
            event.target.closest(
                ".customer-order-photo-btn"
            );

        if (!photoButton) return;

        const photoUrl =
            photoButton.dataset.photoUrl;

        const modal =
            document.getElementById(
                "customerPhotoModal"
            );

        const image =
            document.getElementById(
                "customerPhotoImage"
            );

        if (!photoUrl || !modal || !image) return;

        image.src = photoUrl;
        modal.style.display = "flex";
    }
);

document.addEventListener(
    "click",
    event => {
        const closeButton =
            event.target.closest(
                "#customerPhotoClose"
            );

        const modal =
            document.getElementById(
                "customerPhotoModal"
            );

        if (!modal) return;

        if (
            closeButton ||
            event.target === modal
        ) {
            modal.style.display = "none";

            const image =
                document.getElementById(
                    "customerPhotoImage"
                );

            if (image) {
                image.src = "";
            }
        }
    }
);

// =====================================
// 🖱️ Modal ውጭ ሲጫን
// =====================================


document.addEventListener(
    "click",
    event => {

        const modal =
            document.getElementById(
                "customerDetailsModal"
            );

        if (
            modal &&
            event.target === modal
        ) {

            closeCustomerDetails();

        }

    }
);


// =====================================
// 🔎 Search Event
// =====================================


document.addEventListener(
    "DOMContentLoaded",
    () => {

        const search =
            document.getElementById(
                "customerSearch"
            );

        if (search) {

            search.addEventListener(
                "input",
                filterCustomers
            );

        }

    }
);


// =====================================
