require("dotenv").config();
const cron = require("node-cron");

const express = require("express");
const http = require("http");
const { Server: SocketIOServer } = require("socket.io");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { db, adminAuth, FieldValue, Timestamp, firebaseApp, storageBucket } = require("./firebase");
const { createCentralSecurityMiddleware } = require("./auth-middleware");
const { createCentralSecurityPermissionService } = require("./central-security-permission-service");
const { initializePublicAccessPolicy } = require("./central-security-public-policy");
const { initializeCustomerAuthPublicPolicy } = require("./central-security-customer-auth-policy");
const { createCustomerAuthRouter } = require("./customer-auth-routes");
const { createActivityAudit } = require("./activity-audit");
const { createRecordAssignment } = require("./record-assignment");
const securityUserRoutes = require("./security-user-routes");
const activityAudit = createActivityAudit({ db });

const { createFinancialReportArchiveEngine } = require("./financial-report-archive-engine");
const { createFinancialReportSourceLoader } = require("./financial-report-source-loader");

const { loadSources: loadFinancialReportSources } =
  createFinancialReportSourceLoader({ db });

const financialReportArchiveEngine = createFinancialReportArchiveEngine({
  db,
  activityAudit,
  loadSources: loadFinancialReportSources
});

let financialReportClosePromise = null;

function runFinancialReportClose(trigger) {
  if (financialReportClosePromise) {
    return financialReportClosePromise;
  }

  financialReportClosePromise = financialReportArchiveEngine
    .closeDueReports()
    .then(result => {
      console.log("Financial report closing completed:", {
        trigger,
        checked: result.checked,
        created: result.created,
        skipped: result.skipped,
        businessDate: result.businessDate
      });
      return result;
    })
    .catch(error => {
      console.error("Financial report closing failed:", {
        trigger,
        message: error?.message || "Unknown error"
      });
      throw error;
    })
    .finally(() => {
      financialReportClosePromise = null;
    });

  return financialReportClosePromise;
}


const centralSecurityPermissionService = createCentralSecurityPermissionService({
  database: db,
  audit: activityAudit,
  timestamp: Timestamp,
  getAccountRole: async uid => {
    const user = await adminAuth.getUser(uid);
    const role = user.customClaims?.role;
    if (role === "owner") return "owner";
    return ["manager", "employee", "customer"].includes(role)
      ? role
      : "unassigned";
  }
});

const { createCustomerAccountLinkingRouter } = require("./customer-account-linking-routes");
const customerAccountLinkingRoutes = createCustomerAccountLinkingRouter({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp: () => FieldValue.serverTimestamp()
});

const customerAuthRoutes = createCustomerAuthRouter({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp: () => FieldValue.serverTimestamp(),
  phoneIndexSecret: process.env.CUSTOMER_PHONE_INDEX_SECRET
});
const ordersRoutes = require("./orders-routes");
const selfProductsRoutes = require("./self-products-routes");
const pricingConfigRoutes = require("./pricing-config-routes");
const deliveredRoutes = require("./delivered-routes");
const rawMaterialExpenseRoutes = require("./raw-material-expense-routes");
const financeRoutes = require("./finance-routes");
const financialTruthReconciliationRoutes = require("./financial-truth-reconciliation");
const managementAIEvidenceRegistry = require("./management-ai-evidence-registry");
const trashRoutes = require("./trash-routes");
const { moveSecurityAlertToUniversalTrash } = require("./trash-helper");
const notesRoutes = require("./notes-routes");
const quoteAssistantRoutes = require("./quote-assistant-routes");
const appointmentsRoutes = require("./appointments-routes");
const contactsRoutes = require("./contacts-routes");
const suppliersRoutes = require("./suppliers-routes");
const recipesRoutes = require("./recipes-routes");
const productionsRoutes = require("./productions-routes");
const managementAIRoutesV2 = require("./management-ai-v2-routes");
const planningEvaluationRoutes = require("./planning-evaluation-routes");
const resaleRoutes = require("./resale-routes");
const giftPackageRoutes = require("./gift-package-routes");
const giftPackageAssemblyRoutes = require("./gift-package-assembly-routes");
const giftPackageSaleRoutes = require("./gift-package-sale-routes");
const stockReservationRoutes = require("./stock-reservation-routes");
const { createCommunicationRoutes } = require("./communication-routes");
const { createCommunicationFeatureService } = require("./communication-feature-service");
const { getMessaging } = require("firebase-admin/messaging");
const { createNotificationPushService } = require("./notification-push-service");
const { createNotificationEngine } = require("./notification-engine");
const { createNotificationRoutes } = require("./notification-routes");
const { createSharedReminderEngine } = require("./shared-reminder-engine");
const { createSharedReminderRoutes } = require("./shared-reminder-routes");
const { createSharedFileEngine } = require("./shared-file-engine");
const { createSupabaseFileStorage } = require("./supabase-file-storage");
const { createSupabaseStorageMonitor } = require("./supabase-storage-monitor");
const { createSharedFileRoutes } = require("./shared-file-routes");

const notificationPushService = createNotificationPushService({
  db,
  messaging: getMessaging(firebaseApp),
  serverTimestamp: () => FieldValue.serverTimestamp()
});

const notificationEngine = createNotificationEngine({
  db,
  serverTimestamp: () => FieldValue.serverTimestamp(),
  sendPush: ({ uid, notification, soundEnabled }) =>
    notificationPushService.sendToUser({ uid, notification, soundEnabled })
});

const notificationRoutes = createNotificationRoutes({
  notificationEngine,
  pushService: notificationPushService
});
const sharedReminderEngine = createSharedReminderEngine({
  db,
  serverTimestamp: () => FieldValue.serverTimestamp(),
  timestampFromDate: date => Timestamp.fromDate(date)
});

async function resolveReminderManager() {
  let pageToken;
  let activeManager = null;
  do {
    const page = await adminAuth.listUsers(1000, pageToken || undefined);
    for (const user of page.users) {
      if (user.customClaims?.role !== "manager" || user.disabled === true) continue;
      if (activeManager) return null;
      activeManager = { uid: user.uid, role: "manager", disabled: user.disabled };
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return activeManager;
}

const sharedReminderRoutes = createSharedReminderRoutes({
  reminderEngine: sharedReminderEngine,
  ownerUid: String(process.env.YAM_OWNER_UID || "").trim(),
  resolveManager: resolveReminderManager,
  activityAudit
});

const supabaseFileStorage = createSupabaseFileStorage();

const supabaseStorageLimitBytes = Number(
  process.env.SUPABASE_STORAGE_LIMIT_BYTES || 0
);

let supabaseStorageMonitor = null;

if (
  Number.isSafeInteger(supabaseStorageLimitBytes) &&
  supabaseStorageLimitBytes > 0
) {
  supabaseStorageMonitor = createSupabaseStorageMonitor({
    db,
    supabaseFileStorage,
    notificationEngine,
    ownerUid: String(process.env.YAM_OWNER_UID || "").trim(),
    resolveManager: resolveReminderManager,
    limitBytes: supabaseStorageLimitBytes,
    serverTimestamp: () => FieldValue.serverTimestamp()
  });
} else {
  console.warn(
    "[supabase-storage-monitor] disabled: SUPABASE_STORAGE_LIMIT_BYTES is not configured"
  );
}

const sharedFileEngine = createSharedFileEngine({
  db,
  storageBucket,
  supabaseFileStorage,
  serverTimestamp: () => FieldValue.serverTimestamp()
});

const sharedFileRoutes = createSharedFileRoutes({
  fileEngine: sharedFileEngine,
  ownerUid: String(process.env.YAM_OWNER_UID || "").trim(),
  resolveManager: resolveReminderManager,
  activityAudit
});

const communicationFeatureService = createCommunicationFeatureService({
  database: db,
  timestamp: Timestamp,
  audit: activityAudit
});

const communicationRoutes = createCommunicationRoutes({
  adminAuth,
  ownerUid: process.env.YAM_OWNER_UID,
  notificationEngine,
  featureService: communicationFeatureService,
  db,
  supabaseFileStorage
});
const { createManagerLocationRouter } = require("./manager-location-routes");
const { createCommunicationHistoryRouter } = require("./communication-history-routes");
const communicationHistoryRoutes = createCommunicationHistoryRouter({ db });
const managerLocationRoutes = createManagerLocationRouter({
  db,
  activityAudit,
  serverTimestamp: () => FieldValue.serverTimestamp()
});
const { createCommunicationSocketAuth } = require("./communication-socket-auth");
const { listRooms } = require("./communication-service");
const { createCommunicationSocketEvents } = require("./communication-socket-events");
const { createCommunicationCallSignaling } = require("./communication-call-signaling");

const ALLOWED_FRONTEND_ORIGIN = "https://yamgiftet.github.io";

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: {
    origin: ALLOWED_FRONTEND_ORIGIN,
    methods: ["GET", "POST"]
  },
  maxHttpBufferSize: 128 * 1024,
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;

    if (!origin || origin === ALLOWED_FRONTEND_ORIGIN) {
      return callback(null, true);
    }

    return callback("ORIGIN_NOT_ALLOWED", false);
  }
});

