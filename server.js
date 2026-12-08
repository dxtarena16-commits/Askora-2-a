// Askora & Developer Full-Stack Server (Render + MongoDB Atlas)
require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
});

// ============================================================================
// 1. SECURITY HASH HELPER (Matches developer-Final-v16.html PIN: 1399)
// ============================================================================
const ASKORA_SEC_SALT = 'ASKORA_V59_SHIELD_9842_RENDER_SIG_KEY';
function hashPinCode(pinStr) {
  const raw = 'ADMIN_PIN|' + String(pinStr || '').trim() + '|' + ASKORA_SEC_SALT;
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'pinh_' + h.toString(16);
}
const EXPECTED_ADMIN_HASH = hashPinCode(process.env.ADMIN_PIN || '1399');

function requireAdmin(req, res, next) {
  const hdr = String(req.headers['x-askora-admin-auth'] || '').trim();
  if (hdr !== EXPECTED_ADMIN_HASH) {
    return res.status(401).json({ error: 'Unauthorized Developer Request' });
  }
  next();
}

// ============================================================================
// 2. MONGODB ATLAS CONNECTION & SCHEMAS
// ============================================================================
const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!MONGO_URI) {
  console.warn('WARNING: MONGO_URI is not set in Environment Variables!');
} else {
  mongoose.connect(MONGO_URI)
    .then(() => console.log('MongoDB Atlas connected successfully!'))
    .catch((err) => console.error('MongoDB connection error:', err.message));
}

const UserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone: { type: String, default: '' },
  name: { type: String, default: '' },
  provider: { type: String, default: '' },
  coins: { type: Number, default: 270 },
  pendingCoinGrant: { type: Number, default: 0 },
  plan: { type: String, default: 'free' },
  planEnd: { type: Number, default: 0 },
  lastDay: { type: String, default: '' },
  blocked: { type: Boolean, default: false },
  blockSig: { type: String, default: '' },
  totalUsedCoins: { type: Number, default: 0 },
  usageByType: { type: mongoose.Schema.Types.Mixed, default: {} },
  countByType: { type: mongoose.Schema.Types.Mixed, default: {} },
  hist: { type: Array, default: [] },
  createdAt: { type: Number, default: () => Date.now() },
  lastLoginAt: { type: Number, default: () => Date.now() },
  updatedAt: { type: Number, default: () => Date.now() },
  devUpdatedAt: { type: Number, default: 0 }
});

const SubscriptionSchema = new mongoose.Schema({
  id: { type: String, default: () => 'sub_' + Date.now() },
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String, default: '' },
  utr: { type: String, default: '' },
  plan: { type: String, default: 'monthly' },
  planName: { type: String, default: 'Monthly' },
  amt: { type: Number, default: 499 },
  status: { type: String, default: 'pending' },
  at: { type: Number, default: () => Date.now() }
});

const ContactSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  fromEmail: { type: String, default: '' },
  phone: { type: String, default: '' },
  message: { type: String, default: '' },
  at: { type: Number, default: () => Date.now() }
});

const AppStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedAt: { type: Number, default: () => Date.now() }
});

const User = mongoose.model('User', UserSchema);
const Subscription = mongoose.model('Subscription', SubscriptionSchema);
const Contact = mongoose.model('Contact', ContactSchema);
const AppState = mongoose.model('AppState', AppStateSchema);

async function getState(key, fallback = null) {
  try {
    const doc = await AppState.findOne({ key }).lean();
    return doc ? doc.value : fallback;
  } catch (e) {
    return fallback;
  }
}

async function setState(key, value) {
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
    const p2 = path.join(__dirname, 'public', name);
    if (fs.existsSync(p2)) return p2;
  }
  return null;
}

app.get('/', async (_req, res) => {
  try {
    const liveHtml = await getState('live_user_html', null);
    if (liveHtml && liveHtml.html) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(liveHtml.html);
    }
  } catch (e) {}
  const file = resolveHtmlFile(['Askora-Final-v17.html', 'index.html']);
  if (file) return res.sendFile(file);
  res.status(404).send('Askora-Final-v17.html or index.html not found in repository.');
});

