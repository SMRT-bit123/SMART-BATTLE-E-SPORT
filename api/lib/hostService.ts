import axios from "axios";
import { getFirebaseAdmin } from "./firebase-admin.js";

const ADMIN_EMAILS = [
  "mahendrathakur9009@gmail.com",
  "qupagaming@gmail.com",
  "mahendrar9009@gmail.com",
  "ankushsharma3948@gmail.com",
];

const ADMIN_UIDS = ["XoXyXcnrlzOaMIKKolXnU3mT9xn1"];

interface AuthenticatedUser {
  uid: string;
  email: string;
  isAdmin: boolean;
  rawToken: string;
}

function sendJson(res: any, statusCode: number, payload: Record<string, any>) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.status(statusCode).json(payload);
}

function sendError(res: any, statusCode: number, message: string) {
  return sendJson(res, statusCode, {
    success: false,
    message,
    error: message,
  });
}

function applyApiHeaders(req: any, res: any, allowedMethod: "GET" | "POST"): boolean {
  const origin = req.headers?.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", `${allowedMethod}, OPTIONS`);
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method === "OPTIONS") {
    res.status(200).end();
    return false;
  }

  if (req.method !== allowedMethod) {
    sendError(res, 405, `Method ${req.method || "UNKNOWN"} not allowed. Expected ${allowedMethod}.`);
    return false;
  }

  return true;
}

function parseRequestBody(req: any): Record<string, any> {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return typeof req.body === "object" ? req.body : {};
}

// ==========================================
// RESILIENT FIRESTORE HELPERS
// Uses Admin SDK when IAM credentials are available; falls back cleanly to
// authenticated Firestore REST API with the caller's verified Firebase ID token.
// ==========================================
function getRestBase(projectId: string, databaseId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

function isAdminIamDenied(err: any): boolean {
  const msg = String(err?.message || "");
  return (
    err?.code === 7 ||
    err?.code === "app/invalid-credential" ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("Could not load the default credentials") ||
    msg.includes("Unable to detect a Project Id") ||
    msg.includes("ENOTFOUND metadata.google.internal") ||
    msg.includes("metadata")
  );
}

function isServerTimestampSentinel(val: any): boolean {
  if (!val || typeof val !== "object") return false;
  const ctorName = val.constructor?.name || "";
  if (ctorName.includes("ServerTimestamp") || ctorName.includes("Timestamp")) return true;
  // FieldValue.serverTimestamp() is a class instance with no enumerable own keys
  return Object.keys(val).length === 0 && !(val instanceof Date) && !Array.isArray(val);
}

function toRestValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (isServerTimestampSentinel(val)) return { timestampValue: new Date().toISOString() };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toRestValue) } };
  if (typeof val === "object") {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toRestValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromRestValue(v: any): any {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("stringValue" in v) return String(v.stringValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue?.values || []).map(fromRestValue);
  if ("mapValue" in v) {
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
  const name: string = docObj?.name || "";
  const id = name.split("/").pop() || "";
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
  const { db, projectId, databaseId } = getFirebaseAdmin();
  if (db) {
    try {
      const snap = await db.collection(col).doc(docId).get();
      return snap.exists ? { ...snap.data(), _docId: snap.id } : null;
    } catch (err: any) {
      if (!isAdminIamDenied(err) || !rawToken) throw err;
    }
  }
  if (!rawToken) throw new Error("Database service requires authenticated user token");

  try {
    const resp = await axios.get(`${getRestBase(projectId, databaseId)}/${col}/${encodeURIComponent(docId)}`, {
      headers: { Authorization: `Bearer ${rawToken}` },
      timeout: 10000,
    });
    const parsed = fromRestDoc(resp.data);
    return { ...parsed.data, _docId: parsed.id };
  } catch (restErr: any) {
    if (restErr?.response?.status === 404) return null;
    const detail = restErr?.response?.data?.error?.message || restErr?.message || "Firestore read failed";
    throw new Error(detail);
  }
}

async function fsListCollection(
  col: string,
  rawToken?: string,
  pageSize = 200
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const { db, projectId, databaseId } = getFirebaseAdmin();
  if (db) {
    try {
      const snap = await db.collection(col).limit(pageSize).get();
      return snap.docs.map((d: any) => ({ id: d.id, data: d.data() }));
    } catch (err: any) {
      if (!isAdminIamDenied(err) || !rawToken) throw err;
    }
  }
  if (!rawToken) throw new Error("Database service requires authenticated user token");

  try {
    const resp = await axios.get(`${getRestBase(projectId, databaseId)}/${col}?pageSize=${pageSize}`, {
      headers: { Authorization: `Bearer ${rawToken}` },
      timeout: 10000,
    });
    const docs = resp.data?.documents || [];
    return docs.map(fromRestDoc);
  } catch (restErr: any) {
    const detail = restErr?.response?.data?.error?.message || restErr?.message || "Firestore list failed";
    throw new Error(detail);
  }
}

async function fsMergeDoc(
  col: string,
  docId: string,
  payload: Record<string, any>,
  rawToken?: string,
  deleteKeys: string[] = []
): Promise<void> {
  const { db, projectId, databaseId, FieldValue } = getFirebaseAdmin();
  if (db) {
    try {
      const adminPayload: Record<string, any> = { ...payload };
      for (const key of deleteKeys) {
        adminPayload[key] = FieldValue.delete();
      }
      await db.collection(col).doc(docId).set(adminPayload, { merge: true });
      return;
    } catch (err: any) {
      if (!isAdminIamDenied(err) || !rawToken) throw err;
    }
  }
  if (!rawToken) throw new Error("Database service requires authenticated user token");

  const restPayload: Record<string, any> = {};
  const fieldPaths: string[] = [];
  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined) continue;
    restPayload[k] = v;
    fieldPaths.push(k);
  }
  for (const k of deleteKeys) {
    if (!fieldPaths.includes(k)) fieldPaths.push(k);
  }

  const maskParams = fieldPaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join("&");
  try {
    await axios.patch(
      `${getRestBase(projectId, databaseId)}/${col}/${encodeURIComponent(docId)}?${maskParams}`,
      { fields: toRestFields(restPayload) },
      { headers: { Authorization: `Bearer ${rawToken}` }, timeout: 10000 }
    );
  } catch (restErr: any) {
    const detail = restErr?.response?.data?.error?.message || restErr?.message || "Firestore write failed";
    throw new Error(detail);
  }
}

