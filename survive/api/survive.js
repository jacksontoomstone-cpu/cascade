// Survive leaderboard: each day's best survival time per player name.
//
//   POST /api/survive  { d: day number, n: name, t: hundredths of a second survived }
//   GET  /api/survive?d=1  ->  { top: [ { n: name, t: hundredths }, ... ] }   (best 10, longest first)
//
// Storage is one Redis sorted set per day (key sv:<day>), scored by time. A name only ever moves up:
// a slower run never replaces a faster one. Sets expire after 60 days. Uses the Redis (Upstash) database; deploy it with the game as api/survive.js.
const DB_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const DB_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const EPOCH = Date.UTC(2026, 11, 5);          // day 1, same as survive.html
const NAME_OK = /^[A-Za-z0-9 _.-]{1,14}$/;    // same rule as survive.html
const TOP = 10;

async function redis(commands) {
  const r = await fetch(`${DB_URL}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${DB_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`database answered ${r.status}`);
  return r.json();
}

// players' days start at their own midnight, so allow one day either side of the server's day
const dayOk = v => {
  const d = Number(v), server = Math.floor((Date.now() - EPOCH) / 864e5) + 1;
  return Number.isInteger(d) && d >= 1 && Math.abs(d - server) <= 1 ? d : null;
};

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!DB_URL || !DB_TOKEN) return res.status(503).json({ error: "leaderboard database not connected" });
  try {
    if (req.method === "GET") {
      const d = dayOk(req.query.d);
      if (d === null) return res.status(400).json({ error: "bad day" });
      const [out] = await redis([["ZRANGE", `sv:${d}`, 0, TOP - 1, "REV", "WITHSCORES"]]);
      const flat = (out && out.result) || [], top = [];
      for (let k = 0; k + 1 < flat.length; k += 2) top.push({ n: String(flat[k]), t: Number(flat[k + 1]) });
      return res.status(200).json({ top });
    }
    if (req.method === "POST") {
      let body = req.body;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
      if (!body || typeof body !== "object") return res.status(400).json({ error: "bad request" });
      const d = dayOk(body.d);
      if (d === null) return res.status(400).json({ error: "bad day" });
      const n = typeof body.n === "string" ? body.n.trim().replace(/\s+/g, " ") : "";
      if (!NAME_OK.test(n)) return res.status(400).json({ error: "bad name" });
      const t = Math.round(Number(body.t));
      if (!(t >= 1 && t <= 6 * 3600 * 100)) return res.status(400).json({ error: "bad time" });
      await redis([
        ["ZADD", `sv:${d}`, "GT", t, n],
        ["EXPIRE", `sv:${d}`, 60 * 86400],
      ]);
      return res.status(200).json({ ok: true });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  } catch (e) {
    return res.status(502).json({ error: String(e.message || e) });
  }
};