app.get(['/developer', '/developer.html', '/admin'], async (_req, res) => {
  try {
    const liveHtml = await getState('live_dev_html', null);
    if (liveHtml && liveHtml.html) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(liveHtml.html);
    }
  } catch (e) {}
  const file = resolveHtmlFile(['developer-Final-v16.html', 'developer.html']);
  if (file) return res.sendFile(file);
  res.status(404).send('developer-Final-v16.html or developer.html not found in repository.');
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'Askora Cloud Server',
    dbConnected: mongoose.connection.readyState === 1
  });
});

// ============================================================================
// 4. USER ACCOUNT ROUTES (Connected to Askora-Final-v17.html)
// ============================================================================
app.post('/api/user/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const name = String(req.body.name || '').trim();
    const provider = String(req.body.provider || '').trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const now = Date.now();
    let user = await User.findOne({ email });
    if (!user) {
      const cfg = await getState('live_config', {});
      const startCoins = (cfg && typeof cfg.dailyFreeCoins === 'number') ? cfg.dailyFreeCoins : 270;
      user = await User.create({
        email,
        phone,
        name,
        provider,
        coins: startCoins,
        plan: 'free',
        createdAt: now,
        lastLoginAt: now,
        updatedAt: now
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
    console.error('/api/user/login error:', err);
    res.status(500).json({ error: 'Login sync failed' });
  }
});

app.post('/api/user/sync', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const now = Date.now();
    let user = await User.findOne({ email });
    if (!user) {
      user = new User({ email, createdAt: now });
    }

    if (req.body.phone) user.phone = String(req.body.phone).trim();
    if (typeof req.body.coins === 'number' && !isNaN(req.body.coins)) {
      // Only overwrite coins if there is no unacknowledged developer grant pending
      if (!user.pendingCoinGrant) {
        user.coins = Math.max(0, Math.round(req.body.coins));
      }
    }
    if (req.body.plan) user.plan = String(req.body.plan);
    if (typeof req.body.planEnd === 'number') user.planEnd = req.body.planEnd;
    if (req.body.lastDay) user.lastDay = String(req.body.lastDay);
    if (Array.isArray(req.body.hist)) user.hist = req.body.hist.slice(0, 60);
    if (typeof req.body.totalUsedCoins === 'number') user.totalUsedCoins = req.body.totalUsedCoins;
    if (req.body.usageByType && typeof req.body.usageByType === 'object') user.usageByType = req.body.usageByType;
    if (req.body.countByType && typeof req.body.countByType === 'object') user.countByType = req.body.countByType;
    user.updatedAt = now;

    await user.save();
    res.json({ ok: true, user });
  } catch (err) {
    console.error('/api/user/sync error:', err);
    res.status(500).json({ error: 'Sync failed' });
  }
});

app.get('/api/user/status', async (req, res) => {
  try {
    const email = String(req.query.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email }).lean();
    const globalShutdown = await getState('global_shutdown', { shutdown: false });
    res.json({ ok: true, user: user || null, globalShutdown });
  } catch (err) {
    console.error('/api/user/status error:', err);
    res.status(500).json({ error: 'Status check failed' });
  }
});

app.post('/api/user/ack-grant', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (user) {
      user.pendingCoinGrant = 0;
      if (typeof req.body.currentCoins === 'number' && !isNaN(req.body.currentCoins)) {
        user.coins = Math.max(0, Math.round(req.body.currentCoins));
      }
      user.updatedAt = Date.now();
      await user.save();
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Ack failed' });
  }
});

