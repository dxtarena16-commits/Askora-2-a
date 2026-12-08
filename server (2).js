// Askora & Developer Full-Stack Server (Render + MongoDB Atlas + Gemini 3.5 Flash-Lite)
require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const multer = require("multer");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// ============================================================================
// 0. GEMINI API CONFIG (Fixed: Auto-upgrades gemini-2.5-flash -> gemini-3.5-flash-lite)
// ============================================================================
const DEFAULT_GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

function getGeminiApiKey() {
  return String(
    process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.GOOGLE_GEMINI_API_KEY ||
      ""
  ).trim();
}

function normalizeGeminiModel(requestedModel) {
  const m = String(requestedModel || "").trim().replace(/^models\//i, "");
  if (
    !m ||
    m === "gemini-2.5-flash" ||
    m === "gemini-2.0-flash" ||
    m === "gemini-1.5-flash" ||
    m === "gemini-3.8-flash"
  ) {
    return DEFAULT_GEMINI_MODEL;
  }
  return m;
}

// ============================================================================
// 1. SECURITY HASH HELPER (Matches Developer-Final-v16.html PIN: 1399)
// ============================================================================
const ASKORA_SEC_SALT = "ASKORA_V59_SHIELD_9842_RENDER_SIG_KEY";

function hashPinCode(pinStr) {
  const raw =
    "ADMIN_PIN|" + String(pinStr || "").trim() + "|" + ASKORA_SEC_SALT;
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return "pinh_" + h.toString(16);
}

const EXPECTED_ADMIN_HASH = hashPinCode(process.env.ADMIN_PIN || "1399");

function requireAdmin(req, res, next) {
  const hdr = String(req.headers["x-askora-admin-auth"] || "").trim();
  if (hdr !== EXPECTED_ADMIN_HASH) {
    return res
      .status(401)
      .json({ error: "Unauthorized Developer Request" });
  }
  next();
}

// ============================================================================
// 2. MONGODB ATLAS CONNECTION & SCHEMAS
// ============================================================================
const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!MONGO_URI) {
  console.warn(
    "WARNING: MONGO_URI is not set in Environment Variables!"
  );
} else {
  mongoose
    .connect(MONGO_URI)
    .then(() => console.log("MongoDB Atlas connected successfully!"))
    .catch((err) =>
      console.error("MongoDB connection error:", err.message)
    );
}

const UserSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  },
  phone: { type: String, default: "" },
  name: { type: String, default: "" },
  provider: { type: String, default: "" },
  coins: { type: Number, default: 270 },
  pendingCoinGrant: { type: Number, default: 0 },
  plan: { type: String, default: "free" },
  planEnd: { type: Number, default: 0 },
  lastDay: { type: String, default: "" },
  blocked: { type: Boolean, default: false },
  blockSig: { type: String, default: "" },
  totalUsedCoins: { type: Number, default: 0 },
  usageByType: { type: mongoose.Schema.Types.Mixed, default: {} },
  countByType: { type: mongoose.Schema.Types.Mixed, default: {} },
  hist: { type: Array, default: [] },
  createdAt: { type: Number, default: () => Date.now() },
  updatedAt: { type: Number, default: () => Date.now() },
  lastLoginAt: { type: Number, default: () => Date.now() },
  devUpdatedAt: { type: Number, default: 0 },
});

const SubscriptionSchema = new mongoose.Schema({
  id: {
    type: String,
    default: () => "sub_" + Date.now(),
  },
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String, default: "" },
  utr: { type: String, default: "" },
  plan: { type: String, default: "monthly" },
  planName: { type: String, default: "Monthly" },
  amt: { type: Number, default: 499 },
  status: { type: String, default: "pending" },
  at: { type: Number, default: () => Date.now() },
});

const ContactSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  fromEmail: { type: String, default: "" },
  phone: { type: String, default: "" },
  message: { type: String, default: "" },
  at: { type: Number, default: () => Date.now() },
});

const AppStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedAt: { type: Number, default: () => Date.now() },
});

const User = mongoose.model("User", UserSchema);
const Subscription = mongoose.model("Subscription", SubscriptionSchema);
const Contact = mongoose.model("Contact", ContactSchema);
const AppState = mongoose.model("AppState", AppStateSchema);

async function getState(key, fallback = null) {
  try {
    if (mongoose.connection.readyState !== 1) return fallback;
    const doc = await AppState.findOne({ key }).lean();
    return doc ? doc.value : fallback;
  } catch (_e) {
    return fallback;
  }
}

async function setState(key, value) {
  if (mongoose.connection.readyState !== 1) return null;
  return AppState.findOneAndUpdate(
    { key },
    { value, updatedAt: Date.now() },
    { upsert: true, new: true }
  );
}

