// =====================================
// YamGiftET AI v2
// Firebase Business Dashboard
// =====================================


// Dashboard module visibility is derived from the Central Security Registry.
async function applyDashboardSecurityAccess() {
    const pageModules = {
        "orders.html": "orders",
        "self-products.html": "selfProducts",
        "customers.html": "customers",
        "appointments.html": "appointments",
        "notes.html": "notes",
        "quote-library.html": "quotes",
        "ai.html": "aiAssistant",
        "contact.html": "contacts",
        "finance.html": "finance",
        "raw-material-expense.html": "rawMaterialExpense",
        "stock.html": "stock",
        "products.html": "products",
  "gift-packages.html": "giftPackages",
        "resale-products.html": "resale",
        "production.html": "production",
        "recipes.html": "recipes",
        "units-center.html": "unitsCenter",
        "planning-evaluation.html": "planning",
        "suppliers.html": "suppliers",
        "business-health.html": "businessHealth",
        "management.html": "management",
        "trash.html": "trash",
        "reservations.html": "reservations",
        "remaining-payment.html": "remainingPayment",
        "delivery.html": "delivery",
        "communication.html": "communication",
        "notifications.html": "notifications",
        "shared-reminders.html": "sharedReminders"
    };

    const cards = Array.from(document.querySelectorAll(
        ".yam-launcher-grid .yam-app-card:not(.yam-card-main):not(.yam-overview-card):not(.yam-permission-card):not(.yam-security-alerts-card):not(.yam-pricing-config-card):not(.yam-storage-monitor-launcher-card)"
    ));

    const failClosed = () => {
        cards.forEach(card => card.classList.add("yam-security-hidden"));
        const permissionCard = document.getElementById("yamPermissionCard");
        if (permissionCard) permissionCard.classList.add("yam-security-hidden");
        const userManagementCard = document.getElementById("yamUserManagementCard");
        if (userManagementCard) userManagementCard.classList.add("yam-security-hidden");
        document.body.classList.remove("yam-dashboard-overview-visible");
        const overviewCard = document.getElementById("yamOverviewCard");
        const overviewPanel = document.getElementById("yamDashboardOverviewPanel");
        if (overviewCard) {
            overviewCard.classList.add("yam-security-hidden");
            overviewCard.setAttribute("aria-expanded", "false");
        }
        if (overviewPanel) overviewPanel.hidden = true;

        if (window.dashboard) {
            window.dashboard.overviewAllowed = false;
            window.dashboard.overviewActive = false;
            const manager = window.YamSmartDataManager;
            if (manager) void manager.stop("dashboard-summary");
        }

        const overviewWrapper = overviewCard?.closest(".yam-dashboard-expandable-card");
        if (overviewWrapper) overviewWrapper.classList.add("yam-security-hidden");
        const notificationsCard = document.getElementById("yamNotificationsCard");
        const notificationsPanel = document.getElementById("yamDashboardNotifications");
        const notificationsWrapper = notificationsCard?.closest(".yam-dashboard-expandable-card");
        if (notificationsCard) notificationsCard.setAttribute("aria-expanded", "false");
        if (notificationsPanel) notificationsPanel.hidden = true;
        if (notificationsWrapper) notificationsWrapper.classList.add("yam-security-hidden");
        document.body.classList.add("yam-dashboard-access-ready");
        const alertsCard = document.getElementById("yamSecurityAlertsCard");
        if (alertsCard) alertsCard.classList.add("yam-security-hidden");
        const pricingCard = document.getElementById("yamPricingConfigCard");
        if (pricingCard) pricingCard.classList.add("yam-security-hidden");
        const storageLauncherCard = document.getElementById("yamStorageMonitorLauncherCard");
        const storageWrapper = storageLauncherCard?.closest(".yam-dashboard-expandable-card");
        if (storageLauncherCard) storageLauncherCard.setAttribute("aria-expanded", "false");
        if (storageWrapper) {
            storageWrapper.classList.add("yam-security-hidden");
            storageWrapper.classList.remove("is-expanded");
        }
        return {
            overview: false,
            securityAlerts: false,
            userManagement: false,
            pricingConfig: false,
            notifications: false,
            sharedReminders: false,
            storageMonitor: false
        };
    };

    try {
        const response = await fetch("/api/security/dashboard-access", {
            method: "GET",
            headers: { "Accept": "application/json" },
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error("Access API HTTP " + response.status);
        }

        const data = await response.json();

        if (
            !data ||
            data.success !== true ||
            !data.modules ||
            typeof data.modules !== "object" ||
            Array.isArray(data.modules)
        ) {
            throw new Error("Invalid Dashboard access response");
        }

        cards.forEach(card => {
            const onclick = card.getAttribute("onclick") || "";
            const match = onclick.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/);
            const page = match ? match[1].split("/").pop() : "";
            const moduleName = card.dataset.securityModule || pageModules[page];
            const allowed = Boolean(moduleName) && data.modules[moduleName] === true;
            card.classList.toggle("yam-security-hidden", !allowed);
            const wrapper = card.closest(".yam-dashboard-expandable-card");
            if (wrapper) wrapper.classList.toggle("yam-security-hidden", !allowed);
        });

        const permissionCard = document.getElementById("yamPermissionCard");
        if (permissionCard) {
            permissionCard.classList.toggle(
                "yam-security-hidden",
                data.permissionManagement !== true
            );
        }
        const userManagementCard = document.getElementById("yamUserManagementCard");
        if (userManagementCard) {
            userManagementCard.classList.toggle(
                "yam-security-hidden",
                data.userManagement !== true
            );
        }

        const pricingCard = document.getElementById("yamPricingConfigCard");
        if (pricingCard) {
            pricingCard.classList.toggle("yam-security-hidden", data.pricingConfig !== true);
        }

        const overview = data.overview === true;
        const overviewCard = document.getElementById("yamOverviewCard");
        const overviewPanel = document.getElementById("yamDashboardOverviewPanel");

        if (overviewCard) {
            overviewCard.classList.toggle("yam-security-hidden", !overview);
            if (!overview) overviewCard.setAttribute("aria-expanded", "false");
        }
        if (overviewPanel && !overview) overviewPanel.hidden = true;

        if (!overview && window.dashboard) {
            window.dashboard.overviewAllowed = false;
            window.dashboard.overviewActive = false;
            const manager = window.YamSmartDataManager;
            if (manager) void manager.stop("dashboard-summary");
        }

        const overviewWrapper = overviewCard?.closest(".yam-dashboard-expandable-card");
        if (overviewWrapper) overviewWrapper.classList.toggle("yam-security-hidden", !overview);

        document.body.classList.toggle("yam-dashboard-overview-visible", overview);
        document.body.classList.add("yam-dashboard-access-ready");

        const alertsCard = document.getElementById("yamSecurityAlertsCard");
        if (alertsCard) {
            alertsCard.classList.toggle("yam-security-hidden", data.securityAlerts !== true);
        }

        const storageLauncherCard = document.getElementById("yamStorageMonitorLauncherCard");
        const storageWrapper = storageLauncherCard?.closest(".yam-dashboard-expandable-card");
        if (storageLauncherCard) {
            storageLauncherCard.setAttribute("aria-expanded", "false");
        }
        if (storageWrapper) {
            storageWrapper.classList.toggle(
                "yam-security-hidden",
                !["owner", "manager"].includes(data.role)
            );
            storageWrapper.classList.remove("is-expanded");
        }

        return {
            overview,
            securityAlerts: data.securityAlerts === true,
            userManagement: data.userManagement === true,
            pricingConfig: data.pricingConfig === true,
            communication: data.modules.communication === true,
            notifications: data.modules.notifications === true,
            sharedReminders: data.modules.sharedReminders === true,
            storageMonitor: ["owner", "manager"].includes(data.role)
        };
    } catch (error) {
        console.error("Dashboard Security access error:", error);
        return failClosed();
    }
}

const dashboard = {

    // Central Security permission for business overview.
    overviewAllowed: false,
    overviewActive: false,
    orders: [],
    deliveredOrders: [],

    // =====================================
    // Firebase ላይ ያሉ ትዕዛዞችን አምጣ
    // =====================================

    async loadOrders(context) {

        // Block every caller unless Central Security allows overview.
        if (this.overviewAllowed !== true || this.overviewActive !== true) {
            return this.orders || [];
        }

        const manager = window.YamSmartDataManager;

        if (!context || typeof context.fetch !== "function") {
            if (manager) void manager.refresh("dashboard-summary");
            return this.orders || [];
        }

        try {

            const [response, deliveredResponse, historyResponse] =
                await Promise.all([
                    context.fetch("/api/orders"),
                    context.fetch("/api/delivered-orders"),
                    context.fetch("/api/order-history")
                ]);

            const data =
                await response.json();

            const deliveredData =
                await deliveredResponse.json();

            const historyData =
                await historyResponse.json();

            if (!response.ok || !data.success) {

                throw new Error(
                    data.error ||
                    "ትዕዛዞችን ማምጣት አልተቻለም።"
                );

            }

            this.orders =
                data.orders || [];

            this.deliveredOrders =
                deliveredResponse.ok && deliveredData.success
                    ? (deliveredData.orders || [])
                    : [];

            this.historyOrders =
                historyResponse.ok && historyData.success
                    ? (historyData.orders || [])
                    : [];

            this.update();

            return this.orders;

        } catch (error) {

            console.error(
                "❌ Dashboard Orders Error:",
                error
            );

            this.orders = [];

            this.update();

            return [];

        }

    },


    // =====================================
    // Dashboard አሀዞች
    // =====================================

    calculate() {

        const orders =
            this.orders || [];


        const totalOrders =
            orders.length;


        const totalIncome =
            orders.reduce(
                (sum, order) =>
                    sum +
                    Number(order.totalAmount || 0),
                0
            );


        const totalDeposit =
            orders.reduce(
                (sum, order) =>
                    sum +
                    Number(order.deposit || 0),
                0
            );


        const totalRemaining =
            orders.reduce(
                (sum, order) =>
                    sum +
                    Number(order.remaining || 0),
                0
            );


        const totalWorkCost =
            orders.reduce(
                (sum, order) =>
                    sum +
                    Number(order.workCost || 0),
                0
            );


        const totalProfit =
            orders.reduce(
                (sum, order) =>
                    sum +
                    Number(order.profit || 0),
                0
            );


        const customers =
            new Set(
                orders
                    .map(order => order.phone)
                    .filter(Boolean)
            );


        return {

            totalOrders,

            totalCustomers:
                customers.size,

            totalIncome,

            totalDeposit,

            totalRemaining,

            totalWorkCost,

            totalProfit,

            totalDelivered:
                Array.isArray(this.deliveredOrders)
                    ? this.deliveredOrders.length
                    : 0

        };

    },


    // =====================================
    // Dashboard UI Update
    // =====================================

    update() {

        const data =
            this.calculate();


        setDashboardValue(
            "dashboardOrders",
            data.totalOrders
        );


        setDashboardValue(
            "dashboardCustomers",
            data.totalCustomers
        );

        setDashboardValue(
            "dashboardIncome",
            data.totalIncome
        );

        setDashboardValue(
            "dashboardDeposit",
            data.totalDeposit
        );

        setDashboardValue(
            "dashboardRemaining",
            data.totalRemaining
        );

        setDashboardValue(
            "dashboardWorkCost",
            data.totalWorkCost
        );

        setDashboardValue(
            "dashboardProfit",
            data.totalProfit
        );

        setDashboardValue(
            "dashboardDelivered",
            data.totalDelivered
        );

        window.renderOrdersTable(
            this.orders
        );

        renderOrderHistoryTable(
            this.historyOrders || []
        );

    }

};

// Make the Dashboard object available to other scripts.
window.dashboard = dashboard;

// =====================================
// 📅 Order Delivery Countdown
// =====================================

function getDeliveryCountdown(pickupDate) {

    if (!pickupDate) {
        return {
            text: "—",
            days: null,
            className: "delivery-unknown"
        };
    }

    // 🇪🇹 pickupDate = Ethiopian date YYYY-MM-DD
    const parts = String(pickupDate).split("-");

    if (parts.length !== 3) {
        return {
            text: "—",
            days: null,
            className: "delivery-unknown"
        };
    }

    const ethYear = Number(parts[0]);
    const ethMonth = Number(parts[1]);
    const ethDay = Number(parts[2]);

    if (!ethYear || !ethMonth || !ethDay) {
        return {
            text: "—",
            days: null,
            className: "delivery-unknown"
        };
    }

    const gregorian = ethiopianToGregorian(
        ethYear,
        ethMonth,
        ethDay
    );

    if (
        !gregorian ||
        !gregorian.year ||
        !gregorian.month ||
        !gregorian.day
    ) {
        return {
            text: "—",
            days: null,
            className: "delivery-unknown"
        };
    }

    const target = new Date(
        Date.UTC(
            gregorian.year,
            gregorian.month - 1,
            gregorian.day
        )
    );

    const now = new Date();

    const today = new Date(
        Date.UTC(
            now.getFullYear(),
            now.getMonth(),
            now.getDate()
        )
    );

    const difference =
        target.getTime() - today.getTime();

    const days =
        Math.round(
            difference / (1000 * 60 * 60 * 24)
        );

    if (days > 1) {
        return {
            text: "🟢 " + days + " ቀን ቀረ",
            days,
            className: "delivery-safe"
        };
    }

    if (days === 1) {
        return {
            text: "🟡 1 ቀን ቀረ",
            days,
            className: "delivery-warning"
        };
    }

    if (days === 0) {
        return {
            text: "🔴 ዛሬ መረከብ አለበት",
            days,
            className: "delivery-today"
        };
    }

    return {
        text: "⚠️ " + Math.abs(days) + " ቀን አልፏል",
        days,
        className: "delivery-overdue"
    };
}