// CENTRAL_SECURITY_REGISTRY_V1
const {
  registerExpressRouter,
  registerModule,
  authorizeRegisteredRoute,
  authorizeModuleAction
} = require("./security-engine");
io.use(createCommunicationSocketAuth({
  adminAuth,
  resolveTrustedRole: require("./security-engine").resolveTrustedRole,
  ownerUid: process.env.YAM_OWNER_UID,
  ownerEmail: process.env.YAM_OWNER_EMAIL
}));
app.set("io", io);
createCommunicationSocketEvents({ io, listRooms });

createCommunicationCallSignaling({
  io,
  db,
  serverTimestamp: () => FieldValue.serverTimestamp(),
  ownerUid: String(process.env.YAM_OWNER_UID || "").trim(),
  resolveManager: async () => {
    let pageToken;
    let activeManager = null;

    do {
      const page = await adminAuth.listUsers(1000, pageToken || undefined);

      for (const user of page.users) {
        if (user.customClaims?.role !== "manager" || user.disabled === true) {
          continue;
        }

        if (activeManager) return null;

        activeManager = {
          uid: user.uid,
          role: "manager",
          disabled: user.disabled
        };
      }

      pageToken = page.pageToken;
    } while (pageToken);

    return activeManager;
  }
});

const centralSecurityRouters = [
  ["security-users", securityUserRoutes],
  ["customer-account-linking", customerAccountLinkingRoutes],
  ["customer-auth", customerAuthRoutes],
  ["orders", ordersRoutes],
  ["self-products", selfProductsRoutes],
  ["pricing-config", pricingConfigRoutes],
  ["delivered", deliveredRoutes],
  ["notes", notesRoutes],
  ["quote-assistant", quoteAssistantRoutes],
  ["appointments", appointmentsRoutes],
  ["contacts", contactsRoutes.router],
  ["suppliers", suppliersRoutes],
  ["finance", financeRoutes],
  ["financial-truth-reconciliation", financialTruthReconciliationRoutes],
  ["management-ai-evidence-registry", managementAIEvidenceRegistry.router],
  ["raw-material-expense", rawMaterialExpenseRoutes],
  ["trash", trashRoutes],
  ["recipes", recipesRoutes],
  ["productions", productionsRoutes],
  ["management-ai-v2", managementAIRoutesV2],
  ["planning-evaluation", planningEvaluationRoutes],
  ["resale", resaleRoutes],
  ["gift-packages", giftPackageRoutes],
  ["gift-package-assembly", giftPackageAssemblyRoutes],
  ["gift-package-sales", giftPackageSaleRoutes],
  ["stock-reservations", stockReservationRoutes],
  ["communication", communicationRoutes],
  ["notifications", notificationRoutes],
  ["shared-reminders", sharedReminderRoutes],
  ["shared-files", sharedFileRoutes],
  ["manager-location", managerLocationRoutes],
  ["communication-history", communicationHistoryRoutes]
];

let centralSecurityRouteCount = 0;

const quoteAssistantPolicyOverrides = [
  {
    method: "POST",
    path: "/api/quote-assistant/generate",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" },
      { role: "employee", action: "create" },
      { role: "customer", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/quote-assistant/quotes",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
      { role: "employee", action: "view" },
      { role: "customer", action: "view" }
    ]
  },
  {
    method: "PATCH",
    path: "/api/quote-assistant/quotes/:id/favorite",
    permissions: [
      { role: "owner", action: "edit" },
      { role: "manager", action: "edit" },
      { role: "employee", action: "edit" },
      { role: "customer", action: "edit" }
    ]
  },
  {
    method: "PATCH",
    path: "/api/quote-assistant/quotes/:id/used",
    permissions: [
      { role: "owner", action: "edit" },
      { role: "manager", action: "edit" },
      { role: "employee", action: "edit" },
      { role: "customer", action: "edit" }
    ]
  }
];

const ordersPolicyOverrides = [
  {
    method: "POST",
    path: "/api/orders",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/orders",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
            { role: "customer", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/orders/linked-customers",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/orders/:id",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
            { role: "customer", action: "view" }
    ]
  },
  {
    method: "PATCH",
    path: "/api/orders/:id",
    permissions: [
      { role: "owner", action: "edit" },
      { role: "manager", action: "edit" }
    ]
  },
  {
    method: "POST",
    path: "/api/orders/:id/payments",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/orders/:id/payments",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
      { role: "customer", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/order-history",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
            { role: "customer", action: "view" }
    ]
  }
];

const contactsPolicyOverrides = [
  { method: "GET", path: "/api/contacts",
    permissions: [{ role: "owner", action: "view" }] },
  { method: "GET", path: "/api/contacts/:id",
    permissions: [{ role: "owner", action: "view" }] },
  { method: "POST", path: "/api/contacts",
    permissions: [{ role: "owner", action: "create" }] },
  { method: "PATCH", path: "/api/contacts/:id",
    permissions: [{ role: "owner", action: "edit" }] },
  { method: "DELETE", path: "/api/contacts/:id",
    permissions: [{ role: "owner", action: "delete" }] },
  { method: "POST", path: "/api/contacts/:id/photo",
    permissions: [{ role: "owner", action: "create" }] },
  { method: "GET", path: "/api/contacts/:id/recordings",
    permissions: [{ role: "owner", action: "view" }] },
  { method: "PATCH", path: "/api/contacts/:id/recordings/:recordingId",
    permissions: [{ role: "owner", action: "edit" }] },
  { method: "DELETE", path: "/api/contacts/:id/recordings/:recordingId",
    permissions: [{ role: "owner", action: "delete" }] },
  { method: "POST", path: "/api/contacts/:id/recordings",
    permissions: [{ role: "owner", action: "create" }] }
];


