const minyanData = require("./minyan_data.json");

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Haversine distance in miles
function distanceMiles(lat1, lon1, lat2, lon2) {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Parse "HH:MM" to minutes since midnight
function timeToMinutes(t) {
  if (!t) return 0;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Find nearest minyanim based on user lat/lon, current time, and optional prayer type.
 * Returns up to 5 results sorted by distance, filtered to upcoming minyanim today
 * (or falls back to the next 3 days if nothing is left today).
 */
function findNearestMinyanim(userLat, userLon, prayerType = "any", maxResults = 5) {
  const now = new Date();
  const currentDay = DAY_NAMES[now.getDay()];
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  // Build candidate list with distance
  let candidates = minyanData
    .filter((m) => m.Latitude && m.Longitude)
    .map((m) => ({
      ...m,
      distanceMiles: parseFloat(distanceMiles(userLat, userLon, m.Latitude, m.Longitude).toFixed(1)),
    }));

  // Apply prayer type filter
  if (prayerType && prayerType !== "any") {
    candidates = candidates.filter((m) => m.Type === prayerType);
  }

  // Try today first — upcoming minyanim
  const todayUpcoming = candidates
    .filter((m) => m["Day Type"] === currentDay && timeToMinutes(m["Time Sort"]) >= currentMinutes - 30)
    .sort((a, b) => a.distanceMiles - b.distanceMiles);

  if (todayUpcoming.length >= 3) {
    const label = formatLabel(prayerType, currentDay, "today");
    return todayUpcoming.slice(0, maxResults).map((m) => ({ ...m, label }));
  }

  // Fall back: look ahead up to 3 days
  for (let i = 1; i <= 3; i++) {
    const nextDate = new Date(now.getTime() + i * 86400000);
    const nextDay = DAY_NAMES[nextDate.getDay()];
    const nextCandidates = candidates
      .filter((m) => m["Day Type"] === nextDay)
      .sort((a, b) => a.distanceMiles - b.distanceMiles);

    if (nextCandidates.length > 0) {
      const label = formatLabel(prayerType, nextDay, i === 1 ? "tomorrow" : nextDay);
      return nextCandidates.slice(0, maxResults).map((m) => ({ ...m, label }));
    }
  }

  return [];
}

function formatLabel(prayerType, day, dayLabel) {
  const prayer = prayerType === "any" ? "All Tefillot" : prayerType;
  return `${prayer} — ${dayLabel === day ? day : dayLabel}`;
}

module.exports = { findNearestMinyanim };