// ============================================================================
// 3. SERVE ASKORA (/) AND DEVELOPER PORTAL (/developer)
// ============================================================================
function resolveHtmlFile(candidates) {
  for (const name of candidates) {
    const p1 = path.join(__dirname, name);
    if (fs.existsSync(p1)) return p1;
    const p2 = path.join(__dirname, "public", name);
    if (fs.existsSync(p2)) return p2;
  }
  return null;
}

app.get("/", async (_req, res) => {
  try {
    const liveHtml = await getState("live_user_html", null);
    if (liveHtml && typeof liveHtml === "string") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(liveHtml);
    }
  } catch (_e) {}
  const file = resolveHtmlFile([
    "Askora-Final-v17-fixed.html",
    "Askora-Final-v17.html",
    "index.html",
  ]);
  if (file) return res.sendFile(file);
  res
    .status(404)
    .send("Askora-Final-v17.html or index.html not found in repository.");
});

app.get(["/developer", "/developer.html", "/admin"], async (_req, res) => {
  try {
    const liveHtml = await getState("live_dev_html", null);
    if (liveHtml && typeof liveHtml === "string") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(liveHtml);
    }
  } catch (_e) {}
  const file = resolveHtmlFile([
    "Developer-Final-v16.html",
    "developer.html",
  ]);
  if (file) return res.sendFile(file);
  res
    .status(404)
    .send(
      "Developer-Final-v16.html or developer.html not found in repository."
    );
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "Askora Cloud Server",
    model: DEFAULT_GEMINI_MODEL,
    geminiKeyConfigured: Boolean(getGeminiApiKey()),
    dbConnected: mongoose.connection.readyState === 1,
  });
});

// ============================================================================
// 4. USER ACCOUNT ROUTES (Connected to Askora-Final-v17.html)
// ============================================================================
app.post("/api/user/login", async (req, res) => {
  try {
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    const phone = String(req.body.phone || "").trim();
    const name = String(req.body.name || "").trim();
    const provider = String(req.body.provider || "").trim();
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }

    const now = Date.now();
    let user = await User.findOne({ email });
    if (!user) {
      const cfg = await getState("live_config", {});
      const startCoins =
        cfg && typeof cfg.dailyFreeCoins === "number"
          ? cfg.dailyFreeCoins
          : 270;
      user = await User.create({
        email,
        phone,
        name,
        provider,
        coins: startCoins,
        plan: "free",
        createdAt: now,
        lastLoginAt: now,
        updatedAt: now,
      });
    } else {
      if (phone) user.phone = phone;
      if (name) user.name = name;
      if (provider) user.provider = provider;
      user.lastLoginAt = now;
      user.updatedAt = now;
      await user.save();
    }

    res.json({ ok: true, user });
  } catch (err) {
    console.error("/api/user/login error:", err);
    res.status(500).json({ error: "Login sync failed" });
  }
});

app.post("/api/user/sync", async (req, res) => {
  try {
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }

    const now = Date.now();
    let user = await User.findOne({ email });
    if (!user) {
      user = new User({ email, createdAt: now });
    }

    if (req.body.phone) user.phone = String(req.body.phone).trim();
    if (typeof req.body.coins === "number" && !isNaN(req.body.coins)) {
      if (!user.pendingCoinGrant) {
        user.coins = Math.max(0, Math.round(req.body.coins));
      }
    }
    if (req.body.plan) user.plan = String(req.body.plan);
    if (typeof req.body.planEnd === "number") user.planEnd = req.body.planEnd;
    if (req.body.lastDay) user.lastDay = String(req.body.lastDay);
    if (Array.isArray(req.body.hist)) {
      user.hist = req.body.hist.slice(0, 60);
    }
    if (typeof req.body.totalUsedCoins === "number") {
      user.totalUsedCoins = req.body.totalUsedCoins;
    }
    if (req.body.usageByType && typeof req.body.usageByType === "object") {
      user.usageByType = req.body.usageByType;
    }
    if (req.body.countByType && typeof req.body.countByType === "object") {
      user.countByType = req.body.countByType;
    }
    user.updatedAt = now;
    await user.save();

    res.json({ ok: true, user });
  } catch (err) {
    console.error("/api/user/sync error:", err);
    res.status(500).json({ error: "Sync failed" });
  }
});

app.get("/api/user/status", async (req, res) => {
  try {
    const email = String(req.query.email || "")
      .trim()
      .toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }
    const user = await User.findOne({ email }).lean();
    const globalShutdown = await getState("global_shutdown", {
      shutdown: false,
    });
    res.json({ ok: true, user: user || null, globalShutdown });
  } catch (err) {
    console.error("/api/user/status error:", err);
    res.status(500).json({ error: "Status check failed" });
  }
});

