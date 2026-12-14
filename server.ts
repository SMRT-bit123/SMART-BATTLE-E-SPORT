import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import { Cashfree } from "cashfree-pg";
import { initializeApp as initializeFrontendApp } from "firebase/app";
import { 
  getFirestore as getFrontendFirestore, 
  collection, 
  query, 
  where, 
  getDocs, 
  doc, 
  getDoc 
} from "firebase/firestore";
import { initializeApp, getApps, getApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import cors from "cors";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import axios from "axios";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase Config
const firebaseConfig = JSON.parse(fs.readFileSync(path.join(__dirname, "firebase-applet-config.json"), "utf8"));

// Set project ID in environment if not present
const preferredProjectId = firebaseConfig.projectId;
if (!process.env.GOOGLE_CLOUD_PROJECT && preferredProjectId) {
  process.env.GOOGLE_CLOUD_PROJECT = preferredProjectId;
}

// Initialize Firebase Admin
let app: any;
try {
  if (getApps().length === 0) {
    app = initializeApp({
      projectId: preferredProjectId
    });
    console.log(`[Firebase Admin] Initialized with Project ID: ${preferredProjectId}`);
  } else {
    app = getApp();
  }
} catch (e: any) {
  console.warn("[Firebase Admin] Initialization failed, falling back to default:", e.message);
  try {
    app = initializeApp();
  } catch (e2: any) {
    console.error("[Firebase Admin] Critical: All initialization attempts failed:", e2.message);
  }
}

// Initialize Frontend/Client SDK as Fallback (Subject to rules, but bypasses IAM issues)
const frontendApp = initializeFrontendApp(firebaseConfig);
const frontendFirestore = getFrontendFirestore(frontendApp, firebaseConfig.firestoreDatabaseId);

// Get reference to the specific Firestore database
let firestore: any;
const databaseId = firebaseConfig.firestoreDatabaseId || "(default)";
try {
  // Use the app and databaseId explicitly
  firestore = getFirestore(app, databaseId);
  console.log(`[Firebase Admin] Firestore instance created for database: ${databaseId}`);
} catch (e: any) {
  console.error("[Firebase Admin] Critical Firestore Init Error:", e.message);
  // Last ditch attempt
  try {
    firestore = getFirestore();
  } catch (e2) {
    console.error("[Firebase Admin] Firestore fallback failed");
  }
}

let adminAuth: any;
try {
  adminAuth = getAdminAuth(app);
} catch (e: any) {
  console.warn("[Firebase Admin] Auth initialization failed:", e.message);
}

// Strict server-side authentication helper using Firebase Admin ID token verification ONLY
async function authenticateUser(req: express.Request): Promise<{ uid: string; email: string; isAdmin: boolean; rawToken: string } | null> {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : ((req.body as any)?.idToken || (req.query?.idToken as string) || '').trim();

  if (!token || !adminAuth) return null;

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const uid = decoded.uid;
    const email = (decoded.email || '').toLowerCase().trim();
    if (!uid) return null;

    const adminEmails = [
      'mahendrathakur9009@gmail.com',
      'qupagaming@gmail.com',
      'mahendrar9009@gmail.com',
      'ankushsharma3948@gmail.com'
    ];
    const adminUids = ['XoXyXcnrlzOaMIKKolXnU3mT9xn1'];

    let isAdmin = adminEmails.includes(email) || adminUids.includes(uid);
    if (!isAdmin && firestore) {
      try {
        const adminDoc = await firestore.collection('admins').doc(uid).get();
        if (adminDoc.exists) isAdmin = true;
      } catch {
        // Ignore IAM errors on Starter Tier projects; known admin emails/UIDs are already evaluated
      }
    }

    return { uid, email, isAdmin, rawToken: token };
  } catch (err: any) {
    console.warn("[Auth] Invalid or expired Firebase ID token rejected:", err?.code || err?.message);
    return null;
  }
}

