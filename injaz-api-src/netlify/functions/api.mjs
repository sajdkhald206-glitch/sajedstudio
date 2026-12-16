// Injaz (SAJED STUDIO) — accounts API: register / login / sync / contact / admin.
// Passwords: PBKDF2-SHA256 (210k iterations, per-user salt). Sessions: random tokens, stored hashed.
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const ORIGINS = ["https://sajdkhald206-glitch.github.io", "http://localhost:8765", "http://localhost:8766", "http://localhost:8767", "http://localhost:8768", "http://localhost:8770"];
const SESSION_DAYS = 120, MAX_FAILS = 5, LOCK_MIN = 15, MAX_STATE = 200_000;
const db = () => getStore({ name: "injaz", consistency: "strong" });
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const hashPw = (pw, salt) => crypto.pbkdf2Sync(String(pw), salt, 210000, 32, "sha256").toString("hex");
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const clean = (s, n) => String(s ?? "").replace(/[<>]/g, "").trim().slice(0, n);

// "0598..." -> "970598..." ; "+970 59..." -> "97059..." ; "00970..." -> "970..."
function normPhone(p) {
  let d = String(p ?? "").replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (/^0(5|6)\d{8}$/.test(d)) d = "970" + d.slice(1);
  return /^\d{9,15}$/.test(d) ? d : "";
}
const okPw = (pw) => typeof pw === "string" && pw.length >= 6 && pw.length <= 64;

function cors(req) {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Frame-Options": "DENY",
  };
}

async function newSession(store, phone) {
  const token = crypto.randomBytes(32).toString("base64url");
  await store.setJSON("s/" + sha(token), { phone, exp: Date.now() + SESSION_DAYS * 864e5 });
  return token;
}
async function userOf(store, token) {
  if (!token || typeof token !== "string") return null;
  const s = await store.get("s/" + sha(token), { type: "json" });
  if (!s || s.exp < Date.now()) return null;
  const u = await store.get("u/" + s.phone, { type: "json" });
  return u ? { u, phone: s.phone } : null;
}
const pub = (u) => ({ name: u.name, nameEn: u.nameEn, phone: u.phoneRaw || u.phone, spec: u.spec, uni: u.uni, lang: u.lang, sid: u.sid, reg: u.reg });
function cleanState(st) {
  if (!st || typeof st !== "object") return {};
  const o = { ...st }; delete o.pin; delete o.token; delete o.pw;
  const j = JSON.stringify(o);
  return j.length > MAX_STATE ? null : o;
}

async function limited(store, req, bucket, max, windowMs) {
  const ip = req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "?";
  const k = "rl/" + bucket + "/" + sha(ip + "|" + Math.floor(Date.now() / windowMs));
  const c = (await store.get(k, { type: "json" })) || { n: 0 };
  if (c.n >= max) return true;
  await store.setJSON(k, { n: c.n + 1 });
  return false;
}