app.post("/api/user/ack-grant", async (req, res) => {
  try {
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }
    const user = await User.findOne({ email });
    if (user) {
      user.pendingCoinGrant = 0;
      if (
        typeof req.body.currentCoins === "number" &&
        !isNaN(req.body.currentCoins)
      ) {
        user.coins = Math.max(0, Math.round(req.body.currentCoins));
      }
      user.updatedAt = Date.now();
      await user.save();
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("/api/user/ack-grant error:", err);
    res.status(500).json({ error: "Ack failed" });
  }
});

// ============================================================================
// 5. SUBSCRIPTION & CONTACT ROUTES
// ============================================================================
app.post("/api/subscription/create", async (req, res) => {
  try {
    const b = req.body || {};
    const email = String(b.email || "")
      .trim()
      .toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }
    const sub = await Subscription.create({
      id: String(b.id || "sub_" + Date.now()),
      email,
      phone: String(b.phone || "").trim(),
      utr: String(b.utr || "").trim(),
      plan: String(b.plan || "monthly"),
      planName: String(b.planName || "Monthly"),
      amt: Number(b.amt) || 499,
      status: String(b.status || "pending"),
      at: Number(b.at) || Date.now(),
    });
    res.json({ ok: true, subscription: sub });
  } catch (err) {
    console.error("/api/subscription/create error:", err);
    res.status(500).json({ error: "Subscription creation failed" });
  }
});