// ==========================================
// RESILIENT FIRESTORE HELPERS (Admin SDK + Authenticated REST Fallback)
// ==========================================
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${preferredProjectId}/databases/${encodeURIComponent(databaseId)}/documents`;

function isAdminIamDenied(err: any): boolean {
  const msg = String(err?.message || '');
  return err?.code === 7 || msg.includes('PERMISSION_DENIED') || msg.includes('Could not load the default credentials');
}

function toRestValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toRestValue) } };
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toRestValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromRestValue(v: any): any {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return String(v.stringValue);
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue?.values || []).map(fromRestValue);
  if ('mapValue' in v) {
    const out: Record<string, any> = {};
    const fields = v.mapValue?.fields || {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = fromRestValue(fv);
    }
    return out;
  }
  return null;
}

function fromRestDoc(docObj: any): { id: string; data: Record<string, any> } {
  const name: string = docObj?.name || '';
  const id = name.split('/').pop() || '';
  const fields = docObj?.fields || {};
  const data: Record<string, any> = {};
  for (const [k, fv] of Object.entries(fields)) {
    data[k] = fromRestValue(fv);
  }
  return { id, data };
}

function toRestFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = toRestValue(v);
  }
  return fields;
}

async function fsGetDoc(col: string, docId: string, rawToken?: string): Promise<Record<string, any> | null> {
  try {
    const snap = await firestore.collection(col).doc(docId).get();
    return snap.exists ? { ...snap.data(), _docId: snap.id } : null;
  } catch (err: any) {
    if (!isAdminIamDenied(err) || !rawToken) throw err;
    try {
      const resp = await axios.get(`${FIRESTORE_REST_BASE}/${col}/${encodeURIComponent(docId)}`, {
        headers: { Authorization: `Bearer ${rawToken}` },
      });
      const parsed = fromRestDoc(resp.data);
      return { ...parsed.data, _docId: parsed.id };
    } catch (restErr: any) {
      if (restErr?.response?.status === 404) return null;
      throw restErr;
    }
  }
}

async function fsListCollection(col: string, rawToken?: string, pageSize = 200): Promise<Array<{ id: string; data: Record<string, any> }>> {
  try {
    const snap = await firestore.collection(col).limit(pageSize).get();
    return snap.docs.map((d: any) => ({ id: d.id, data: d.data() }));
  } catch (err: any) {
    if (!isAdminIamDenied(err) || !rawToken) throw err;
    const resp = await axios.get(`${FIRESTORE_REST_BASE}/${col}?pageSize=${pageSize}`, {
      headers: { Authorization: `Bearer ${rawToken}` },
    });
    const docs = resp.data?.documents || [];
    return docs.map(fromRestDoc);
  }
}

async function fsMergeDoc(col: string, docId: string, payload: Record<string, any>, rawToken?: string, deleteKeys: string[] = []): Promise<void> {
  try {
    const adminPayload: Record<string, any> = { ...payload };
    for (const key of deleteKeys) {
      adminPayload[key] = FieldValue.delete();
    }
    await firestore.collection(col).doc(docId).set(adminPayload, { merge: true });
  } catch (err: any) {
    if (!isAdminIamDenied(err) || !rawToken) throw err;
    const restPayload: Record<string, any> = {};
    const fieldPaths: string[] = [];
    for (const [k, v] of Object.entries(payload)) {
      if (v === undefined) continue;
      // Convert Admin FieldValue sentinel timestamps to ISO string for REST fallback
      if (v && typeof v === 'object' && v.constructor?.name?.includes('Timestamp')) {
        restPayload[k] = new Date().toISOString();
      } else if (v && typeof v === 'object' && Object.keys(v).length === 0 && v !== null) {
        restPayload[k] = new Date().toISOString();
      } else {
        restPayload[k] = v;
      }
      fieldPaths.push(k);
    }
    for (const k of deleteKeys) {
      if (!fieldPaths.includes(k)) fieldPaths.push(k);
    }
    const maskParams = fieldPaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join('&');
    await axios.patch(
      `${FIRESTORE_REST_BASE}/${col}/${encodeURIComponent(docId)}?${maskParams}`,
      { fields: toRestFields(restPayload) },
      { headers: { Authorization: `Bearer ${rawToken}` } }
    );
  }
}

async function fsAddDoc(col: string, payload: Record<string, any>, rawToken?: string): Promise<void> {
  try {
    await firestore.collection(col).add(payload);
  } catch (err: any) {
    if (!isAdminIamDenied(err) || !rawToken) throw err;
    const restPayload: Record<string, any> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && Object.keys(v).length === 0) {
        restPayload[k] = new Date().toISOString();
      } else {
        restPayload[k] = v;
      }
    }
    await axios.post(
      `${FIRESTORE_REST_BASE}/${col}`,
      { fields: toRestFields(restPayload) },
      { headers: { Authorization: `Bearer ${rawToken}` } }
    );
  }
}

// Self-seeding Admins and Initial Config
async function seedInitialData() {
  if (!firestore) {
    console.warn("[Firebase Admin] Skipping seeding: Firestore not initialized");
    return;
  }

  try {
    // Basic connectivity test
    console.log(`[Firebase Admin] Testing connectivity to database: ${databaseId}...`);
    // Attempt a lightweight read
    await firestore.collection('paymentSettings').limit(1).get();
    console.log("[Firebase Admin] Connectivity successful.");
  } catch (err: any) {
    // Fail gracefully if permissions are missing
    if (err.message.includes('PERMISSION_DENIED')) {
      console.info("[Firebase Admin] DB connectivity restricted (Permission Denied). Environment variable fallbacks will be used.");
    } else {
      console.warn(`[Firebase Admin] Connectivity test suppressed:`, err.message);
    }
    return; // Stop seeding if connectivity fails
  }
  
  try {
    const adminEmails = [
      'mahendrathakur9009@gmail.com',
      'qupagaming@gmail.com',
      'mahendrar9009@gmail.com',
      'ankushsharma3948@gmail.com'
    ];
    
    const adminUids = [
      'XoXyXcnrlzOaMIKKolXnU3mT9xn1'
    ];

    console.log("[Firebase Admin] Seeding admin permissions...");
    
    // Seed by Email
    for (const email of adminEmails) {
      await firestore.collection('admins').doc(email).set({ 
        role: 'super_admin', 
        updatedAt: FieldValue.serverTimestamp() 
      }, { merge: true });
    }

    // Seed by UID (more reliable for rules)
    for (const uid of adminUids) {
      await firestore.collection('admins').doc(uid).set({ 
        role: 'super_admin', 
        updatedAt: FieldValue.serverTimestamp() 
      }, { merge: true });
    }

    // Ensure Cashfree structure exists
    const cashfreeDoc = await firestore.collection('paymentSettings').doc('cashfree').get();
    if (!cashfreeDoc.exists) {
      await firestore.collection('paymentSettings').doc('cashfree').set({
        name: 'Cashfree PG',
        id: 'cashfree',
        isActive: false, // Deactivated in favor of ZapUPI
        isProduction: process.env.CASHFREE_ENV === 'PRODUCTION',
        apiKey: process.env.CASHFREE_CLIENT_ID || '',
        secretKey: process.env.CASHFREE_CLIENT_SECRET || '',
        webhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || '',
        updatedAt: FieldValue.serverTimestamp()
      });
      console.log("[Firebase Admin] Seeded default Cashfree setting (Inactive)");
    }

    // Ensure Custom Direct UPI QR gateway exists and is active (Zero KYC)
    const customDoc = await firestore.collection('paymentSettings').doc('custom').get();
    if (!customDoc.exists) {
      await firestore.collection('paymentSettings').doc('custom').set({
        name: 'Direct UPI & QR Code',
        id: 'custom',
        isActive: true,
        upiId: '9554721875@fam',
        merchantId: 'Ankush Sharma',
        updatedAt: FieldValue.serverTimestamp()
      });
      console.log("[Firebase Admin] Seeded default Direct UPI & QR gateway (Active)");
    } else {
      await firestore.collection('paymentSettings').doc('custom').set({
        name: 'Direct UPI & QR Code',
        id: 'custom',
        isActive: true,
        upiId: customDoc.data()?.upiId || '9554721875@fam',
        merchantId: customDoc.data()?.merchantId || 'Ankush Sharma',
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    }

    const zapupiDoc = await firestore.collection('paymentSettings').doc('zapupi').get();
    if (!zapupiDoc.exists) {
      await firestore.collection('paymentSettings').doc('zapupi').set({
        name: 'ZapUPI',
        id: 'zapupi',
        isActive: false,
        isProduction: process.env.ZAPUPI_ENV === 'LIVE',
        apiKey: process.env.ZAPUPI_API_KEY || '',
        updatedAt: FieldValue.serverTimestamp()
      });
    } else {
      await firestore.collection('paymentSettings').doc('zapupi').update({
        isActive: false
      }).catch(() => {});
    }

    await firestore.collection('paymentSettings').doc('cashfree').update({
      isActive: false
    }).catch(() => {});
  } catch (err) {
    console.error("[Firebase Admin] Seeding failed:", err);
  }
}

seedInitialData();

async function startServer() {
  const serverApp = express();
  const PORT = 3000;

  serverApp.use(cors());
  
  // API Request Logger
  serverApp.use("/api/*", (req, res, next) => {
    console.log(`[API Request] ${req.method} ${req.path}`);
    next();
  });
  
  // Ensure uploads directory exists
  const uploadsDir = path.join(process.cwd(), "public", "uploads");
  if (!fs.existsSync(uploadsDir)) {
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
    } catch (e) {
      console.warn("[Uploads] Could not create public/uploads folder:", e);
    }
  }

  // Serve uploads statically with caching
  serverApp.use("/uploads", express.static(uploadsDir, { maxAge: "1d" }));
  serverApp.use("/public/uploads", express.static(uploadsDir, { maxAge: "1d" }));
  
  // Middleware to capture raw body for webhook verification and support large uncompressed image uploads
  serverApp.use(express.json({
    limit: "50mb",
    verify: (req: any, res, buf) => {
      req.rawBody = buf.toString();
    }
  }));
  serverApp.use(express.urlencoded({ limit: "50mb", extended: true }));

// Helper to get active gateway config with environment variable fallback
  let lastAdminErrorTime = 0;
  async function getActiveGateway() {
    // 1. Prepare fallback config from environment variables
    const fallbackConfig = {
      id: "cashfree",
      name: "Cashfree (Fallback)",
      isActive: true,
      apiKey: process.env.CASHFREE_CLIENT_ID,
      secretKey: process.env.CASHFREE_CLIENT_SECRET,
      webhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || process.env.CASHFREE_CLIENT_SECRET,
      isProduction: process.env.CASHFREE_ENV === "PRODUCTION"
    };

    const zapupiConfig = {
      id: "zapupi",
      name: "ZapUPI",
      isActive: true,
      apiKey: process.env.ZAPUPI_API_KEY,
      isProduction: process.env.ZAPUPI_ENV === "LIVE"
    };

    try {
      // Try Admin SDK first (using the specific databaseId reference)
      // If we are getting PERMISSION_DENIED, the service account lacks rights to this specific DB instance
      const snap = await firestore.collection('paymentSettings').where('isActive', '==', true).limit(1).get();
      if (!snap.empty) {
        return { id: snap.docs[0].id, ...snap.docs[0].data() } as any;
      }
      
      const zapupiDoc = await firestore.collection('paymentSettings').doc('zapupi').get();
      if (zapupiDoc.exists && zapupiDoc.data()?.apiKey && zapupiDoc.data()?.isActive) {
        return { id: 'zapupi', ...zapupiDoc.data() } as any;
      }
    } catch (adminErr: any) {
      if (adminErr.message?.includes('PERMISSION_DENIED')) {
        // Expected if service account is restricted
      } else {
        const now = Date.now();
        if (now - lastAdminErrorTime > 300000) { // Log once per 5 minutes
           console.warn("[Firebase Admin] Payment settings fetch restricted:", adminErr.message);
           lastAdminErrorTime = now;
        }
      }
    }

    // Try Client SDK as last ditch effort
    try {
      const q = query(collection(frontendFirestore, 'paymentSettings'), where('isActive', '==', true));
      const snap = await getDocs(q);
      if (!snap.empty) {
        return { id: snap.docs[0].id, ...snap.docs[0].data() } as any;
      }
    } catch (clientErr) {
      // Still failing? Use the environment variables if they exist
    }

    // Final fallback: Use environment variables if at least client ID exists
    if (zapupiConfig.apiKey && process.env.ZAPUPI_API_KEY) {
      console.log("[ZapUPI] Using environment variable fallback for configuration.");
      return zapupiConfig;
    }

    if (fallbackConfig.apiKey && fallbackConfig.secretKey) {
      console.log("[Cashfree] Using environment variable fallback for configuration.");
      return fallbackConfig;
    }

    return null;
  }

  // Uncompressed Original-Quality Image Upload Endpoint
  serverApp.post("/api/upload-image", async (req, res) => {
    try {
      const { imageBase64, filename } = req.body;
      if (!imageBase64) {
        return res.status(400).json({ error: "Missing image data" });
      }

      // If ImgBB API Key is configured, upload original high-res image to ImgBB
      const imgbbKey = process.env.IMGBB_API_KEY || process.env.IMAGEBB_API_KEY || process.env.VITE_IMGBB_API_KEY || "d599c4ff6c2a021fa0f952a67b26b480";
      if (imgbbKey) {
        try {
          const rawBase64 = imageBase64.includes(",") ? imageBase64.split(",")[1] : imageBase64;
          const formData = new URLSearchParams();
          formData.append("image", rawBase64);
          
          const imgbbRes = await axios.post(`https://api.imgbb.com/1/upload?key=${imgbbKey}`, formData.toString(), {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            timeout: 30000
          });
          if (imgbbRes.data?.data?.url) {
            console.log(`[Upload] Image uploaded to ImgBB at full original quality: ${imgbbRes.data.data.url}`);
            return res.json({ url: imgbbRes.data.data.url });
          }
        } catch (imgbbErr: any) {
          console.warn("[Upload] ImgBB upload failed, saving to local static storage:", imgbbErr.message);
        }
      }

      // Save raw uncompressed image directly to uploads folder
      let ext = "png";
      let base64Data = imageBase64;
      if (imageBase64.startsWith("data:")) {
        const match = imageBase64.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
        if (match) {
          ext = match[1] === "jpeg" ? "jpg" : match[1];
          base64Data = match[2];
        }
      } else if (filename && filename.includes(".")) {
        ext = filename.split(".").pop().toLowerCase();
      }

      const safeName = `match_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${ext}`;
      const filePath = path.join(uploadsDir, safeName);
      
      fs.writeFileSync(filePath, Buffer.from(base64Data, "base64"));
      const directUrl = `/uploads/${safeName}`;
      console.log(`[Upload] Image saved locally at 100% original quality: ${directUrl}`);
      
      return res.json({ url: directUrl });
    } catch (error: any) {
      console.error("[Upload] Error saving uncompressed image:", error.message);
      return res.status(500).json({ error: "Failed to upload image" });
    }
  });

  // Cashfree Order Creation
  serverApp.post("/api/cashfree/create-order", async (req, res) => {
    try {
      console.log("Creating Cashfree order - Route hit successfully");
      const { amount, userId, customerName, customerEmail, customerPhone } = req.body;
      
      if (!amount || amount <= 0) {
        return res.status(400).json({ error: "Invalid amount" });
      }

      const config: any = await getActiveGateway();
      
      const isCashfree = config && (config.id === 'cashfree' || config.name?.toLowerCase().includes('cashfree'));
      
      if (!config || !isCashfree) {
        return res.status(400).json({ error: "Cashfree is not configured or active. Go to Admin -> Payment -> Activate Cashfree." });
      }

      const clientId = config.apiKey || process.env.CASHFREE_CLIENT_ID;
      const clientSecret = config.secretKey || process.env.CASHFREE_CLIENT_SECRET;
      
      if (!clientId || !clientSecret) {
        console.error("[Cashfree] Missing credentials in Firestore config!");
        return res.status(500).json({ error: "Cashfree credentials are missing in Admin settings." });
      }

      const isProd = config.isProduction || (clientId && !clientId.includes('TEST'));
      const environment = isProd ? "PRODUCTION" : "SANDBOX";

      (Cashfree as any).XClientId = clientId;
      (Cashfree as any).XClientSecret = clientSecret;
      (Cashfree as any).XEnvironment = isProd ? (Cashfree as any).Environment.PRODUCTION : (Cashfree as any).Environment.SANDBOX;

      // Determine base URL, prioritizing APP_URL then Vercel's x-forwarded-host
      let baseUrlFull = process.env.APP_URL;
      
      if (!baseUrlFull) {
        const publicHost = req.headers['x-forwarded-host'] || req.headers.host;
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        baseUrlFull = `${protocol}://${publicHost}`;
      }
      
      // Ensure no trailing slash
      baseUrlFull = baseUrlFull.replace(/\/$/, "");

      const orderId = `order_${Date.now()}_${userId}`;
      
      const requestData = {
        order_amount: Number(amount),
        order_currency: "INR",
        order_id: orderId,
        customer_details: {
          customer_id: String(userId),
          customer_phone: customerPhone || "9999999999",
          customer_name: customerName || "Khel Galli User",
          customer_email: customerEmail || "user@khelgalli.com"
        },
        order_meta: {
          return_url: `${baseUrlFull}/wallet?order_id={order_id}`,
          notify_url: `${baseUrlFull}/api/cashfree/webhook`
        }
      };

      console.log(`[Cashfree V5] Creating order: ${orderId} | Env: ${environment}`);
      const response = await (Cashfree as any).PGCreateOrder("2023-08-01", requestData);
      console.log(`[Cashfree V5] Order created successfully.`);
      res.json(response.data);
    } catch (error: any) {
      console.error("[Cashfree] Order Creation Error:", error.response?.data || error.message);
      res.status(500).json({ error: error.response?.data?.message || error.message || "Failed to create order" });
    }
  });

  // ZapUPI Order Creation
  serverApp.post("/api/zapupi/create-order", async (req, res) => {
    console.log("Creating ZapUPI order");
    console.log("Route hit successfully");
    try {
      const { amount, userId } = req.body;
      
      if (!amount || amount <= 0) {
        return res.status(400).json({ success: false, error: "Invalid amount" });
      }

      const config: any = await getActiveGateway();
      
      if (!config || config.id !== 'zapupi') {
        return res.status(400).json({ error: "ZapUPI is not configured or active." });
      }

      const apiKey = config.apiKey || process.env.ZAPUPI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({ error: "ZapUPI API key is missing." });
      }

      // Fetch user profile from Firestore for accurate metadata
      let customerName = "Khel Galli User";
      let customerEmail = "user@khelgalli.com";
      let customerPhone = "9999999999";

      try {
        const userDoc = await firestore.collection('users').doc(userId).get();
        if (userDoc.exists) {
          const userData = userDoc.data();
          customerName = userData.username || customerName;
          customerEmail = userData.email || customerEmail;
          customerPhone = userData.mobile || userData.phone || customerPhone;
        }
      } catch (err) {
        console.warn(`[ZapUPI] Could not fetch user doc for ${userId}, using defaults.`);
      }

      const orderId = `zap_${Date.now()}_${userId}`;
      const isProd = config.isProduction || process.env.ZAPUPI_ENV === 'LIVE';
      
      // Determine base URL, prioritizing APP_URL then Vercel's x-forwarded-host
      let baseUrlFull = process.env.APP_URL;
      
      if (!baseUrlFull) {
        const publicHost = req.headers['x-forwarded-host'] || req.headers.host;
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        baseUrlFull = `${protocol}://${publicHost}`;
      }
      
      // Ensure no trailing slash
      baseUrlFull = baseUrlFull.replace(/\/$/, "");

      const payload = {
        zap_key: apiKey,
        api_key: apiKey, // Backwards compatibility
        order_id: orderId,
        client_order_id: orderId, // Some versions use this
        amount: String(amount),
        customer_name: customerName,
        customer_email: customerEmail,
        customer_mobile: (customerPhone).slice(-10),
        webhook_url: `${baseUrlFull}/api/zapupi/webhook`,
        callback_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        success_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        failed_url: `${baseUrlFull}/wallet?payment=failed&order_id=${orderId}`,
        timeout_url: `${baseUrlFull}/wallet?payment=timeout&order_id=${orderId}`,
        redirect_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        return_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        description: `Wallet Deposit - ${userId}`
      };

      console.log(`[ZapUPI] [Redirect] Creating order: ${orderId} | Redirect Path: /wallet?order_id=${orderId}`);
      console.log(`[ZapUPI] Using Production URL for Webhook: ${baseUrlFull}/api/zapupi/webhook`);
      console.log(`[ZapUPI] Callback/Redirect URL set to: ${baseUrlFull}/wallet?order_id=${orderId}`);
      
      // Use verified base URL as priority, then environment, then fallback
      let baseUrl = (process.env.ZAPUPI_BASE_URL || "https://pay.zapupi.com").replace(/\/$/, "");
      if (baseUrl.includes("api.zapupi.com")) {
        baseUrl = baseUrl.replace("api.zapupi.com", "pay.zapupi.com");
      }
      
      const zapUrl = `${baseUrl}/api/create-order`;

      let result: any = null;
      try {
        console.log(`[ZapUPI] Requesting verified endpoint: ${zapUrl}`);
        const response = await axios.post(zapUrl, payload, {
          headers: { 
            'Content-Type': 'application/json',
            'User-Agent': 'KhelGalli-Server/1.6',
            'Accept': 'application/json'
          },
          timeout: 15000,
          transformResponse: [(data) => data] // Keep raw to check type
        });

        const responseData = response.data;
        const contentTypeHeader = response.headers['content-type'];
        const contentType = Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : (contentTypeHeader ? String(contentTypeHeader) : "");

        if (contentType && contentType.includes("application/json")) {
          try {
            const json = JSON.parse(responseData);
            if (json.status === 'success' || json.status === 'SUCCESS' || json.redirect_url || json.payment_url) {
              result = json;
              console.log(`[ZapUPI] Order created successfully. Redirect URL: ${json.redirect_url || json.payment_url}`);
            } else {
              console.error(`[ZapUPI] API returned business error:`, JSON.stringify(json));
              return res.status(400).json({ error: json.msg || json.message || "Payment initiation failed" });
            }
          } catch (pErr) {
            console.error(`[ZapUPI] JSON parse failed at ${zapUrl}. Body snippet:`, responseData.substring(0, 200));
            return res.status(502).json({ error: "Invalid JSON response from gateway" });
          }
        } else {
          console.error(`[ZapUPI] Non-JSON response (HTML?) from ${zapUrl}. Content-Type: ${contentType}. Body snippet:`, responseData.substring(0, 500));
          return res.status(502).json({ error: "Gateway returned unexpected text/HTML response (maybe maintenance?)" });
        }
      } catch (err: any) {
        const status = err.response?.status;
        const errMsg = err.response?.data || err.message;
        console.error(`[ZapUPI] Request to ${zapUrl} failed (${status || 'No Status'}):`, typeof errMsg === 'string' ? errMsg.substring(0, 200) : err.message);
        return res.status(502).json({ error: `ZapUPI gateway unreachable: ${err.message}` });
      }
      
      res.json({ 
        order_id: orderId,
        payment_url: result.redirect_url || result.payment_url || result.paymentUrl,
        ...result 
      });
    } catch (error: any) {
      console.error("[ZapUPI] Order Creation Exception:", error.message);
      res.status(400).json({ error: `Internal server error: ${error.message}` });
    }
  });