app.post('/api/subscription/create', async (req, res) => {
  try {
    const b = req.body || {};
    const email = String(b.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const sub = await Subscription.create({
      id: b.id || ('sub_' + Date.now()),
      email,
      phone: String(b.phone || ''),
      utr: String(b.utr || ''),
      plan: String(b.plan || 'monthly'),
      planName: String(b.planName || 'Monthly'),
      amt: Number(b.amt) || 499,
      at: Number(b.at) || Date.now()
    });
    res.json({ ok: true, subscription: sub });
  } catch (err) {
    console.error('/api/subscription/create error:', err);
    res.status(500).json({ error: 'Subscription save failed' });
  }
});

app.post('/api/contact/submit', async (req, res) => {
  try {
    const b = req.body || {};
    const id = String(b.id || ('fb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)));
    const contact = await Contact.findOneAndUpdate(
      { id },
      {
        id,
        fromEmail: String(b.fromEmail || b.email || '').trim(),
        phone: String(b.phone || '').trim(),
        message: String(b.message || '').trim(),
        at: Number(b.at) || Date.now()
      },
      { upsert: true, new: true }
    );
    res.json({ ok: true, contact });
  } catch (err) {
    console.error('/api/contact/submit error:', err);
    res.status(500).json({ error: 'Feedback submit failed' });
  }
});

// Public live-config endpoint so Askora app can pull announcements, prices & feature toggles
app.get('/api/developer/live-config', async (_req, res) => {
  try {
    const config = await getState('live_config', null);
    const globalShutdown = await getState('global_shutdown', { shutdown: false });
    res.json({ ok: true, config, globalShutdown });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load live config' });
  }
});

// ============================================================================
// 5. DEVELOPER PORTAL CONTROL ROUTES (Connected to developer-Final-v16.html)
// ============================================================================
app.get('/api/developer/data', requireAdmin, async (_req, res) => {
  try {
    const [users, subscriptions, contacts, globalShutdown, config] = await Promise.all([
      User.find({}).sort({ lastLoginAt: -1 }).lean(),
      Subscription.find({}).sort({ at: -1 }).lean(),
      Contact.find({}).sort({ at: -1 }).lean(),
      getState('global_shutdown', { shutdown: false }),
      getState('live_config', null)
    ]);
    res.json({ ok: true, users, subscriptions, contacts, globalShutdown, config });
  } catch (err) {
    console.error('/api/developer/data error:', err);
    res.status(500).json({ error: 'Failed to load developer data' });
  }
});

app.post('/api/developer/add-coins', requireAdmin, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const coinsToAdd = parseInt(req.body.coinsToAdd, 10);
    if (!email || isNaN(coinsToAdd)) {
      return res.status(400).json({ error: 'Invalid email or coins' });
    }

    const now = Date.now();
    let user = await User.findOne({ email });
    if (!user) {
      user = await User.create({
        email,
        phone,
        coins: Math.max(0, 270 + coinsToAdd),
        pendingCoinGrant: coinsToAdd,
        createdAt: now,
        lastLoginAt: now,
        updatedAt: now,
        devUpdatedAt: now
      });
    } else {
      user.coins = Math.max(0, (user.coins || 0) + coinsToAdd);
      user.pendingCoinGrant = (user.pendingCoinGrant || 0) + coinsToAdd;
      if (phone && !user.phone) user.phone = phone;
      user.updatedAt = now;
      user.devUpdatedAt = now;
      await user.save();
    }

    res.json({ ok: true, user });
  } catch (err) {
    console.error('/api/developer/add-coins error:', err);
    res.status(500).json({ error: 'Add coins failed' });
  }
});

app.post('/api/developer/block-user', requireAdmin, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const blocked = !!req.body.blocked;
    const sig = String(req.body.sig || '');
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const now = Date.now();
    const user = await User.findOneAndUpdate(
      { email },
      { blocked, blockSig: sig, updatedAt: now, devUpdatedAt: now },
      { new: true }
    );
    res.json({ ok: true, user });
  } catch (err) {
    res.status(500).json({ error: 'Block action failed' });
  }
});