export default async (req) => {
  const H = cors(req);
  const out = (status, body) => new Response(JSON.stringify(body || {}), { status, headers: H });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: H });
  if (req.method !== "POST") return out(405, { error: "method" });
  let b; try { b = await req.json(); } catch { return out(400, { error: "json" }); }
  const store = db(), a = b.action;

  try {
    if (a === "register") {
      if (await limited(store, req, "reg", 8, 36e5)) return out(429, { error: "rate", mins: 60 });
      const phone = normPhone(b.phone), name = clean(b.name, 70).replace(/\s+/g, " ");
      if (!phone) return out(400, { error: "phone" });
      if (name.split(" ").length < 4) return out(400, { error: "name" });
      if (!okPw(b.password)) return out(400, { error: "password" });
      const st = cleanState(b.state); if (st === null) return out(413, { error: "big" });
      const salt = crypto.randomBytes(16).toString("hex");
      const now = Date.now();
      const u = {
        phone, phoneRaw: clean(b.phone, 20), name, nameEn: clean(b.nameEn, 70), spec: clean(b.spec, 4), uni: clean(b.uni, 60), lang: b.lang === "en" ? "en" : "ar",
        sid: clean(st.sid, 20) || "INJ-" + crypto.randomBytes(3).toString("hex").toUpperCase(), reg: clean(st.reg, 10) || new Date().toISOString().slice(0, 10),
        salt, hash: hashPw(b.password, salt), created: now, updated: now, state: st,
      };
      if (await store.getMetadata("u/" + phone)) return out(409, { error: "exists" });
      const r = await store.setJSON("u/" + phone, u, { onlyIfNew: true });
      if (r && r.modified === false) return out(409, { error: "exists" });
      return out(200, { token: await newSession(store, phone), profile: pub(u), state: u.state, updated: now });
    }

    if (a === "login") {
      const phone = normPhone(b.phone);
      if (!phone || typeof b.password !== "string") return out(400, { error: "input" });
      if (await limited(store, req, "login", 30, 9e5)) return out(429, { error: "rate", mins: 15 });
      const lk = (await store.get("l/" + phone, { type: "json" })) || { n: 0, until: 0 };
      if (lk.until > Date.now()) return out(429, { error: "locked", mins: Math.ceil((lk.until - Date.now()) / 6e4) });
      const u = await store.get("u/" + phone, { type: "json" });
      if (!u) return out(404, { error: "nouser" });
      if (!eq(hashPw(b.password, u.salt), u.hash)) {
        lk.n = (lk.n || 0) + 1; if (lk.n >= MAX_FAILS) { lk.until = Date.now() + LOCK_MIN * 6e4; lk.n = 0; }
        await store.setJSON("l/" + phone, lk);
        return out(403, { error: "wrong", left: lk.until > Date.now() ? 0 : MAX_FAILS - lk.n });
      }
      await store.delete("l/" + phone);
      u.lastLogin = Date.now(); await store.setJSON("u/" + phone, u);
      return out(200, { token: await newSession(store, phone), profile: pub(u), state: u.state || {}, updated: u.updated });
    }

    if (a === "me" || a === "save" || a === "logout" || a === "password" || a === "msg" && b.token) {
      const me = await userOf(store, b.token);
      if (!me) return out(401, { error: "session" });
      const { u, phone } = me;
      if (a === "me") return out(200, { profile: pub(u), state: u.state || {}, updated: u.updated });
      if (a === "logout") { await store.delete("s/" + sha(b.token)); return out(200, { ok: true }); }
      if (a === "password") {
        if (!eq(hashPw(String(b.old || ""), u.salt), u.hash)) return out(403, { error: "wrong" });
        if (!okPw(b.password)) return out(400, { error: "password" });
        u.salt = crypto.randomBytes(16).toString("hex"); u.hash = hashPw(b.password, u.salt); await store.setJSON("u/" + phone, u);
        return out(200, { ok: true });
      }
      if (a === "save") {
        const st = cleanState(b.state); if (st === null) return out(413, { error: "big" });
        if (b.base && u.updated && b.base < u.updated - 1000 && !b.force) return out(409, { error: "newer", state: u.state, updated: u.updated });
        u.state = st; u.updated = Date.now();
        for (const k of ["name", "nameEn", "spec", "uni", "lang"]) if (st[k] !== undefined) u[k] = clean(st[k], k === "spec" ? 4 : 70);
        await store.setJSON("u/" + phone, u);
        return out(200, { updated: u.updated });
      }
      if (a === "msg") {
        const text = clean(b.text, 2000); if (!text) return out(400, { error: "empty" });
        await store.setJSON("m/" + Date.now() + "-" + crypto.randomBytes(3).toString("hex"), { at: Date.now(), phone, name: u.name, sid: u.sid, topic: clean(b.topic, 60), text });
        return out(200, { ok: true });
      }
    }

    if (a === "msg") { // contact without account
      const text = clean(b.text, 2000); if (!text) return out(400, { error: "empty" });
      const day = new Date().toISOString().slice(0, 13), rk = "r/" + sha((req.headers.get("x-nf-client-connection-ip") || "") + day);
      const rc = (await store.get(rk, { type: "json" })) || { n: 0 }; if (rc.n >= 10) return out(429, { error: "rate" });
      await store.setJSON(rk, { n: rc.n + 1 });
      await store.setJSON("m/" + Date.now() + "-" + crypto.randomBytes(3).toString("hex"), { at: Date.now(), name: clean(b.name, 70), phone: clean(b.phone, 20), topic: clean(b.topic, 60), text });
      return out(200, { ok: true });
    }

    if (a === "admin") {
      const want = process.env.ADMIN_HASH || "";
      const ip = req.headers.get("x-nf-client-connection-ip") || "?", ak = "al/" + sha(ip);
      const al = (await store.get(ak, { type: "json" })) || { n: 0, until: 0 };
      if (al.until > Date.now()) return out(429, { error: "locked", mins: Math.ceil((al.until - Date.now()) / 6e4) });
      if (!want || !eq(sha(String(b.pw || "")), want)) {
        al.n = (al.n || 0) + 1; if (al.n >= 5) { al.until = Date.now() + 30 * 6e4; al.n = 0; }
        await store.setJSON(ak, al); await new Promise((r) => setTimeout(r, 800));
        return out(403, { error: "admin" });
      }
      if (al.n) await store.delete(ak);
      if (b.op === "check") return out(200, { ok: true });
      if (b.op === "list") {
        const { blobs } = await store.list({ prefix: "u/" });
        const users = [];
        for (const { key } of blobs) {
          const u = await store.get(key, { type: "json" }); if (!u) continue;
          const st = u.state || {}, les = st.les || {};
          users.push({ ...pub(u), created: u.created, updated: u.updated, lastLogin: u.lastLogin || 0, pts: st.pts || 0,
            done: Object.fromEntries(Object.entries(les).map(([c, v]) => [c, Object.keys(v || {}).length])), certs: Object.keys(st.certs || {}) });
        }
        const mk = (await store.list({ prefix: "m/" })).blobs.map((x) => x.key).sort().reverse().slice(0, 200);
        const msgs = []; for (const k of mk) { const m = await store.get(k, { type: "json" }); if (m) msgs.push({ id: k, ...m }); }
        users.sort((x, y) => y.created - x.created);
        return out(200, { users, msgs });
      }
      if (b.op === "reset") {
        const phone = normPhone(b.phone), u = phone && (await store.get("u/" + phone, { type: "json" }));
        if (!u) return out(404, { error: "nouser" }); if (!okPw(b.password)) return out(400, { error: "password" });
        u.salt = crypto.randomBytes(16).toString("hex"); u.hash = hashPw(b.password, u.salt); await store.setJSON("u/" + phone, u); await store.delete("l/" + phone);
        return out(200, { ok: true });
      }
      if (b.op === "delmsg") { if (String(b.id || "").startsWith("m/")) await store.delete(b.id); return out(200, { ok: true }); }
      if (b.op === "deluser") { const phone = normPhone(b.phone); if (phone) await store.delete("u/" + phone); return out(200, { ok: true }); }
      return out(400, { error: "op" });
    }
    return out(400, { error: "action" });
  } catch (e) {
    console.error(e);
    return out(500, { error: "server" });
  }
};

export const config = { path: "/api" };