// =====================================
// Dashboard Value Helper
// =====================================

function setDashboardValue(
    id,
    value
) {

    const element =
        document.getElementById(id);

    if (element) {

        element.textContent =
            value;

    }

}


// =====================================
// Birr Formatter
// =====================================

function formatBirr(
    amount
) {

    return (
        Number(amount || 0)
            .toLocaleString("en-US") +
        " ብር"
    );

}


// =====================================
// Dashboard Ethiopian Date Formatter
// =====================================

function formatDashboardEthiopianDate(value) {
    if (!value) return "-";

    const parts = String(value).split("-");

    if (parts.length !== 3) {
        return String(value);
    }

    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);

    if (
        !Number.isInteger(year) ||
        !Number.isInteger(month) ||
        !Number.isInteger(day) ||
        month < 1 ||
        month > 13 ||
        day < 1
    ) {
        return String(value);
    }

    return formatEthiopianDate(year, month, day);
}


// =====================================
// Orders Table
// =====================================

function renderOrdersTable(
    orders
) {

    const tbody =
        document.getElementById(
            "dashboardOrdersBody"
        );


    if (!tbody) {
        return;
    }


    tbody.innerHTML = "";


    if (!orders.length) {

        tbody.innerHTML = `
            <tr>
                <td colspan="10">
                    ምንም ትዕዛዝ አልተገኘም።
                </td>
            </tr>
        `;

        return;

    }


    orders.forEach(
        order => {

            const row =
                document.createElement("tr");

            // ================================
            // 📅 Delivery Countdown
            // ================================

            const countdown =
                getDeliveryCountdown(
                    order.pickupDateGregorian ||
                    order.pickupDate ||
                    ""
                );


            row.innerHTML = `

                <td>
                    ${escapeHTML(
                        order.customerName || ""
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        order.phone || ""
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        order.productName || ""
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        String(order.quantity || 0)
                    )} ${escapeHTML(order.unit || "pcs")}
                </td>

                <td>
                    ${escapeHTML(
                        formatDashboardEthiopianDate(order.orderDate)
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        formatDashboardEthiopianDate(order.pickupDate)
                    )}
                </td>

                <td>
                    <span
                        class="delivery-countdown ${countdown.className}"
                    >
                        ${countdown.text}
                    </span>
                </td>

                <td>
                    ${formatBirr(
                        order.totalAmount
                    )}
                </td>

                <td>
                    ${formatBirr(
                        order.deposit
                    )}
                </td>

                <td>
                    ${formatBirr(
                        order.remaining
                    )}
                </td>

                <td>
                    ${formatBirr(
                        order.profit
                    )}
                </td>

                <td>
                    <span class="order-status">
                        ${escapeHTML(
                            order.status || ""
                        )}
                    </span>
                </td>

                <td>
                    ${order.photoUrl
                        ? '<img src="' +
                          escapeHTML(order.photoUrl) +
                          '" class="dashboard-order-photo" alt="የትዕዛዝ ፎቶ" onclick="openOrderPhoto(\'' +
                          escapeHTML(order.photoUrl) +
                          '\')">'
                        : "—"}
                </td>
                  <td>
                      ${order.id && order.productId && Number(order.quantity || 0) > 0 ? `<button type="button" class="production-order-btn" onclick="window.location.href='production.html?orderId=${encodeURIComponent(order.id)}'">⏳ ወደ Production ላክ</button>` : "—"}
                  </td>

            `;


            tbody.appendChild(row);

        }
    );

}


function renderOrderHistoryTable(
    orders
) {

    const tbody =
        document.getElementById(
            "dashboardHistoryBody"
        );

    if (!tbody) {
        return;
    }

    tbody.innerHTML = "";

    if (!orders.length) {

        tbody.innerHTML = `
            <tr>
                <td colspan="9">
                    ምንም የተጠናቀቀ የትዕዛዝ ሂስትሪ አልተገኘም።
                </td>
            </tr>
        `;

        return;
    }

    orders.forEach(
        order => {

            const row =
                document.createElement("tr");

            const completedAt =
                order.paymentCompletedAt ||
                order.historyArchivedAt ||
                order.updatedAt ||
                "";

            row.innerHTML = `
                <td>
                    ${escapeHTML(
                        order.customerName || ""
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        order.phone || ""
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        order.productName || ""
                    )}
                </td>

                <td>
                    ${formatBirr(
                        order.totalAmount
                    )}
                </td>

                <td>
                    ${formatBirr(
                        order.deposit
                    )}
                </td>

                <td>
                    ${formatBirr(
                        order.remaining
                    )}
                </td>

                <td>
                    ${escapeHTML(
                        YamDashboardDateTime.formatDateTime(completedAt)
                    )}
                </td>

                <td>
                    <span class="order-status">
                        ተከፍሎ ተጠናቋል
                    </span>
                </td>

                <td>
                    <div class="yam-order-actions">
                        <button
                            type="button"
                            onclick="markYamOrderDelivered('${String(order.id)}')"
                            title="📦 ተረክቧል"
                        >📦</button>

                        <button
                            type="button"
                            onclick="deleteYamOrder('${String(order.id)}')"
                            title="🗑️ ወደ Universal Trash"
                        >🗑️</button>
                    </div>
                </td>
            `;

            tbody.appendChild(row);
        }
    );
}


// =====================================
// HTML Security
// =====================================