const deliveryPolicyOverrides = [
  {
    method: "GET",
    path: "/api/delivered-orders",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
      { role: "customer", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/delivered-orders",
    permissions: [
      { role: "owner", action: "create" }
    ]
  },
  {
    method: "POST",
    path: "/api/orders/:id/deliver",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "DELETE",
    path: "/api/delivered-orders/:id",
    permissions: [
      { role: "owner", action: "delete" }
    ]
  }
];

const notesPolicyOverrides = [
  { method: "GET", path: "/api/notes", permissions: [
    { role: "owner", action: "view" },
  ] },
  { method: "GET", path: "/api/notes/:id", permissions: [
    { role: "owner", action: "view" },
  ] },
  { method: "POST", path: "/api/notes", permissions: [
    { role: "owner", action: "create" },
  ] },
  { method: "PATCH", path: "/api/notes/:id", permissions: [
    { role: "owner", action: "edit" }
  ] },
  { method: "DELETE", path: "/api/notes/:id", permissions: [
    { role: "owner", action: "delete" }
  ] }
];

const suppliersPolicyOverrides = [
  { method: "GET", path: "/api/suppliers", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/suppliers/:id", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/suppliers/:id/purchases", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/suppliers/:id/payments", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "POST", path: "/api/suppliers/:id/payments", permissions: [
    { role: "owner", action: "create" },
    { role: "manager", action: "create" }
  ] },
  { method: "POST", path: "/api/suppliers", permissions: [
    { role: "owner", action: "create" },
    { role: "manager", action: "create" }
  ] },
  { method: "PATCH", path: "/api/suppliers/:id", permissions: [
    { role: "owner", action: "edit" },
    { role: "manager", action: "edit" }
  ] },
  { method: "DELETE", path: "/api/suppliers/:id", permissions: [
    { role: "owner", action: "delete" }
  ] }
];

const financePolicyOverrides = [
  { method: "GET", path: "/api/finance/health", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/finance/summary", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/finance/history", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/finance/reports", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] }
];

const rawMaterialExpenseFinancePolicyOverrides = [
  { method: "GET", path: "/api/expenses", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] },
  { method: "GET", path: "/api/financial-summary", permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" }
  ] }
];

const appointmentsPolicyOverrides = [
  ...[
    ["GET", "/api/appointments"],
    ["GET", "/api/appointments/history"],
    ["GET", "/api/appointments/history/:id"],
    ["GET", "/api/appointments/:id"]
  ].map(([method, path]) => ({
    method, path,
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  })),
  {
    method: "POST",
    path: "/api/appointments",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" },
      { role: "customer", action: "create" }
    ]
  },
  ...[
    "/api/appointments/history/:id",
    "/api/appointments/:id",
    "/api/appointments/:id/status"
  ].map(path => ({
    method: "PATCH", path,
    permissions: [
      { role: "owner", action: "edit" },
      { role: "manager", action: "edit" }
    ]
  })),
  {
    method: "POST",
    path: "/api/appointments/:id/assign",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "manage" }
    ]
  }
];

const managerLocationPolicyOverrides = [
  {
    method: "POST",
    path: "/api/manager-location/update",
    permissions: [{ role: "manager", action: "create" }]
  },
  {
    method: "GET",
    path: "/api/manager-location/latest",
    permissions: [{ role: "owner", action: "view" }]
  }
];

const communicationPolicyOverrides = [
  {
    method: "GET",
    path: "/api/communication/rooms",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/session",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/unread-count",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms",
    permissions: [
      { role: "owner", action: "create" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms/:roomId/upload-url",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/rooms/:roomId/messages",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms/:roomId/messages",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/rooms/:roomId/messages/:messageId/reactions",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms/:roomId/messages/:messageId/reactions",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/rooms/:roomId/search",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/rooms/:roomId/pins",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms/:roomId/messages/:messageId/pin",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms/:roomId/messages/:messageId/read",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/rooms/:roomId/messages/:messageId/read-receipts",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/media/:roomId/:messageId",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  }
];

const trashPolicyOverrides = [
  { method: "GET", path: "/api/universal-trash",
    permissions: [{ role: "owner", action: "view" }] },
  { method: "POST", path: "/api/universal-trash/:id/restore",
    permissions: [{ role: "owner", action: "create" }] },
  { method: "DELETE", path: "/api/universal-trash/:id/permanent",
    permissions: [{ role: "owner", action: "delete" }] },
  { method: "DELETE", path: "/api/universal-trash",
    permissions: [{ role: "owner", action: "delete" }] },
  { method: "POST", path: "/api/universal-trash/calculator-history",
    permissions: [{ role: "owner", action: "create" }] },
  { method: "POST", path: "/api/universal-trash/calculator-history/:id/restore",
    permissions: [{ role: "owner", action: "create" }] }
];

const giftPackagePolicyOverrides = [
  {
    method: "GET",
    path: "/api/gift-package-catalog",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" },
      { role: "employee", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/gift-package-history",
    permissions: [
      { role: "owner", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/gift-packages/:id/trash",
    permissions: [
      { role: "owner", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/gift-packages/:id/edit-data",
    permissions: [{ role: "owner", action: "view" }]
  },
  {
    method: "PATCH",
    path: "/api/gift-packages/:id",
    permissions: [{ role: "owner", action: "edit" }]
  },
  {
    method: "PATCH",
    path: "/api/gift-packages/:id/status",
    permissions: [{ role: "owner", action: "edit" }]
  }
];

const giftPackageAssemblyPolicyOverrides = [
  {
    method: "GET",
    path: "/api/gift-package-assembly-history",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/gift-packages/:id/assemblies",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  }
];

const sharedReminderPolicyOverrides = [
  { method: "GET", path: "/api/shared-reminders", permissions: [
    { role: "owner", action: "view" }, { role: "manager", action: "view" }
  ] },
  { method: "POST", path: "/api/shared-reminders", permissions: [
    { role: "owner", action: "create" }, { role: "manager", action: "create" }
  ] },
  { method: "PATCH", path: "/api/shared-reminders/:id", permissions: [
    { role: "owner", action: "edit" }, { role: "manager", action: "edit" }
  ] },
  { method: "PATCH", path: "/api/shared-reminders/:id/complete", permissions: [
    { role: "owner", action: "edit" }, { role: "manager", action: "edit" }
  ] },
  { method: "DELETE", path: "/api/shared-reminders/:id", permissions: [
    { role: "owner", action: "delete" }, { role: "manager", action: "delete" }
  ] },
  { method: "GET", path: "/api/shared-reminders/:id/history", permissions: [
    { role: "owner", action: "view" }, { role: "manager", action: "view" }
  ] }
];

const notificationRoles = ["owner", "manager", "employee", "customer"];
const notificationPolicyOverrides = [
  { method: "GET", path: "/api/notifications", permissions: notificationRoles.map(role => ({ role, action: "view" })) },
  { method: "GET", path: "/api/notifications/unread-count", permissions: notificationRoles.map(role => ({ role, action: "view" })) },
  { method: "GET", path: "/api/notifications/settings", permissions: notificationRoles.map(role => ({ role, action: "view" })) },
  { method: "PATCH", path: "/api/notifications/settings", permissions: notificationRoles.map(role => ({ role, action: "edit" })) },
  { method: "PATCH", path: "/api/notifications/:id/read", permissions: notificationRoles.map(role => ({ role, action: "edit" })) },
  { method: "PATCH", path: "/api/notifications/read-all", permissions: notificationRoles.map(role => ({ role, action: "edit" })) },
  { method: "GET", path: "/api/notifications/trash", permissions: notificationRoles.map(role => ({ role, action: "view" })) },
  { method: "PATCH", path: "/api/notifications/:id/trash", permissions: notificationRoles.map(role => ({ role, action: "edit" })) },
  { method: "PATCH", path: "/api/notifications/:id/restore", permissions: notificationRoles.map(role => ({ role, action: "edit" })) },
  { method: "DELETE", path: "/api/notifications/:id/permanent", permissions: notificationRoles.map(role => ({ role, action: "delete" })) },
  { method: "POST", path: "/api/notifications/push/register", permissions: notificationRoles.map(role => ({ role, action: "create" })) },
  { method: "DELETE", path: "/api/notifications/push/device/:deviceId", permissions: notificationRoles.map(role => ({ role, action: "delete" })) },
  { method: "DELETE", path: "/api/notifications/push/devices", permissions: notificationRoles.map(role => ({ role, action: "delete" })) }
];

const sharedFilePolicyOverrides = [
  { method: "GET", path: "/api/shared-files", permissions: [{ role: "owner", action: "view" }, { role: "manager", action: "view" }] },
  { method: "GET", path: "/api/shared-files/history", permissions: [{ role: "owner", action: "view" }, { role: "manager", action: "view" }] },
  { method: "POST", path: "/api/shared-files", permissions: [{ role: "owner", action: "create" }, { role: "manager", action: "create" }] },
  { method: "GET", path: "/api/shared-files/:id/download", permissions: [{ role: "owner", action: "view" }, { role: "manager", action: "view" }] },
  { method: "PATCH", path: "/api/shared-files/:id/rename", permissions: [{ role: "owner", action: "edit" }, { role: "manager", action: "edit" }] },
  { method: "DELETE", path: "/api/shared-files/:id", permissions: [{ role: "owner", action: "delete" }] }
];

for (const [moduleName, router] of centralSecurityRouters) {
  if (moduleName === "quote-assistant") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      quoteAssistantPolicyOverrides
    );
  } else if (moduleName === "orders") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      ordersPolicyOverrides
    );
  } else if (moduleName === "contacts") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      contactsPolicyOverrides
    );
  } else if (moduleName === "delivered") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      deliveryPolicyOverrides
    );
  } else if (moduleName === "notes") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      notesPolicyOverrides
    );
  } else if (moduleName === "suppliers") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      suppliersPolicyOverrides
    );
  } else if (moduleName === "finance") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      financePolicyOverrides
    );
  } else if (moduleName === "raw-material-expense") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      rawMaterialExpenseFinancePolicyOverrides
    );
  } else if (moduleName === "manager-location") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      managerLocationPolicyOverrides
    );
  } else if (moduleName === "shared-reminders") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName, router, "/api", sharedReminderPolicyOverrides
    );
  } else if (moduleName === "shared-files") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName, router, "/api", sharedFilePolicyOverrides
    );
  } else if (moduleName === "notifications") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      notificationPolicyOverrides
    );
  } else if (moduleName === "communication") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      communicationPolicyOverrides
    );
  } else if (moduleName === "trash") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName, router, "/api", trashPolicyOverrides
    );
  } else if (moduleName === "gift-packages") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      giftPackagePolicyOverrides
    );
  } else if (moduleName === "gift-package-assembly") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      giftPackageAssemblyPolicyOverrides
    );
  } else if (moduleName === "appointments") {
    centralSecurityRouteCount += registerExpressRouter(
      moduleName,
      router,
      "/api",
      appointmentsPolicyOverrides
    );
  } else {
    centralSecurityRouteCount += registerExpressRouter(moduleName, router, "/api");
  }
}