// Helper to handle ZapUPI Wallet Credit
async function processZapUPIPayment(orderId: string, verifiedAmount: any, transactionId: string, utr: string, environment?: string) {
  const parts = orderId.split('_');
  const userId = parts[parts.length - 1];

  if (!userId || userId.toLowerCase().includes('test') || orderId.toLowerCase().includes('test')) {
    console.log(`[ZapUPI] Handled test or simulation order: ${orderId}`);
    return { success: true, isTest: true };
  }

  if (!firestore) {
    console.warn(`[ZapUPI] Firestore not initialized for payment processing: ${orderId}`);
    return { success: false, error: "Firestore not initialized" };
  }

  const transRef = firestore.collection('transactions').doc(orderId);
  const userRef = firestore.collection('users').doc(userId);

  return await firestore.runTransaction(async (t: any) => {
    const transDoc = await t.get(transRef);
    
    if (transDoc.exists && transDoc.data()?.status === 'completed') {
      return { alreadyProcessed: true };
    }

    const depositAmount = Number(verifiedAmount);
    if (isNaN(depositAmount) || depositAmount <= 0) {
      throw new Error("Invalid deposit amount");
    }

    t.set(transRef, {
      userId: userId,
      type: 'deposit',
      amount: depositAmount,
      status: 'completed',
      title: 'Deposit via ZapUPI',
      paymentId: transactionId || orderId,
      utr: utr || '',
      gateway: 'zapupi',
      environment: environment || 'production',
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: transDoc.exists ? transDoc.data()?.createdAt : FieldValue.serverTimestamp()
    }, { merge: true });

    try {
      const userDoc = await t.get(userRef);
      if (userDoc.exists) {
        t.update(userRef, {
          'wallet.deposit': FieldValue.increment(depositAmount),
          'stats.totalDeposited': FieldValue.increment(depositAmount)
        });
      }
    } catch (e: any) {
      console.warn(`[ZapUPI] Could not update user balance during transaction: ${e.message}`);
    }

    return { success: true };
  });
}

  // ZapUPI Status Check Pole API
  serverApp.post("/api/zapupi/check-status", async (req, res) => {
    try {
      const { order_id } = req.body;
      if (!order_id) return res.status(400).json({ error: "Missing order_id" });

      const config: any = await getActiveGateway();
      const apiKey = config?.apiKey || process.env.ZAPUPI_API_KEY;
      
      const customBase = process.env.ZAPUPI_BASE_URL ? process.env.ZAPUPI_BASE_URL.replace(/\/$/, "") : null;
      const hosts = [
        customBase,
        "https://pay.zapupi.com",
        "https://api.zapupi.com",
        "https://p1.zapupi.com"
      ].filter(Boolean);

      const paths = [
        "/api/get_order",
        "/api/get-order",
        "/api/v2/get_order",
        "/api/v1/get_order",
        "/api/v1/check_order"
      ];

      let status = 'pending';
      let verifiedData: any = null;

      console.log(`[ZapUPI Status Check] Polling for Order: ${order_id}`);

      outer: for (const host of hosts) {
        for (const path of paths) {
          const verifyUrl = `${host}${path}`;
          try {
            const verifyRes = await axios.post(verifyUrl, {
              zap_key: apiKey,
              order_id: order_id
            }, { timeout: 6000 });

            const vData = verifyRes.data;
            console.log(`[ZapUPI Status Check] Response from ${verifyUrl}:`, JSON.stringify(vData));

            // Detection for success variants
            const rawStatus = String(vData.status || vData.order_status || vData.orderStatus || '').toLowerCase();
            
            if (rawStatus === 'success' || rawStatus === 'completed' || rawStatus === 'paid') {
              status = 'success';
              verifiedData = vData;
              break outer;
            } else if (rawStatus === 'failed' || rawStatus === 'failure' || rawStatus === 'canceled' || rawStatus === 'cancelled') {
              status = 'failed';
              break outer;
            }
          } catch (err: any) {
            // Silently try next combination unless it's a non-404/non-DNS error
            if (!err.message.includes('404') && !err.message.includes('ENOTFOUND')) {
               console.log(`[ZapUPI Status Check] ${verifyUrl} gave unexpected error: ${err.message}`);
            }
          }
        }
      }

      if (status === 'success' && verifiedData) {
        console.log(`[ZapUPI Status Check] Successful status confirmed for ${order_id}`);
        const amount = verifiedData.amount || verifiedData.order_amount || verifiedData.pay_amount;
        const txId = verifiedData.txn_id || verifiedData.tx_id || order_id;
        const utr = verifiedData.utr || '';
        
        const result = await processZapUPIPayment(order_id, amount, txId, utr);
        return res.json({ status: 'success', alreadyProcessed: result.alreadyProcessed, detail: verifiedData });
      }

      res.json({ status, detail: verifiedData });
    } catch (error: any) {
      console.error("[ZapUPI Status Check] Error:", error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // ZapUPI Webhook Health Check / Verification (GET / HEAD)
  serverApp.get(["/api/zapupi/webhook", "/api/zapupi/webhook/"], (req, res) => {
    res.status(200).json({
      status: "success",
      success: true,
      message: "ZapUPI webhook endpoint is active and listening",
      timestamp: new Date().toISOString()
    });
  });

  serverApp.head(["/api/zapupi/webhook", "/api/zapupi/webhook/"], (req, res) => {
    res.status(200).end();
  });

  // ZapUPI Webhook
  serverApp.post(["/api/zapupi/webhook", "/api/zapupi/webhook/"], async (req, res) => {
    try {
      console.log(`[ZapUPI Webhook] Raw Headers:`, JSON.stringify(req.headers));
      console.log(`[ZapUPI Webhook] Body Received:`, JSON.stringify(req.body));
      console.log(`[ZapUPI Webhook] Query Received:`, JSON.stringify(req.query));
      
      // Combine body and query parameters (ZapUPI can send in either JSON, urlencoded, or query string)
      const data: any = {
        ...req.query,
        ...(typeof req.body === 'object' && req.body ? req.body : {})
      };

      // Fallback: If body was raw text JSON
      if (!data.order_id && !data.orderId && (req as any).rawBody) {
        try {
          const parsed = JSON.parse((req as any).rawBody);
          Object.assign(data, parsed);
        } catch (e) {}
      }

      const orderIdFinal = data.order_id || data.orderId || data.client_order_id || data.order || data.id;
      const amountFinal = data.pay_amount || data.amount || data.order_amount;
      const statusFinal = data.status || data.orderStatus || data.order_status || data.txStatus;
      const transactionId = data.txn_id || data.tx_id || data.transaction_id || data.bank_ref_no;
      const utrFinal = data.utr || data.bank_ref_no || data.rRN || '';
      const environment = data.environment;

      // Handle ping / dashboard test requests gracefully with 200 OK
      if (!orderIdFinal || 
          String(orderIdFinal).toLowerCase().includes('test') || 
          data.test || 
          data.event === 'test' || 
          data.event === 'ping') {
        console.log(`[ZapUPI Webhook] Ping / Test validation received successfully:`, JSON.stringify(data));
        return res.status(200).json({
          status: "success",
          success: true,
          message: "ZapUPI webhook endpoint verified successfully",
          received: data
        });
      }

      const config: any = await getActiveGateway();
      const apiKey = config?.apiKey || process.env.ZAPUPI_API_KEY;

      let isVerified = false;
      let verifiedAmount = amountFinal;
      let zapTransactionData: any = null;

      const customBase = process.env.ZAPUPI_BASE_URL ? process.env.ZAPUPI_BASE_URL.replace(/\/$/, "") : null;
      const hosts = [
        customBase,
        "https://pay.zapupi.com",
        "https://api.zapupi.com"
      ].filter(Boolean);

      const paths = [
        "/api/get_order",
        "/api/get-order",
        "/api/v2/get_order",
        "/api/v1/get_order"
      ];

      if (apiKey) {
        outer: for (const host of hosts) {
          for (const path of paths) {
            const verifyUrl = `${host}${path}`;
            try {
              const verifyRes = await axios.post(verifyUrl, {
                zap_key: apiKey,
                order_id: orderIdFinal
              }, { timeout: 6000 });

              const vData = verifyRes.data;
              const s = String(vData.status || vData.order_status || vData.orderStatus || '').toLowerCase();
              if (s === 'success' || s === 'completed' || s === 'paid') {
                isVerified = true;
                verifiedAmount = vData.amount || vData.order_amount || amountFinal;
                zapTransactionData = vData;
                console.log(`[ZapUPI Webhook] Verified via ${verifyUrl}`);
                break outer;
              }
            } catch (err) {}
          }
        }
      }

      const isSuccess = isVerified || 
                        ['success', 'completed', 'paid'].includes(String(statusFinal).toLowerCase());
      
      if (isSuccess) {
        try {
          const result = await processZapUPIPayment(
            orderIdFinal, 
            verifiedAmount, 
            transactionId || zapTransactionData?.txn_id || orderIdFinal, 
            utrFinal || zapTransactionData?.utr || '',
            environment
          );
          
          if (result?.success) console.log(`[ZapUPI Webhook] Wallet updated for ${orderIdFinal}`);
        } catch (paymentErr: any) {
          console.error(`[ZapUPI Webhook] processZapUPIPayment error:`, paymentErr.message);
        }
      }

      return res.status(200).send("OK");
    } catch (error: any) {
      console.error("[ZapUPI Webhook] CRITICAL ERROR:", error.message);
      return res.status(200).json({ status: "received", warning: error.message });
    }
  });

  // Cashfree Webhook
  serverApp.post("/api/cashfree/webhook", async (req, res) => {
    try {
      const signature = req.headers["x-webhook-signature"] as string;
      const timestamp = req.headers["x-webhook-timestamp"] as string;
      const rawBody = (req as any).rawBody;

      if (!signature || !timestamp || !rawBody) {
        return res.status(400).json({ success: false, error: "Missing webhook headers" });
      }

      const config: any = await getActiveGateway();
      
      // Use env variables as fallback if Firestore is not yet configured
      const clientId = config?.apiKey || process.env.CASHFREE_CLIENT_ID;
      const clientSecret = config?.secretKey || process.env.CASHFREE_CLIENT_SECRET;
      const webhookSecret = config?.webhookSecret || process.env.CASHFREE_WEBHOOK_SECRET || clientSecret;
      
      if (!clientId || !clientSecret) {
         console.error("[Cashfree Webhook] No credentials found to verify signature!");
         return res.status(400).json({ success: false, error: "Gateway unconfigured" });
      }

      const isProd = (config?.isProduction) || (clientId && !clientId.includes('TEST'));
      const environment = isProd ? "PRODUCTION" : "SANDBOX";
      
      const { data: eventData, type } = req.body;
      const orderId = eventData?.order?.order_id;
      
      (Cashfree as any).XClientId = clientId;
      (Cashfree as any).XClientSecret = clientSecret;
      (Cashfree as any).XEnvironment = isProd ? (Cashfree as any).Environment.PRODUCTION : (Cashfree as any).Environment.SANDBOX;

      try {
        console.log(`[Cashfree Webhook] Verifying signature for Order: ${orderId || 'Unknown'}...`);
        // V5 webhook verification is often static
        (Cashfree as any).PGVerifyWebhookSignature(signature, rawBody, timestamp);
        console.log(`[Cashfree Webhook] Signature verified.`);
      } catch (err) {
        console.warn("[Cashfree Webhook] Signature verification failed");
        return res.status(401).json({ success: false, error: "Invalid signature" });
      }
      
      if (!orderId) {
        return res.status(200).json({ success: true, message: "OK - No Order ID" });
      }

      console.log(`[Cashfree Webhook] Event: ${type} | Order: ${orderId}`);
      
      const userId = eventData.customer_details.customer_id;
      const amount = Number(eventData.payment.payment_amount);
      const paymentId = eventData.payment.cf_payment_id;

      const transRef = firestore.collection('transactions').doc(orderId);
      const userRef = firestore.collection('users').doc(userId);

      if (type === "PAYMENT_SUCCESS_WEBHOOK") {
        await firestore.runTransaction(async (t) => {
          const transDoc = await t.get(transRef);
          
          if (transDoc.exists && transDoc.data()?.status === 'completed') {
            console.log(`[Cashfree Webhook] Order ${orderId} already completed. skipping.`);
            return;
          }

          t.set(transRef, {
            userId: userId,
            type: 'deposit',
            amount: amount,
            status: 'completed',
            title: 'Deposit via Cashfree',
            paymentId: paymentId,
            gateway: 'cashfree',
            updatedAt: FieldValue.serverTimestamp(),
            createdAt: transDoc.exists ? transDoc.data()?.createdAt : FieldValue.serverTimestamp()
          }, { merge: true });

          t.update(userRef, {
            'wallet.deposit': FieldValue.increment(amount),
            'stats.totalDeposited': FieldValue.increment(amount)
          });
        });
        console.log(`[Cashfree Webhook] Wallet updated for user ${userId} | Amount: ${amount}`);
      } else {
        // Record non-success events too
        const status = type === "PAYMENT_FAILED_WEBHOOK" ? 'failed' : 
                       (type === "PAYMENT_USER_DROPPED_WEBHOOK" ? 'abandoned' : 'pending');
        
        await transRef.set({
          userId: userId,
          type: 'deposit',
          amount: amount,
          status: status,
          title: `Deposit ${status} via Cashfree`,
          paymentId: paymentId,
          gateway: 'cashfree',
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        console.log(`[Cashfree Webhook] Order ${orderId} status set to ${status}`);
      }

      res.status(200).json({ success: true });
    } catch (error: any) {
      console.error("[Cashfree Webhook] Internal Error:", error);
      res.status(500).json({ success: false, error: "Internal Server Error", detail: error.message });
    }
  });

  // ==========================================
  // HOST MANAGEMENT SYSTEM (DYNAMIC MODE-BASED APIS)
  // ==========================================

  function normalizeServerModeId(id?: string): string {
    if (!id) return '';
    return String(id)
      .toLowerCase()
      .trim()
      .replace(/^freefire_/, '')
      .replace(/^bgmi_/, '')
      .replace(/^pubg_/, '');
  }

  function findLiveModeDoc(
    modes: Array<{ id: string; data: Record<string, any> }>,
    modeId?: string,
    modeDocId?: string
  ): { docId: string; id: string; title: string; category: string; gameId: string; isActive: boolean } | null {
    const targetDoc = (modeDocId || '').toLowerCase().trim();
    const targetSlug = normalizeServerModeId(modeId);

    for (const entry of modes) {
      const d = entry.data;
      const entryDocId = entry.id.toLowerCase().trim();
      const entrySlug = normalizeServerModeId(d.id || entry.id);
      if (
        (targetDoc && entryDocId === targetDoc) ||
        (targetSlug && (entrySlug === targetSlug || entryDocId === targetSlug))
      ) {
        return {
          docId: entry.id,
          id: d.id || entry.id,
          title: d.title || d.id || entry.id,
          category: d.category || d.subtitle || '',
          gameId: d.gameId || 'freefire',
          isActive: d.isActive !== false,
        };
      }
    }
    return null;
  }

  // Mode verification helper for server-side authorization (mirrors src/utils/modeUtils.ts)
  function matchBelongsToMode(
    match: any,
    targetModeId?: string,
    targetModeTitle?: string,
    targetModeCategory?: string
  ): boolean {
    if (!match || !targetModeId) return false;
    const modeId = normalizeServerModeId(targetModeId);
    const matchModeId = normalizeServerModeId(match.modeId);
    const matchCat = normalizeServerModeId(match.category);
    const matchSection = String(match.section || '').toLowerCase().trim();
    const matchMode = String(match.mode || '').toLowerCase().trim();
    const matchTitle = String(match.title || '').toLowerCase().trim();

    if (matchModeId) {
      if (matchModeId === modeId) return true;
      if (matchModeId !== modeId) return false;
    }

    if (matchCat && matchCat === modeId) return true;

    if (targetModeTitle) {
      const tLower = targetModeTitle.toLowerCase().trim();
      if (matchSection === tLower || matchMode === tLower || matchTitle.includes(tLower)) return true;
    }

    if (modeId === 'cs_headshot' || modeId.includes('headshot')) {
      return matchSection.includes('headshot') || matchMode.includes('headshot') || matchTitle.includes('headshot') || matchCat.includes('headshot');
    }
    if (modeId === 'free_match' || modeId === 'free') {
      return matchSection.includes('free') || matchMode.includes('free') || matchTitle.includes('free') || match.entryFee === 0;
    }
    if (modeId === 'br_solo') {
      return (matchSection.includes('battle') || !matchSection || matchSection === 'general') && (matchMode === 'solo' || matchTitle.includes('solo'));
    }
    if (modeId === 'br_duo') {
      return (matchSection.includes('battle') || !matchSection || matchSection === 'general') && (matchMode === 'duo' || matchTitle.includes('duo'));
    }
    if (modeId === 'br_squad') {
      return (matchSection.includes('battle') || !matchSection || matchSection === 'general') && (matchMode === 'squad' || matchTitle.includes('squad'));
    }
    if (modeId === 'cs_solo') {
      return matchSection.includes('clash') && (matchMode === 'solo' || matchTitle.includes('solo'));
    }
    if (modeId === 'cs_duo') {
      return matchSection.includes('clash') && (matchMode === 'duo' || matchTitle.includes('duo'));
    }
    if (modeId === 'lone_wolf_solo') {
      return matchSection.includes('lone') && (matchMode === 'solo' || matchTitle.includes('solo'));
    }
    if (modeId === 'lone_wolf_duo') {
      return matchSection.includes('lone') && (matchMode === 'duo' || matchTitle.includes('duo'));
    }

    const modeKeywords = modeId.replace(/[_-]/g, ' ').trim();
    const combined = `${matchTitle} ${matchSection} ${matchMode} ${matchCat}`.replace(/[_-]/g, ' ');
    if (modeKeywords && combined.includes(modeKeywords)) return true;

    if (targetModeCategory) {
      const catLower = targetModeCategory.toLowerCase().trim();
      if (catLower && matchSection === catLower) return true;
    }

    return false;
  }

  async function revokeHostRecord(
    hostUserId: string,
    hostData: Record<string, any> | null,
    reason: 'admin_removed' | 'mode_deactivated' | 'mode_deleted',
    actorUid: string,
    actorEmail: string,
    rawToken?: string
  ): Promise<void> {
    const nowTimestamp = FieldValue.serverTimestamp();

    await fsMergeDoc(
      'hosts',
      hostUserId,
      {
        assignmentStatus: 'removed',
        status: 'inactive',
        revocationReason: reason,
        removedAt: nowTimestamp,
        removedByAdminId: actorUid,
        removedByAdminEmail: actorEmail,
        updatedAt: nowTimestamp,
      },
      rawToken
    );

    await fsMergeDoc(
      'users',
      hostUserId,
      {
        isHost: false,
        updatedAt: nowTimestamp,
      },
      rawToken,
      ['hostId', 'hostModeId', 'hostModeDocId', 'hostModeTitle', 'hostMatchId']
    );

    await fsAddDoc(
      'hostLogs',
      {
        hostId: hostUserId,
        hostEmail: hostData?.hostEmail || '',
        hostName: hostData?.hostName || 'Host',
        modeId: hostData?.modeId || '',
        modeDocId: hostData?.modeDocId || '',
        modeTitle: hostData?.modeTitle || '',
        matchId: 'MODE_REVOCATION',
        matchTitle: `Mode: ${hostData?.modeTitle || hostData?.modeId || 'All'}`,
        action: reason === 'admin_removed' ? 'removed_from_host' : 'mode_revoked_host',
        details: {
          modeId: hostData?.modeId || '',
          modeDocId: hostData?.modeDocId || '',
          reason,
          removedByAdminId: actorUid,
          removedByAdminEmail: actorEmail,
        },
        timestamp: nowTimestamp,
      },
      rawToken
    );
  }

  // 1. Admin: Assign Dynamic Game Mode Host Role (Does NOT touch Home Screen Live Matches)
  serverApp.post("/api/admin/assign-host", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser || !authUser.isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admin privileges required" });
      }

      const { hostUserId, modeId, modeDocId, gameId } = req.body;
      if (!hostUserId || (!modeId && !modeDocId)) {
        return res.status(400).json({ success: false, error: "hostUserId and modeId/modeDocId are required" });
      }

      // Verify target player exists & is not banned
      const userData = await fsGetDoc('users', hostUserId, authUser.rawToken);
      if (!userData) {
        return res.status(404).json({ success: false, error: "Target player account does not exist" });
      }
      if (userData.isBanned) {
        return res.status(400).json({ success: false, error: "Cannot assign host role: Player account is banned" });
      }

      // Verify the mode exists and is ACTIVE in the canonical Firestore gameModes collection
      const allModes = await fsListCollection('gameModes', authUser.rawToken);
      const liveMode = findLiveModeDoc(allModes, modeId, modeDocId);
      if (!liveMode || !liveMode.isActive) {
        return res.status(400).json({
          success: false,
          error: "Selected game mode does not exist or is currently inactive on the Home Screen."
        });
      }

      const nowTs = FieldValue.serverTimestamp();
      const assignmentData = {
        id: hostUserId,
        userId: hostUserId,
        hostUserId: hostUserId,
        hostEmail: userData.email || '',
        hostName: userData.username || 'Host',
        modeId: liveMode.id,
        modeDocId: liveMode.docId,
        modeTitle: liveMode.title,
        gameId: liveMode.gameId || gameId || 'freefire',
        assignedByAdminId: authUser.uid,
        assignedByAdminEmail: authUser.email,
        assignedAt: nowTs,
        assignmentStatus: 'active',
        status: 'active',
        permittedCategories: [liveMode.id, liveMode.docId],
        updatedAt: nowTs
      };

      await fsMergeDoc('hosts', hostUserId, assignmentData, authUser.rawToken, ['revocationReason', 'removedAt', 'removedByAdminId', 'removedByAdminEmail']);

      // Update player profile (never grants admin privileges, never touches wallet or matches)
      await fsMergeDoc(
        'users',
        hostUserId,
        {
          isHost: true,
          hostId: hostUserId,
          hostModeId: liveMode.id,
          hostModeDocId: liveMode.docId,
          hostModeTitle: liveMode.title,
          updatedAt: nowTs
        },
        authUser.rawToken
      );

      // Immutable audit log
      await fsAddDoc(
        'hostLogs',
        {
          hostId: hostUserId,
          hostEmail: userData.email || '',
          hostName: userData.username || 'Host',
          modeId: liveMode.id,
          modeDocId: liveMode.docId,
          modeTitle: liveMode.title,
          matchId: 'MODE_ASSIGNMENT',
          matchTitle: `Mode: ${liveMode.title}`,
          action: 'assigned_as_host',
          details: {
            modeId: liveMode.id,
            modeDocId: liveMode.docId,
            modeTitle: liveMode.title,
            assignedByAdminId: authUser.uid,
            assignedByAdminEmail: authUser.email
          },
          timestamp: nowTs
        },
        authUser.rawToken
      );

      return res.json({
        success: true,
        message: `Successfully assigned ${userData.username} as host for mode "${liveMode.title}"`,
        assignment: {
          ...assignmentData,
          assignedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
      });
    } catch (err: any) {
      console.error("[Assign Host Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. Admin: Revoke / Remove Host Role
  serverApp.post("/api/admin/remove-host", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser || !authUser.isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admin privileges required" });
      }

      const { hostUserId } = req.body;
      if (!hostUserId) {
        return res.status(400).json({ success: false, error: "hostUserId is required" });
      }

      const hostData = await fsGetDoc('hosts', hostUserId, authUser.rawToken);
      await revokeHostRecord(hostUserId, hostData, 'admin_removed', authUser.uid, authUser.email, authUser.rawToken);

      return res.json({ success: true, message: "Host permissions successfully revoked" });
    } catch (err: any) {
      console.error("[Remove Host Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2B. Admin: Revoke All Active Hosts Assigned to a Deleted or Deactivated Mode
  serverApp.post("/api/admin/modes/revoke-hosts", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser || !authUser.isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admin privileges required" });
      }

      const { modeId, modeDocId, reason } = req.body;
      if (!modeId && !modeDocId) {
        return res.status(400).json({ success: false, error: "modeId or modeDocId is required" });
      }

      const targetDocLower = String(modeDocId || '').toLowerCase().trim();
      const targetSlug = normalizeServerModeId(modeId);
      const revokeReason: 'mode_deactivated' | 'mode_deleted' =
        reason === 'mode_deactivated' ? 'mode_deactivated' : 'mode_deleted';

      const allHosts = await fsListCollection('hosts', authUser.rawToken);
      let revokedCount = 0;

      for (const h of allHosts) {
        if (h.data.assignmentStatus !== 'active') continue;
        const hDoc = String(h.data.modeDocId || '').toLowerCase().trim();
        const hSlug = normalizeServerModeId(h.data.modeId);
        const matchesMode =
          (targetDocLower && hDoc && hDoc === targetDocLower) ||
          (targetSlug && hSlug && hSlug === targetSlug);

        if (matchesMode) {
          await revokeHostRecord(h.id, h.data, revokeReason, authUser.uid, authUser.email, authUser.rawToken);
          revokedCount += 1;
        }
      }

      return res.json({
        success: true,
        revokedCount,
        message: revokedCount > 0
          ? `Revoked ${revokedCount} active host assignment(s) for removed/deactivated mode.`
          : 'No active host assignments required revocation.'
      });
    } catch (err: any) {
      console.error("[Mode Revoke Hosts Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. Host: Fetch Active Assignment (Live-Synced with Home Screen Modes) and Eligible Matches
  serverApp.get("/api/host/assignment", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }

      const userData = await fsGetDoc('users', authUser.uid, authUser.rawToken);
      if (userData?.isBanned) {
        return res.json({
          success: true,
          hasActiveAssignment: false,
          revokedMessage: "Your account is currently suspended and cannot access host tools."
        });
      }

      const hostData = await fsGetDoc('hosts', authUser.uid, authUser.rawToken);
      if (!hostData || hostData.assignmentStatus !== 'active') {
        const revokedMsg =
          hostData?.revocationReason === 'mode_deleted'
            ? "Your assigned game mode was removed by an administrator. Host access has been revoked."
            : hostData?.revocationReason === 'mode_deactivated'
            ? "Your assigned game mode was deactivated by an administrator. Host access has been revoked."
            : undefined;
        return res.json({ success: true, hasActiveAssignment: false, revokedMessage: revokedMsg });
      }

      // Live verify that the assigned mode STILL EXISTS and is ACTIVE on the Home Screen
      const allModes = await fsListCollection('gameModes', authUser.rawToken);
      const liveMode = findLiveModeDoc(allModes, hostData.modeId, hostData.modeDocId);
      if (!liveMode || !liveMode.isActive) {
        // Attempt server-side cleanup if Admin SDK is permitted; always deny immediately regardless
        try {
          await revokeHostRecord(
            authUser.uid,
            hostData,
            !liveMode ? 'mode_deleted' : 'mode_deactivated',
            'system_mode_sync',
            'system@smartbattle'
          );
        } catch {
          // Safe to ignore if running without Admin SDK write IAM; access is still strictly denied below
        }
        return res.json({
          success: true,
          hasActiveAssignment: false,
          revokedMessage: "Your assigned game mode is no longer active on the Home Screen. Host access has been revoked."
        });
      }

      // Sync latest live mode title & category
      const syncedAssignment = {
        ...hostData,
        modeId: liveMode.id,
        modeDocId: liveMode.docId,
        modeTitle: liveMode.title,
        gameId: liveMode.gameId,
      };

      const allMatchDocs = await fsListCollection('matches', authUser.rawToken, 300);
      const activeStatuses = new Set(['upcoming', 'ongoing', 'active', 'room_ready', 'live']);
      const eligibleMatches = allMatchDocs
        .map((m) => ({ id: m.id, ...m.data }))
        .filter((m: any) => {
          const st = String(m.status || 'upcoming').toLowerCase();
          if (st === 'completed' || !activeStatuses.has(st)) return false;
          return matchBelongsToMode(m, liveMode.id, liveMode.title, liveMode.category);
        });

      return res.json({
        success: true,
        hasActiveAssignment: true,
        assignment: syncedAssignment,
        matches: eligibleMatches
      });
    } catch (err: any) {
      console.error("[Host Assignment Fetch Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. Host: Update Room Credentials for an Eligible Match in Assigned Active Mode
  serverApp.post("/api/host/update-room", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }

      const { matchId, roomId, roomPassword, roomReleaseTime } = req.body;
      if (!matchId || typeof matchId !== 'string') {
        return res.status(400).json({ success: false, error: "matchId is required" });
      }

      const matchData = await fsGetDoc('matches', matchId, authUser.rawToken);
      if (!matchData) {
        return res.status(404).json({ success: false, error: "Match not found" });
      }
      if (matchData.status === 'completed') {
        return res.status(400).json({ success: false, error: "Cannot update room credentials on a completed match" });
      }

      // Authorization: Verify non-banned active host + active Home Screen mode + match belongs to mode
      if (!authUser.isAdmin) {
        const userData = await fsGetDoc('users', authUser.uid, authUser.rawToken);
        if (userData?.isBanned) {
          return res.status(403).json({ success: false, error: "Unauthorized: Account is banned" });
        }

        const hostData = await fsGetDoc('hosts', authUser.uid, authUser.rawToken);
        if (!hostData || hostData.assignmentStatus !== 'active') {
          return res.status(403).json({ success: false, error: "Unauthorized: No active host permissions found" });
        }

        const allModes = await fsListCollection('gameModes', authUser.rawToken);
        const liveMode = findLiveModeDoc(allModes, hostData.modeId, hostData.modeDocId);
        if (!liveMode || !liveMode.isActive) {
          return res.status(403).json({
            success: false,
            error: "Unauthorized: Your assigned game mode has been deactivated or removed."
          });
        }

        const isPermitted = matchBelongsToMode(matchData, liveMode.id, liveMode.title, liveMode.category);
        if (!isPermitted) {
          return res.status(403).json({
            success: false,
            error: `Unauthorized: You are assigned to host mode "${liveMode.title}", but match "${matchData.title}" belongs to a different mode.`
          });
        }
      }

      const updatePayload: Record<string, any> = {
        roomId: String(roomId || '').trim(),
        roomPassword: String(roomPassword || '').trim(),
        roomReleaseTime: String(roomReleaseTime || '').trim(),
        updatedAt: FieldValue.serverTimestamp()
      };
      if (updatePayload.roomId) {
        updatePayload.status = 'room_ready';
      }

      await fsMergeDoc('matches', matchId, updatePayload, authUser.rawToken);

      await fsAddDoc(
        'hostLogs',
        {
          hostId: authUser.uid,
          hostEmail: authUser.email,
          hostName: authUser.email,
          matchId: matchId,
          matchTitle: matchData.title || '',
          action: 'updated_room_credentials',
          details: {
            roomId: updatePayload.roomId,
            hasPassword: Boolean(updatePayload.roomPassword),
            roomReleaseTime: updatePayload.roomReleaseTime
          },
          timestamp: FieldValue.serverTimestamp()
        },
        authUser.rawToken
      );

      return res.json({ success: true, message: "Room credentials updated successfully" });
    } catch (err: any) {
      console.error("[Host Update Room Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. Host: Submit Match Result for Admin Verification (Mode-Authorized, Cannot Self-Approve)
  serverApp.post("/api/host/submit-result", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }

      const { matchId, results, proofScreenshotUrl } = req.body;
      if (!matchId || !Array.isArray(results) || results.length === 0) {
        return res.status(400).json({ success: false, error: "matchId and results array are required" });
      }

      const matchData = await fsGetDoc('matches', matchId, authUser.rawToken);
      if (!matchData) {
        return res.status(404).json({ success: false, error: "Match not found" });
      }
      if (matchData.status === 'completed') {
        return res.status(400).json({ success: false, error: "Match has already been declared and completed" });
      }

      // Authorization: Verify non-banned active host + active Home Screen mode + match belongs to mode
      if (!authUser.isAdmin) {
        const userData = await fsGetDoc('users', authUser.uid, authUser.rawToken);
        if (userData?.isBanned) {
          return res.status(403).json({ success: false, error: "Unauthorized: Account is banned" });
        }

        const hostData = await fsGetDoc('hosts', authUser.uid, authUser.rawToken);
        if (!hostData || hostData.assignmentStatus !== 'active') {
          return res.status(403).json({ success: false, error: "Unauthorized: No active host permissions found" });
        }

        const allModes = await fsListCollection('gameModes', authUser.rawToken);
        const liveMode = findLiveModeDoc(allModes, hostData.modeId, hostData.modeDocId);
        if (!liveMode || !liveMode.isActive) {
          return res.status(403).json({
            success: false,
            error: "Unauthorized: Your assigned game mode has been deactivated or removed."
          });
        }

        const isPermitted = matchBelongsToMode(matchData, liveMode.id, liveMode.title, liveMode.category);
        if (!isPermitted) {
          return res.status(403).json({
            success: false,
            error: `Unauthorized: You can only submit results for matches belonging to your assigned mode (${liveMode.title})`
          });
        }
      }

      const submissionData = {
        matchId,
        matchTitle: matchData.title || '',
        matchCategory: matchData.category || matchData.section || '',
        submittedByHostId: authUser.uid,
        submittedByHostEmail: authUser.email,
        submittedAt: FieldValue.serverTimestamp(),
        status: 'pending_review',
        results: results,
        proofScreenshotUrl: proofScreenshotUrl || null
      };

      await fsMergeDoc('pendingResults', matchId, submissionData, authUser.rawToken);

      await fsAddDoc(
        'hostLogs',
        {
          hostId: authUser.uid,
          hostEmail: authUser.email,
          hostName: authUser.email,
          matchId: matchId,
          matchTitle: matchData.title || '',
          action: 'submitted_match_result',
          details: {
            playerCount: results.length,
            timestamp: new Date().toISOString()
          },
          timestamp: FieldValue.serverTimestamp()
        },
        authUser.rawToken
      );

      return res.json({
        success: true,
        message: "Match results successfully submitted! Waiting for Admin verification and prize distribution."
      });
    } catch (err: any) {
      console.error("[Host Submit Result Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. Admin: List Pending Results
  serverApp.get("/api/admin/pending-results", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser || !authUser.isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admin privileges required" });
      }

      const snap = await firestore.collection('pendingResults')
        .where('status', '==', 'pending_review')
        .get();

      const items = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
      return res.json({ success: true, pendingResults: items });
    } catch (err: any) {
      console.error("[Get Pending Results Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. Admin: Review, Approve & Distribute Match Results
  serverApp.post("/api/admin/review-result", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser || !authUser.isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admin privileges required" });
      }

      const { matchId, approved, rejectionReason } = req.body;
      if (!matchId) {
        return res.status(400).json({ success: false, error: "matchId is required" });
      }

      const pendingRef = firestore.collection('pendingResults').doc(matchId);
      const pendingDoc = await pendingRef.get();
      if (!pendingDoc.exists) {
        return res.status(404).json({ success: false, error: "Pending result not found" });
      }
      const pendingData = pendingDoc.data();

      if (!approved) {
        await pendingRef.update({
          status: 'rejected',
          rejectionReason: rejectionReason || 'Rejected by admin',
          reviewedByAdminId: authUser.uid,
          reviewedByAdminEmail: authUser.email,
          reviewedAt: FieldValue.serverTimestamp()
        });

        await firestore.collection('hostLogs').add({
          hostId: pendingData.submittedByHostId,
          hostEmail: pendingData.submittedByHostEmail || '',
          hostName: pendingData.submittedByHostEmail || 'Host',
          matchId: matchId,
          matchTitle: pendingData.matchTitle || '',
          action: 'match_result_rejected',
          details: { rejectionReason, reviewedBy: authUser.email },
          timestamp: FieldValue.serverTimestamp()
        });

        return res.json({ success: true, message: "Match result submission rejected" });
      }

      // Approved: Run batch to update match, wallets, stats, and create win transactions
      const matchRef = firestore.collection('matches').doc(matchId);
      const batch = firestore.batch();

      batch.update(matchRef, {
        status: 'completed',
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      const resultRef = firestore.collection('matchResults').doc(matchId);
      batch.set(resultRef, {
        matchId,
        matchTitle: pendingData.matchTitle || '',
        results: pendingData.results || [],
        proofScreenshotUrl: pendingData.proofScreenshotUrl || null,
        submittedByHostId: pendingData.submittedByHostId,
        submittedByHostEmail: pendingData.submittedByHostEmail,
        approvedByAdminId: authUser.uid,
        approvedByAdminEmail: authUser.email,
        status: 'approved',
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      batch.update(pendingRef, {
        status: 'approved',
        reviewedByAdminId: authUser.uid,
        reviewedByAdminEmail: authUser.email,
        reviewedAt: FieldValue.serverTimestamp()
      });

      // Distribute rewards to players
      if (Array.isArray(pendingData.results)) {
        for (const playerResult of pendingData.results) {
          const pUserId = playerResult.userId;
          if (!pUserId) continue;

          const pWinnings = Number(playerResult.winnings) || 0;
          const pKills = Number(playerResult.kills) || 0;
          const pRank = Number(playerResult.rank) || 0;

          const userRef = firestore.collection('users').doc(pUserId);
          const userUpdates: any = {
            'stats.matchesPlayed': FieldValue.increment(1),
            'stats.totalKills': FieldValue.increment(pKills)
          };

          if (pRank === 1) {
            userUpdates['stats.totalWins'] = FieldValue.increment(1);
          }

          if (pWinnings > 0) {
            userUpdates['wallet.winnings'] = FieldValue.increment(pWinnings);
            userUpdates['stats.totalWinnings'] = FieldValue.increment(pWinnings);

            const transRef = firestore.collection('transactions').doc();
            batch.set(transRef, {
              userId: pUserId,
              type: 'win',
              amount: pWinnings,
              status: 'completed',
              matchId: matchId,
              title: `Match Winnings: ${pendingData.matchTitle || 'Tournament'}`,
              createdAt: FieldValue.serverTimestamp()
            });
          }

          batch.update(userRef, userUpdates);
        }
      }

      await batch.commit();

      await firestore.collection('hostLogs').add({
        hostId: pendingData.submittedByHostId,
        hostEmail: pendingData.submittedByHostEmail || '',
        hostName: pendingData.submittedByHostEmail || 'Host',
        matchId: matchId,
        matchTitle: pendingData.matchTitle || '',
        action: 'match_result_approved',
        details: {
          approvedBy: authUser.email,
          playerCount: pendingData.results?.length || 0
        },
        timestamp: FieldValue.serverTimestamp()
      });

      return res.json({
        success: true,
        message: "Match results approved! Winners credited and match marked completed."
      });
    } catch (err: any) {
      console.error("[Admin Review Result Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8. Admin: Get Host Logs Audit Trail
  serverApp.get("/api/admin/host-logs", async (req, res) => {
    try {
      const authUser = await authenticateUser(req);
      if (!authUser || !authUser.isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized" });
      }

      const snap = await firestore.collection('hostLogs')
        .orderBy('timestamp', 'desc')
        .limit(50)
        .get();

      const logs = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
      return res.json({ success: true, logs });
    } catch (err: any) {
      console.error("[Host Logs Fetch Error]", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // API Catch-all for undefined routes
  serverApp.all("/api/*", (req, res) => {
    res.status(404).json({ success: false, error: `API route ${req.method} ${req.originalUrl} not found` });
  });

  // Global error handler for API routes
  serverApp.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith("/api/")) {
      console.error(`[API Error] ${req.method} ${req.path}:`, err);
      return res.status(500).json({ 
        success: false, 
        error: "Internal Server Error", 
        message: err.message 
      });
    }
    next(err);
  });

  // Serve static assets reliably with HTTP cache headers for mobile browsers & Android WebView
  const staticCacheOpts = { maxAge: "1d", etag: true, lastModified: true };
  serverApp.use("/images", express.static(path.join(process.cwd(), "public/images"), staticCacheOpts));
  serverApp.use("/assets", express.static(path.join(process.cwd(), "public/assets"), staticCacheOpts));
  serverApp.use("/src/assets", express.static(path.join(process.cwd(), "src/assets"), staticCacheOpts));
  serverApp.use("/uploads", express.static(path.join(process.cwd(), "public/uploads"), staticCacheOpts));

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    serverApp.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    serverApp.use(express.static(distPath));
    serverApp.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  serverApp.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
