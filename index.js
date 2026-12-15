require("dotenv").config();
const express = require("express");
const twilio = require("twilio");
const { findNearestMinyanim } = require("./minyanFinder");
const adBooking = require("./adBooking");

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

const sessions = {};

function getSession(phone) {
  if (!sessions[phone]) sessions[phone] = { step: "idle" };
  return sessions[phone];
}

function buildResponse(message) {
  const twiml = new twilio.twiml.MessagingResponse();
  twiml.message(message);
  return twiml.toString();
}

const typeMap = {
  "1": "Shacharis",
  "2": "Mincha",
  "3": "Mincha/Maariv",
  "4": "any",
  "shacharis": "Shacharis",
  "mincha": "Mincha",
  "maariv": "Mincha/Maariv",
};

app.post("/webhook", (req, res) => {
  const from = req.body.From;
  const body = (req.body.Body || "").trim().toLowerCase();
  const latitude = req.body.Latitude ? parseFloat(req.body.Latitude) : null;
  const longitude = req.body.Longitude ? parseFloat(req.body.Longitude) : null;

  // BJL team phones: forwarded ads go to the ad booking system.
  // They can still use the minyan finder by starting with "minyan".
  const inMinyanFlow =
    body.startsWith("minyan") ||
    (latitude && longitude) ||
    (sessions[from] && sessions[from].step !== "idle" && typeMap[body]);
  if (!inMinyanFlow && adBooking.handle(req, res)) { sessions[from] = { step: "idle" }; return; }
  if (body.startsWith("minyan")) sessions[from] = { step: "idle" };

  res.set("Content-Type", "text/xml");

  // Handle location share
  if (latitude && longitude) {
    const session = getSession(from);
    const prayerType = session.prayerType || "any";
    sessions[from] = { step: "idle" };

    const results = findNearestMinyanim(latitude, longitude, prayerType);

    if (!results.length) {
      return res.send(buildResponse("Sorry, I couldn't find any minyanim near your location right now.\n\nType *minyan* to search again."));
    }

    let reply = `🕍 *Nearest Minyanim for ${results[0].label}*\n\n`;
    results.forEach((m, i) => {
      reply += `*${i + 1}. ${m.Shul}*\n`;
      reply += `   📍 ${m.Address}, ${m.City}\n`;
      reply += `   🕐 ${m["Time Display"]} (${m["Day Type"]})\n`;
      reply += `   📿 ${m.Nusach || "N/A"} | 📏 ${m.distanceMiles} miles away\n\n`;
    });
    reply += `_Type *minyan* to search again_`;
    return res.send(buildResponse(reply));
  }

  // Start keywords - always restart
  if (["minyan", "hi", "hello", "help", "start"].includes(body)) {
    sessions[from] = { step: "select_type" };
    return res.send(buildResponse(
      `🕍 *Minyan Finder*\n\nWhich tefillah are you looking for?\n\n1️⃣ Shacharis\n2️⃣ Mincha\n3️⃣ Maariv / Mincha-Maariv\n4️⃣ Next upcoming (any)\n\nReply with a number (1-4).`
    ));
  }

  // If user sends a number (1-4) — work even if session was lost
  if (typeMap[body]) {
    const prayerType = typeMap[body];
    sessions[from] = { step: "await_location", prayerType };
    return res.send(buildResponse(
      `📍 Please share your location so I can find the nearest *${prayerType === "any" ? "upcoming" : prayerType}* minyan.\n\nIn WhatsApp: tap the *attachment (📎)* icon → *Location* → *Send Your Current Location*.`
    ));
  }

  const session = getSession(from);

  // Awaiting location reminder
  if (session.step === "await_location") {
    return res.send(buildResponse(
      `I'm still waiting for your location. 📍\n\nTap the attachment icon (📎) → *Location* → *Send Your Current Location*.`
    ));
  }

  // Default
  return res.send(buildResponse(
    `👋 Welcome to the Minyan Finder!\n\nType *minyan* to find the closest minyan near you.`
  ));
});

const PORT = process.env.PORT || 3000;
app.get("/", (req, res) => res.send("ok")); // health check / wake-up
app.listen(PORT, () => {
  console.log(`Minyan bot running on port ${PORT}`);
  adBooking.loadSenders();
});