// Routes declared directly on the Express app are registered explicitly.
registerModule("server-inline", [
  { method: "POST", path: "/api/chat", permissions: [{ role: "owner", action: "create" }] },
  { method: "POST", path: "/api/notes-ai", permissions: [{ role: "owner", action: "create" }] },
  { method: "POST", path: "/api/management-ai", permissions: [{ role: "owner", action: "create" }] },
  { method: "GET", path: "/api/products", permissions: [{ role: "owner", action: "view" }] },
  { method: "GET", path: "/api/products/:id", permissions: [{ role: "owner", action: "view" }] },
  { method: "GET", path: "/api/status", permissions: [{ role: "owner", action: "view" }] },
  {
    method: "GET",
    path: "/api/security/dashboard-access",
    permissions: ["owner", "manager", "employee", "customer"].map(role => ({
      role,
      action: "view"
    }))
  },
  {
    method: "GET",
    path: "/api/security/alerts",
    permissions: [{ role: "owner", action: "view" }]
  },
  {
    method: "DELETE",
    path: "/api/security/alerts/:id",
    permissions: [{ role: "owner", action: "delete" }]
  },
  {
    method: "GET",
    path: "/api/storage-monitor/status",
    permissions: ["owner", "manager"].map(role => ({
      role,
      action: "view"
    }))
  },
  {
    method: "POST",
    path: "/api/storage-monitor/scan",
    permissions: ["owner", "manager"].map(role => ({
      role,
      action: "manage"
    }))
  }
]);

centralSecurityRouteCount += 10;
console.log("Central Security registered routes:", centralSecurityRouteCount);

const recordAssignment = createRecordAssignment({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp: () => FieldValue.serverTimestamp(),
  authorizeModuleAction
});
app.locals.recordAssignment = recordAssignment;



const publicAccessPolicy = initializePublicAccessPolicy();
console.log("Central Security public routes registered:", publicAccessPolicy.routeCount);
const customerAuthPublicPolicy = initializeCustomerAuthPublicPolicy();
console.log("Central Security customer auth public routes registered:", customerAuthPublicPolicy.routeCount);
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: ALLOWED_FRONTEND_ORIGIN }));
app.use(express.json());
app.use("/api", createCentralSecurityMiddleware({ activityAudit, permissionService: centralSecurityPermissionService }));

// ASGS: Customer Auth IP rate limit. Central Securityral Security remains the sole authority for access decisions.
const apiUserRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: req => `uid:${req.user.uid}`,
  skip: req => !req.user || !req.user.uid,
  handler: (_req, res) => res.status(429).json({
    success: false,
    error: "API_RATE_LIMIT_EXCEEDED",
    message: "Too many requests. Please try again later."
  })
});
app.use("/api", apiUserRateLimiter);