function escapeHTML(
    value
) {

    return String(value || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");

}


// =====================================
// Dashboard ሲጀምር
// =====================================

document.addEventListener(
    "DOMContentLoaded",
    async () => {

        console.log(
            "📊 YamGiftET Firebase Dashboard ተጀምሯል።"
        );

        const dashboardAccess = await applyDashboardSecurityAccess();
        dashboard.overviewAllowed = dashboardAccess.overview === true;

        // Overview opens only through its own permission-gated card.
        const overviewCard = document.getElementById("yamOverviewCard");
        const overviewPanel = document.getElementById("yamDashboardOverviewPanel");

        if (overviewCard && overviewPanel) {
            overviewPanel.hidden = true;
            overviewCard.setAttribute("aria-expanded", "false");

            overviewCard.addEventListener("click", () => {
                if (dashboard.overviewAllowed !== true) return;

                const opening = overviewPanel.hidden;
                overviewPanel.hidden = !opening;
                overviewCard.setAttribute("aria-expanded", String(opening));

                const overviewWrapper = overviewCard.closest(".yam-dashboard-expandable-card");
                if (overviewWrapper) overviewWrapper.classList.toggle("is-expanded", opening);

                if (opening) {
                    dashboard.overviewActive = true;
                    void (async () => {
                        const ready = window.yamDashboardSmartDataReady;
                        if (ready && await ready !== true) return;

                        if (
                            dashboard.overviewAllowed !== true ||
                            dashboard.overviewActive !== true ||
                            overviewPanel.hidden
                        ) return;

                        const manager = window.YamSmartDataManager;
                        if (manager) {
                            await manager.start("dashboard-summary");
                        } else {
                            console.error("Dashboard Smart Data Manager is unavailable.");
                        }
                    })();
                } else {
                    dashboard.overviewActive = false;
                    const manager = window.YamSmartDataManager;
                    if (manager) void manager.stop("dashboard-summary");
                }
            });
        }

        // Notifications expand inside their own dashboard card.
        const notificationsCard = document.getElementById("yamNotificationsCard");
        const notificationsPanel = document.getElementById("yamDashboardNotifications");
        const notificationsWrapper = notificationsCard?.closest(".yam-dashboard-expandable-card");

        if (notificationsCard && notificationsPanel) {
            notificationsPanel.hidden = true;
            notificationsCard.setAttribute("aria-expanded", "false");

            notificationsCard.addEventListener("click", () => {
                if (dashboardAccess.notifications !== true) return;

                const opening = notificationsPanel.hidden;
                notificationsPanel.hidden = !opening;
                notificationsCard.setAttribute("aria-expanded", String(opening));

                if (notificationsWrapper) {
                    notificationsWrapper.classList.toggle("is-expanded", opening);
                }

                if (opening) {
                    notificationsPanel.scrollIntoView({
                        behavior: "smooth",
                        block: "nearest"
                    });
                } else {
                    notificationsCard.scrollIntoView({
                        behavior: "smooth",
                        block: "nearest"
                    });
                }
            });
        }

        const communicationBadge = document.getElementById(
            "yamCommunicationUnreadBadge"
        );
        if (dashboardAccess.communication === true && communicationBadge) {
            let communicationBadgeLoading = false;

            async function refreshCommunicationUnreadBadge() {
                if (communicationBadgeLoading) return;
                communicationBadgeLoading = true;
                try {
                    const response = await fetch(
                        "/api/communication/unread-count",
                        {
                            method: "GET",
                            headers: { "Accept": "application/json" },
                            cache: "no-store"
                        }
                    );
                    if (!response.ok) {
                        throw new Error("Communication unread HTTP " + response.status);
                    }
                    const data = await response.json();
                    if (!data || data.success !== true ||
                        !Number.isSafeInteger(data.count) || data.count < 0) {
                        throw new Error("Invalid communication unread count");
                    }
                    communicationBadge.textContent =
                        data.count > 99 ? "99+" : String(data.count);
                    communicationBadge.hidden = data.count === 0;
                    communicationBadge.setAttribute(
                        "aria-label",
                        data.count + " ያልተነበቡ መልዕክቶች"
                    );
                } catch (error) {
                    console.warn("Communication unread badge refresh failed:", error);
                } finally {
                    communicationBadgeLoading = false;
                }
            }

            refreshCommunicationUnreadBadge();
            window.setInterval(refreshCommunicationUnreadBadge, 30000);
        }


        window.dispatchEvent(new CustomEvent(
            "yam:dashboard-access-ready",
            {
                detail: {
                    overview: dashboardAccess.overview === true,
                    notifications: dashboardAccess.notifications === true,
                    sharedReminders: dashboardAccess.sharedReminders === true,
                    storageMonitor: dashboardAccess.storageMonitor === true
                }
            }
        ));

        // Notification unread badge: only poll when Central Security permits it.
        const notificationsBadge = document.getElementById(
            "yamNotificationsUnreadBadge"
        );

        if (dashboardAccess.notifications === true && notificationsBadge) {
            let notificationsBadgeLoading = false;

            async function refreshNotificationUnreadBadge() {
                if (notificationsBadgeLoading) return;
                notificationsBadgeLoading = true;

                try {
                    const response = await fetch(
                        "/api/notifications/unread-count",
                        {
                            method: "GET",
                            headers: { "Accept": "application/json" },
                            cache: "no-store"
                        }
                    );

                    if (!response.ok) {
                        throw new Error("Unread count HTTP " + response.status);
                    }

                    const data = await response.json();

                    if (
                        !data ||
                        data.success !== true ||
                        !Number.isSafeInteger(data.count) ||
                        data.count < 0
                    ) {
                        throw new Error("Invalid notification unread count");
                    }

                    notificationsBadge.textContent =
                        data.count > 99 ? "99+" : String(data.count);

                    notificationsBadge.hidden = data.count === 0;
                    notificationsBadge.setAttribute(
                        "aria-label",
                        data.count + " ያልተነበቡ ማሳወቂያዎች"
                    );
                } catch (error) {
                    // Keep the last successful count; do not interrupt Dashboard.
                    console.warn(
                        "Notification unread badge refresh failed:",
                        error
                    );
                } finally {
                    notificationsBadgeLoading = false;
                }
            }

            refreshNotificationUnreadBadge();
            window.setInterval(refreshNotificationUnreadBadge, 30000);
        }

        const alertsCard = document.getElementById("yamSecurityAlertsCard");
        const alertsPanel = document.getElementById("yamSecurityAlertsPanel");
        const alertsList = document.getElementById("yamSecurityAlertsList");
        const alertsStatus = document.getElementById("yamSecurityAlertsStatus");
        const alertsCount = document.getElementById("yamSecurityAlertsCount");
        const alertsRefresh = document.getElementById("yamSecurityAlertsRefresh");

        let alertsLoading = false;
        let alertsAutoRefreshTimer = null;

        async function loadSecurityAlerts() {
            if (
                dashboardAccess.securityAlerts !== true ||
                !alertsList ||
                !alertsStatus ||
                (alertsPanel && alertsPanel.hidden) ||
                alertsLoading
            ) return;

            alertsLoading = true;
            alertsStatus.textContent = "ማስጠንቀቂያዎችን በማምጣት ላይ…";
            alertsList.replaceChildren();

            try {
                const response = await fetch("/api/security/alerts", {
                    method: "GET",
                    headers: { "Accept": "application/json" },
                    cache: "no-store"
                });
                const data = await response.json();

                if (!response.ok || data.success !== true || !Array.isArray(data.alerts)) {
                    throw new Error("SECURITY_ALERTS_UNAVAILABLE");
                }

                if (alertsCount) alertsCount.textContent = String(data.alerts.length);

                if (data.alerts.length === 0) {
                    alertsStatus.textContent = "አሁን የተመዘገበ የፈቃድ እምቢታ ማስጠንቀቂያ የለም።";
                    return;
                }

                alertsStatus.textContent = "የቅርብ ጊዜ የደህንነት ማስጠንቀቂያዎች";
                for (const alertItem of data.alerts) {
                    const item = document.createElement("article");
                    item.className = "yam-security-alert-item";

                    const heading = document.createElement("strong");
                    heading.textContent = "የፈቃድ እምቢታ";

                    const details = document.createElement("p");
                    details.textContent =
                        "ሞጁል: " + String(alertItem.module || "Unknown") +
                        " • ሚና: " + String(alertItem.actorRole || "Unknown") +
                        " • ዘዴ: " + String(alertItem.method || "Unknown");

                    const reason = document.createElement("p");
                    reason.textContent = "ምክንያት: " + String(alertItem.reason || "ያልተገለጸ");

                    const time = document.createElement("small");
                    const formattedAlertTime = YamDashboardDateTime.formatDateTime(alertItem.createdAt);
                    time.textContent = formattedAlertTime === "-"
                        ? "ጊዜ: አልታወቀም"
                        : "ጊዜ: " + formattedAlertTime;

                    const trashButton = document.createElement("button");
                    trashButton.type = "button";
                    trashButton.className = "yam-security-alert-trash";
                    trashButton.textContent = "ወደ Trash";
                    trashButton.addEventListener("click", async event => {
                        event.stopPropagation();

                        if (!confirm("ይህን ማስጠንቀቂያ ወደ Trash ማንቀሳቀስ ይፈልጋሉ?")) return;

                        trashButton.disabled = true;
                        try {
                            const deleteResponse = await fetch(
                                "/api/security/alerts/" + encodeURIComponent(String(alertItem.id)),
                                {
                                    method: "DELETE",
                                    headers: { "Accept": "application/json" },
                                    cache: "no-store"
                                }
                            );
                            const deleteData = await deleteResponse.json();

                            if (!deleteResponse.ok || deleteData.success !== true) {
                                throw new Error(deleteData.error || "SECURITY_ALERT_TRASH_FAILED");
                            }

                            await loadSecurityAlerts();
                        } catch (error) {
                            console.error("Security alert trash failed:", error);
                            alertsStatus.textContent = "ማስጠንቀቂያውን ወደ Trash ማንቀሳቀስ አልተቻለም።";
                            trashButton.disabled = false;
                        }
                    });

                    item.append(heading, details, reason, time, trashButton);
                    alertsList.appendChild(item);
                }
            } catch (error) {
                console.error("Security Alerts load failed:", error);
                if (alertsCount) alertsCount.textContent = "—";
                alertsStatus.textContent = "ማስጠንቀቂያዎችን ማምጣት አልተቻለም። እንደገና ይሞክሩ።";
            } finally {
                alertsLoading = false;
            }
        }

        if (alertsCard && alertsPanel) {
            alertsCard.addEventListener("click", async () => {
                const opening = alertsPanel.hidden;
                alertsPanel.hidden = !opening;
                alertsCard.setAttribute("aria-expanded", String(opening));
                if (opening) {
                    await loadSecurityAlerts();
                    if (alertsAutoRefreshTimer === null) {
                        alertsAutoRefreshTimer = setInterval(loadSecurityAlerts, 30000);
                    }
                    alertsPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
                } else if (alertsAutoRefreshTimer !== null) {
                    clearInterval(alertsAutoRefreshTimer);
                    alertsAutoRefreshTimer = null;
                }
            });
        }

        if (alertsRefresh) {
            alertsRefresh.addEventListener("click", loadSecurityAlerts);
        }


        const ordersToggle = document.getElementById("dashboardOrdersToggle");
        const ordersContent = document.getElementById("dashboardOrdersContent");

        if (ordersToggle && ordersContent) {
            ordersToggle.addEventListener("click", () => {
                const isOpen = ordersToggle.getAttribute("aria-expanded") === "true";
                const nextOpen = !isOpen;

                ordersToggle.setAttribute("aria-expanded", String(nextOpen));
                ordersContent.hidden = !nextOpen;

                const icon = ordersToggle.querySelector(".dashboard-orders-toggle-icon");
                if (icon) {
                    icon.textContent = nextOpen ? "−" : "＋";
                }
            });
        }


        const historyToggle = document.getElementById("dashboardHistoryToggle");
        const historyContent = document.getElementById("dashboardHistoryContent");

        if (historyToggle && historyContent) {
            historyToggle.addEventListener("click", () => {
                const isOpen =
                    historyToggle.getAttribute("aria-expanded") === "true";
                const nextOpen = !isOpen;

                historyToggle.setAttribute(
                    "aria-expanded",
                    String(nextOpen)
                );

                historyContent.hidden = !nextOpen;

                const icon =
                    historyToggle.querySelector(
                        ".dashboard-orders-toggle-icon"
                    );

                if (icon) {
                    icon.textContent = nextOpen ? "−" : "＋";
                }
            });
        }
        // Business Overview remains sleeping until its own card is opened.
        dashboard.overviewActive = false;

    }
);


// =====================================
// AI Business Tips
// =====================================

const businessTips = [

    "📈 ዛሬ Facebook ላይ አዲስ ምርት ለጥፍ።",

    "🎥 TikTok ቪዲዮ በየቀኑ አውጣ።",

    "💬 የቆዩ ደንበኞችህን እንደገና አነጋግር።",

    "🎁 የቅናሽ ፕሮግራም ጀምር።",

    "⭐ ከተጠናቀቀ ትዕዛዝ በኋላ የደንበኛ አስተያየት ጠይቅ።"

];


function showBusinessTip() {

    const random =
        Math.floor(
            Math.random() *
            businessTips.length
        );


    console.log(
        "🤖 AI Business Tip:"
    );

    console.log(
        businessTips[random]
    );

}

function showBusinessTipOnPage() {

    const element =
        document.getElementById("dashboardTip");

    if (!element) {
        return;
    }

    const random =
        Math.floor(
            Math.random() *
            businessTips.length
        );

    element.textContent =
        businessTips[random];

}

const oldShowBusinessTip =
    showBusinessTip;

showBusinessTip = function() {

    oldShowBusinessTip();

    showBusinessTipOnPage();

};


function openOrderPhoto(url) {

    if (!url) return;

    let modal =
        document.getElementById("orderPhotoModal");

    if (!modal) {

        modal =
            document.createElement("div");

        modal.id =
            "orderPhotoModal";

        modal.className =
            "order-photo-modal-backdrop";

        modal.innerHTML =
            '<div class="order-photo-modal-content">' +
            '<button type="button" class="order-photo-modal-close" onclick="closeOrderPhoto()">✕</button>' +
            '<img id="orderPhotoModalImage" src="" alt="የትዕዛዝ ፎቶ">' +
            '</div>';

        document.body.appendChild(modal);

        modal.addEventListener(
            "click",
            function(event) {

                if (event.target === modal) {
                    closeOrderPhoto();
                }

            }
        );

    }

    const image =
        document.getElementById(
            "orderPhotoModalImage"
        );

    if (image) {
        image.src = url;
    }

    modal.style.display = "flex";

}


function closeOrderPhoto() {

    const modal =
        document.getElementById(
            "orderPhotoModal"
        );

    if (modal) {
        modal.style.display = "none";
    }

}


// =====================================
// 👥 Customers Management
// =====================================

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
                orders: [],
                totalIncome: 0,
                totalRemaining: 0
            });
        } else {
            const customer = customers.get(key);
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

        const lastDate = lastOrder
            ? (lastOrder.orderDate
                ? formatDashboardEthiopianDate(lastOrder.orderDate)
                : lastOrder.createdAt
                    ? YamDashboardDateTime.formatDateTime(lastOrder.createdAt)
                    : "-")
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


    if (modal) {

        modal.style.display =
            "flex";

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
        <td colspan="7">የትዕዛዝ ታሪክ የለም።</td>
      </tr>
    `;
    return;
  }

  orders.forEach(order => {
    const row = document.createElement("tr");

    row.innerHTML = `
      <td><strong>${escapeHTML(order.productName || "-")}</strong></td>
      <td>${escapeHTML(order.orderDate
        ? formatDashboardEthiopianDate(order.orderDate)
        : order.createdAt
            ? YamDashboardDateTime.formatDateTime(order.createdAt)
            : "-")}</td>
      <td>${formatBirr(order.totalAmount)}</td>
      <td>${formatBirr(order.deposit)}</td>
      <td>${formatBirr(order.remaining)}</td>
      <td>${formatBirr(order.profit)}</td>
      <td><span class="order-status">${escapeHTML(order.status || "አዲስ")}</span></td>
    `;

    tbody.appendChild(row);
  });
}


// =====================================
// ❌ Close Customer Details
// =====================================

function closeCustomerDetails() {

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
// 🔄 Update Customers
// =====================================

function updateCustomersFromOrders() {

    customersData =
        buildCustomers(
            dashboard.orders || []
        );

    renderCustomers(
        customersData
    );

}


// =====================================
// 🔗 Dashboard Update ላይ Customers
// =====================================

const originalDashboardUpdate =
    dashboard.update.bind(dashboard);


dashboard.update =
    function() {

        originalDashboardUpdate();

        updateCustomersFromOrders();

    };



/* =========================================================
   YamGiftET AI v2
   ORDER ACTIONS
   ✏️ Edit
   🗑️ Delete
   📦 Delivered
   ========================================================= */

(function () {

    console.log("🚀 YamGiftET Order Actions loaded");


    /* =====================================================
       Helpers
       ===================================================== */

    function yamGetOrders() {
        return Array.isArray(window.dashboard?.orders)
            ? window.dashboard.orders
            : [];
    }


    function yamFormatDate(date) {

        if (!date) return "-";

        const d = new Date(date);

        if (Number.isNaN(d.getTime())) {
            return String(date);
        }

        return d.toLocaleDateString("am-ET", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        });
    }



    /* =====================================================
       FIREBASE ORDER HELPER
       ===================================================== */

    async function yamFetchOrderById(orderId) {

        try {

            const response =
                await fetch(
                    "/api/orders/" +
                    encodeURIComponent(orderId)
                );

            if (!response.ok) {
                return null;
            }

            const result =
                await response.json();

            if (
                result &&
                result.success &&
                result.order
            ) {
                return result.order;
            }

            if (
                result &&
                result.success &&
                result.data
            ) {
                return result.data;
            }

            return null;

        } catch (error) {

            console.error(
                "Order fetch error:",
                error
            );

            return null;
        }
    }


    /* =====================================================
       EDIT ORDER
       ===================================================== */

    window.editYamOrder = async function (orderId) {

        let order = await yamFetchOrderById(orderId);

        if (!order) {

            const orders = yamGetOrders();

            order =
                orders.find(
                    item =>
                        String(item.id) ===
                        String(orderId)
                );
        }

        if (!order) {

            alert("❌ ትዕዛዙ አልተገኘም።");

            return;
        }


        const oldModal =
            document.getElementById(
                "yamOrderEditModal"
            );

        if (oldModal) {
            oldModal.remove();
        }


        const modal =
            document.createElement("div");

        modal.id =
            "yamOrderEditModal";

        modal.innerHTML = `

            <div class="yam-order-modal-overlay">

                <div class="yam-order-modal">

                    <div class="yam-order-modal-header">

                        <h3>
                            ✏️ ትዕዛዝ ማስተካከያ
                        </h3>

                        <button
                            type="button"
                            onclick="document.getElementById('yamOrderEditModal').remove()"
                        >
                            ✕
                        </button>

                    </div>


                    <div class="yam-order-form">

                        <label>
                            👤 የደንበኛ ስም
                            <input
                                id="yamEditCustomerName"
                                value="${escapeHTML(order.customerName || "")}"
                            >
                        </label>


                        <label>
                            📱 ስልክ
                            <input
                                id="yamEditPhone"
                                value="${escapeHTML(order.phone || "")}"
                            >
                        </label>


                        <label>
                            🎁 ምርት
                            <input
                                id="yamEditProduct"
                                value="${escapeHTML(order.productName || "")}"
                            >
                        </label>


                        <label>
                            📝 የትዕዛዝ መረጃ
                            <textarea id="yamEditOrderInfo">${escapeHTML(order.orderInfo || "")}</textarea>
                        </label>


                        <label>
                            💰 ጠቅላላ ዋጋ
                            <input
                                type="number"
                                id="yamEditTotal"
                                value="${Number(order.totalAmount || 0)}"
                            >
                        </label>


                        <label>
                            💵 የተከፈለ
                            <input
                                type="number"
                                id="yamEditDeposit"
                                value="${Number(order.deposit || 0)}"
                            >
                        </label>


                        <label>
                            🛠️ የሥራ ወጪ
                            <input
                                type="number"
                                id="yamEditCost"
                                value="${Number(order.workCost || 0)}"
                            >
                        </label>


                        <label>
                            📅 የትዕዛዝ ቀን
                            <div class="yam-ethiopian-date-row">
                                <select id="yamEditOrderDateYear"></select>
                                <select id="yamEditOrderDateMonth"></select>
                                <select id="yamEditOrderDateDay"></select>
                            </div>
                        </label>


                        <label>
                            📦 የመረከቢያ ቀን
                            <div class="yam-ethiopian-date-row">
                                <select id="yamEditPickupDateYear"></select>
                                <select id="yamEditPickupDateMonth"></select>
                                <select id="yamEditPickupDateDay"></select>
                            </div>
                        </label>


                        <label>
                            🔄 ሁኔታ

                            <select id="yamEditStatus">

                                <option value="አዲስ">
                                    አዲስ
                                </option>

                                <option value="በሥራ ላይ">
                                    በሥራ ላይ
                                </option>

                                <option value="ተጠናቋል">
                                    ተጠናቋል
                                </option>

                                <option value="ተሰጥቷል">
                                    📦 ተሰጥቷል
                                </option>

                                <option value="ተሰርዟል">
                                    ❌ ተሰርዟል
                                </option>

                            </select>

                        </label>


                        <label>
                            📝 ማስታወሻ
                            <textarea id="yamEditNotes">${escapeHTML(order.notes || "")}</textarea>
                        </label>


                        <div class="yam-order-modal-actions">

                            <button
                                type="button"
                                class="yam-save-edit"
                                onclick="saveYamOrderEdit('${String(order.id)}')"
                            >
                                💾 አስቀምጥ
                            </button>


                            <button
                                type="button"
                                class="yam-cancel-edit"
                                onclick="document.getElementById('yamOrderEditModal').remove()"
                            >
                                መሰረዝ
                            </button>

                        </div>

                    </div>

                </div>

            </div>
        `;


        document.body.appendChild(modal);

        // =====================================
        // 🇪🇹 Ethiopian dates for Edit Order
        // =====================================
        function initYamEditEthiopianDate(prefix, value) {

            const yearSelect =
                document.getElementById(prefix + "Year");

            const monthSelect =
                document.getElementById(prefix + "Month");

            const daySelect =
                document.getElementById(prefix + "Day");

            if (!yearSelect || !monthSelect || !daySelect) {
                return;
            }

            let selectedYear;
            let selectedMonth;
            let selectedDay;

            const parts = String(value || "").split("-");

            if (parts.length === 3) {
                selectedYear = Number(parts[0]);
                selectedMonth = Number(parts[1]);
                selectedDay = Number(parts[2]);
            }

            if (!selectedYear || !selectedMonth || !selectedDay) {
                const today = gregorianToEthiopian(new Date());

                selectedYear = today.year;
                selectedMonth = today.month;
                selectedDay = today.day;
            }

            yearSelect.innerHTML = "";

            const today =
                gregorianToEthiopian(new Date());

            for (
                let year = today.year - 2;
                year <= today.year + 5;
                year++
            ) {
                const option =
                    document.createElement("option");

                option.value = year;
                option.textContent = year;

                if (year === selectedYear) {
                    option.selected = true;
                }

                yearSelect.appendChild(option);
            }

            monthSelect.innerHTML = "";

            ETHIOPIAN_MONTHS.forEach(
                (monthName, index) => {

                    const option =
                        document.createElement("option");

                    option.value = index + 1;
                    option.textContent =
                        `${index + 1}. ${monthName}`;

                    if (index + 1 === selectedMonth) {
                        option.selected = true;
                    }

                    monthSelect.appendChild(option);
                }
            );

            function updateDays() {

                const year =
                    Number(yearSelect.value);

                const month =
                    Number(monthSelect.value);

                const maxDays =
                    getEthiopianMonthDays(
                        year,
                        month
                    );

                const oldDay =
                    Number(daySelect.value) ||
                    selectedDay ||
                    1;

                daySelect.innerHTML = "";

                for (
                    let day = 1;
                    day <= maxDays;
                    day++
                ) {
                    const option =
                        document.createElement("option");

                    option.value = day;
                    option.textContent = day;

                    if (
                        day ===
                        Math.min(oldDay, maxDays)
                    ) {
                        option.selected = true;
                    }

                    daySelect.appendChild(option);
                }
            }

            updateDays();

            monthSelect.addEventListener(
                "change",
                updateDays
            );

            yearSelect.addEventListener(
                "change",
                updateDays
            );
        }

        initYamEditEthiopianDate(
            "yamEditOrderDate",
            order.orderDate
        );

        initYamEditEthiopianDate(
            "yamEditPickupDate",
            order.pickupDate
        );


        const status =
            document.getElementById(
                "yamEditStatus"
            );

        if (status) {
            status.value =
                order.status || "አዲስ";
        }

    };


    /* =====================================================
       SAVE EDIT
       ===================================================== */

    window.saveYamOrderEdit = async function (orderId) {

        const total =
            Number(
                document.getElementById(
                    "yamEditTotal"
                )?.value || 0
            );

        const deposit =
            Number(
                document.getElementById(
                    "yamEditDeposit"
                )?.value || 0
            );

        const cost =
            Number(
                document.getElementById(
                    "yamEditCost"
                )?.value || 0
            );


        const data = {

            customerName:
                document.getElementById(
                    "yamEditCustomerName"
                )?.value.trim(),

            phone:
                document.getElementById(
                    "yamEditPhone"
                )?.value.trim(),

            productName:
                document.getElementById(
                    "yamEditProduct"
                )?.value.trim(),

            orderInfo:
                document.getElementById(
                    "yamEditOrderInfo"
                )?.value || "",

            totalAmount: total,

            deposit: deposit,

            workCost: cost,

            orderDate:
                getEthiopianDate(
                    "yamEditOrderDate"
                ),

            pickupDate:
                getEthiopianDate(
                    "yamEditPickupDate"
                ),

            status:
                document.getElementById(
                    "yamEditStatus"
                )?.value || "አዲስ",

            notes:
                document.getElementById(
                    "yamEditNotes"
                )?.value || ""

        };


        if (
            !data.customerName ||
            !data.phone ||
            !data.productName
        ) {

            alert(
                "⚠️ የደንበኛ ስም፣ ስልክ እና ምርት ያስፈልጋሉ።"
            );

            return;
        }


        try {

            const response =
                await fetch(
                    "/api/orders/" +
                    encodeURIComponent(orderId),
                    {

                        method: "PATCH",

                        headers: {
                            "Content-Type":
                                "application/json"
                        },

                        body:
                            JSON.stringify(data)

                    }
                );


            const result =
                await response.json();


            if (!response.ok || !result.success) {

                throw new Error(
                    result.error ||
                    "Update failed"
                );

            }


            alert(
                "✅ የትዕዛዙ መረጃ ተስተካክሏል።"
            );


            document
                .getElementById(
                    "yamOrderEditModal"
                )
                ?.remove();


            if (
                typeof window.dashboard?.loadOrders ===
                "function"
            ) {

                await window.dashboard.loadOrders();

            } else {

                location.reload();

            }


        } catch (error) {

            console.error(
                "Edit Order Error:",
                error
            );

            alert(
                "❌ ትዕዛዙን ማስተካከል አልተቻለም።"
            );

        }

    };



    /* =====================================================
       📦 MARK ORDER AS DELIVERED
       ===================================================== */

    window.openYamOrderPayment = async function(orderId) {
        const id = String(orderId ?? "").trim();

        if (!id) {
            alert("❌ የትዕዛዝ ID አልተገኘም።");
            return;
        }

        const order = await yamFetchOrderById(id);

        if (!order) {
            alert("❌ ትዕዛዙ አልተገኘም።");
            return;
        }

        const remaining = Math.max(Number(order.remaining || 0), 0);

        if (remaining <= 0) {
            alert("ℹ️ ይህ ትዕዛዝ ሙሉ ተከፍሏል።");
            return;
        }

        document.getElementById("yamOrderPaymentModal")?.remove();

        const modal = document.createElement("div");
        modal.id = "yamOrderPaymentModal";

        modal.innerHTML = `
            <div class="yam-order-modal-overlay">
                <div class="yam-order-modal">
                    <div class="yam-order-modal-header">
                        <h3>💰 የትዕዛዝ ክፍያ</h3>
                        <button type="button"
                            onclick="document.getElementById('yamOrderPaymentModal')?.remove()">
                            ✕
                        </button>
                    </div>

                    <div class="yam-order-form">
                        <p><strong>👤 ደንበኛ:</strong>
                            ${escapeHTML(order.customerName || "")}
                        </p>

                        <p><strong>🎁 ምርት:</strong>
                            ${escapeHTML(
                                order.productName ||
                                order.product ||
                                "ያልተጠቀሰ ምርት"
                            )}
                        </p>

                        <p><strong>💵 የቀረው:</strong>
                            <span id="yamPaymentRemaining">
                                ${escapeHTML(formatBirr(remaining))}
                            </span>
                        </p>

                        <label>
                            💰 የክፍያ መጠን
                            <input type="number"
                                id="yamPaymentAmount"
                                min="0.01"
                                max="${remaining}"
                                step="0.01"
                                required>
                        </label>

                        <label>
                            📅 የክፍያ ቀን
                            <input type="date"
                                id="yamPaymentDate"
                                value="${new Date().toISOString().slice(0, 10)}"
                                required>
                        </label>

                        <label>
                            💳 የክፍያ ዘዴ
                            <input type="text"
                                id="yamPaymentMethod"
                                placeholder="ጥሬ ገንዘብ / ባንክ / Telebirr">
                        </label>

                        <label>
                            ℹ️ የክፍያ መረጃ
                            <input type="text" id="yamPaymentInfo">
                        </label>

                        <label>
                            📝 ማስታወሻ
                            <textarea id="yamPaymentNote" rows="2"></textarea>
                        </label>

                        <label>
                            🧾 የክፍያ ደረሰኝ ፎቶ
                            <input type="file"
                                id="yamPaymentReceipt"
                                accept="image/*">
                        </label>

                        <div class="yam-order-modal-actions">
                            <button type="button"
                                id="yamPaymentSubmitBtn"
                                class="yam-save-edit">
                                💾 ክፍያውን መዝግብ
                            </button>

                            <button type="button"
                                class="yam-cancel-edit"
                                onclick="document.getElementById('yamOrderPaymentModal')?.remove()">
                                መሰረዝ
                            </button>
                        </div>

                        <p id="yamPaymentMessage"></p>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        document.getElementById("yamPaymentSubmitBtn").onclick =
            async function() {
                const amountInput =
                    document.getElementById("yamPaymentAmount");
                const amount = Number(amountInput?.value || 0);

                if (!Number.isFinite(amount) || amount <= 0) {
                    alert("❌ የክፍያ መጠን ከ0 በላይ ይሁን።");
                    return;
                }

                if (amount > remaining) {
                    alert(
                        "❌ ከቀሪው በላይ መክፈል አይቻልም።\n" +
                        "የቀረው: " + formatBirr(remaining)
                    );
                    return;
                }

                const formData = new FormData();

                formData.append("amount", String(amount));
                formData.append(
                    "paymentDate",
                    document.getElementById("yamPaymentDate").value
                );
                formData.append(
                    "paymentMethod",
                    document.getElementById("yamPaymentMethod").value
                );
                formData.append(
                    "paymentInfo",
                    document.getElementById("yamPaymentInfo").value
                );
                formData.append(
                    "note",
                    document.getElementById("yamPaymentNote").value
                );

                const receipt =
                    document.getElementById("yamPaymentReceipt")
                        .files?.[0];

                if (receipt) {
                    formData.append("receipt", receipt);
                }

                const button =
                    document.getElementById("yamPaymentSubmitBtn");
                const message =
                    document.getElementById("yamPaymentMessage");

                button.disabled = true;
                message.textContent =
                    "⏳ ክፍያው እየተመዘገበ ነው...";

                try {
                    const response = await fetch(
                        "/api/orders/" +
                            encodeURIComponent(id) +
                            "/payments",
                        {
                            method: "POST",
                            body: formData
                        }
                    );

                    const data = await response.json();

                    if (!response.ok || !data.success) {
                        throw new Error(
                            data.error ||
                            "ክፍያውን መመዝገብ አልተቻለም።"
                        );
                    }

                    message.textContent =
                        "✅ ክፍያው ተመዝግቧል። ቀሪ: " +
                        formatBirr(data.remaining);

                    if (
                        typeof window.dashboard?.loadOrders ===
                        "function"
                    ) {
                        await window.dashboard.loadOrders();
                    }

                    if (Number(data.remaining || 0) <= 0) {
                        document.getElementById(
                            "yamOrderPaymentModal"
                        )?.remove();
                    } else {
                        amountInput.value = "";
                        amountInput.max = String(data.remaining);
                        document.getElementById(
                            "yamPaymentRemaining"
                        ).textContent =
                            formatBirr(data.remaining);
                        button.disabled = false;
                    }
                } catch (error) {
                    console.error(
                        "❌ Order Payment Error:",
                        error
                    );
                    message.textContent =
                        "❌ " +
                        (error.message ||
                            "ክፍያውን መመዝገብ አልተቻለም።");
                    button.disabled = false;
                }
            };
    };

    window.markYamOrderDelivered = async function(orderId) {

        const id = String(orderId ?? "").trim();

        if (!id) {
            alert("❌ የትዕዛዝ ID አልተገኘም።");
            return;
        }

        const confirmed = window.confirm(
            "📦 ይህ ስራ ለደንበኛው ተረክቧል?"
        );

        if (!confirmed) {
            return;
        }

        try {

            const response = await fetch(
                "/api/orders/" + encodeURIComponent(id),
                {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        status: "ተሰጥቷል"
                    })
                }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.error ||
                    "Delivered update failed"
                );
            }

            alert(
                "✅ ስራው ተረክቧል።\n\n" +
                "📦 ወደ የተረከቡ ስራዎች ተዛውሯል።"
            );

            if (
                window.dashboard &&
                typeof window.dashboard.loadOrders === "function"
            ) {
                await window.dashboard.loadOrders();
            } else {
                window.location.reload();
            }

        } catch (error) {

            console.error(
                "❌ Mark Delivered Error:",
                error
            );

            alert(
                "❌ ስራውን እንደተረከበ ማስመዝገብ አልተቻለም።\n\n" +
                (error.message || error)
            );
        }
    };

    /* =====================================================
       DELETE ORDER
       ===================================================== */

    window.deleteYamOrder = async function (orderId) {

        const orders = yamGetOrders();

        const order =
            orders.find(
                item =>
                    String(item.id) ===
                    String(orderId)
            );


        if (!order) {

            alert(
                "❌ ትዕዛዙ አልተገኘም።"
            );

            return;
        }


        const confirmed =
            confirm(
                "⚠️ እርግጠኛ ነዎት?\n\n" +
                "ደንበኛ: " +
                (order.customerName || "-") +
                "\n" +
                "ምርት: " +
                (order.productName || "-") +
                "\n\n" +
                "ይህ ትዕዛዝ ከFirebase ይሰረዛል።"
            );


        if (!confirmed) {
            return;
        }


        try {

            const response =
                await fetch(
                    "/api/orders/" +
                    encodeURIComponent(orderId),
                    {
                        method: "DELETE"
                    }
                );


            const result =
                await response.json();


            if (!response.ok || !result.success) {

                throw new Error(
                    result.error ||
                    "Delete failed"
                );

            }


            alert(
                "🗑️ ትዕዛዙ ተሰርዟል።"
            );


            if (
                typeof window.dashboard?.loadOrders ===
                "function"
            ) {

                await window.dashboard.loadOrders();

            } else {

                location.reload();

            }


        } catch (error) {

            console.error(
                "Delete Order Error:",
                error
            );

            alert(
                "❌ ትዕዛዙን መሰረዝ አልተቻለም።"
            );

        }

    };


    /* =====================================================
       REPLACE ORDERS TABLE
       ===================================================== */

    const originalRenderOrdersTable =
        window.renderOrdersTable;


    window.renderOrdersTable =
        function (orders) {

            orders =
                Array.isArray(orders)
                ? orders
                : [];


            const activeOrders = orders;


            const tbody =
                document.getElementById(
                    "dashboardOrdersBody"
                );


            if (tbody) {

                tbody.innerHTML = "";


                if (!activeOrders.length) {

                    tbody.innerHTML = `

                        <tr>

                            <td colspan="12">
                                🎉 ሁሉም ትዕዛዞች ተረክበዋል።
                            </td>

                        </tr>

                    `;

                } else {

                    activeOrders.forEach(order => {

                        const row =
                            document.createElement("tr");


                        row.innerHTML = `

                            <td>
                                ${escapeHTML(
                                    order.customerName || ""
                                )}
                            </td>

                            <td>

                                <a
                                    href="tel:${escapeHTML(order.phone || "")}"
                                >
                                    ${escapeHTML(
                                        order.phone || ""
                                    )}
                                </a>

                            </td>

                            <td>
                                ${escapeHTML(
                                    order.productName || ""
                                )}
                            </td>

                            <td>
                                ${escapeHTML(
                                    String(order.quantity || 0)
                                )} ${escapeHTML(order.unit || "pcs")}
                            </td>

                            <td>
                                ${escapeHTML(
                                    order.orderDate || ""
                                )}
                            </td>

                            <td>
                                ${escapeHTML(
                                    order.pickupDate || ""
                                )}
                            </td>

                            <td>
                                <span
                                    class="delivery-countdown delivery-countdown-active-orders"
                                >
                                    ${getDeliveryCountdown(
                                        order.pickupDateGregorian ||
                                        order.pickupDate ||
                                        ""
                                    ).text}
                                </span>
                            </td>

                            <td>
                                ${formatBirr(
                                    order.totalAmount
                                )}
                            </td>

                            <td>
                                ${formatBirr(
                                    order.deposit
                                )}
                            </td>

                            <td>
                                ${formatBirr(
                                    order.remaining
                                )}
                            </td>

                            <td>
                                ${formatBirr(
                                    order.profit
                                )}
                            </td>

                            <td>
                                <span class="order-status">
                                    ${escapeHTML(
                                        order.status || ""
                                    )}
                                </span>
                            </td>

                            <td>

                                ${
                                    order.photoUrl
                                    ? `
                                        <img
                                            src="${escapeHTML(order.photoUrl)}"
                                            class="dashboard-order-photo"
                                            alt="የትዕዛዝ ፎቶ"
                                        >
                                    `
                                    : "—"
                                }

                            </td>


                            <td>

                                <div class="yam-order-actions">

                                    <button
                                        type="button"
                                        onclick="editYamOrder('${String(order.id)}')"
                                        title="ማስተካከያ"
                                    >
                                        ✏️
                                    </button>


                                    


                                    <button
                                        type="button"
                                        onclick="openYamOrderPayment('${String(order.id)}')"
                                        title="ክፍያ መመዝገብ"
                                    >
                                        💰
                                    </button>

                                    <button
                                        type="button"
                                        onclick="markYamOrderDelivered('${String(order.id)}')"
                                        title="ተረክቧል"
                                    >
                                        📦
                                    </button>

                                    <button
                                        type="button"
                                        onclick="deleteYamOrder('${String(order.id)}')"
                                        title="ሰርዝ"
                                    >
                                        🗑️
                                    </button>

                                </div>

                            </td>

                        `;


                        tbody.appendChild(row);

                    });

                }

            }


        };


    /* =====================================================
       ADD ACTION HEADER
       ===================================================== */

    function addYamActionHeader() {

        const header =
            document.querySelector(
                ".dashboard-orders-table thead tr"
            );


        if (!header) return;


        if (
            header.querySelector(
                ".yam-actions-header"
            )
        ) {
            return;
        }


        const th =
            document.createElement("th");

        th.className =
            "yam-actions-header";

        th.textContent =
            "⚙️ ተግባር";


        header.appendChild(th);

    }


    /* =====================================================
       CSS
       ===================================================== */

    function addYamOrderStyles() {

        if (
            document.getElementById(
                "yam-order-actions-style"
            )
        ) {
            return;
        }


        const style =
            document.createElement("style");

        style.id =
            "yam-order-actions-style";


        style.textContent = `

            .yam-order-actions {
                display: flex;
                gap: 6px;
                justify-content: center;
                align-items: center;
            }


            .yam-order-actions button {
                border: none;
                border-radius: 8px;
                padding: 7px 9px;
                cursor: pointer;
                font-size: 15px;
                background: #f1f1f1;
            }


            .yam-order-actions button:hover {
                transform: scale(1.08);
            }


            .yam-order-modal-overlay {
                position: fixed;
                inset: 0;
                background: rgba(0,0,0,.55);
                z-index: 99999;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 15px;
            }


            .yam-order-modal {
                width: min(650px, 100%);
                max-height: 90vh;
                overflow-y: auto;
                background: white;
                border-radius: 18px;
                padding: 20px;
                box-shadow: 0 20px 60px rgba(0,0,0,.3);
            }


            .yam-order-modal-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 15px;
            }


            .yam-order-modal-header button {
                border: none;
                background: transparent;
                font-size: 22px;
                cursor: pointer;
            }


            .yam-order-form {
                display: grid;
                gap: 12px;
            }


            .yam-order-form label {
                display: grid;
                gap: 5px;
                font-weight: 600;
            }


            .yam-order-form input,
            .yam-order-form textarea,
            .yam-order-form select {
                width: 100%;
                box-sizing: border-box;
                padding: 11px;
                border: 1px solid #ddd;
                border-radius: 9px;
                font: inherit;
            }


            .yam-order-form textarea {
                min-height: 80px;
                resize: vertical;
            }


            .yam-order-modal-actions {
                display: flex;
                gap: 10px;
                margin-top: 10px;
            }


            .yam-save-edit,
            .yam-cancel-edit {
                flex: 1;
                border: none;
                padding: 12px;
                border-radius: 10px;
                cursor: pointer;
                font-weight: bold;
            }


            .yam-save-edit {
                background: #0f3d2e;
                color: white;
            }


            .yam-cancel-edit {
                background: #eee;
            }


        `;


        document.head.appendChild(style);

    }


    /* =====================================================
       INIT
       ===================================================== */

    function yamInitOrderActions() {

        addYamOrderStyles();

        addYamActionHeader();


    }


    if (
        document.readyState ===
        "loading"
    ) {

        document.addEventListener(
            "DOMContentLoaded",
            yamInitOrderActions
        );

    } else {

        yamInitOrderActions();

    }


})();