app.post("/api/contact/submit", async (req, res) => {
  try {
    const b = req.body || {};
    const id = String(b.id || "msg_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7));
    const doc = await Contact.findOneAndUpdate(
      { id },
      {
        id,
        fromEmail: String(b.fromEmail || b.email || "").trim(),
        phone: String(b.phone || "").trim(),
        message: String(b.message || "").trim(),
        at: Number(b.at) || Date.now(),
      },
      { upsert: true, new: true }
    );
    res.json({ ok: true, contact: doc });
  } catch (err) {
    console.error("/api/contact/submit error:", err);
    res.status(500).json({ error: "Contact submit failed" });
  }
});

// ============================================================================
// 6. DEVELOPER LIVE CONFIG & PUSH-LIVE ADMIN ROUTES
// ============================================================================
app.get("/api/developer/live-config", async (_req, res) => {
  try {
    const config = await getState("live_config", {});
    res.json({ ok: true, config });
  } catch (err) {
    res.status(500).json({ error: "Failed to load live config" });
  }
});

app.post("/api/developer/live-config", requireAdmin, async (req, res) => {
  try {
    const cfg = req.body && req.body.config ? req.body.config : req.body || {};
    cfg.updatedAt = Date.now();
    await setState("live_config", cfg);
    res.json({ ok: true, config: cfg });
  } catch (err) {
    res.status(500).json({ error: "Failed to save live config" });
  }
});

app.post("/api/developer/push-live", requireAdmin, async (req, res) => {
  try {
    const { target, html } = req.body || {};
    if (!html || typeof html !== "string") {
      return res.status(400).json({ error: "HTML content is required" });
    }
    const key = target === "developer" ? "live_dev_html" : "live_user_html";
    await setState(key, html);
    res.json({ ok: true, target: key, size: html.length });
  } catch (err) {
    res.status(500).json({ error: "Push live failed" });
  }
});

app.get("/api/developer/users", requireAdmin, async (_req, res) => {
  try {
    const users = await User.find({}).sort({ updatedAt: -1 }).lean();
    const subscriptions = await Subscription.find({}).sort({ at: -1 }).lean();
    const contacts = await Contact.find({}).sort({ at: -1 }).lean();
    res.json({ ok: true, users, subscriptions, contacts });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch developer data" });
  }
});

app.post("/api/developer/shutdown", requireAdmin, async (req, res) => {
  try {
    const payload = {
      shutdown: Boolean(req.body && req.body.shutdown),
      message: String((req.body && req.body.message) || ""),
      updatedAt: Date.now(),
    };
    await setState("global_shutdown", payload);
    res.json({ ok: true, globalShutdown: payload });
  } catch (err) {
    res.status(500).json({ error: "Failed to update shutdown state" });
  }
});

// ============================================================================
// 7. GOOGLE GEMINI AI ROUTES (Using models/gemini-3.5-flash-lite)
// ============================================================================
function extractBase64Image(imgItem) {
  if (!imgItem) return null;
  let raw = "";
  let mimeType = "image/jpeg";
  if (typeof imgItem === "string") {
    raw = imgItem.trim();
  } else if (typeof imgItem === "object") {
    raw = String(imgItem.data || imgItem.b64 || imgItem.url || "").trim();
    if (imgItem.mime_type || imgItem.mimeType) {
      mimeType = imgItem.mime_type || imgItem.mimeType;
    }
  }
  const m = raw.match(/^data:([^;]+);base64,(.+)$/i);
  if (m) {
    mimeType = m[1];
    raw = m[2];
  }
  return raw ? { mimeType, data: raw } : null;
}

async function callGeminiTextOrVision({ messages, prompt, images, system, model }) {
  const apiKey = getGeminiApiKey();
  if (!apiKey || apiKey === "PASTE_YOUR_KEY_HERE") {
    throw new Error(
      "GEMINI_API_KEY is missing in Render Environment Variables."
    );
  }

  const targetModel = normalizeGeminiModel(model);
  const sysText = String(system || "").trim();
  const contents = [];

  if (Array.isArray(messages) && messages.length > 0) {
    for (const msg of messages) {
      const role = msg.role === "assistant" || msg.role === "model" ? "model" : "user";
      const text = String(msg.content || msg.text || "").trim();
      if (text) {
        contents.push({ role, parts: [{ text }] });
      }
    }
  }

  if (contents.length === 0) {
    contents.push({
      role: "user",
      parts: [{ text: String(prompt || "Hello").trim() }],
    });
  }

  // Attach any base64 images to the last user message
  if (Array.isArray(images) && images.length > 0) {
    const lastMsg = contents[contents.length - 1];
    for (const img of images) {
      const parsed = extractBase64Image(img);
      if (parsed) {
        lastMsg.parts.push({
          inline_data: {
            mime_type: parsed.mimeType,
            data: parsed.data,
          },
        });
      }
    }
  }

  // 1) Primary: Standard generateContent API with gemini-3.5-flash-lite
  const genBody = { contents };
  if (sysText) {
    genBody.systemInstruction = { parts: [{ text: sysText }] };
  }

  const genUrl =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(targetModel) +
    ":generateContent?key=" +
    encodeURIComponent(apiKey);

  const genResp = await fetch(genUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(genBody),
  });
  const genData = await genResp.json().catch(() => ({}));

  if (genResp.ok) {
    const parts =
      genData?.candidates?.[0]?.content?.parts || [];
    const answer = parts
      .map((p) => p.text || "")
      .join("\n")
      .trim();
    if (answer) {
      return { answer, model: targetModel };
    }
  }

  // 2) Fallback: Google Interactions API with gemini-3.5-flash-lite
  const lastUserText =
    contents[contents.length - 1]?.parts?.find((p) => p.text)?.text ||
    String(prompt || "Hello");
  const inputArr = [
    {
      type: "text",
      text: sysText ? sysText + "\n\n" + lastUserText : lastUserText,
    },
  ];
  if (Array.isArray(images) && images.length > 0) {
    for (const img of images) {
      const parsed = extractBase64Image(img);
      if (parsed) {
        inputArr.push({
          type: "image",
          data: parsed.data,
          mime_type: parsed.mimeType,
        });
      }
    }
  }

  const intResp = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        model: targetModel,
        input: inputArr,
      }),
    }
  );
  const intData = await intResp.json().catch(() => ({}));

  if (intResp.ok) {
    let ans = intData.output_text || "";
    if (!ans && Array.isArray(intData.outputs)) {
      ans = intData.outputs
        .filter((o) => o.type === "text" && o.text)
        .map((o) => o.text)
        .join("\n");
    }
    if (!ans && Array.isArray(intData.steps)) {
      ans = intData.steps
        .filter((s) => s.type === "model_output")
        .flatMap((s) => s.content || [])
        .filter((p) => p.type === "text" && p.text)
        .map((p) => p.text)
        .join("\n");
    }
    if (ans.trim()) {
      return { answer: ans.trim(), model: intData.model || targetModel };
    }
  }

  const errMsg =
    genData?.error?.message ||
    intData?.error?.message ||
    "Gemini API request failed.";
  throw new Error(errMsg);
}

app.post("/api/gemini-chat", async (req, res) => {
  try {
    const { messages, prompt, images, system, model } = req.body || {};
    const result = await callGeminiTextOrVision({
      messages,
      prompt,
      images,
      system,
      model,
    });
    res.json({ ok: true, answer: result.answer, model: result.model });
  } catch (err) {
    console.error("/api/gemini-chat error:", err.message);
    res.status(502).json({ error: err.message || "Gemini chat failed" });
  }
});