// Dashboard access is calculated from the Central Security Registry.
// Only boolean access decisions are returned; registry details stay private.
app.get("/api/security/dashboard-access", (req, res) => {
  const routeAllowed = (method, path, action = "view") =>
    authorizeRegisteredRoute(method, path, req.user, action);

  const moduleRequirements = {
    orders: [
      ["GET", "/api/orders"],
      ["GET", "/api/order-history"],
      ["GET", "/api/delivered-orders"]
    ],
    selfProducts: [
      ["GET", "/api/self-products"]
    ],
    customers: [
      ["GET", "/api/contacts"],
      ["GET", "/api/orders"]
    ],
    appointments: [
      ["GET", "/api/appointments"]
    ],
    notes: [
      ["GET", "/api/notes"]
    ],
    quotes: [
      ["GET", "/api/quote-assistant/quotes"]
    ],
    aiAssistant: [
      ["POST", "/api/chat", "create"]
    ],
    contacts: [
      ["GET", "/api/contacts"]
    ],
    finance: [
      ["GET", "/api/finance/summary"],
      ["GET", "/api/finance/history"],
      ["GET", "/api/finance/reports"]
    ],
    rawMaterialExpense: [
      ["GET", "/api/raw-materials"],
      ["GET", "/api/expenses"],
      ["GET", "/api/financial-summary"]
    ],
    stock: [
      ["GET", "/api/raw-materials"],
      ["GET", "/api/self-products"],
      ["GET", "/api/stock-movements"]
    ],
    products: [
      ["GET", "/api/products"]
    ],
    resale: [
      ["GET", "/api/resale-products"],
      ["GET", "/api/resale-purchases"]
    ],
    production: [
      ["GET", "/api/productions"],
      ["GET", "/api/recipes"],
      ["GET", "/api/raw-materials"],
      ["GET", "/api/self-products"]
    ],
    recipes: [
      ["GET", "/api/recipes"],
      ["GET", "/api/raw-materials"],
      ["GET", "/api/self-products"]
    ],
    planning: [
      ["GET", "/api/planning"],
      ["GET", "/api/suppliers"]
    ],
    suppliers: [
      ["GET", "/api/suppliers"]
    ],
    businessHealth: [
      ["GET", "/api/finance/summary"],
      ["GET", "/api/orders"],
      ["GET", "/api/raw-materials"],
      ["GET", "/api/self-products"]
    ],
    management: [
      ["GET", "/api/orders"],
      ["GET", "/api/raw-materials"],
      ["GET", "/api/finance/summary"],
      ["GET", "/api/productions"],
      ["GET", "/api/recipes"]
    ],
    trash: [
      ["GET", "/api/universal-trash"]
    ],
    reservations: [
      ["GET", "/api/stock-reservations"]
    ],
    remainingPayment: [
      ["GET", "/api/orders"],
      ["GET", "/api/order-history"],
      ["GET", "/api/delivered-orders"],
      ["POST", "/api/orders/:id/payments", "create"]
    ],
    delivery: [
      ["GET", "/api/orders"],
      ["GET", "/api/delivered-orders"],
      ["PATCH", "/api/orders/:id", "edit"]
    ],
    giftPackages: [
      ["GET", "/api/gift-package-catalog"]
    ],
    communication: [
      ["GET", "/api/communication/rooms"],
      ["GET", "/api/communication/session"],
      ["GET", "/api/communication/unread-count"],
      ["POST", "/api/communication/rooms/:roomId/messages", "create"]
    ],
    notifications: [
      ["GET", "/api/notifications/unread-count"]
    ],
    sharedReminders: [
      ["GET", "/api/shared-reminders"]
    ]
  };

  const modules = {};

  for (const [moduleName, requirements] of Object.entries(moduleRequirements)) {
    modules[moduleName] = requirements.every(([method, path, action]) =>
      routeAllowed(method, path, action || "view")
    );
  }

  // Units Center is local-only and contains no business records.
  modules.unitsCenter = ["owner", "manager", "employee"].includes(req.user.role);

  // The Dashboard business overview contains financial and customer aggregates.
  const overview = req.user.role === "owner" &&
    routeAllowed("GET", "/api/orders") &&
    routeAllowed("GET", "/api/delivered-orders") &&
    routeAllowed("GET", "/api/order-history");

  return res.json({
    success: true,
    role: req.user.role,
    modules,
    overview,
    permissionManagement: ["owner", "manager"].includes(req.user.role),
    userManagement: req.user.role === "owner",
    securityAlerts: req.user.role === "owner",
    pricingConfig: routeAllowed("GET", "/api/pricing-config") &&
      routeAllowed("PUT", "/api/pricing-config", "edit")
  });
});

app.get("/api/storage-monitor/status", async (req, res) => {
  if (!["owner", "manager"].includes(req.user?.role)) {
    return res.status(403).json({
      success: false,
      error: "STORAGE_MONITOR_ACCESS_DENIED"
    });
  }

  const configuredLimit = Number(process.env.SUPABASE_STORAGE_LIMIT_BYTES || 0);
  if (!Number.isSafeInteger(configuredLimit) || configuredLimit <= 0) {
    return res.json({
      success: true,
      enabled: false,
      reason: "not_configured"
    });
  }

  try {
    const snapshot = await db.collection("systemStorageMonitor")
      .doc("supabase-yamgiftet-files")
      .get();

    if (!snapshot.exists) {
      return res.json({
        success: true,
        enabled: true,
        ready: false,
        reason: "waiting_for_first_scan",
        bucket: "all-buckets",
        bucketCount: 0,
        limitBytes: configuredLimit
      });
    }

    const state = snapshot.data() || {};
    const checkedAt = state.checkedAt;
    let checkedAtISO = null;

    if (checkedAt && typeof checkedAt.toDate === "function") {
      const date = checkedAt.toDate();
      if (!Number.isNaN(date.getTime())) checkedAtISO = date.toISOString();
    } else if (checkedAt instanceof Date && !Number.isNaN(checkedAt.getTime())) {
      checkedAtISO = checkedAt.toISOString();
    }

    const totalBytes = Number(state.totalBytes);
    const fileCount = Number(state.fileCount);
    const limitBytes = Number(state.limitBytes || configuredLimit);
    const usagePercent = Number(state.usagePercent);

    if (
      !Number.isSafeInteger(totalBytes) || totalBytes < 0 ||
      !Number.isSafeInteger(fileCount) || fileCount < 0 ||
      !Number.isSafeInteger(limitBytes) || limitBytes <= 0 ||
      !Number.isFinite(usagePercent) || usagePercent < 0
    ) {
      return res.status(503).json({
        success: false,
        error: "STORAGE_MONITOR_STATE_INVALID"
      });
    }

    return res.json({
      success: true,
      enabled: true,
      ready: true,
      bucket: "all-buckets",
      bucketCount: Number.isSafeInteger(Number(state.bucketCount))
        ? Number(state.bucketCount)
        : 0,
      totalBytes,
      fileCount,
      limitBytes,
      remainingBytes: Math.max(0, limitBytes - totalBytes),
      usagePercent: Math.min(100, usagePercent),
      level: ["normal", "warning", "critical", "full"].includes(state.level)
        ? state.level
        : "normal",
      checkedAt: checkedAtISO
    });
  } catch (error) {
    console.error("[supabase-storage-monitor] status API failed:", error?.message || error);
    return res.status(500).json({
      success: false,
      error: "STORAGE_MONITOR_STATUS_FAILED"
    });
  }
});

app.post("/api/storage-monitor/scan", async (req, res) => {
  if (!["owner", "manager"].includes(req.user?.role)) {
    return res.status(403).json({
      success: false,
      error: "STORAGE_MONITOR_ACCESS_DENIED"
    });
  }

  if (!supabaseStorageMonitor) {
    return res.status(503).json({
      success: false,
      error: "STORAGE_MONITOR_NOT_CONFIGURED"
    });
  }

  try {
    const result = await supabaseStorageMonitor.run();

    if (result?.skipped === "already-running") {
      return res.status(409).json({
        success: false,
        error: "STORAGE_MONITOR_SCAN_IN_PROGRESS"
      });
    }

    return res.json({
      success: true,
      scanned: true,
      result
    });
  } catch (error) {
    console.error(
      "[supabase-storage-monitor] manual scan API failed:",
      error?.message || error
    );
    return res.status(500).json({
      success: false,
      error: "STORAGE_MONITOR_SCAN_FAILED"
    });
  }
});

app.get("/api/security/alerts", async (_req, res) => {
  try {
    const snapshot = await db.collection("activityAuditLogs")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();

    const sourceAlerts = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(entry =>
        entry.eventType === "authorization.denied" &&
        entry.result === "denied"
      );

    const dismissalSnapshots = await Promise.all(
      sourceAlerts.map(entry =>
        db.collection("securityAlertDismissals").doc(entry.id).get()
      )
    );
    const dismissedIds = new Set(
      dismissalSnapshots.filter(doc => doc.exists).map(doc => doc.id)
    );

    const alerts = sourceAlerts
      .filter(entry => !dismissedIds.has(entry.id))
      .slice(0, 50)
      .map(entry => ({
        id: entry.id,
        eventType: entry.eventType,
        actorRole: entry.actorRole,
        module: entry.module,
        result: entry.result,
        method: typeof entry.metadata?.method === "string"
          ? entry.metadata.method
          : "",
        reason: typeof entry.metadata?.reason === "string"
          ? entry.metadata.reason
          : "",
        createdAt: entry.createdAt
      }));

    return res.json({ success: true, alerts });
  } catch (error) {
    console.error("Security alerts read failed:", error?.message || "Unknown error");
    return res.status(500).json({
      success: false,
      error: "SECURITY_ALERTS_UNAVAILABLE"
    });
  }
});