async function fsAddDoc(col: string, payload: Record<string, any>, rawToken?: string): Promise<void> {
  const { db, projectId, databaseId } = getFirebaseAdmin();
  if (db) {
    try {
      await db.collection(col).add(payload);
      return;
    } catch (err: any) {
      if (!isAdminIamDenied(err) || !rawToken) throw err;
    }
  }
  if (!rawToken) throw new Error("Database service requires authenticated user token");

  try {
    await axios.post(
      `${getRestBase(projectId, databaseId)}/${col}`,
      { fields: toRestFields(payload) },
      { headers: { Authorization: `Bearer ${rawToken}` }, timeout: 10000 }
    );
  } catch (restErr: any) {
    const detail = restErr?.response?.data?.error?.message || restErr?.message || "Firestore insert failed";
    throw new Error(detail);
  }
}

// Strict Firebase ID token verification (never decodes unsigned JWTs)
async function authenticateUser(req: any): Promise<AuthenticatedUser | null> {
  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  const body = parseRequestBody(req);
  const token =
    typeof authHeader === "string" && authHeader.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length).trim()
      : String(body.idToken || req.query?.idToken || "").trim();

  if (!token) return null;

  const { auth } = getFirebaseAdmin();
  if (!auth) {
    console.error("[Auth] Firebase Admin Auth not initialized");
    return null;
  }

  try {
    const decoded = await auth.verifyIdToken(token);
    const uid = decoded?.uid;
    const email = String(decoded?.email || "").toLowerCase().trim();
    if (!uid) return null;

    let isAdmin = ADMIN_EMAILS.includes(email) || ADMIN_UIDS.includes(uid);
    if (!isAdmin) {
      try {
        const adminDoc = await fsGetDoc("admins", uid, token);
        if (adminDoc) isAdmin = true;
      } catch {
        // Ignore if non-admin lacks read access on admins collection
      }
    }

    return { uid, email, isAdmin, rawToken: token };
  } catch (err: any) {
    console.warn("[Auth] Invalid or expired Firebase ID token rejected:", err?.code || err?.message);
    return null;
  }
}

// ==========================================
// MODE MATCHING HELPERS
// ==========================================
function normalizeServerModeId(id?: string): string {
  if (!id) return "";
  return String(id)
    .toLowerCase()
    .trim()
    .replace(/^(freefire|bgmi|codm|pubg)_/, "");
}

function findLiveModeDoc(
  modes: Array<{ id: string; data: Record<string, any> }>,
  modeId?: string,
  modeDocId?: string
): { docId: string; id: string; title: string; category: string; gameId: string; isActive: boolean } | null {
  const targetDoc = String(modeDocId || "").toLowerCase().trim();
  const targetSlug = normalizeServerModeId(modeId);

  for (const entry of modes) {
    const d = entry.data || {};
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
        category: d.category || d.subtitle || "",
        gameId: d.gameId || "freefire",
        isActive: d.isActive !== false,
      };
    }
  }
  return null;
}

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
  const matchSection = String(match.section || "").toLowerCase().trim();
  const matchMode = String(match.mode || "").toLowerCase().trim();
  const matchTitle = String(match.title || "").toLowerCase().trim();

  if (matchModeId) {
    return matchModeId === modeId;
  }
  if (matchCat && matchCat === modeId) return true;

  if (targetModeTitle) {
    const tLower = targetModeTitle.toLowerCase().trim();
    if (matchSection === tLower || matchMode === tLower || matchTitle.includes(tLower)) return true;
  }

  if (modeId === "cs_headshot" || modeId.includes("headshot")) {
    return (
      matchSection.includes("headshot") ||
      matchMode.includes("headshot") ||
      matchTitle.includes("headshot") ||
      matchCat.includes("headshot")
    );
  }
  if (modeId === "free_match" || modeId === "free") {
    return (
      matchSection.includes("free") ||
      matchMode.includes("free") ||
      matchTitle.includes("free") ||
      match.entryFee === 0
    );
  }
  if (modeId === "br_solo") {
    return (matchSection.includes("battle") || !matchSection || matchSection === "general") && (matchMode === "solo" || matchTitle.includes("solo"));
  }
  if (modeId === "br_duo") {
    return (matchSection.includes("battle") || !matchSection || matchSection === "general") && (matchMode === "duo" || matchTitle.includes("duo"));
  }
  if (modeId === "br_squad") {
    return (matchSection.includes("battle") || !matchSection || matchSection === "general") && (matchMode === "squad" || matchTitle.includes("squad"));
  }
  if (modeId === "cs_solo") {
    return matchSection.includes("clash") && (matchMode === "solo" || matchTitle.includes("solo"));
  }
  if (modeId === "cs_duo") {
    return matchSection.includes("clash") && (matchMode === "duo" || matchTitle.includes("duo"));
  }
  if (modeId === "lone_wolf_solo") {
    return matchSection.includes("lone") && (matchMode === "solo" || matchTitle.includes("solo"));
  }
  if (modeId === "lone_wolf_duo") {
    return matchSection.includes("lone") && (matchMode === "duo" || matchTitle.includes("duo"));
  }

  const modeKeywords = modeId.replace(/[_-]/g, " ").trim();
  const combined = `${matchTitle} ${matchSection} ${matchMode} ${matchCat}`.replace(/[_-]/g, " ");
  if (modeKeywords.length >= 3 && combined.includes(modeKeywords)) return true;

  if (targetModeCategory) {
    const catLower = targetModeCategory.toLowerCase().trim();
    if (catLower && matchSection === catLower) return true;
  }

  return false;
}