app.post("/api/analyze-image", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Please choose an image first." });
    }
    const question = String(
      req.body.question || "આ ફોટામાં શું છે? વિગતવાર સમજાવો."
    ).trim();
    const imageBase64 = req.file.buffer.toString("base64");
    const result = await callGeminiTextOrVision({
      prompt: question,
      images: [{ data: imageBase64, mimeType: req.file.mimetype }],
      model: req.body.model || DEFAULT_GEMINI_MODEL,
    });
    res.json({ ok: true, answer: result.answer, model: result.model });
  } catch (err) {
    console.error("/api/analyze-image error:", err.message);
    res.status(502).json({ error: err.message || "Image analysis failed" });
  }
});

app.post("/api/gemini-image", async (req, res) => {
  try {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      return res.status(503).json({
        error: "GEMINI_API_KEY is missing in Render Environment Variables.",
      });
    }
    const promptText = String(req.body.prompt || "").trim();
    const images = Array.isArray(req.body.images) ? req.body.images : [];
    if (!promptText) {
      return res.status(400).json({ error: "Prompt is required" });
    }

    const imgModels = [
      process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image-preview",
      "gemini-2.0-flash-exp-image-generation",
      DEFAULT_GEMINI_MODEL,
    ];

    let lastErr = "Image generation failed.";
    for (const mdl of imgModels) {
      try {
        const parts = [{ text: promptText }];
        for (const img of images) {
          const parsed = extractBase64Image(img);
          if (parsed) {
            parts.push({
              inline_data: { mime_type: parsed.mimeType, data: parsed.data },
            });
          }
        }
        const url =
          "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(mdl) +
          ":generateContent?key=" +
          encodeURIComponent(apiKey);
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
          }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          lastErr = d?.error?.message || lastErr;
          continue;
        }
        const outParts = d?.candidates?.[0]?.content?.parts || [];
        const imgPart = outParts.find(
          (p) => (p.inlineData && p.inlineData.data) || (p.inline_data && p.inline_data.data)
        );
        if (imgPart) {
          const idata = imgPart.inlineData || imgPart.inline_data;
          const mime = idata.mimeType || idata.mime_type || "image/png";
          return res.json({
            ok: true,
            imageUrl: `data:${mime};base64,${idata.data}`,
            model: mdl,
          });
        }
      } catch (e) {
        lastErr = e.message;
      }
    }

    res.status(502).json({ error: lastErr });
  } catch (err) {
    res.status(500).json({ error: err.message || "Server image error" });
  }
});

app.post("/api/gemini-video", async (req, res) => {
  try {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      return res.status(503).json({
        error: "GEMINI_API_KEY is missing in Render Environment Variables.",
      });
    }
    const promptText = String(req.body.prompt || "").trim();
    const videoModel = String(
      req.body.model || process.env.GEMINI_VIDEO_MODEL || "veo-2.0-generate-001"
    ).trim();
    if (!promptText) {
      return res.status(400).json({ error: "Prompt is required" });
    }

    const veoUrl =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(videoModel) +
      ":predictLongRunning?key=" +
      encodeURIComponent(apiKey);

    const startRes = await fetch(veoUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instances: [{ prompt: promptText }] }),
    });
    const opData = await startRes.json().catch(() => ({}));
    if (!startRes.ok || !opData.name) {
      return res.status(startRes.status || 502).json({
        error: opData?.error?.message || "Video generation start failed.",
      });
    }

    // Poll up to 90 seconds
    for (let i = 0; i < 18; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const pollRes = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/" +
          opData.name +
          "?key=" +
          encodeURIComponent(apiKey)
      );
      const pollData = await pollRes.json().catch(() => ({}));
      if (pollData.done) {
        const uri =
          pollData?.response?.generateVideoResponse?.generatedSamples?.[0]
            ?.video?.uri || "";
        if (uri) {
          const videoUrl = uri.includes("key=")
            ? uri
            : uri + (uri.includes("?") ? "&" : "?") + "key=" + encodeURIComponent(apiKey);
          return res.json({ ok: true, videoUrl, model: videoModel });
        }
        return res.status(502).json({
          error: pollData?.error?.message || "No video returned.",
        });
      }
    }

    res.status(504).json({ error: "Video generation timed out." });
  } catch (err) {
    res.status(500).json({ error: err.message || "Server video error" });
  }
});

// ============================================================================
// 8. START SERVER
// ============================================================================
app.listen(PORT, () => {
  console.log(
    `Askora Cloud Server running on port ${PORT} | Default Gemini Model: ${DEFAULT_GEMINI_MODEL}`
  );
});