app.post('/api/developer/delete-user', requireAdmin, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').replace(/[^0-9]/g, '').slice(-10);

    const queries = [];
    if (email) queries.push({ email });
    if (phone && phone.length >= 10) queries.push({ phone: new RegExp(phone + '$') });

    if (queries.length) {
      await User.deleteMany({ $or: queries });
      await Subscription.deleteMany({ $or: queries });
      const fbQueries = [];
      if (email) fbQueries.push({ fromEmail: new RegExp('^' + email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') });
      if (phone && phone.length >= 10) fbQueries.push({ phone: new RegExp(phone + '$') });
      if (fbQueries.length) await Contact.deleteMany({ $or: fbQueries });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Delete user failed' });
  }
});

app.post('/api/contact/delete', requireAdmin, async (req, res) => {
  try {
    const id = String(req.body.id || '').trim();
    if (id) await Contact.deleteOne({ id });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Delete feedback failed' });
  }
});

app.post('/api/developer/global-shutdown', requireAdmin, async (req, res) => {
  try {
    const payload = {
      shutdown: !!req.body.shutdown,
      sig: String(req.body.sig || ''),
      updatedAt: Number(req.body.updatedAt) || Date.now()
    };
    await setState('global_shutdown', payload);
    res.json({ ok: true, globalShutdown: payload });
  } catch (err) {
    res.status(500).json({ error: 'Global shutdown update failed' });
  }
});

app.post('/api/developer/live-config', requireAdmin, async (req, res) => {
  try {
    const config = req.body.config || req.body;
    await setState('live_config', config);
    res.json({ ok: true, config });
  } catch (err) {
    res.status(500).json({ error: 'Live config save failed' });
  }
});

app.post('/api/developer/live-update', requireAdmin, async (req, res) => {
  try {
    const target = req.body.target === 'dev' ? 'dev' : 'user';
    const html = String(req.body.html || '');
    if (!html) return res.status(400).json({ error: 'HTML content is required' });

    const mainKey = target === 'dev' ? 'live_dev_html' : 'live_user_html';
    const backupKey = target === 'dev' ? 'backup_dev_html' : 'backup_user_html';
    const prev = await getState(mainKey, null);
    if (prev) await setState(backupKey, prev);

    await setState(mainKey, {
      fileName: req.body.fileName || '',
      version: req.body.version || '',
      note: req.body.note || '',
      html,
      updatedAt: Date.now()
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Live update failed' });
  }
});

app.post('/api/developer/live-rollback', requireAdmin, async (req, res) => {
  try {
    const target = req.body.target === 'dev' ? 'dev' : 'user';
    const mainKey = target === 'dev' ? 'live_dev_html' : 'live_user_html';
    const backupKey = target === 'dev' ? 'backup_dev_html' : 'backup_user_html';
    const bak = await getState(backupKey, null);
    if (bak) {
      await setState(mainKey, bak);
    } else {
      await AppState.deleteOne({ key: mainKey });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Rollback failed' });
  }
});

// ============================================================================
// 6. GEMINI AI ROUTES (/api/gemini-chat & /api/analyze-image)
// ============================================================================
app.post('/api/gemini-chat', async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: 'GEMINI_API_KEY is missing in Render Environment Variables.' });
    }

    const { messages, system, prompt, images } = req.body || {};
    const contents = [];

    if (Array.isArray(messages) && messages.length > 0) {
      for (const m of messages) {
        const role = m.role === 'assistant' || m.role === 'model' ? 'model' : 'user';
        const text = typeof m.content === 'string' ? m.content : String(m.text || '');
        if (text.trim()) contents.push({ role, parts: [{ text }] });
      }
    } else if (prompt) {
      const parts = [{ text: String(prompt) }];
      if (Array.isArray(images)) {
        for (const img of images) {
          const match = String(img || '').match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
          if (match) {
            parts.push({ inline_data: { mime_type: match[1], data: match[2] } });
          }
        }
      }
      contents.push({ role: 'user', parts });
    }

    if (!contents.length) {
      return res.status(400).json({ error: 'No prompt or messages provided.' });
    }

    const payload = { contents };
    if (system && String(system).trim()) {
      payload.systemInstruction = { parts: [{ text: String(system) }] };
    }

    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data?.error?.message || 'Gemini API Error' });
    }

    const answer = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'જવાબ મળી શક્યો નહીં.';
    res.json({ answer });
  } catch (err) {
    console.error('/api/gemini-chat error:', err);
    res.status(500).json({ error: 'AI server error' });
  }
});

app.post('/api/analyze-image', upload.single('image'), async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: 'GEMINI_API_KEY is missing in Render Environment Variables.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload an image.' });
    }

    const question = String(req.body.question || 'આ ફોટામાં શું છે? વિગતવાર સમજાવો.').trim();
    const imageBase64 = req.file.buffer.toString('base64');
    const mimeType = req.file.mimetype || 'image/jpeg';
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: question },
              { inline_data: { mime_type: mimeType, data: imageBase64 } }
            ]
          }]
        })
      }
    );

    const data = await response.json();
    const answer = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'ફોટાનું વિશ્લેષણ થઈ શક્યું નહીં.';
    res.json({ answer, text: answer });
  } catch (err) {
    console.error('/api/analyze-image error:', err);
    res.status(500).json({ error: 'Image analysis failed' });
  }
});

app.listen(PORT, () => {
  console.log(`Askora Server running on port ${PORT}`);
});
