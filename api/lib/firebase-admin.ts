import { getApps, initializeApp, getApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import fs from "fs";
import path from "path";

// Fallback config synced with firebase-applet-config.json for serverless environments
const DEFAULT_FIREBASE_CONFIG = {
  projectId: "phrasal-thunder-56tvw",
  appId: "1:524049268725:web:22035115697b750eb5eabc",
  authDomain: "phrasal-thunder-56tvw.firebaseapp.com",
  firestoreDatabaseId: "ai-studio-77efbb54-a595-4a00-a189-15e356a65ecc",
  storageBucket: "phrasal-thunder-56tvw.firebasestorage.app",
  messagingSenderId: "524049268725"
};

export function getFirebaseAdmin() {
  let firebaseConfig: any = { ...DEFAULT_FIREBASE_CONFIG };

  try {
    const configPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const fileData = JSON.parse(fs.readFileSync(configPath, "utf8"));
      firebaseConfig = { ...firebaseConfig, ...fileData };
    }
  } catch {
    // Ignore file read error in serverless environments; fallback config above will be used
  }

  const serviceAccountKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  const projectId =
    firebaseConfig.projectId ||
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    "phrasal-thunder-56tvw";

  const databaseId =
    firebaseConfig.firestoreDatabaseId ||
    process.env.FIRESTORE_DATABASE_ID ||
    "ai-studio-77efbb54-a595-4a00-a189-15e356a65ecc";

  let app: any;
  if (getApps().length === 0) {
    try {
      if (serviceAccountKey) {
        let parsedKey: any = serviceAccountKey;
        if (typeof serviceAccountKey === "string" && (serviceAccountKey.startsWith("{") || serviceAccountKey.startsWith("["))) {
          parsedKey = JSON.parse(serviceAccountKey);
        }
        app = initializeApp({
          credential: cert(parsedKey),
          projectId
        });
      } else {
        app = initializeApp({ projectId });
      }
    } catch (error: any) {
      console.warn("[Firebase Admin] Init warning, falling back to Project ID only:", error?.message);
      try {
        app = initializeApp({ projectId });
      } catch {
        app = getApps()[0] || null;
      }
    }
  } else {
    app = getApp();
  }

  let db: any = null;
  try {
    db = getFirestore(app, databaseId);
  } catch {
    try {
      db = getFirestore(app);
    } catch (e3: any) {
      console.error("[Firebase Admin] Firestore init failed:", e3?.message);
    }
  }

  let auth: any = null;
  try {
    auth = getAuth(app);
  } catch (e4: any) {
    console.error("[Firebase Admin] Auth init failed:", e4?.message);
  }

  return { app, db, auth, projectId, databaseId, FieldValue };
}

export default getFirebaseAdmin;