/* =====================================================
   DELIVERY COUNTDOWN REFRESH
   ===================================================== */

(function () {
    "use strict";

    function refreshCountdowns() {

        const orders =
            window.dashboard?.orders || [];

        if (!Array.isArray(orders)) {
            return;
        }

        orders.forEach(order => {

            const element =
                document.querySelector(
                    '[data-pickup-date="' +
                    CSS.escape(String(order.id)) +
                    '"]'
                );

            if (!element) {
                return;
            }

            const countdown =
                getDeliveryCountdown(
                    order.pickupDate
                );

            element.textContent =
                countdown.text;

            element.className =
                "delivery-countdown " +
                countdown.className;
        });
    }

    /*
     * Refresh every minute.
     */
    setInterval(
        refreshCountdowns,
        60000
    );

})();


console.log(
    "✅ YamGiftET Delivery Module loaded successfully."
);


/* ============================================================
   YAMGIFTET MASTER ACTION FIX v2
   Fixes:
   - Delete "order not found"
   - Delivered "order not found"
   - Uses backend/Firebase document ID
   - Refreshes dashboard after actions
   - Keeps existing Edit system untouched
   - Refreshes delivery countdown
   ============================================================ */

(function () {
    "use strict";

    console.log("🔧 YamGiftET Master Action Fix v2 loading...");

    async function yamMasterFetchOrders() {
        const response = await fetch("/api/orders", {
            method: "GET",
            headers: {
                "Accept": "application/json"
            },
            cache: "no-store"
        });

        let data = {};

        try {
            data = await response.json();
        } catch (e) {
            throw new Error("Backend JSON response አልተነበበም።");
        }

        if (!response.ok) {
            throw new Error(
                data.error ||
                data.message ||
                "Orders ከserver ማምጣት አልተቻለም።"
            );
        }

        return Array.isArray(data.orders)
            ? data.orders
            : [];
    }

    function yamMasterGetId(order) {
        if (!order || typeof order !== "object") {
            return "";
        }

        return String(
            order.id ??
            order._id ??
            order.orderId ??
            ""
        ).trim();
    }

    async function yamMasterFindServerOrder(orderId) {
        const wanted = String(orderId ?? "").trim();

        if (!wanted) {
            return null;
        }

        const orders = await yamMasterFetchOrders();

        return (
            orders.find(order =>
                yamMasterGetId(order) === wanted
            ) || null
        );
    }

    async function yamMasterRefresh() {
        try {
            if (
                window.dashboard &&
                typeof window.dashboard.loadOrders === "function"
            ) {
                await window.dashboard.loadOrders();
                return;
            }

            if (
                typeof window.loadOrders === "function"
            ) {
                await window.loadOrders();
                return;
            }

            window.location.reload();

        } catch (error) {
            console.error(
                "Master refresh error:",
                error
            );

            window.location.reload();
        }
    }

    /* =========================================================
       DELETE
       ========================================================= */

    window.deleteYamOrder = async function (orderId) {

        const id = String(orderId ?? "").trim();

        if (!id) {
            alert("❌ የትዕዛዙ ID አልተገኘም።");
            return;
        }

        const confirmed = window.confirm(
            "🗑️ ይህን ትዕዛዝ ለመሰረዝ እርግጠኛ ነህ?"
        );

        if (!confirmed) {
            return;
        }

        try {

            /* Always verify against Firebase/backend */
            const serverOrder =
                await yamMasterFindServerOrder(id);

            if (!serverOrder) {
                alert(
                    "❌ ትዕዛዙ በFirebase ላይ አልተገኘም።\n\nID: " +
                    id
                );
                return;
            }

            const realId =
                yamMasterGetId(serverOrder);

            const response =
                await fetch(
                    "/api/orders/" +
                    encodeURIComponent(realId),
                    {
                        method: "DELETE",
                        headers: {
                            "Accept":
                                "application/json"
                        }
                    }
                );

            let result = {};

            try {
                result =
                    await response.json();
            } catch (e) {
                result = {};
            }

            if (!response.ok) {
                throw new Error(
                    result.error ||
                    result.message ||
                    "Delete failed"
                );
            }

            alert(
                "✅ ትዕዛዙ ተሰርዟል።"
            );

            await yamMasterRefresh();

        } catch (error) {

            console.error(
                "❌ YamGiftET Delete Error:",
                error
            );

            alert(
                "❌ ትዕዛዙን መሰረዝ አልተቻለም።\n\n" +
                error.message
            );
        }
    };


    /* =========================================================
       DELIVERED
       ========================================================= */
;


    /* =========================================================
       COUNTDOWN
       ========================================================= */

    function yamMasterCountdownText(
        pickupDate
    ) {

        if (!pickupDate) {
            return "";
        }

        const target =
            new Date(pickupDate);

        if (
            Number.isNaN(
                target.getTime()
            )
        ) {
            return "";
        }

        const now =
            new Date();

        const diff =
            target.getTime() -
            now.getTime();

        const day =
            24 * 60 * 60 * 1000;

        const days =
            Math.ceil(diff / day);

        if (days > 1) {
            return "🟢 " +
                days +
                " ቀን ቀረ";
        }

        if (days === 1) {
            return "🟡 1 ቀን ቀረ";
        }

        if (days === 0) {
            return "🟠 ዛሬ ነው";
        }

        return "🔴 " +
            Math.abs(days) +
            " ቀን አልፏል";
    }


    window.yamMasterRefreshCountdowns =
        function () {

        try {

            const nodes =
                document.querySelectorAll(
                    "[data-pickup-date]"
                );

            nodes.forEach(node => {

                const pickupDate =
                    node.getAttribute(
                        "data-pickup-date"
                    );

                const text =
                    yamMasterCountdownText(
                        pickupDate
                    );

                if (text) {
                    node.textContent = text;
                }
            });

        } catch (error) {

            console.error(
                "Countdown error:",
                error
            );
        }
    };


    /* =========================================================
       AUTO REFRESH COUNTDOWN
       ========================================================= */

    setInterval(
        function () {

            try {

                if (
                    typeof window
                        .yamMasterRefreshCountdowns ===
                    "function"
                ) {
                    window
                        .yamMasterRefreshCountdowns();
                }

            } catch (e) {
                console.error(
                    "Countdown refresh error:",
                    e
                );
            }

        },
        60 * 1000
    );


    console.log(
        "✅ YamGiftET Master Action Fix v2 loaded."
    );

})();