app.delete("/api/security/alerts/:id", async (req, res) => {
  try {
    const result = await moveSecurityAlertToUniversalTrash(req.params.id, {
      uid: req.user?.uid,
      role: req.user?.role
    });

    return res.json({
      success: true,
      ...result,
      message: "የደህንነት ማስጠንቀቂያው ወደ Trash ተወስዷል።"
    });
  } catch (error) {
    const code = error?.message || "SECURITY_ALERT_TRASH_FAILED";
    const status =
      code === "SECURITY_ALERT_NOT_FOUND" ? 404 :
      code === "SECURITY_ALERT_ALREADY_IN_TRASH" ? 409 :
      code === "SECURITY_ALERT_SOURCE_INVALID" ? 400 :
      code === "SECURITY_ALERT_TRASH_OWNER_ONLY_OR_INVALID" ? 403 : 500;

    console.error("Security alert trash failed:", code);
    return res.status(status).json({ success: false, error: code });
  }
});

app.use("/api", securityUserRoutes);
app.use("/api", customerAccountLinkingRoutes);
app.use("/api", customerAuthRoutes);

/* STATIC_ALLOWLIST_SECURITY_V3 */
const PUBLIC_STATIC_PATHS = new Set([
  "/ai.html", "/appointments.html", "/business-health.html",
  "/contact.html", "/customers.html", "/dashboard.html",
  "/delivery.html", "/gift-packages.html",
  "/finance.html", "/index.html", "/login.html", "/firebase-messaging-sw.js",
  "/management.html", "/notes.html", "/notifications.html", "/communication.html", "/orders.html",
  "/planning-evaluation.html", "/production.html", "/products.html",
  "/shared-reminders.html",
  "/quote-library.html", "/raw-material-expense.html",
  "/recipe-history.html", "/recipes.html", "/remaining-payment.html",
  "/resale-products.html", "/reservations.html", "/self-products.html",
  "/stock.html", "/suppliers.html", "/trash.html", "/units-center.html",

  "/style.css", "/notes.css", "/planning-evaluation.css",
  "/shared-reminders.css",
  "/planning-evaluation.js",

  "/js/ai.js", "/js/appointment.js", "/js/auth-guard.js",
  "/js/auth.js", "/js/business-health.js",
  "/js/calculator-business-health-integration.js",
  "/js/calculator-raw-material-integration.js",
  "/js/calculator-self-products-integration.js",
  "/js/contact.js", "/js/cost-profit-browser.js",
  "/js/cost-profit-orders-integration.js",
  "/js/cost-profit-raw-material-integration.js",
  "/js/cost-profit-self-products-integration.js",
  "/js/cost-profit-ui.js", "/js/customer.js",
  "/js/dashboard-quotes.js", "/js/dashboard.js", "/js/dashboard-notifications.js",
  "/js/dashboard-shared-reminders.js",
  "/js/delivery.js", "/js/epoxy-calculator-ui.js",
  "/js/ethiopian-calendar.js", "/js/finance-dashboard.js",
  "/js/gift-packages.js",
  "/js/public-gift-packages.js",
  "/js/firebase.js", "/js/notification-push.js", "/js/management-ai-v2.js",
  "/js/management-controller.js", "/js/notes.js", "/js/notifications.js", "/js/shared-reminders.js", "/js/communication.js",
  "/js/orders-actions.js", "/js/orders-calculator-integration.js",
  "/js/orders-list.js", "/js/orders.js", "/js/production.js",
  "/js/products.js", "/js/quote-library.js",
  "/js/raw-material-expense-dashboard.js", "/js/recipes.js",
  "/js/remaining-payment.js", "/js/resale-products.js",
  "/js/reservations.js", "/js/self-products.js", "/js/stock.js",
  "/js/suppliers.js", "/js/units-center.js",
  "/js/units-converter-browser.js", "/js/universal-calculator-ui.js",
  "/js/yam-final-fix.js"
]);

const publicStaticFiles = express.static(__dirname, {
  dotfiles: "deny",
  index: false,
  fallthrough: true
});

app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();

  let pathname;
  try {
    pathname = decodeURIComponent(req.path);
  } catch (_) {
    return res.sendStatus(400);
  }

  if (
    pathname.includes("\\") ||
    pathname.includes("\0") ||
    pathname.split("/").some(part => part === "." || part === "..")
  ) {
    return res.sendStatus(404);
  }

  if (pathname === "/") {
    const queryIndex = req.url.indexOf("?");
    const query = queryIndex >= 0 ? req.url.slice(queryIndex) : "";
    req.url = "/index.html" + query;
    return publicStaticFiles(req, res, next);
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) return next();

  if (!PUBLIC_STATIC_PATHS.has(pathname)) {
    return res.sendStatus(404);
  }

  return publicStaticFiles(req, res, next);
});

app.use("/api", ordersRoutes);
app.use("/api", selfProductsRoutes);
app.use("/api", pricingConfigRoutes);
app.use("/api", deliveredRoutes);
app.use("/api", notesRoutes);
app.use("/api", quoteAssistantRoutes);
app.use("/api", appointmentsRoutes);
app.use("/api", contactsRoutes.router);
app.use("/api", suppliersRoutes);
app.use("/api", financeRoutes);
app.use("/api", financialTruthReconciliationRoutes);
app.use("/api", managementAIEvidenceRegistry.router);
app.use("/api", rawMaterialExpenseRoutes);
app.use("/api", trashRoutes);
app.use("/api", recipesRoutes);
app.use("/api", productionsRoutes);
app.use("/api", managementAIRoutesV2);
app.use("/api", planningEvaluationRoutes);
app.use("/api", resaleRoutes);
app.use("/api", giftPackageRoutes);
app.use("/api", giftPackageAssemblyRoutes);
app.use("/api", giftPackageSaleRoutes);
app.use("/api", stockReservationRoutes);
app.use("/api", communicationRoutes);
app.use("/api", communicationHistoryRoutes);
app.use("/api", notificationRoutes);
app.use("/api", sharedReminderRoutes);
app.use("/api", sharedFileRoutes);

const PORT = process.env.PORT || 3000;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

// =====================================
// Home
// =====================================

app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "YamGiftET AI Backend is running 🚀"
    });
});

// =====================================
// Health Check
// =====================================

app.get("/api/health", (req, res) => {
    res.json({ success: true });
});

// =====================================
// Status
// =====================================

app.get("/api/status", (req, res) => {
    res.json({
        success: true,
        openrouterKey: !!OPENROUTER_API_KEY,
        model: "openrouter/free"
    });
});

// =====================================
// AI Chat — OpenRouter
// =====================================