async function revokeHostRecord(
  hostUserId: string,
  hostData: Record<string, any> | null,
  reason: "admin_removed" | "mode_deactivated" | "mode_deleted",
  actorUid: string,
  actorEmail: string,
  rawToken?: string
): Promise<void> {
  const { FieldValue } = getFirebaseAdmin();
  const nowTimestamp = FieldValue.serverTimestamp();

  await fsMergeDoc(
    "hosts",
    hostUserId,
    {
      assignmentStatus: "removed",
      status: "inactive",
      revocationReason: reason,
      removedAt: nowTimestamp,
      removedByAdminId: actorUid,
      removedByAdminEmail: actorEmail,
      updatedAt: nowTimestamp,
    },
    rawToken
  );

  await fsMergeDoc(
    "users",
    hostUserId,
    {
      isHost: false,
      updatedAt: nowTimestamp,
    },
    rawToken,
    ["hostId", "hostModeId", "hostModeDocId", "hostModeTitle", "hostMatchId"]
  );

  await fsAddDoc(
    "hostLogs",
    {
      hostId: hostUserId,
      hostEmail: hostData?.hostEmail || "",
      hostName: hostData?.hostName || "Host",
      modeId: hostData?.modeId || "",
      modeDocId: hostData?.modeDocId || "",
      modeTitle: hostData?.modeTitle || "",
      matchId: "MODE_REVOCATION",
      matchTitle: `Mode: ${hostData?.modeTitle || hostData?.modeId || "All"}`,
      action: reason === "admin_removed" ? "removed_from_host" : "mode_revoked_host",
      details: {
        modeId: hostData?.modeId || "",
        modeDocId: hostData?.modeDocId || "",
        reason,
        removedByAdminId: actorUid,
        removedByAdminEmail: actorEmail,
      },
      timestamp: nowTimestamp,
    },
    rawToken
  );
}