/* YAMGIFET DIRECT BACKEND ACTION FIX */

/* =========================================================
   YAMGIFET DIRECT BACKEND ACTION FIX
   Delete + Delivered use Firestore document ID directly.
   ========================================================= */
;


window.deleteYamOrder = async function(orderId) {
    const id = String(orderId || "").trim();

    if (!id) {
        alert("❌ የትዕዛዝ ID የለም።");
        return;
    }

    const confirmed = confirm(
        "🗑️ ይህን ትዕዛዝ ወደ Trash ለመውሰድ እርግጠኛ ነህ?\\n\\n" +
        "♻️ በኋላ Restore ማድረግ ትችላለህ።\\n" +
        "🗑️ Permanently Delete ከTrash ውስጥ ብቻ ይሆናል።"
    );

    if (!confirmed) {
        return;
    }

    try {
        const response = await fetch(
            "/api/orders/" + encodeURIComponent(id),
            {
                method: "DELETE",
                headers: {
                    "Accept": "application/json"
                }
            }
        );

        let result = {};

        try {
            result = await response.json();
        } catch (e) {
            result = {};
        }

        if (!response.ok || !result.success) {
            throw new Error(
                result.error ||
                result.message ||
                "Trash move failed"
            );
        }

        alert(
            "🗑️ ትዕዛዙ ወደ Trash ተወስዷል።\\n\\n" +
            "♻️ Restore ማድረግ ወይም\\n" +
            "🗑️ Permanently Delete ማድረግ ትችላለህ።"
        );

        if (
            window.dashboard &&
            typeof window.dashboard.loadOrders === "function"
        ) {
            await window.dashboard.loadOrders();
        } else {
            location.reload();
        }

    } catch (error) {
        console.error(
            "YamGiftET Trash Error:",
            error
        );

        alert(
            "❌ ትዕዛዙን ወደ Trash መውሰድ አልተቻለም።\\n\\n" +
            (error.message || error)
        );
    }
};
console.log(
    "✅ YamGiftET Direct Backend Action Fix loaded."
);



