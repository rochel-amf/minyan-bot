// BJL ad booking via WhatsApp forwards.
// Forwards from registered team numbers are batched (text + graphic often arrive as
// separate messages), then sent to the BJL Ad Booking Apps Script, which logs the ad,
// emails the invoice request and replies with a confirmation.
const twilio = require("twilio");

const BOOKING_URL = process.env.BOOKING_URL; // Apps Script web app /exec URL
const BOOKING_KEY = process.env.BOOKING_KEY; // same as ACCESS_KEY in the Apps Script
const BATCH_MS = 20000; // wait this long for the rest of a multi-message forward

const client = process.env.TWILIO_ACCOUNT_SID
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

const adSenders = new Set();
const buffers = {};

function enabled() {
  return Boolean(BOOKING_URL && BOOKING_KEY && client);
}

async function callBooking(payload) {
  const res = await fetch(BOOKING_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: BOOKING_KEY, ...payload }),
    redirect: "follow",
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { throw new Error("Bad reply from booking system: " + text.slice(0, 200)); }
}

async function loadSenders() {
  if (!enabled()) return;
  try {
    const r = await callBooking({ action: "wa_senders" });
    (r.senders || []).forEach((s) => adSenders.add(s));
    console.log(`Ad senders loaded: ${adSenders.size}`);
  } catch (e) {
    console.error("Could not load ad senders:", e.message);
  }
}

function isAdSender(from) {
  return adSenders.has(from);
}

async function reply(to, from, body) {
  if (!client || !body) return;
  try {
    await client.messages.create({ from: to, to: from, body });
  } catch (e) {
    console.error("Reply failed:", e.message);
  }
}

async function downloadMedia(url, contentType) {
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
  const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` }, redirect: "follow" });
  if (!res.ok) throw new Error(`Media download failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = (contentType.split("/")[1] || "bin").split(";")[0].replace("jpeg", "jpg");
  return { name: `graphic.${ext}`, mimeType: contentType, data: buf.toString("base64") };
}

function mediaFrom(reqBody) {
  const n = parseInt(reqBody.NumMedia || "0", 10);
  const out = [];
  for (let i = 0; i < n; i++) out.push({ url: reqBody[`MediaUrl${i}`], contentType: reqBody[`MediaContentType${i}`] || "application/octet-stream" });
  return out;
}

async function flush(from) {
  const b = buffers[from];
  delete buffers[from];
  if (!b) return;
  try {
    const files = [];
    for (const m of b.media) {
      try { files.push(await downloadMedia(m.url, m.contentType)); } catch (e) { console.error(e.message); }
    }
    const text = b.texts.filter(Boolean).join("\n\n");
    const r = await callBooking({ action: "wa_ad", from, text, files });
    await reply(b.to, from, r.reply);
  } catch (e) {
    console.error("Ad flush failed:", e.message);
    await reply(b.to, from, "⚠️ Couldn't log that ad (booking system didn't answer). Please forward it again in a minute.");
  }
}

// Returns true if the message was handled as an ad-booking message.
function handle(req, res) {
  const from = req.body.From;
  const to = req.body.To;
  const raw = (req.body.Body || "").trim();
  const lower = raw.toLowerCase();

  // Booking system -> WhatsApp to a registered team phone (e.g. a confirmed website request)
  if (req.body && req.body.action === "notify") {
    if (!enabled() || req.body.key !== BOOKING_KEY) { res.status(403).json({ ok: false, error: "not authorized" }); return true; }
    const toPhone = String(req.body.to || "");
    if (!adSenders.has(toPhone)) { res.status(400).json({ ok: false, error: "recipient is not a registered team phone" }); return true; }
    const msg = { from: process.env.TWILIO_WHATSAPP_NUMBER, to: toPhone, body: String(req.body.body || "").slice(0, 1500) };
    if (req.body.mediaUrl) msg.mediaUrl = [String(req.body.mediaUrl)];
    // Send, then watch the delivery status for up to ~25s. WhatsApp's 24-hour rule makes
    // undeliverable messages fail a few seconds after sending; report that so the
    // booking system can email the details instead.
    (async () => {
      try {
        const m = await client.messages.create(msg);
        let status = m.status, code = m.errorCode;
        for (let i = 0; i < 5 && !["delivered", "read", "failed", "undelivered"].includes(status); i++) {
          await new Promise((r) => setTimeout(r, 5000));
          const f = await client.messages(m.sid).fetch();
          status = f.status; code = f.errorCode;
        }
        if (status === "failed" || status === "undelivered") {
          res.status(502).json({ ok: false, error: `WhatsApp didn't deliver it (${status}${code ? ", error " + code : ""})`, sid: m.sid });
        } else {
          res.json({ ok: true, sid: m.sid, status });
        }
      } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // One-time registration of a team phone: "register ads <key>"
  if (enabled() && lower === `register ads ${BOOKING_KEY}`.toLowerCase()) {
    res.set("Content-Type", "text/xml").send("<Response></Response>");
    callBooking({ action: "wa_register", from })
      .then((r) => { adSenders.add(from); return reply(to, from, r.reply); })
      .catch((e) => reply(to, from, "⚠️ Registration failed: " + e.message));
    return true;
  }

  if (!enabled() || !isAdSender(from)) return false;

  // Corrections to the pending ad: name / price / date / type / cancel / now / status
  if (/^(package|deal|separate|name|price|date|time|when|type|email|phone|cancel|now|ok|okay|yes|log|done|status|help)\b/i.test(raw) && !buffers[from] && mediaFrom(req.body).length === 0) {
    res.set("Content-Type", "text/xml").send("<Response></Response>");
    callBooking({ action: "wa_fix", from, text: raw })
      .then((r) => reply(to, from, r.reply))
      .catch((e) => reply(to, from, "⚠️ " + e.message));
    return true;
  }

  // Anything else from a team phone = part of a forwarded ad
  res.set("Content-Type", "text/xml").send("<Response></Response>");
  const b = buffers[from] || (buffers[from] = { to, texts: [], media: [], timer: null });
  b.texts.push(raw);
  b.media.push(...mediaFrom(req.body));
  clearTimeout(b.timer);
  b.timer = setTimeout(() => flush(from), BATCH_MS);
  return true;
}

module.exports = { handle, loadSenders, isAdSender };