// ==========================================
// 1. POST /api/admin/assign-host
// ==========================================
export async function handleAssignHost(req: any, res: any) {
  if (!applyApiHeaders(req, res, "POST")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required. Please sign in again.");
    }
    if (!authUser.isAdmin) {
      return sendError(res, 403, "Unauthorized: Admin privileges required");
    }

    const body = parseRequestBody(req);
    const hostUserId = typeof body.hostUserId === "string" ? body.hostUserId.trim() : "";
    const modeId = typeof body.modeId === "string" ? body.modeId.trim() : "";
    const modeDocId = typeof body.modeDocId === "string" ? body.modeDocId.trim() : "";
    const gameId = typeof body.gameId === "string" ? body.gameId.trim() : "";

    if (!hostUserId || (!modeId && !modeDocId)) {
      return sendError(res, 400, "Target player ID and an active game mode are required.");
    }

    const userData = await fsGetDoc("users", hostUserId, authUser.rawToken);
    if (!userData) {
      return sendError(res, 404, "Target player account does not exist.");
    }
    if (userData.isBanned) {
      return sendError(res, 400, "Cannot assign host role: Player account is banned.");
    }

    const allModes = await fsListCollection("gameModes", authUser.rawToken);
    const liveMode = findLiveModeDoc(allModes, modeId, modeDocId);
    if (!liveMode || !liveMode.isActive) {
      return sendError(
        res,
        400,
        "Selected game mode does not exist or is currently inactive on the Home Screen."
      );
    }

    const { FieldValue } = getFirebaseAdmin();
    const nowTs = FieldValue.serverTimestamp();

    const assignmentData = {
      id: hostUserId,
      userId: hostUserId,
      hostUserId,
      hostEmail: userData.email || "",
      hostName: userData.username || "Host",
      modeId: liveMode.id,
      modeDocId: liveMode.docId,
      modeTitle: liveMode.title,
      gameId: liveMode.gameId || gameId || "freefire",
      assignedByAdminId: authUser.uid,
      assignedByAdminEmail: authUser.email,
      assignedAt: nowTs,
      assignmentStatus: "active",
      status: "active",
      permittedCategories: [liveMode.id, liveMode.docId],
      updatedAt: nowTs,
    };

    await fsMergeDoc("hosts", hostUserId, assignmentData, authUser.rawToken, [
      "revocationReason",
      "removedAt",
      "removedByAdminId",
      "removedByAdminEmail",
    ]);

    await fsMergeDoc(
      "users",
      hostUserId,
      {
        isHost: true,
        hostId: hostUserId,
        hostModeId: liveMode.id,
        hostModeDocId: liveMode.docId,
        hostModeTitle: liveMode.title,
        updatedAt: nowTs,
      },
      authUser.rawToken
    );

    await fsAddDoc(
      "hostLogs",
      {
        hostId: hostUserId,
        hostEmail: userData.email || "",
        hostName: userData.username || "Host",
        modeId: liveMode.id,
        modeDocId: liveMode.docId,
        modeTitle: liveMode.title,
        matchId: "MODE_ASSIGNMENT",
        matchTitle: `Mode: ${liveMode.title}`,
        action: "assigned_as_host",
        details: {
          modeId: liveMode.id,
          modeDocId: liveMode.docId,
          modeTitle: liveMode.title,
          assignedByAdminId: authUser.uid,
          assignedByAdminEmail: authUser.email,
        },
        timestamp: nowTs,
      },
      authUser.rawToken
    );

    return sendJson(res, 200, {
      success: true,
      message: `Successfully assigned ${userData.username || "Player"} as host for mode "${liveMode.title}".`,
      assignment: {
        ...assignmentData,
        assignedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });
  } catch (err: any) {
    console.error("[Assign Host Error]", err?.message || err);
    return sendError(res, 500, "Failed to assign host. Please try again.");
  }
}

// ==========================================
// 2. POST /api/admin/remove-host
// ==========================================
export async function handleRemoveHost(req: any, res: any) {
  if (!applyApiHeaders(req, res, "POST")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required. Please sign in again.");
    }
    if (!authUser.isAdmin) {
      return sendError(res, 403, "Unauthorized: Admin privileges required");
    }

    const body = parseRequestBody(req);
    const hostUserId = typeof body.hostUserId === "string" ? body.hostUserId.trim() : "";
    if (!hostUserId) {
      return sendError(res, 400, "hostUserId is required.");
    }

    const hostData = await fsGetDoc("hosts", hostUserId, authUser.rawToken);
    await revokeHostRecord(hostUserId, hostData, "admin_removed", authUser.uid, authUser.email, authUser.rawToken);

    return sendJson(res, 200, {
      success: true,
      message: "Host permissions successfully revoked.",
    });
  } catch (err: any) {
    console.error("[Remove Host Error]", err?.message || err);
    return sendError(res, 500, "Failed to revoke host permissions. Please try again.");
  }
}

// ==========================================
// 3. POST /api/admin/modes/revoke-hosts
// ==========================================
export async function handleRevokeModeHosts(req: any, res: any) {
  if (!applyApiHeaders(req, res, "POST")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required. Please sign in again.");
    }
    if (!authUser.isAdmin) {
      return sendError(res, 403, "Unauthorized: Admin privileges required");
    }

    const body = parseRequestBody(req);
    const modeId = typeof body.modeId === "string" ? body.modeId.trim() : "";
    const modeDocId = typeof body.modeDocId === "string" ? body.modeDocId.trim() : "";
    const reason = body.reason;

    if (!modeId && !modeDocId) {
      return sendError(res, 400, "modeId or modeDocId is required.");
    }

    const targetDocLower = modeDocId.toLowerCase();
    const targetSlug = normalizeServerModeId(modeId);
    const revokeReason: "mode_deactivated" | "mode_deleted" =
      reason === "mode_deactivated" ? "mode_deactivated" : "mode_deleted";

    const allHosts = await fsListCollection("hosts", authUser.rawToken);
    let revokedCount = 0;

    for (const h of allHosts) {
      if (h.data?.assignmentStatus !== "active") continue;
      const hDoc = String(h.data.modeDocId || "").toLowerCase().trim();
      const hSlug = normalizeServerModeId(h.data.modeId);
      const matchesMode =
        (targetDocLower && hDoc && hDoc === targetDocLower) ||
        (targetSlug && hSlug && hSlug === targetSlug);

      if (matchesMode) {
        await revokeHostRecord(h.id, h.data, revokeReason, authUser.uid, authUser.email, authUser.rawToken);
        revokedCount += 1;
      }
    }

    return sendJson(res, 200, {
      success: true,
      revokedCount,
      message:
        revokedCount > 0
          ? `Revoked ${revokedCount} active host assignment(s) for removed/deactivated mode.`
          : "No active host assignments required revocation.",
    });
  } catch (err: any) {
    console.error("[Mode Revoke Hosts Error]", err?.message || err);
    return sendError(res, 500, "Failed to revoke hosts for this game mode.");
  }
}