/* =========================================================
   📦 YAMGIFET AI — DELIVERED ORDERS DASHBOARD
   ========================================================= */

(function () {

    "use strict";

    let yamDeliveredOrders = [];

    /* =====================================================
       LOAD DELIVERED ORDERS
       ===================================================== */

    async function loadYamDeliveredOrders() {

        try {

            const response = await fetch(
                "/api/delivered-orders"
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.error ||
                    "Delivered orders load failed"
                );
            }

            yamDeliveredOrders =
                Array.isArray(data.orders)
                    ? data.orders
                    : [];

            renderYamDeliveredDashboard();

        } catch (error) {

            console.error(
                "❌ Delivered Orders Load Error:",
                error
            );

            renderYamDeliveredError(
                error.message ||
                "የተረከቡ ስራዎችን ማምጣት አልተቻለም።"
            );
        }
    }


    /* =====================================================
       CREATE SECTION
       ===================================================== */

    function getYamDeliveredSection() {

        let section =
            document.getElementById(
                "yamDeliveredDashboardSection"
            );

        if (section) {
            return section;
        }

        section =
            document.createElement("section");

        section.id =
            "yamDeliveredDashboardSection";

        section.className =
            "yam-delivered-dashboard-section";
        section.hidden = false;

        const ordersTable =
            document.querySelector(
                ".dashboard-orders-table"
            );

        const ordersSection =
            ordersTable
                ? ordersTable.closest("section")
                : null;

        if (ordersSection) {

            ordersSection.insertAdjacentElement(
                "afterend",
                section
            );

        } else {

            document.body.appendChild(section);

        }

        return section;
    }


    /* =====================================================
       RENDER
       ===================================================== */

    function renderYamDeliveredDashboard() {

        const section =
            getYamDeliveredSection();

        const orders =
            Array.isArray(yamDeliveredOrders)
                ? yamDeliveredOrders
                : [];

        let totalSales = 0;
        let totalCost = 0;
        let totalProfit = 0;

        orders.forEach(order => {

            totalSales +=
                Number(order.totalAmount || 0);

            totalCost +=
                Number(order.workCost || 0);

            totalProfit +=
                Number(order.profit || 0);

        });


        section.innerHTML = `

            <div class="yam-delivered-dashboard-header">

                <div>

                    <h2>
                        📦 የተረከቡ ስራዎች
                    </h2>

                    <p>
                        ለደንበኞች የተረከቡ ስራዎች
                        እና የገንዘብ ሪፖርት
                    </p>

                </div>

                <div class="yam-delivered-count">
                    ${orders.length} ስራ
                </div>

            </div>


            <div class="yam-delivered-dashboard-stats">

                <div class="yam-delivered-stat">

                    <span>📦</span>

                    <strong>
                        ${orders.length}
                    </strong>

                    <small>
                        ጠቅላላ የተረከቡ ስራዎች
                    </small>

                </div>


                <div class="yam-delivered-stat">

                    <span>💰</span>

                    <strong>
                        ${formatBirr(totalSales)}
                    </strong>

                    <small>
                        ጠቅላላ ሽያጭ
                    </small>

                </div>


                <div class="yam-delivered-stat">

                    <span>🛠️</span>

                    <strong>
                        ${formatBirr(totalCost)}
                    </strong>

                    <small>
                        ጠቅላላ ወጪ
                    </small>

                </div>


                <div class="yam-delivered-stat">

                    <span>📈</span>

                    <strong>
                        ${formatBirr(totalProfit)}
                    </strong>

                    <small>
                        ጠቅላላ ትርፍ
                    </small>

                </div>

            </div>


            <div class="yam-delivered-table-wrapper">

                <table class="yam-delivered-table">

                    <thead>

                        <tr>

                            <th>#</th>

                            <th>ደንበኛ</th>

                            <th>ስልክ</th>

                            <th>ምርት</th>

                            <th>ፎቶ</th>

                            <th>የትዕዛዝ ቀን</th>

                            <th>የተረከበበት</th>

                            <th>ሽያጭ</th>

                            <th>የተከፈለው</th>
                                            <th>ቀሪ ክፍያ</th>
                                            <th>ወጪ</th>

                            <th>ትርፍ</th>

                            <th>እርምጃ</th>

                        </tr>

                    </thead>


                    <tbody>

                        ${
                            orders.length

                            ? orders.map(
                                (order, index) => {

                                    const photo =
                                        order.photoUrl
                                            ? `
                                                <img
                                                    src="${escapeHTML(order.photoUrl)}"
                                                    class="yam-delivered-photo"
                                                    alt="የተረከበ ስራ"
                                                >
                                              `
                                            : "—";


                                    const deliveredDate = order.deliveredAt
                                        ? YamDashboardDateTime.formatDate(order.deliveredAt)
                                        : "-";


                                    return `

                                        <tr>

                                            <td>
                                                ${index + 1}
                                            </td>


                                            <td>
                                                ${escapeHTML(
                                                    order.customerName || "-"
                                                )}
                                            </td>


                                            <td>

                                                ${
                                                    order.phone
                                                    ? `
                                                        <a
                                                            href="tel:${escapeHTML(order.phone)}"
                                                        >
                                                            ${escapeHTML(order.phone)}
                                                        </a>
                                                      `
                                                    : "-"
                                                }

                                            </td>


                                            <td>
                                                ${escapeHTML(
                                                    order.productName || "-"
                                                )}
                                            </td>


                                            <td>
                                                ${photo}
                                            </td>


                                            <td>
                                                ${escapeHTML(order.orderDate
                                                    ? formatDashboardEthiopianDate(order.orderDate)
                                                    : "-")}
                                            </td>


                                            <td>
                                                ${escapeHTML(
                                                    deliveredDate
                                                )}
                                            </td>


                                            <td>
                                                ${formatBirr(
                                                    order.totalAmount
                                                )}
                                            </td>
                                            <td>${formatBirr(order.deposit)}</td>
                                            <td>${formatBirr(order.remaining)}</td>


                                            <td>
                                                ${formatBirr(
                                                    order.workCost
                                                )}
                                            </td>


                                            <td class="yam-profit-cell">
                                                ${formatBirr(
                                                    order.profit
                                                )}
                                            </td>


                                            <td>

                                                <button
                                                    type="button"
                                                    class="yam-delivered-delete-btn"
                                                    onclick="deleteYamDeliveredOrder('${String(order.id)}')"
                                                    title="የተረከበውን ስራ ሰርዝ"
                                                >
                                                    🗑️
                                                </button>

                                            </td>

                                        </tr>

                                    `;

                                }
                            ).join("")

                            :

                            `

                                <tr>

                                    <td
                                        colspan="13"
                                        class="yam-delivered-empty"
                                    >
                                        📦 እስካሁን የተረከበ ስራ የለም።
                                    </td>

                                </tr>

                            `
                        }

                    </tbody>

                </table>

            </div>

        `;
    }


    /* =====================================================
       ERROR
       ===================================================== */

    function renderYamDeliveredError(message) {

        const section =
            getYamDeliveredSection();

        section.innerHTML = `

            <div class="yam-delivered-error">

                ❌ ${escapeHTML(message)}

                <button
                    type="button"
                    onclick="loadYamDeliveredOrders()"
                >
                    🔄 እንደገና ሞክር
                </button>

            </div>

        `;
    }


    /* =====================================================
       DELETE DELIVERED ORDER
       ===================================================== */

    window.deleteYamDeliveredOrder =
        async function (orderId) {

            const id =
                String(orderId ?? "").trim();

            if (!id) {

                alert(
                    "❌ Delivered Order ID የለም።"
                );

                return;
            }


            const confirmed =
                window.confirm(
                    "🗑️ ይህን የተረከበ ስራ ለማጥፋት እርግጠኛ ነህ?"
                );


            if (!confirmed) {
                return;
            }


            try {

                const response =
                    await fetch(
                        "/api/delivered-orders/" +
                        encodeURIComponent(id),
                        {
                            method: "DELETE"
                        }
                    );


                const data =
                    await response.json();


                if (
                    !response.ok ||
                    !data.success
                ) {

                    throw new Error(
                        data.error ||
                        "Delete failed"
                    );

                }


                alert(
                    "✅ የተረከበው ስራ ተሰርዟል።"
                );


                await loadYamDeliveredOrders();

            } catch (error) {

                console.error(
                    "❌ Delivered Delete Error:",
                    error
                );

                alert(
                    "❌ የተረከበውን ስራ መሰረዝ አልተቻለም።\n\n" +
                    (error.message || error)
                );

            }

        };


    /* =====================================================
       PUBLIC LOAD
       ===================================================== */

    window.loadYamDeliveredOrders =
        loadYamDeliveredOrders;


    /* =====================================================
       CSS
       ===================================================== */

    function addYamDeliveredStyles() {

        if (
            document.getElementById(
                "yam-delivered-dashboard-style"
            )
        ) {
            return;
        }


        const style =
            document.createElement("style");

        style.id =
            "yam-delivered-dashboard-style";


        style.textContent = `

            .yam-delivered-dashboard-section {

                margin-top: 30px;

                padding: 22px;

                background: #ffffff;

                border-radius: 18px;

                box-shadow:
                    0 8px 30px
                    rgba(0,0,0,.08);

                overflow: hidden;
            }


            .yam-delivered-dashboard-header {

                display: flex;

                justify-content:
                    space-between;

                align-items:
                    center;

                gap: 15px;

                margin-bottom: 20px;
            }


            .yam-delivered-dashboard-header h2 {

                margin: 0 0 6px;

                font-size: 22px;
            }


            .yam-delivered-dashboard-header p {

                margin: 0;

                opacity: .65;

                font-size: 14px;
            }


            .yam-delivered-count {

                padding: 10px 16px;

                border-radius: 25px;

                background: #e8f5e9;

                font-weight: 700;

                white-space: nowrap;
            }


            .yam-delivered-dashboard-stats {

                display: grid;

                grid-template-columns:
                    repeat(4, minmax(0, 1fr));

                gap: 12px;

                margin-bottom: 20px;
            }


            .yam-delivered-stat {

                padding: 16px;

                border-radius: 14px;

                background: #f7f8f8;

                display: grid;

                gap: 5px;
            }


            .yam-delivered-stat span {

                font-size: 22px;
            }


            .yam-delivered-stat strong {

                font-size: 18px;
            }


            .yam-delivered-stat small {

                opacity: .65;
            }


            .yam-delivered-table-wrapper {

                width: 100%;

                overflow-x: auto;
            }


            .yam-delivered-table {

                width: 100%;

                min-width: 1050px;

                border-collapse:
                    collapse;
            }


            .yam-delivered-table th,
            .yam-delivered-table td {

                padding: 11px 10px;

                border-bottom:
                    1px solid #eeeeee;

                text-align: left;

                vertical-align: middle;
            }


            .yam-delivered-table th {

                background: #f5f5f5;

                font-weight: 700;

                white-space: nowrap;
            }


            .yam-delivered-table tbody tr:hover {

                background: #fafafa;
            }


            .yam-delivered-photo {

                width: 55px;

                height: 55px;

                object-fit: cover;

                border-radius: 9px;

                display: block;
            }


            .yam-profit-cell {

                font-weight: 700;
            }


            .yam-delivered-delete-btn {

                border: none;

                border-radius: 8px;

                padding: 8px 10px;

                cursor: pointer;

                background: #fce8e6;

                font-size: 15px;
            }


            .yam-delivered-delete-btn:hover {

                transform: scale(1.08);
            }


            .yam-delivered-empty {

                text-align: center !important;

                padding: 35px !important;

                opacity: .65;
            }


            .yam-delivered-error {

                padding: 20px;

                text-align: center;

                color: #b00020;
            }


            .yam-delivered-error button {

                margin-left: 10px;

                padding: 8px 14px;

                border: none;

                border-radius: 8px;

                cursor: pointer;
            }


            @media (max-width: 800px) {

                .yam-delivered-dashboard-section {

                    padding: 15px;

                }


                .yam-delivered-dashboard-header {

                    flex-direction:
                        column;

                    align-items:
                        flex-start;

                }


                .yam-delivered-dashboard-stats {

                    grid-template-columns:
                        repeat(2, minmax(0, 1fr));

                }

            }


            @media (max-width: 480px) {

                .yam-delivered-dashboard-stats {

                    grid-template-columns:
                        1fr;

                }

            }

        `;


        document.head.appendChild(style);

    }


    /* =====================================================
       INIT
       ===================================================== */





/* =====================================================
   DELIVERY MODULE INITIALIZATION
   ===================================================== */
function initYamDeliveredDashboard() {
    addYamDeliveredStyles();

    const section = getYamDeliveredSection();
    section.hidden = false;
    section.style.display = "block";
    section.setAttribute("aria-live", "polite");
    section.innerHTML = `
        <div class="yam-delivered-dashboard-header">
            <h2>📦 የተረከቡ ስራዎች</h2>
            <p>የተረከቡ ትዕዛዞች መረጃ እየተጫነ ነው...</p>
        </div>
    `;

    loadYamDeliveredOrders();
}

if (document.readyState === "loading") {
    document.addEventListener(
        "DOMContentLoaded",
        initYamDeliveredDashboard
    );
} else {
    initYamDeliveredDashboard();
}

/* =====================================================
   YAM SELF PRODUCTS DASHBOARD
   ===================================================== */

async function loadYamSelfProductsDashboard() {

    const old = document.getElementById("yamSelfProductsDashboard");

    if (old) {
        old.remove();
    }

    const section = document.createElement("section");

    section.id = "yamSelfProductsDashboard";

    section.style.cssText = `
        margin:8px 0;
        padding:20px;
        background:#ffffff;
        border-radius:18px;
        box-shadow:0 4px 18px rgba(0,0,0,.08);
    `;

    section.innerHTML = `
        <div style="
            display:flex;
            justify-content:space-between;
            align-items:center;
            gap:10px;
            flex-wrap:wrap;
            margin-bottom:20px;
        ">

            <div>
                <h2 style="margin:0;">
                    🏭 ያለ ትዕዛዝ የሰራናቸው ምርቶች
                </h2>

                <p style="margin:6px 0 0;color:#666;">
                    ራሳችን የሰራናቸው ምርቶች፣ Stock እና የትርፍ መረጃ
                </p>
            </div>

            <a
                href="self-products.html"
                style="
                    display:inline-block;
                    padding:10px 16px;
                    border-radius:10px;
                    text-decoration:none;
                    background:#0f3d2e;
                    color:#fff;
                "
            >
                ➕ ምርት መመዝገብ
            </a>

        </div>

        <div id="yamSelfProductsContent">
            ⏳ ምርቶች እየተጫኑ ነው...
        </div>
    `;

    const main =
        document.querySelector("main") ||
        document.body;

    main.appendChild(section);

    try {

        const response =
            await fetch("/api/self-products");

        const data =
            await response.json();

        if (!response.ok || !data.success) {
            throw new Error(
                data.error ||
                "Self products load failed"
            );
        }

        const products =
            Array.isArray(data.products)
                ? data.products
                : [];

        const container =
            document.getElementById(
                "yamSelfProductsContent"
            );

        if (!products.length) {

            container.innerHTML = `
                <div style="
                    padding:25px;
                    text-align:center;
                    background:#f7f7f7;
                    border-radius:14px;
                ">
                    📦 እስካሁን ያለ ትዕዛዝ የተሰራ ምርት የለም።

                    <br><br>

                    <a href="self-products.html">
                        ➕ የመጀመሪያ ምርት መመዝገብ
                    </a>
                </div>
            `;

            return;
        }

        let totalStock = 0;
        let totalSales = 0;
        let totalProfit = 0;

        const productsWithSales = await Promise.all(
            products.map(async product => {
                try {
                    const response =
                        await fetch(
                            "/api/self-products/" +
                            encodeURIComponent(product.id) +
                            "/sales"
                        );

                    const data = await response.json();

                    const summary =
                        response.ok && data.success
                            ? (data.summary || {})
                            : {};

                    return {
                        ...product,
                        actualSales:
                            Number(summary.totalSales || 0),
                        actualCost:
                            Number(summary.totalCost || 0),
                        actualProfit:
                            Number(summary.totalProfit || 0),
                        soldQuantity:
                            Number(summary.quantity || 0)
                    };

                } catch (error) {
                    console.error(
                        "Self product sales summary error:",
                        product.id,
                        error
                    );

                    return {
                        ...product,
                        actualSales: 0,
                        actualCost: 0,
                        actualProfit: 0,
                        soldQuantity: 0
                    };
                }
            })
        );

        totalStock = productsWithSales.reduce(
            (sum, product) =>
                sum + Number(product.stock || 0),
            0
        );

        totalSales = productsWithSales.reduce(
            (sum, product) =>
                sum + Number(product.actualSales || 0),
            0
        );

        totalProfit = productsWithSales.reduce(
            (sum, product) =>
                sum + Number(product.actualProfit || 0),
            0
        );

        const money = value =>
            Number(value || 0)
                .toLocaleString("en-US") +
            " ብር";

        container.innerHTML = `

            <div style="
                display:grid;
                grid-template-columns:
                    repeat(auto-fit,minmax(170px,1fr));
                gap:12px;
                margin-bottom:20px;
            ">

                <div style="
                    padding:16px;
                    border-radius:14px;
                    background:#f5f8f6;
                ">
                    <strong>📦 Total Stock</strong>
                    <div style="
                        font-size:24px;
                        font-weight:bold;
                        margin-top:6px;
                    ">
                        ${totalStock}
                    </div>
                </div>

                <div style="
                    padding:16px;
                    border-radius:14px;
                    background:#f5f8f6;
                ">
                    <strong>💰 ጠቅላላ ሽያጭ</strong>
                    <div style="
                        font-size:20px;
                        font-weight:bold;
                        margin-top:6px;
                    ">
                        ${money(totalSales)}
                    </div>
                </div>

                <div style="
                    padding:16px;
                    border-radius:14px;
                    background:#f5f8f6;
                ">
                    <strong>📈 ጠቅላላ ትርፍ</strong>
                    <div style="
                        font-size:20px;
                        font-weight:bold;
                        margin-top:6px;
                    ">
                        ${money(totalProfit)}
                    </div>
                </div>

            </div>

            <div style="
                display:grid;
                grid-template-columns:
                    repeat(auto-fit,minmax(250px,1fr));
                gap:15px;
            ">

                ${productsWithSales.map(product => `

                    <div style="
                        border:1px solid #eee;
                        border-radius:15px;
                        padding:15px;
                        background:#fff;
                    ">

                        ${
                            product.photoUrl
                                ? `
                                    <img
                                        src="${String(
                                            product.photoUrl
                                        ).replace(/"/g,"&quot;")}"
                                        style="
                                            width:100%;
                                            height:170px;
                                            object-fit:cover;
                                            border-radius:12px;
                                            margin-bottom:10px;
                                        "
                                    >
                                  `
                                : ""
                        }

                        <h3 style="margin:5px 0 10px;">
                            ${String(
                                product.productName || "-"
                            )}
                        </h3>

                        <p>
                            📦 ክምችት:
                            <strong>
                                ${Number(product.stock || 0)}
                            </strong>
                        </p>

                        <p>
                            💵 የመሸጫ ዋጋ:
                            <strong>
                                ${money(product.sellPrice)}
                            </strong>
                        </p>

                        <p>
                            💸 የአንድ እቃ ወጪ:
                            <strong>
                                ${money(product.unitCost)}
                            </strong>
                        </p>

                        <p>
                            📈 የአንድ እቃ ትርፍ:
                            <strong>
                                ${money(product.unitProfit)}
                            </strong>
                        </p>

                        <p>
                            🛒 የተሸጠ ብዛት:
                            <strong>
                                ${Number(product.soldQuantity || 0)}
                            </strong>
                        </p>

                        <p>
                            💰 እውነተኛ ሽያጭ:
                            <strong>
                                ${money(product.actualSales)}
                            </strong>
                        </p>

                        <p>
                            🛠️ እውነተኛ ወጪ:
                            <strong>
                                ${money(product.actualCost)}
                            </strong>
                        </p>

                        <p>
                            📈 እውነተኛ ትርፍ:
                            <strong>
                                ${money(product.actualProfit)}
                            </strong>
                        </p>

                    </div>

                `).join("")}

            </div>
        `;

    } catch (error) {

        console.error(
            "Self Products Dashboard Error:",
            error
        );

        const container =
            document.getElementById(
                "yamSelfProductsContent"
            );

        if (container) {

            container.innerHTML = `
                <div style="
                    padding:20px;
                    border-radius:12px;
                    background:#fff1f1;
                    color:#b00020;
                ">
                    ❌ የራስ ምርቶችን ማምጣት አልተቻለም።
                    <br>
                    <small>
                        ${error.message}
                    </small>
                </div>
            `;
        }
    }
}

window.loadYamSelfProductsDashboard =
    loadYamSelfProductsDashboard;


})();

