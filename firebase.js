const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { getStorage } = require("firebase-admin/storage");
const path = require("path");
const fs = require("fs");

let serviceAccount;

const secretFilePath = "/etc/secrets/firebase-service-account.json";
const localFilePath = path.join(__dirname, "firebase-service-account.json");

if (fs.existsSync(secretFilePath)) {
  serviceAccount = JSON.parse(fs.readFileSync(secretFilePath, "utf8"));
} else if (process.env.YAM_FIREBASE_SERVICE_ACCOUNT_JSON) {
  serviceAccount = JSON.parse(process.env.YAM_FIREBASE_SERVICE_ACCOUNT_JSON);
} else {
  serviceAccount = JSON.parse(fs.readFileSync(localFilePath, "utf8"));
}

if (
  !serviceAccount ||
  serviceAccount.type !== "service_account" ||
  serviceAccount.project_id !== "yam-gift-ai" ||
  !serviceAccount.private_key ||
  !serviceAccount.client_email
) {
  throw new Error("FIREBASE_SERVICE_ACCOUNT_CONFIGURATION_INVALID");
}

const firebaseApp =
  getApps().length === 0
    ? initializeApp({
        credential: cert(serviceAccount),
        storageBucket: "yam-gift-ai.firebasestorage.app"
      })
    : getApps()[0];

const db = getFirestore(firebaseApp);

const adminAuth = getAuth(firebaseApp);
const storageBucket = getStorage(firebaseApp).bucket("yam-gift-ai.firebasestorage.app");

module.exports = {
  firebaseApp,
  db,
  adminAuth,
  storageBucket,
  Timestamp,
  FieldValue
};