// ==========================================
// 4. GET /api/host/assignment
// ==========================================
export async function handleGetHostAssignment(req: any, res: any) {
  if (!applyApiHeaders(req, res, "GET")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required");
    }

    const userData = await fsGetDoc("users", authUser.uid, authUser.rawToken);
    if (userData?.isBanned) {
      return sendJson(res, 200, {
        success: true,
        hasActiveAssignment: false,
        revokedMessage: "Your account is currently suspended and cannot access host tools.",
      });
    }

    const hostData = await fsGetDoc("hosts", authUser.uid, authUser.rawToken);
    if (!hostData || hostData.assignmentStatus !== "active") {
      const revokedMsg =
        hostData?.revocationReason === "mode_deleted"
          ? "Your assigned game mode was removed by an administrator. Host access has been revoked."
          : hostData?.revocationReason === "mode_deactivated"
          ? "Your assigned game mode was deactivated by an administrator. Host access has been revoked."
          : undefined;
      return sendJson(res, 200, {
        success: true,
        hasActiveAssignment: false,
        revokedMessage: revokedMsg,
      });
    }

    const allModes = await fsListCollection("gameModes", authUser.rawToken);
    const liveMode = findLiveModeDoc(allModes, hostData.modeId, hostData.modeDocId);
    if (!liveMode || !liveMode.isActive) {
      try {
        await revokeHostRecord(
          authUser.uid,
          hostData,
          !liveMode ? "mode_deleted" : "mode_deactivated",
          "system_mode_sync",
          "system@smartbattle"
        );
      } catch {
        // Access is still strictly denied below
      }
      return sendJson(res, 200, {
        success: true,
        hasActiveAssignment: false,
        revokedMessage: "Your assigned game mode is no longer active on the Home Screen. Host access has been revoked.",
      });
    }

    const syncedAssignment = {
      ...hostData,
      modeId: liveMode.id,
      modeDocId: liveMode.docId,
      modeTitle: liveMode.title,
      gameId: liveMode.gameId,
    };

    const allMatchDocs = await fsListCollection("matches", authUser.rawToken, 300);
    const activeStatuses = new Set(["upcoming", "ongoing", "active", "room_ready", "live"]);
    const parseMatchMsIST = (m: any): number => {
      if (typeof m?.scheduledTimestamp === "number" && Number.isFinite(m.scheduledTimestamp) && m.scheduledTimestamp > 0) {
        return m.scheduledTimestamp;
      }
      const rawCandidates = [m?.startTime, m?.time];
      for (const candidate of rawCandidates) {
        if (!candidate) continue;
        if (candidate instanceof Date && !isNaN(candidate.getTime())) return candidate.getTime();
        if (typeof candidate === "object") {
          if (typeof candidate.toDate === "function") {
            const d = candidate.toDate();
            if (d instanceof Date && !isNaN(d.getTime())) return d.getTime();
          }
          const secs =
            typeof candidate.seconds === "number"
              ? candidate.seconds
              : typeof candidate._seconds === "number"
              ? candidate._seconds
              : null;
          if (secs !== null) {
            const nanos =
              typeof candidate.nanoseconds === "number"
                ? candidate.nanoseconds
                : typeof candidate._nanoseconds === "number"
                ? candidate._nanoseconds
                : 0;
            return secs * 1000 + Math.floor(nanos / 1_000_000);
          }
        }
        if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) return candidate;
        if (typeof candidate === "string") {
          const s = candidate.trim();
          if (!s) continue;
          if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
            const p = Date.parse(s);
            if (!isNaN(p)) return p;
          }
          const isoLocal = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
          if (isoLocal) {
            const [, y, mo, da, h, mi, se] = isoLocal;
            return Date.UTC(Number(y), Number(mo) - 1, Number(da), Number(h), Number(mi), se ? Number(se) : 0) - 330 * 60 * 1000;
          }
        }
      }
      return Number.POSITIVE_INFINITY;
    };

    const eligibleMatches = allMatchDocs
      .map((m) => ({ id: m.id, ...m.data }))
      .filter((m: any) => {
        const st = String(m.status || "upcoming").toLowerCase();
        if (st === "completed" || !activeStatuses.has(st)) return false;
        return matchBelongsToMode(m, liveMode.id, liveMode.title, liveMode.category);
      })
      .sort((a: any, b: any) => {
        const ta = parseMatchMsIST(a);
        const tb = parseMatchMsIST(b);
        if (ta !== tb) return ta - tb;
        return (Number(a.matchNumber) || 0) - (Number(b.matchNumber) || 0);
      });

    return sendJson(res, 200, {
      success: true,
      hasActiveAssignment: true,
      assignment: syncedAssignment,
      matches: eligibleMatches,
    });
  } catch (err: any) {
    console.error("[Host Assignment Fetch Error]", err?.message || err);
    return sendError(res, 500, "Failed to load host assignment.");
  }
}