app.post("/api/chat", async (req, res) => {

    try {

        const message = req.body.message;

        if (!message || !message.trim()) {
            return res.status(400).json({
                success: false,
                error: "Message is required"
            });
        }

        if (!OPENROUTER_API_KEY) {
            return res.status(500).json({
                success: false,
                error: "OpenRouter API key is missing"
            });
        }

        const response = await fetch(
            "https://openrouter.ai/api/v1/chat/completions",
            {
                method: "POST",

                headers: {
                    "Authorization":
                        `Bearer ${OPENROUTER_API_KEY}`,

                    "Content-Type":
                        "application/json",

                    "HTTP-Referer":
                        "http://localhost:3000",

                    "X-Title":
                        "YamGiftET AI"
                },

                body: JSON.stringify({

          models: ["nvidia/nemotron-3-ultra-550b-a55b:free", "google/gemma-4-31b-it:free", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free"],

                    messages: [

                        {
                            role: "system",

                            content:

                                
                                                      "አንተ YamGiftET AI ነህ። " +
                                                      "ሁለገብ የAI ረዳት ነህ፤ በንግድ ብቻ አትገደብ። " +
                                                      "ስለ እውቀት፣ ትምህርት፣ ሳይንስ፣ ቴክኖሎጂ፣ ፕሮግራሚንግ፣ ሂሳብ፣ ትርጉም፣ ጽሁፍ ማሻሻያ፣ ፈጠራ፣ ንግድ፣ የስጦታ ሀሳብ እና አጠቃላይ ጥያቄዎች ላይ እገዛ አድርግ። " +
                                                      "ተጠቃሚው በሚጠይቀው ቋንቋ ግልጽ፣ ተፈጥሯዊ እና ትክክለኛ መልስ ስጥ። " +
                                                      "አማርኛ ከሆነ በጥሩ እና በተፈጥሯዊ አማርኛ መልስ። " +
                                                      "ጥያቄው ሂሳብ ከሆነ ስሌቱን በትክክል አድርግ። " +
                                                      "የማታውቀውን ነገር እንደምታውቀው አትናገር።" + "አማርኛ መልስ ስትሰጥ ከሌላ ቋንቋ ቃላትን በዘፈቀደ አትቀላቅል። የአማርኛ ፊደል፣ ሰዋሰው እና ቃላት በትክክል ተጠቀም። የውጭ ቃል በእርግጥ ካስፈለገ ብቻ በቅንፍ ውስጥ አስገባ። ጥያቄውን ከመልሱ ጋር አትቀላቅል። መልሱ ከጥያቄው ጋር በቀጥታ የሚዛመድ፣ ግልጽ እና ትክክለኛ ይሁን። " + "ቀላል እና ግልጽ ጥያቄን አትተርጉም፣ አትገምት እና አትቀይር፤ ተጠይቀውን በቀጥታ መልስ። " + "ተጠቃሚው ቃላትን ወይም ዝርዝርን ብቻ እንዲሰጥ ከጠየቀ ማብራሪያ፣ ጥያቄ ወይም ተጨማሪ ጽሑፍ አትጨምር።"

                        },

                        {
                            role: "user",
                            content: "የYamGiftET Management AI ትንታኔ እንደገና አዘጋጅ።\n\n" + JSON.stringify(body, null, 2)
                        }

                    ]

                })

            }
        );

        const data = await response.json();

        console.log(
            "OpenRouter status:",
            response.status
        );

        if (!response.ok) {

            console.error(
                "OpenRouter Error:",
                JSON.stringify(data, null, 2)
            );

            if (response.status === 429) {
                return res.status(429).json({
                    success: false,
                    error: "የነፃ AI ሞዴሎች የዕለት ጥያቄ ገደብ ላይ ደርሰዋል። እባክዎ ቆይተው እንደገና ይሞክሩ።"
                });
            }

            return res.status(response.status).json({
                success: false,
                error:
                    data?.error?.message ||
                    "OpenRouter request failed"
            });
        }

        console.log(
            "OpenRouter selected model:",
            data?.model || "unknown"
        );

        const reply =
            data?.choices?.[0]?.message?.content;

        if (!reply) console.error("OpenRouter response shape:", JSON.stringify({model: data?.model, choices: data?.choices?.map(c => ({index: c?.index, finish_reason: c?.finish_reason, message_keys: c?.message ? Object.keys(c.message) : []}))}, null, 2));
        if (!reply) {
            console.warn("OpenRouter returned no usable content. Retrying General Chat once...");
            const retryResponse = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                method: "POST",
                headers: { "Authorization": `Bearer ${OPENROUTER_API_KEY}`, "Content-Type": "application/json", "HTTP-Referer": "http://localhost:3000", "X-Title": "YamGiftET AI" },
                body: JSON.stringify({ models: ["nvidia/nemotron-3-ultra-550b-a55b:free", "google/gemma-4-31b-it:free", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free"], messages: [{ role: "system", content: "አንተ YamGiftET AI ነህ። ተጠቃሚው በሚጠይቀው ቋንቋ ግልጽ፣ ተፈጥሯዊ እና ትክክለኛ መልስ ስጥ። አማርኛ ከሆነ በጥሩ እና በተፈጥሯዊ አማርኛ መልስ።" }, { role: "user", content: "የYamGiftET Management AI ትንታኔ እንደገና አዘጋጅ።\n\n" + JSON.stringify(body, null, 2) }] })
            });
            const retryData = await retryResponse.json();
            console.log("OpenRouter General Chat retry status:", retryResponse.status);
            console.log("OpenRouter General Chat retry selected model:", retryData?.model || "unknown");
            const retryReply = retryData?.choices?.[0]?.message?.content;
            if (retryReply) return res.json({ success: true, reply: retryReply });
            return res.status(500).json({ success: false, error: "AI returned no response" });
        }

        res.json({
            success: true,
            reply: reply
        });

    } catch (error) {

        console.error(
            "Server Error:",
            error
        );

        res.status(500).json({
            success: false,
            error: "AI request failed"
        });

    }

});

// =====================================
 // Notes AI — Free OpenRouter AI
 // =====================================

app.post("/api/notes-ai", async (req, res) => {
  try {
    const question = String(req.body?.question || "").trim();

    if (!question) {
      return res.status(400).json({
        success: false,
        error: "የሚጠይቁትን ጥያቄ ያስገቡ።"
      });
    }

    if (!OPENROUTER_API_KEY) {
      return res.status(500).json({
        success: false,
        error: "OpenRouter API key is missing"
      });
    }

    const response = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "YamGiftET Notes AI"
        },
        body: JSON.stringify({
          model: "nvidia/nemotron-3-super-120b-a12b:free",
          messages: [
            {
              role: "system",
              content:
                "አንተ YamGiftET AI ነህ። " +
                "በNotes & Records ክፍል ውስጥ ለተጠቃሚው የግል እውቀት፣ የንግድ ምክር፣ የስጦታ ሀሳብ፣ የጽሑፍ ማሻሻያ፣ ትርጉም፣ ሂሳብ እና አጠቃላይ ጥያቄዎች ላይ እገዛ ታደርጋለህ። " +
                "በተፈጥሯዊ እና ግልጽ አማርኛ መልስ። " +
                "ጥያቄው ሂሳብ ከሆነ ስሌቱን በትክክል አድርገህ መልስ። " +
                "የማታውቀውን ነገር እንደምታውቀው አትናገር።"
            },
            {
              role: "user",
              content: question
            }
          ]
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error(
        "Notes AI OpenRouter Error:",
        JSON.stringify(data, null, 2)
      );

      return res.status(response.status).json({
        success: false,
        error: data?.error?.message || "Notes AI request failed"
      });
    }

    const reply = data?.choices?.[0]?.message?.content;

        if (!reply) console.error("OpenRouter response shape:", JSON.stringify({model: data?.model, choices: data?.choices?.map(c => ({index: c?.index, finish_reason: c?.finish_reason, message_keys: c?.message ? Object.keys(c.message) : []}))}, null, 2));
    if (!reply) {
      return res.status(500).json({
        success: false,
        error: "AI returned no response"
      });
    }

    res.json({
      success: true,
      reply
    });

  } catch (error) {
    console.error("Notes AI Error:", error);

    res.status(500).json({
      success: false,
      error: "Notes AI request failed"
    });
  }
});

// =====================================
// Management AI — YamGiftET Business Analysis
// =====================================

app.post("/api/management-ai", async (req, res) => {
    try {
        if (!OPENROUTER_API_KEY) {
            return res.status(500).json({
                success: false,
                error: "OpenRouter API key is missing"
            });
        }

        const body = req.body || {};

        const response = await fetch(
            "https://openrouter.ai/api/v1/chat/completions",
            {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
                    "Content-Type": "application/json",
                    "HTTP-Referer": "http://localhost:3000",
                    "X-Title": "YamGiftET Management AI"
                },
                body: JSON.stringify({
                    model: "nvidia/nemotron-3-super-120b-a12b:free",
                    stream: true,
                    max_tokens: 3000,
                    messages: [
                        {
                            role: "system",
                            content:
                                "አንተ YamGiftET AI የንግድ አስተዳደር ረዳት ነህ። " +
                                "የUSER መልዕክቱ ውስጥ የተላከው DATA ብቻ የእውነታ ምንጭ ነው። " +
                                "በDATA ውስጥ ያለውን ቁጥር ወይም መረጃ ወደ 0 አትቀይር፤ በትክክል ተጠቀም። " +
                                "DATA ውስጥ የሌለ ወይም ያልተረጋገጠ መረጃ አትፍጠር፣ አትገምት፣ እንደ እውነታም አትጻፍ። " +
                                "ከDATA ውስጥ በቀጥታ የሚሰላ ውጤት ብቻ አስላ። " +
                                "መረጃ ካልበቃ 'በተሰጠው DATA ውስጥ ይህን ለመወሰን በቂ መረጃ የለም' ብለህ ግልጽ አድርግ። " +
                                "የፋይናንስ፣ የትዕዛዝ፣ የምርት፣ የጥሬ እቃ፣ የወጪ እና የCustomers መረጃን አገናኝ። " +
                                "በተፈጥሯዊ፣ ግልጽ እና ትክክለኛ አማርኛ መልስ። " +
                                "ችግሮችን፣ የሚታዩ እድሎችን እና ቀጣይ እርምጃዎችን ከDATA ማስረጃ ጋር ለይ። " +
                                "የሪፖርቱን ቀንና ሰዓት በኢትዮጵያ ሰዓት (Africa/Addis_Ababa) አሳይ።"
                        },
                        {
                            role: "user",
                            content:
                                "የYamGiftET የንግድ መረጃ እነሆ፣ ተንትነው የአስተዳደር ምክር ስጠኝ።\n\n" +
                                JSON.stringify(body.snapshot || {}, null, 2)
                        }
                    ],
                    temperature: 0,
                    top_p: 1,
                    reasoning: { effort: "none" }
                })
            }
        );

        if (!response.ok) {
            const errorText = await response.text();
            console.error("Management AI OpenRouter Error:", errorText);
            return res.status(response.status).json({
                success: false,
                error: "Management AI request failed"
            });
        }

        if (!response.body) {
            return res.status(502).json({
                success: false,
                error: "Management AI stream unavailable"
            });
        }

        res.status(200);
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();

        const reader = response.body.getReader();

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;

                res.write(Buffer.from(value));
            }
        } finally {
            reader.releaseLock();
            res.end();
        }
    } catch (error) {
        console.error("Management AI Error:", error);

        if (!res.headersSent) {
            return res.status(500).json({
                success: false,
                error: "Management AI request failed"
            });
        }

        res.end();
    }
});