/* =========================================================
   🗑️ YAMGIFET UNIVERSAL TRASH UI
   Restore + Permanent Delete + Empty Trash
   ========================================================= */

(function () {
    "use strict";

    function yamUniversalEscape(value) {
        const div = document.createElement("div");
        div.textContent = String(value ?? "");
        return div.innerHTML;
    }

    function yamUniversalTrashFormatDate(value) {
        if (!value) return "-";
        return yamUniversalEscape(
            YamDashboardDateTime.formatDateTime(value)
        );
    }

    function yamUniversalTrashDisplayName(item) {
        return (
            item.displayName ||
            item.customerName ||
            item.name ||
            item.title ||
            item.productName ||
            item.id ||
            "-"
        );
    }

    function createUniversalTrashUI() {
        // Trash UI belongs only on the standalone trash.html page.
        return;

        if (document.getElementById("yamUniversalTrashButton")) {
            return;
        }

        const dashboardCard = document.querySelector(
            "#yamDashboardLauncher .dashboard-main-card"
        );

        if (!dashboardCard) {
            setTimeout(createUniversalTrashUI, 500);
            return;
        }

        const header = dashboardCard.querySelector("h3");

        if (!header) {
            setTimeout(createUniversalTrashUI, 500);
            return;
        }

        const button = document.createElement("button");

        button.id = "yamUniversalTrashButton";
        button.type = "button";
        button.innerHTML = "🗑️ ሁለንተናዊ መጣያ";
        button.title = "ሁሉም የተሰረዙ መረጃዎች";
        button.addEventListener("click", loadYamUniversalTrash);

        header.style.display = "flex";
        header.style.justifyContent = "space-between";
        header.style.alignItems = "center";
        header.style.gap = "10px";
        header.style.flexWrap = "wrap";

        header.appendChild(button);

        const panel = document.createElement("div");

        panel.id = "yamUniversalTrashPanel";

        panel.innerHTML =
            '<div class="yam-universal-trash-header">' +
                '<div>' +
                    '<h3>🗑️ ሁለንተናዊ መጣያ</h3>' +
                    '<p>የተሰረዙ ሁሉም መረጃዎች</p>' +
                '</div>' +
                '<div class="yam-universal-trash-top-actions">' +
                    '<button type="button" id="yamUniversalTrashRefresh">🔄 አድስ</button>' +
                    '<button type="button" id="yamUniversalTrashEmpty">🧹 መጣያውን ባዶ አድርግ</button>' +
                    '<button type="button" id="yamUniversalTrashClose" title="ዝጋ">✖️</button>' +
                '</div>' +
            '</div>' +
            '<div id="yamUniversalTrashBody">' +
                '<p class="yam-universal-trash-empty">መጣያ እየተጫነ ነው...</p>' +
            '</div>';

        dashboardCard.insertAdjacentElement("afterend", panel);

        document
            .getElementById("yamUniversalTrashClose")
            .addEventListener("click", function () {
                panel.style.display = "none";
            });

        document
            .getElementById("yamUniversalTrashRefresh")
            .addEventListener("click", loadYamUniversalTrash);

        document
            .getElementById("yamUniversalTrashEmpty")
            .addEventListener("click", emptyYamUniversalTrash);

        const style = document.createElement("style");

        style.textContent =
            "#yamUniversalTrashButton {" +
                "border:0;" +
                "border-radius:10px;" +
                "padding:8px 14px;" +
                "cursor:pointer;" +
                "font-weight:700;" +
                "font-size:14px;" +
                "background:#8b1e1e;" +
                "color:#fff;" +
                "box-shadow:0 3px 8px rgba(0,0,0,.15);" +
            "}" +

            "#yamUniversalTrashButton:hover {" +
                "opacity:.88;" +
                "transform:translateY(-1px);" +
            "}" +

            "#yamUniversalTrashPanel {" +
                "display:none;" +
                "margin:18px 0;" +
                "padding:18px;" +
                "border-radius:16px;" +
                "background:#fff;" +
                "border:2px solid #8b1e1e;" +
                "box-shadow:0 6px 20px rgba(0,0,0,.12);" +
            "}" +

            ".yam-universal-trash-header {" +
                "display:flex;" +
                "align-items:center;" +
                "justify-content:space-between;" +
                "gap:12px;" +
                "margin-bottom:15px;" +
                "flex-wrap:wrap;" +
            "}" +

            ".yam-universal-trash-header h3 {" +
                "margin:0;" +
            "}" +

            ".yam-universal-trash-header p {" +
                "margin:5px 0 0;" +
                "opacity:.7;" +
            "}" +

            ".yam-universal-trash-top-actions {" +
                "display:flex;" +
                "gap:7px;" +
                "flex-wrap:wrap;" +
            "}" +

            ".yam-universal-trash-top-actions button {" +
                "border:0;" +
                "border-radius:9px;" +
                "padding:8px 11px;" +
                "cursor:pointer;" +
                "font-weight:700;" +
            "}" +

            "#yamUniversalTrashRefresh {" +
                "background:#0d6efd;" +
                "color:#fff;" +
            "}" +

            "#yamUniversalTrashEmpty {" +
                "background:#b00020;" +
                "color:#fff;" +
            "}" +

            "#yamUniversalTrashClose {" +
                "background:transparent;" +
                "font-size:20px;" +
            "}" +

            ".yam-universal-trash-card {" +
                "display:flex;" +
                "align-items:center;" +
                "justify-content:space-between;" +
                "gap:14px;" +
                "padding:14px;" +
                "margin-bottom:10px;" +
                "border-radius:12px;" +
                "background:#f7f7f7;" +
                "border:1px solid #ddd;" +
            "}" +

            ".yam-universal-trash-info {" +
                "flex:1;" +
                "min-width:0;" +
            "}" +

            ".yam-universal-trash-info strong {" +
                "display:block;" +
                "margin-bottom:5px;" +
            "}" +

            ".yam-universal-trash-info small {" +
                "display:block;" +
                "opacity:.75;" +
                "margin-top:3px;" +
                "overflow-wrap:anywhere;" +
            "}" +

            ".yam-universal-trash-actions {" +
                "display:flex;" +
                "gap:7px;" +
                "flex-wrap:wrap;" +
            "}" +

            ".yam-universal-restore-btn {" +
                "border:0;" +
                "border-radius:9px;" +
                "padding:8px 11px;" +
                "cursor:pointer;" +
                "font-weight:700;" +
                "background:#198754;" +
                "color:#fff;" +
            "}" +

            ".yam-universal-permanent-btn {" +
                "border:0;" +
                "border-radius:9px;" +
                "padding:8px 11px;" +
                "cursor:pointer;" +
                "font-weight:700;" +
                "background:#b00020;" +
                "color:#fff;" +
            "}" +

            ".yam-universal-trash-empty {" +
                "text-align:center;" +
                "padding:25px 10px;" +
                "opacity:.7;" +
            "}" +

            "@media (max-width:700px) {" +
                ".yam-universal-trash-card {" +
                    "flex-direction:column;" +
                    "align-items:stretch;" +
                "}" +

                ".yam-universal-trash-actions {" +
                    "width:100%;" +
                "}" +

                ".yam-universal-trash-actions button {" +
                    "flex:1;" +
                "}" +

                ".yam-universal-trash-top-actions {" +
                    "width:100%;" +
                "}" +

                ".yam-universal-trash-top-actions button {" +
                    "flex:1;" +
                "}" +
            "}";

        document.head.appendChild(style);
    }

    async function loadYamUniversalTrash() {
        const panel =
            document.getElementById("yamUniversalTrashPanel");

        const body =
            document.getElementById("yamUniversalTrashBody");

        if (!panel || !body) {
            return;
        }

        panel.style.display = "block";

        body.innerHTML =
            '<p class="yam-universal-trash-empty">' +
            '🗑️ ሁለንተናዊ መጣያ እየተጫነ ነው...' +
            '</p>';

        try {
            const response = await fetch(
                "/api/universal-trash",
                {
                    headers: {
                        "Accept": "application/json"
                    }
                }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.error || "ሁለንተናዊ መጣያ መጫን አልተሳካም።"
                );
            }

            const items =
                Array.isArray(data.items)
                    ? data.items
                    : [];

            if (!items.length) {
                body.innerHTML =
                    '<p class="yam-universal-trash-empty">' +
                    '♻️ ሁለንተናዊ መጣያ ባዶ ነው።' +
                    '</p>';

                return;
            }

            body.innerHTML = items.map(function (item) {
                const id =
                    yamUniversalEscape(item.id || "");

                const name =
                    yamUniversalEscape(
                        yamUniversalTrashDisplayName(item)
                    );

                const type =
                    yamUniversalEscape(
                        item.trashType || "-"
                    );

                const collection =
                    yamUniversalEscape(
                        item.sourceCollection || "-"
                    );

                const deletedAt =
                    yamUniversalTrashFormatDate(
                        item.deletedAt
                    );

                const originalId =
                    yamUniversalEscape(
                        item.originalId || "-"
                    );

                return (
                    '<div class="yam-universal-trash-card">' +
                        '<div class="yam-universal-trash-info">' +
                            '<strong>👤 ' + name + '</strong>' +
                            '<small>🏷️ Type: ' + type + '</small>' +
                            '<small>📁 Collection: ' + collection + '</small>' +
                            '<small>🆔 Original ID: ' + originalId + '</small>' +
                            '<small>🕒 Deleted: ' + deletedAt + '</small>' +
                        '</div>' +

                        '<div class="yam-universal-trash-actions">' +
                            '<button type="button" ' +
                                'class="yam-universal-restore-btn" ' +
                                'data-trash-id="' + id + '">' +
                                '♻️ Restore' +
                            '</button>' +

                            '<button type="button" ' +
                                'class="yam-universal-permanent-btn" ' +
                                'data-trash-id="' + id + '">' +
                                '🗑️ Permanently Delete' +
                            '</button>' +
                        '</div>' +
                    '</div>'
                );
            }).join("");

            body
                .querySelectorAll(".yam-universal-restore-btn")
                .forEach(function (button) {
                    button.addEventListener(
                        "click",
                        function () {
                            yamRestoreUniversalTrash(
                                button.getAttribute("data-trash-id")
                            );
                        }
                    );
                });

            body
                .querySelectorAll(".yam-universal-permanent-btn")
                .forEach(function (button) {
                    button.addEventListener(
                        "click",
                        function () {
                            yamPermanentDeleteUniversalTrash(
                                button.getAttribute("data-trash-id")
                            );
                        }
                    );
                });

        } catch (error) {
            console.error(
                "YamGiftET ሁለንተናዊ መጣያ Load Error:",
                error
            );

            body.innerHTML =
                '<p class="yam-universal-trash-empty">' +
                '❌ ሁለንተናዊ መጣያ መጫን አልተቻለም።<br>' +
                yamUniversalEscape(
                    error.message || error
                ) +
                '</p>';
        }
    }

    async function yamRestoreUniversalTrash(trashId) {
        const id =
            String(trashId || "").trim();

        if (!id) {
            return;
        }

        const confirmed = window.confirm(
            "♻️ ይህን መረጃ Restore ማድረግ ይፈልጋሉ?\n\n" +
            "መረጃው ወደ ዋናው collection ይመለሳል።"
        );

        if (!confirmed) {
            return;
        }

        try {
            const response = await fetch(
                "/api/universal-trash/" +
                encodeURIComponent(id) +
                "/restore",
                {
                    method: "POST",
                    headers: {
                        "Accept": "application/json"
                    }
                }
            );

            const result =
                await response.json();

            if (!response.ok || !result.success) {
                throw new Error(
                    result.error ||
                    "ሁለንተናዊ መጣያ መመለስ አልተሳካም።"
                );
            }

            alert(
                "♻️ መረጃው በትክክል Restore ተደርጓል።"
            );

            await loadYamUniversalTrash();

            if (
                window.dashboard &&
                typeof window.dashboard.loadOrders === "function"
            ) {
                await window.dashboard.loadOrders();
            }

        } catch (error) {
            console.error(
                "ሁለንተናዊ መጣያ Restore Error:",
                error
            );

            alert(
                "❌ Restore ማድረግ አልተቻለም።\n\n" +
                (error.message || error)
            );
        }
    }

    async function yamPermanentDeleteUniversalTrash(trashId) {
        const id =
            String(trashId || "").trim();

        if (!id) {
            return;
        }

        const confirmed = window.confirm(
            "⚠️ በጣም ጠንቃቃ!\n\n" +
            "🗑️ ይህን መረጃ Permanently Delete ካደረጉት\n" +
            "ሙሉ በሙሉ ይጠፋል።\n\n" +
            "♻️ እንደገና Restore ማድረግ አይቻልም።\n\n" +
            "እርግጠኛ ነዎት?"
        );

        if (!confirmed) {
            return;
        }

        try {
            const response = await fetch(
                "/api/universal-trash/" +
                encodeURIComponent(id) +
                "/permanent",
                {
                    method: "DELETE",
                    headers: {
                        "Accept": "application/json"
                    }
                }
            );

            const result =
                await response.json();

            if (!response.ok || !result.success) {
                throw new Error(
                    result.error ||
                    "Permanent delete failed"
                );
            }

            alert(
                "🗑️ መረጃው በቋሚነት ተሰርዟል።"
            );

            await loadYamUniversalTrash();

        } catch (error) {
            console.error(
                "ሁለንተናዊ መጣያ Permanent Delete Error:",
                error
            );

            alert(
                "❌ Permanently Delete ማድረግ አልተቻለም።\n\n" +
                (error.message || error)
            );
        }
    }

    async function emptyYamUniversalTrash() {
        const confirmed = window.confirm(
            "⚠️ በጣም ጠንቃቃ!\n\n" +
            "🧹 ሁለንተናዊ መጣያ ውስጥ ያሉ ሁሉም መረጃዎች\n" +
            "በቋሚነት ይሰረዛሉ።\n\n" +
            "♻️ መልስ ማድረግ አይቻልም።\n\n" +
            "ሁሉንም መሰረዝ ይፈልጋሉ?"
        );

        if (!confirmed) {
            return;
        }

        try {
            const response = await fetch(
                "/api/universal-trash",
                {
                    method: "DELETE",
                    headers: {
                        "Accept": "application/json"
                    }
                }
            );

            const result =
                await response.json();

            if (!response.ok || !result.success) {
                throw new Error(
                    result.error ||
                    "ሁለንተናዊ መጣያውን ባዶ ማድረግ አልተሳካም።"
                );
            }

            alert(
                "🧹 ሁለንተናዊ መጣያ በትክክል ተጠርጓል።\n\n" +
                "የተሰረዙ መረጃዎች: " +
                String(result.deletedCount || 0)
            );

            await loadYamUniversalTrash();

        } catch (error) {
            console.error(
                "ሁለንተናዊ መጣያ Clear Error:",
                error
            );

            alert(
                "❌ ሁለንተናዊ መጣያ መጥረግ አልተቻለም።\n\n" +
                (error.message || error)
            );
        }
    }

    // Universal Trash is managed on the standalone trash.html page.
    // Do not inject a duplicate Trash panel into the Dashboard.
})();