// ==========================================
// 5. POST /api/host/update-room
// ==========================================
export async function handleUpdateRoom(req: any, res: any) {
  if (!applyApiHeaders(req, res, "POST")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required");
    }

    const body = parseRequestBody(req);
    const matchId = typeof body.matchId === "string" ? body.matchId.trim() : "";
    const roomId = body.roomId;
    const roomPassword = body.roomPassword;
    const roomReleaseTime = body.roomReleaseTime;

    if (!matchId) {
      return sendError(res, 400, "matchId is required.");
    }

    const matchData = await fsGetDoc("matches", matchId, authUser.rawToken);
    if (!matchData) {
      return sendError(res, 404, "Match not found.");
    }
    if (matchData.status === "completed") {
      return sendError(res, 400, "Cannot update room credentials on a completed match.");
    }

    if (!authUser.isAdmin) {
      const userData = await fsGetDoc("users", authUser.uid, authUser.rawToken);
      if (userData?.isBanned) {
        return sendError(res, 403, "Unauthorized: Account is banned.");
      }

      const hostData = await fsGetDoc("hosts", authUser.uid, authUser.rawToken);
      if (!hostData || hostData.assignmentStatus !== "active") {
        return sendError(res, 403, "Unauthorized: No active host permissions found.");
      }

      const allModes = await fsListCollection("gameModes", authUser.rawToken);
      const liveMode = findLiveModeDoc(allModes, hostData.modeId, hostData.modeDocId);
      if (!liveMode || !liveMode.isActive) {
        return sendError(res, 403, "Unauthorized: Your assigned game mode has been deactivated or removed.");
      }

      const isPermitted = matchBelongsToMode(matchData, liveMode.id, liveMode.title, liveMode.category);
      if (!isPermitted) {
        return sendError(
          res,
          403,
          `Unauthorized: You are assigned to host mode "${liveMode.title}", but match "${matchData.title}" belongs to a different mode.`
        );
      }
    }

    const { FieldValue } = getFirebaseAdmin();
    const updatePayload: Record<string, any> = {
      roomId: String(roomId || "").trim(),
      roomPassword: String(roomPassword || "").trim(),
      roomReleaseTime: String(roomReleaseTime || "").trim(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (updatePayload.roomId) {
      updatePayload.status = "room_ready";
    }

    await fsMergeDoc("matches", matchId, updatePayload, authUser.rawToken);

    await fsAddDoc(
      "hostLogs",
      {
        hostId: authUser.uid,
        hostEmail: authUser.email,
        hostName: authUser.email,
        matchId,
        matchTitle: matchData.title || "",
        action: "updated_room_credentials",
        details: {
          roomId: updatePayload.roomId,
          hasPassword: Boolean(updatePayload.roomPassword),
          roomReleaseTime: updatePayload.roomReleaseTime,
        },
        timestamp: FieldValue.serverTimestamp(),
      },
      authUser.rawToken
    );

    return sendJson(res, 200, {
      success: true,
      message: "Room credentials updated successfully.",
    });
  } catch (err: any) {
    console.error("[Host Update Room Error]", err?.message || err);
    return sendError(res, 500, "Failed to update room credentials.");
  }
}

// ==========================================
// 6. POST /api/host/submit-result
// ==========================================
export async function handleSubmitResult(req: any, res: any) {
  if (!applyApiHeaders(req, res, "POST")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required");
    }

    const body = parseRequestBody(req);
    const matchId = typeof body.matchId === "string" ? body.matchId.trim() : "";
    const results = body.results;
    const proofScreenshotUrl = body.proofScreenshotUrl;

    if (!matchId || !Array.isArray(results) || results.length === 0) {
      return sendError(res, 400, "matchId and a non-empty results list are required.");
    }

    const matchData = await fsGetDoc("matches", matchId, authUser.rawToken);
    if (!matchData) {
      return sendError(res, 404, "Match not found.");
    }
    if (matchData.status === "completed") {
      return sendError(res, 400, "Match has already been declared and completed.");
    }

    if (!authUser.isAdmin) {
      const userData = await fsGetDoc("users", authUser.uid, authUser.rawToken);
      if (userData?.isBanned) {
        return sendError(res, 403, "Unauthorized: Account is banned.");
      }

      const hostData = await fsGetDoc("hosts", authUser.uid, authUser.rawToken);
      if (!hostData || hostData.assignmentStatus !== "active") {
        return sendError(res, 403, "Unauthorized: No active host permissions found.");
      }

      const allModes = await fsListCollection("gameModes", authUser.rawToken);
      const liveMode = findLiveModeDoc(allModes, hostData.modeId, hostData.modeDocId);
      if (!liveMode || !liveMode.isActive) {
        return sendError(res, 403, "Unauthorized: Your assigned game mode has been deactivated or removed.");
      }

      const isPermitted = matchBelongsToMode(matchData, liveMode.id, liveMode.title, liveMode.category);
      if (!isPermitted) {
        return sendError(
          res,
          403,
          `Unauthorized: You can only submit results for matches belonging to your assigned mode (${liveMode.title}).`
        );
      }
    }

    const { FieldValue } = getFirebaseAdmin();
    const submissionData = {
      matchId,
      matchTitle: matchData.title || "",
      matchCategory: matchData.category || matchData.section || "",
      submittedByHostId: authUser.uid,
      submittedByHostEmail: authUser.email,
      submittedAt: FieldValue.serverTimestamp(),
      status: "pending_review",
      results,
      proofScreenshotUrl: proofScreenshotUrl || null,
    };

    await fsMergeDoc("pendingResults", matchId, submissionData, authUser.rawToken);

    await fsAddDoc(
      "hostLogs",
      {
        hostId: authUser.uid,
        hostEmail: authUser.email,
        hostName: authUser.email,
        matchId,
        matchTitle: matchData.title || "",
        action: "submitted_match_result",
        details: {
          playerCount: results.length,
          timestamp: new Date().toISOString(),
        },
        timestamp: FieldValue.serverTimestamp(),
      },
      authUser.rawToken
    );

    return sendJson(res, 200, {
      success: true,
      message: "Match results successfully submitted! Waiting for Admin verification and prize distribution.",
    });
  } catch (err: any) {
    console.error("[Host Submit Result Error]", err?.message || err);
    return sendError(res, 500, "Failed to submit match results.");
  }
}