// =====================================
// Products — YamGiftET
// =====================================

const products = [
    {
        id: 1,
        name: "Epoxy Frame",
        nameAm: "ኢፖክሲ ፍሬም",
        category: "ፍሬም",
        description: "የግል ፎቶን በሚያምር መልኩ የሚያስቀምጥ የኢፖክሲ ፍሬም።",
        price: 0,
        currency: "ETB",
        available: true
    }
];

app.get("/api/products", (req, res) => {
    res.json({
        success: true,
        count: products.length,
        products: products
    });
});

app.get("/api/products/:id", (req, res) => {
    const id = Number(req.params.id);

    const product = products.find(
        (item) => item.id === id
    );

    if (!product) {
        return res.status(404).json({
            success: false,
            error: "Product not found"
        });
    }

    res.json({
        success: true,
        product: product
    });
});

// =====================================
// ASGS: centralized, safe API error responses.
app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);

    const isApi = req.path === "/api" || req.path.startsWith("/api/");
    if (!isApi) return next(error);

    if (error?.type === "entity.too.large") {
        return res.status(413).json({
            success: false,
            error: "REQUEST_BODY_TOO_LARGE"
        });
    }

    if (error?.type === "entity.parse.failed") {
        return res.status(400).json({
            success: false,
            error: "INVALID_JSON_BODY"
        });
    }

    console.error("Unhandled API error:", error?.message || "Unknown error");
    return res.status(500).json({
        success: false,
        error: "INTERNAL_SERVER_ERROR"
    });
});

// Ethiopian report closing schedule: Addis Ababa midnight.

let sharedReminderSchedulerRunning = false;

async function runSharedReminderNotifications() {
  if (sharedReminderSchedulerRunning) return;
  sharedReminderSchedulerRunning = true;

  try {
    const ownerUid = String(process.env.YAM_OWNER_UID || "").trim();
    const manager = await resolveReminderManager();

    if (!ownerUid || !manager?.uid || manager.disabled === true) return;

    const dueReminders = await sharedReminderEngine.listDue();

    for (const reminder of dueReminders) {
      try {
        await notificationEngine.createForRecipients({
          recipientUids: [ownerUid, manager.uid],
          type: "reminders",
          title: "የጋራ ማስታወሻ ጊዜው ደርሷል",
          body: reminder.title,
          route: "/notifications.html",
          sourceId: reminder.id,
          idempotencyKey: "shared-reminder:" + reminder.id + ":due",
          metadata: { reminderId: reminder.id }
        });

        await sharedReminderEngine.markNotified(reminder.id);
      } catch (error) {
        console.error("[shared-reminders] notification failed:", error.message);
      }
    }
  } catch (error) {
    console.error("[shared-reminders] scheduler failed:", error.message);
  } finally {
    sharedReminderSchedulerRunning = false;
  }
}

cron.schedule("* * * * *", runSharedReminderNotifications, {
  timezone: "Africa/Addis_Ababa"
});

if (supabaseStorageMonitor) {
  cron.schedule("*/5 * * * *", () => {
    supabaseStorageMonitor.run().catch(error => {
      console.error("[supabase-storage-monitor] scheduler error:", error.message);
    });
  }, { timezone: "Africa/Addis_Ababa" });
}

cron.schedule("0 0 * * *", () => {
  runFinancialReportClose("daily-cron").catch(() => {});
}, {
  timezone: "Africa/Addis_Ababa"
});

// Start Server
// =====================================

server.listen(PORT, () => {

    console.log(
        "🚀 YamGiftET AI Backend running"
    );

    console.log(
        "📡 Port:",
        PORT
    );

    console.log(
        "🔐 OpenRouter API Key:",
        OPENROUTER_API_KEY
            ? "Loaded ✅"
            : "Missing ❌"
    );

    // Close any periods missed while the server was offline.
    runFinancialReportClose("server-startup").catch(() => {});
});