// ==========================================
// 7. GET /api/admin/pending-results
// ==========================================
export async function handleGetPendingResults(req: any, res: any) {
  if (!applyApiHeaders(req, res, "GET")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required");
    }
    if (!authUser.isAdmin) {
      return sendError(res, 403, "Unauthorized: Admin privileges required");
    }

    const docs = await fsListCollection("pendingResults", authUser.rawToken, 100);
    const items = docs
      .map((d) => ({ id: d.id, ...d.data }))
      .filter((item: any) => item.status === "pending_review");

    return sendJson(res, 200, {
      success: true,
      message: "Loaded pending results.",
      pendingResults: items,
    });
  } catch (err: any) {
    console.error("[Get Pending Results Error]", err?.message || err);
    return sendError(res, 500, "Failed to load pending results.");
  }
}

// ==========================================
// 8. POST /api/admin/review-result
// ==========================================
export async function handleReviewResult(req: any, res: any) {
  if (!applyApiHeaders(req, res, "POST")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required");
    }
    if (!authUser.isAdmin) {
      return sendError(res, 403, "Unauthorized: Admin privileges required");
    }

    const body = parseRequestBody(req);
    const matchId = typeof body.matchId === "string" ? body.matchId.trim() : "";
    const approved = Boolean(body.approved);
    const rejectionReason = typeof body.rejectionReason === "string" ? body.rejectionReason.trim() : "";

    if (!matchId) {
      return sendError(res, 400, "matchId is required.");
    }

    const pendingData = await fsGetDoc("pendingResults", matchId, authUser.rawToken);
    if (!pendingData) {
      return sendError(res, 404, "Pending result not found.");
    }

    const { db, FieldValue } = getFirebaseAdmin();
    const nowTs = FieldValue.serverTimestamp();

    if (!approved) {
      await fsMergeDoc(
        "pendingResults",
        matchId,
        {
          status: "rejected",
          rejectionReason: rejectionReason || "Rejected by admin",
          reviewedByAdminId: authUser.uid,
          reviewedByAdminEmail: authUser.email,
          reviewedAt: nowTs,
        },
        authUser.rawToken
      );

      await fsAddDoc(
        "hostLogs",
        {
          hostId: pendingData.submittedByHostId || "",
          hostEmail: pendingData.submittedByHostEmail || "",
          hostName: pendingData.submittedByHostEmail || "Host",
          matchId,
          matchTitle: pendingData.matchTitle || "",
          action: "match_result_rejected",
          details: { rejectionReason, reviewedBy: authUser.email },
          timestamp: nowTs,
        },
        authUser.rawToken
      );

      return sendJson(res, 200, {
        success: true,
        message: "Match result submission rejected.",
      });
    }

    // Try atomic Admin SDK batch first; fall back to verified REST updates if IAM is restricted
    let usedAdminBatch = false;
    if (db) {
      try {
        const batch = db.batch();
        batch.update(db.collection("matches").doc(matchId), {
          status: "completed",
          completedAt: nowTs,
          updatedAt: nowTs,
        });
        batch.set(db.collection("matchResults").doc(matchId), {
          matchId,
          matchTitle: pendingData.matchTitle || "",
          results: pendingData.results || [],
          proofScreenshotUrl: pendingData.proofScreenshotUrl || null,
          submittedByHostId: pendingData.submittedByHostId || "",
          submittedByHostEmail: pendingData.submittedByHostEmail || "",
          approvedByAdminId: authUser.uid,
          approvedByAdminEmail: authUser.email,
          status: "approved",
          completedAt: nowTs,
          updatedAt: nowTs,
        });
        batch.update(db.collection("pendingResults").doc(matchId), {
          status: "approved",
          reviewedByAdminId: authUser.uid,
          reviewedByAdminEmail: authUser.email,
          reviewedAt: nowTs,
        });

        if (Array.isArray(pendingData.results)) {
          for (const playerResult of pendingData.results) {
            const pUserId = playerResult.userId;
            if (!pUserId) continue;

            const pWinnings = Number(playerResult.winnings) || 0;
            const pKills = Number(playerResult.kills) || 0;
            const pRank = Number(playerResult.rank) || 0;

            const userUpdates: any = {
              "stats.matchesPlayed": FieldValue.increment(1),
              "stats.totalKills": FieldValue.increment(pKills),
            };
            if (pRank === 1) userUpdates["stats.totalWins"] = FieldValue.increment(1);
            if (pWinnings > 0) {
              userUpdates["wallet.winnings"] = FieldValue.increment(pWinnings);
              userUpdates["stats.totalWinnings"] = FieldValue.increment(pWinnings);

              batch.set(db.collection("transactions").doc(), {
                userId: pUserId,
                type: "win",
                amount: pWinnings,
                status: "completed",
                matchId,
                title: `Match Winnings: ${pendingData.matchTitle || "Tournament"}`,
                createdAt: nowTs,
              });
            }
            batch.update(db.collection("users").doc(pUserId), userUpdates);
          }
        }

        await batch.commit();
        usedAdminBatch = true;
      } catch (batchErr: any) {
        if (!isAdminIamDenied(batchErr)) throw batchErr;
      }
    }

    if (!usedAdminBatch) {
      await fsMergeDoc("matches", matchId, { status: "completed", completedAt: nowTs, updatedAt: nowTs }, authUser.rawToken);
      await fsMergeDoc(
        "matchResults",
        matchId,
        {
          matchId,
          matchTitle: pendingData.matchTitle || "",
          results: pendingData.results || [],
          proofScreenshotUrl: pendingData.proofScreenshotUrl || null,
          submittedByHostId: pendingData.submittedByHostId || "",
          submittedByHostEmail: pendingData.submittedByHostEmail || "",
          approvedByAdminId: authUser.uid,
          approvedByAdminEmail: authUser.email,
          status: "approved",
          completedAt: nowTs,
          updatedAt: nowTs,
        },
        authUser.rawToken
      );
      await fsMergeDoc(
        "pendingResults",
        matchId,
        {
          status: "approved",
          reviewedByAdminId: authUser.uid,
          reviewedByAdminEmail: authUser.email,
          reviewedAt: nowTs,
        },
        authUser.rawToken
      );

      if (Array.isArray(pendingData.results)) {
        for (const playerResult of pendingData.results) {
          const pUserId = playerResult.userId;
          if (!pUserId) continue;
          const pWinnings = Number(playerResult.winnings) || 0;
          const pKills = Number(playerResult.kills) || 0;
          const pRank = Number(playerResult.rank) || 0;

          const existingUser = await fsGetDoc("users", pUserId, authUser.rawToken);
          if (!existingUser) continue;

          const existingWallet = existingUser.wallet || { deposit: 0, winnings: 0, bonus: 0 };
          const existingStats = existingUser.stats || { matchesPlayed: 0, totalWins: 0, totalKills: 0, totalWinnings: 0 };

          await fsMergeDoc(
            "users",
            pUserId,
            {
              wallet: {
                deposit: Number(existingWallet.deposit) || 0,
                winnings: (Number(existingWallet.winnings) || 0) + pWinnings,
                bonus: Number(existingWallet.bonus) || 0,
              },
              stats: {
                matchesPlayed: (Number(existingStats.matchesPlayed) || 0) + 1,
                totalWins: (Number(existingStats.totalWins) || 0) + (pRank === 1 ? 1 : 0),
                totalKills: (Number(existingStats.totalKills) || 0) + pKills,
                totalWinnings: (Number(existingStats.totalWinnings) || 0) + pWinnings,
              },
            },
            authUser.rawToken
          );

          if (pWinnings > 0) {
            await fsAddDoc(
              "transactions",
              {
                userId: pUserId,
                type: "win",
                amount: pWinnings,
                status: "completed",
                matchId,
                title: `Match Winnings: ${pendingData.matchTitle || "Tournament"}`,
                createdAt: nowTs,
              },
              authUser.rawToken
            );
          }
        }
      }
    }

    await fsAddDoc(
      "hostLogs",
      {
        hostId: pendingData.submittedByHostId || "",
        hostEmail: pendingData.submittedByHostEmail || "",
        hostName: pendingData.submittedByHostEmail || "Host",
        matchId,
        matchTitle: pendingData.matchTitle || "",
        action: "match_result_approved",
        details: {
          approvedBy: authUser.email,
          playerCount: pendingData.results?.length || 0,
        },
        timestamp: nowTs,
      },
      authUser.rawToken
    );

    return sendJson(res, 200, {
      success: true,
      message: "Match results approved! Winners credited and match marked completed.",
    });
  } catch (err: any) {
    console.error("[Admin Review Result Error]", err?.message || err);
    return sendError(res, 500, "Failed to review match result.");
  }
}

// ==========================================
// 9. GET /api/admin/host-logs
// ==========================================
export async function handleGetHostLogs(req: any, res: any) {
  if (!applyApiHeaders(req, res, "GET")) return;

  try {
    const authUser = await authenticateUser(req);
    if (!authUser) {
      return sendError(res, 401, "Authentication required");
    }
    if (!authUser.isAdmin) {
      return sendError(res, 403, "Unauthorized: Admin privileges required");
    }

    const docs = await fsListCollection("hostLogs", authUser.rawToken, 50);
    const logs = docs.map((d) => ({ id: d.id, ...d.data }));

    return sendJson(res, 200, {
      success: true,
      message: "Loaded host logs.",
      logs,
    });
  } catch (err: any) {
    console.error("[Host Logs Fetch Error]", err?.message || err);
    return sendError(res, 500, "Failed to load host logs.");
  }
}
