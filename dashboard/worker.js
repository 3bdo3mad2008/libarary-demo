// Dashboard for library/print shop orders — Abdallah Emad automation
// Bindings: KV (namespace), API_KEY, USERS_JSON ({"user":"pass"}), ADMIN_PASSWORD (secret)
// Client password changed inside dashboard: KV password:<user> overrides USERS_JSON.
// Sensitive internal settings (n8n webhook) need a SEPARATE admin password gate:
// KV admin_password overrides ADMIN_PASSWORD; admin session cookie is separate
// and short-lived. Client session alone can never read/write settings.

// Multi-item orders: marking one item unavailable must NEVER reject the whole
// invoice. Only the marked items are reported unavailable; the rest is
// confirmed/prepared. Whole-order unavailable only when every item is marked.
function arabicDigits(v) {
  return String(v == null ? "" : v).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
}
function cleanQty(v, fallback = 1) {
  const n = Math.floor(Number(arabicDigits(v).replace(/[^\d.]/g, "")));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 9999) : fallback;
}
function cleanPrice(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const cleaned = arabicDigits(v).replace(/٫/g, ".").replace(/,/g, ".").replace(/[^\d.]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}
function fmtMoney(n) {
  const v = Math.round(Number(n) * 100) / 100;
  return Number.isInteger(v) ? String(v) : String(v).replace(/0+$/, "").replace(/\.$/, "");
}
// Legacy strings carry quantity inline: "2 × كشكول" or "كشكول × 2".
function parseLegacyItem(raw) {
  const orig = String(raw || "").trim().replace(/^[-•*]\s*/, "");
  let m = arabicDigits(orig).match(/^(\d{1,4})\s*[×xX*]\s*(.+)$/);
  if (m) return { name: m[2].trim(), qty: cleanQty(m[1]) };
  m = arabicDigits(orig).match(/^(.+?)(?:\s+[×xX*]\s*|\s*[×xX*]\s+)(\d{1,4})$/);
  if (m && m[1].trim()) return { name: m[1].trim(), qty: cleanQty(m[2]) };
  return { name: orig.replace(/^\d+[.)]\s*/, "").trim(), qty: 1 };
}
const PAPER_SIZES = ["A5", "A4", "A3", "A2", "A1"];
function cleanSize(v) {
  const t = String(v || "").trim().toUpperCase();
  return PAPER_SIZES.includes(t) ? t : null;
}
function cleanColorMode(v) {
  const t = String(v || "").trim().toLowerCase();
  if (["bw", "b/w", "black_white", "blackwhite", "mono", "أبيض وأسود", "ابيض واسود", "أسود", "اسود"].includes(t)) return "bw";
  if (["color", "colour", "colors", "ألوان", "الوان", "ملون", "مcolor"].includes(t)) return "color";
  return null;
}
function cleanPosInt(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Math.floor(Number(arabicDigits(v).replace(/[^\d.]/g, "")));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 100000) : null;
}
function defaultPaperPrices() {
  const out = {};
  for (const size of PAPER_SIZES) out[size] = { bw: null, color: null };
  return out;
}
function sanitizePaperPrices(raw) {
  const out = defaultPaperPrices();
  const r = raw && typeof raw === "object" ? raw : {};
  for (const size of PAPER_SIZES) {
    const row = r[size] && typeof r[size] === "object" ? r[size] : {};
    out[size] = { bw: cleanPrice(row.bw ?? row.black_white), color: cleanPrice(row.color ?? row.colour) };
  }
  return out;
}
function normalizeItems(raw, details) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string" && raw.trim()) list = raw.split(/\n|،|,/);
  let items = list.map((it) => {
    if (it && typeof it === "object") {
      const parsed = parseLegacyItem(it.name || it.label || it.text || it.title || "");
      const qtyRaw = it.qty ?? it.quantity ?? it.count;
      const qty = qtyRaw === undefined || qtyRaw === null || qtyRaw === "" ? parsed.qty : cleanQty(qtyRaw, parsed.qty);
      return {
        name: parsed.name,
        qty,
        unit_price: cleanPrice(it.unit_price ?? it.unitPrice ?? it.price),
        unit_price_override: cleanPrice(it.unit_price_override ?? it.price_override ?? it.override_unit_price),
        size: cleanSize(it.size ?? it.paper_size ?? it.paperSize),
        color_mode: cleanColorMode(it.color_mode ?? it.colorMode ?? it.color ?? it.colour ?? it.mode),
        pages: cleanPosInt(it.pages ?? it.page_count ?? it.pageCount ?? it.num_pages),
        copies: cleanPosInt(it.copies ?? it.copy_count ?? it.copyCount) || qty,
        paper_price: cleanPrice(it.paper_price ?? it.paperPrice),
        unavailable: Boolean(it.unavailable),
      };
    }
    const parsed = parseLegacyItem(it);
    return { name: parsed.name, qty: parsed.qty, unit_price: null, unit_price_override: null, size: null, color_mode: null, pages: null, copies: parsed.qty, paper_price: null, unavailable: false };
  }).filter((it) => it.name);
  if (!items.length && details) {
    items = String(details).split(/\n/).map((l) => l.trim()).filter(Boolean)
      .map((l) => { const parsed = parseLegacyItem(l); return { name: parsed.name, qty: parsed.qty, unit_price: null, unit_price_override: null, size: null, color_mode: null, pages: null, copies: parsed.qty, paper_price: null, unavailable: false }; })
      .filter((it) => it.name);
  }
  return items.slice(0, 50);
}
function splitItems(order) {
  const items = normalizeItems(order.items, order.details);
  return {
    items,
    unavailable: items.filter((i) => i.unavailable).map((i) => i.name),
    available: items.filter((i) => !i.unavailable).map((i) => i.name),
  };
}
// Pricing: total counts AVAILABLE items only, and is only "confirmed" when
// every available item has a unit price the owner filled in. Never invent one.
function isPrintItem(i) { return Boolean(i && i.size && i.color_mode && i.pages); }
function pricingSummary(items, paperPrices) {
  const matrix = sanitizePaperPrices(paperPrices);
  const available = (items || []).filter((i) => !i.unavailable);
  const priced = [], unpriced = [];
  for (const i of available) {
    const qty = cleanQty(i.qty);
    const copies = cleanPosInt(i.copies) || qty;
    let entry = null;
    if (isPrintItem(i) && i.unit_price_override !== null && i.unit_price_override !== undefined) {
      // Owner override: price per page, line = pages x copies x override.
      const eff = cleanPrice(i.unit_price_override);
      entry = { name: i.name, qty: copies, unit_price: eff, line_total: Math.round(i.pages * copies * eff * 100) / 100, size: i.size, color_mode: i.color_mode, pages: i.pages, copies, paper_price: matrix[i.size][i.color_mode], price_source: "owner_override" };
    } else if (isPrintItem(i) && matrix[i.size][i.color_mode] !== null) {
      // Fixed paper price from dashboard settings (single source).
      const eff = matrix[i.size][i.color_mode];
      entry = { name: i.name, qty: copies, unit_price: eff, line_total: Math.round(i.pages * copies * eff * 100) / 100, size: i.size, color_mode: i.color_mode, pages: i.pages, copies, paper_price: eff, price_source: "paper_prices" };
    } else if (i.unit_price !== null && i.unit_price !== undefined) {
      const eff = cleanPrice(i.unit_price);
      entry = { name: i.name, qty, unit_price: eff, line_total: Math.round(qty * eff * 100) / 100 };
      if (isPrintItem(i)) Object.assign(entry, { size: i.size, color_mode: i.color_mode, pages: i.pages, copies, paper_price: matrix[i.size][i.color_mode], price_source: "unit_price" });
    }
    if (entry) priced.push(entry); else unpriced.push(i.name);
  }
  const complete = available.length > 0 && unpriced.length === 0;
  const total = complete ? Math.round(priced.reduce((a, i) => a + i.line_total, 0) * 100) / 100 : null;
  return { priced_items: priced, unpriced, complete, total_egp: total };
}
function storePricing(order, paperPrices) {
  const sum = pricingSummary(normalizeItems(order.items, order.details), paperPrices);
  order.priced_items = sum.priced_items;
  order.total_egp = sum.total_egp;
  if (sum.complete) order.total = sum.total_egp;
  return sum;
}
function pricingLines(sum) {
  const lines = sum.priced_items.map((i) => i.pages
    ? `• ${i.name} (${i.size} ${i.color_mode === "bw" ? "أبيض وأسود" : "ألوان"}، ${i.pages} صفحة × ${i.copies} نسخة × ${fmtMoney(i.unit_price)} جنيه) = ${fmtMoney(i.line_total)} جنيه`
    : `• ${i.name} × ${i.qty} — ${fmtMoney(i.unit_price)} جنيه = ${fmtMoney(i.line_total)} جنيه`);
  return "\n\nتفاصيل الحساب:\n" + lines.join("\n") + `\nالإجمالي المؤكد: ${fmtMoney(sum.total_egp)} جنيه`;
}
// Merge owner-filled qty/unit_price (aligned by index) into order.items.
// Returns an Arabic error string, or null when applied/absent.
function applyPricing(order, submitted) {
  if (!Array.isArray(submitted)) return null;
  const items = normalizeItems(order.items, order.details);
  for (let i = 0; i < Math.min(items.length, submitted.length); i++) {
    const row = submitted[i];
    if (!row || typeof row !== "object") continue;
    if (row.qty !== undefined && row.qty !== null && row.qty !== "") {
      const q = Number(arabicDigits(row.qty));
      if (!Number.isInteger(q) || q <= 0) return "الكمية لازم تكون رقم صحيح أكبر من صفر لكل حاجة.";
      items[i].qty = Math.min(q, 9999);
      if (isPrintItem(items[i])) items[i].copies = items[i].qty;
    }
    if (row.copies !== undefined && row.copies !== null && row.copies !== "") {
      const c = Number(arabicDigits(row.copies));
      if (!Number.isInteger(c) || c <= 0) return "عدد النسخ لازم يكون رقم صحيح أكبر من صفر.";
      items[i].copies = Math.min(c, 9999); items[i].qty = items[i].copies;
    }
    if (row.pages !== undefined && row.pages !== null && row.pages !== "") {
      const pg = Number(arabicDigits(row.pages));
      if (!Number.isInteger(pg) || pg <= 0) return "عدد الصفحات لازم يكون رقم صحيح أكبر من صفر.";
      items[i].pages = Math.min(pg, 100000);
    }
    if (Object.prototype.hasOwnProperty.call(row, "unit_price_override")) {
      const ov = row.unit_price_override;
      if (ov === null || String(ov).trim() === "") items[i].unit_price_override = null;
      else {
        const price = cleanPrice(ov);
        if (price === null) return "سعر الصفحة لازم يكون رقم بالجنيه، راجع السعر اللي كتبته.";
        items[i].unit_price_override = price;
      }
    }
    const priceRaw = row.unit_price ?? row.unitPrice ?? row.price;
    if (priceRaw !== undefined) {
      if (priceRaw === null || String(priceRaw).trim() === "") items[i].unit_price = null;
      else {
        const price = cleanPrice(priceRaw);
        if (price === null) return "سعر الوحدة لازم يكون رقم صحيح أو عشري بالجنيه، راجع الأسعار اللي كتبتها.";
        items[i].unit_price = price;
      }
    }
  }
  order.items = items;
  return null;
}
// Once the customer confirms the rest of a partial order, show the order
// anew with ONLY the remaining items: the missing item is removed from the
// card/details/invoice, but kept in removed_items for the sheet/restock view.
// Qty/unit_price of the remaining items are preserved untouched.
function removeConfirmedMissing(order) {
  if (!order || !order.customer_confirmed_partial) return false;
  const parts = splitItems(order);
  if (!parts.unavailable.length) return false;
  const removed = [...new Set([...(Array.isArray(order.removed_items) ? order.removed_items.map(String) : []), ...parts.unavailable])];
  order.removed_items = removed;
  order.unavailable_items = removed;
  order.available_items = parts.available;
  order.items = parts.items.filter((i) => !i.unavailable).map((i) => ({ ...i, unavailable: false }));
  const detailLines = String(order.details || "").split(/\n/).map((l) => l.trim()).filter(Boolean);
  const allNames = new Set(parts.items.map((i) => i.name));
  if (detailLines.length && detailLines.every((l) => allNames.has(parseLegacyItem(l).name))) {
    order.details = order.items.map((i) => (i.qty > 1 ? `${i.qty} × ${i.name}` : i.name)).join("\n");
  } else if (detailLines.length) {
    order.details = detailLines.filter((l) => !parts.unavailable.includes(parseLegacyItem(l).name)).join("\n");
  }
  return true;
}
function cleanText(v, fallback, max = 160) {
  const t = String(v == null ? "" : v).trim().slice(0, max);
  return t || fallback;
}
function cleanColor(v, fallback) {
  const t = String(v || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(t) ? t : fallback;
}
function defaultConfig() {
  return {
    shop_name: "طلبات المكتبة",
    primary_color: "#0e9f6e",
    accent_color: "#0284c7",
    background_color: "#f3f7f4",
    texts: {
      subtitle: "الأحدث فوق، والتأكيد بدوسة زرار",
      confirm_button: "✓ صح — كله متوفر",
      missing_button: "⚠️ الطلب ناقص",
      ready_button: "تم تجهيز الأوردر",
      footer: "عبدالله عماد | أتمتة بالذكاء الاصطناعي — ai-automation.3bdo.online",
      confirm_message: "تمام، طلبك رقم {number} اتأكد وهنبدأ نجهزه.",
      ready_message: "طلبك رقم {number} جاهز للاستلام ✅ تقدر تيجي تستلمه.",
      ready_partial_message: "طلبك رقم {number} جاهز للاستلام ✅\nبس الحاجات دي مش متوفرة حاليًا:\n{missing}\nباقي طلبك جاهز، تقدر تيجي تستلمه.",
      missing_message: "معلش، الحاجات دي مش متوفرة حاليًا:\n{missing}\nباقي طلبك رقم {number} متوفر.\nأكد الأوردر بالباقي ولا نلغيه؟\nرد بـ «أكد الأوردر» لو تمام، أو «إلغاء» لو مش عايزه.",
      unavailable_message: "معلش، طلبك رقم {number} مش متوفر حاليًا. لو حابب بديل أو تعديل ابعتلنا هنا.",
    },
    features: { sheet: true, missing: true, status: true, print: true, history: true },
    paper_prices: defaultPaperPrices(),
  };
}
function sanitizeConfig(raw) {
  const d = defaultConfig();
  const r = raw && typeof raw === "object" ? raw : {};
  const t = r.texts && typeof r.texts === "object" ? r.texts : {};
  const f = r.features && typeof r.features === "object" ? r.features : {};
  const texts = {};
  for (const k of Object.keys(d.texts)) texts[k] = cleanText(t[k], d.texts[k], k.endsWith("_message") ? 600 : 160);
  const features = {};
  for (const k of Object.keys(d.features)) features[k] = f[k] === undefined ? d.features[k] : Boolean(f[k]);
  return {
    paper_prices: sanitizePaperPrices(r.paper_prices),
    shop_name: cleanText(r.shop_name, d.shop_name, 80),
    primary_color: cleanColor(r.primary_color, d.primary_color),
    accent_color: cleanColor(r.accent_color, d.accent_color),
    background_color: cleanColor(r.background_color, d.background_color),
    texts, features,
  };
}
async function getConfig(env, user) {
  try { return sanitizeConfig(JSON.parse((await env.KV.get("config:" + user)) || "{}")); }
  catch (e) { return defaultConfig(); }
}
async function saveConfig(env, user, raw) {
  // Never wipe fixed paper prices when a caller saves config without them.
  if (raw && typeof raw === "object" && raw.paper_prices === undefined) {
    try {
      const existing = JSON.parse((await env.KV.get("config:" + user)) || "{}");
      if (existing.paper_prices) raw = { ...raw, paper_prices: existing.paper_prices };
    } catch (e) {}
  }
  const cfg = sanitizeConfig(raw);
  await env.KV.put("config:" + user, JSON.stringify(cfg));
  return cfg;
}
function isAdminFor(adm, target) { return adm === "__admin__" || (adm && adm === target); }
function validWebhook(v) {
  const t = String(v || "").trim();
  if (!t) return "";
  try { const u = new URL(t); return (u.protocol === "https:" || u.protocol === "http:") ? t : null; }
  catch (e) { return null; }
}
function fillTemplate(tpl, order, unavailable, available) {
  return String(tpl || "")
    .replaceAll("{number}", String(order.number))
    .replaceAll("{missing}", unavailable.map((n) => "✗ " + n).join("\n"))
    .replaceAll("{available}", available.join("، "));
}
function buildMessage(action, order, configRaw) {
  const { unavailable, available } = splitItems(order);
  const allMissing = unavailable.length > 0 && available.length === 0;
  const someMissing = unavailable.length > 0 && available.length > 0;
  const cfg = sanitizeConfig(configRaw);
  if (allMissing || action === "unavailable") {
    let msg = fillTemplate(cfg.texts.unavailable_message, order, unavailable, available);
    if (unavailable.length && !String(cfg.texts.unavailable_message || "").includes("{missing}")) msg += "\nالحاجات اللي مش موجودة:\n" + unavailable.map((n) => "✗ " + n).join("\n");
    return msg;
  }
  // Partial request: never quote a total before the customer confirms the rest.
  if (action === "confirm_request") return fillTemplate(cfg.texts.missing_message, order, unavailable, available);
  const base = action === "ready"
    ? fillTemplate(someMissing ? cfg.texts.ready_partial_message : cfg.texts.ready_message, order, unavailable, available)
    : fillTemplate(cfg.texts.confirm_message, order, unavailable, available);
  const sum = pricingSummary(splitItems(order).items, cfg.paper_prices);
  return sum.complete ? base + pricingLines(sum) : base;
}
const MESSAGES = { confirm: true, unavailable: true, ready: true, partial: true };

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
async function sessionUser(req, env) {
  const t = parseCookies(req).session;
  if (!t) return null;
  const user = await env.KV.get("session:" + t);
  if (!user) return null;
  const users = await allUsers(env);
  return users[user] ? user : null;
}
async function getOrders(env, user) {
  return JSON.parse((await env.KV.get("orders:" + user)) || "[]");
}
async function saveOrders(env, user, orders) {
  await env.KV.put("orders:" + user, JSON.stringify(orders.slice(-300)));
}
async function adminUser(req, env) {
  const t = parseCookies(req).admin_session;
  if (!t) return null;
  return await env.KV.get("admin_session:" + t);
}
async function effectiveAdminPassword(env) {
  const changed = await env.KV.get("admin_password");
  if (changed) return changed;
  return env.ADMIN_PASSWORD || ""; // fail closed: no fallback password
}
async function allUsers(env) {
  // Multi-account: base users from USERS_JSON + accounts Abdallah adds from the
  // admin settings (KV users_extra). Each username = one library/place, and
  // orders/settings are stored per username, so accounts never see each other.
  let base = {};
  try { base = JSON.parse(env.USERS_JSON || "{}"); } catch (e) { base = {}; }
  let extra = {};
  try { extra = JSON.parse((await env.KV.get("users_extra")) || "{}"); } catch (e) { extra = {}; }
  // Each added account also lives under its own key user:<name>, so creating or
  // deleting one account can never overwrite another account (KV eventual
  // consistency made the single users_extra blob racy).
  const users = { ...base, ...extra };
  try {
    const listed = await env.KV.list({ prefix: "user:" });
    for (const k of listed.keys) {
      const name = k.name.slice(5);
      const pass = await env.KV.get(k.name);
      if (name && pass) users[name] = pass;
    }
  } catch (e) {}
  return users;
}
async function effectivePassword(env, user) {
  const changed = await env.KV.get("password:" + user);
  if (changed) return changed;
  const users = await allUsers(env);
  return users[user] || null;
}
// API auth for n8n: master API_KEY + body.user, OR a per-library key
// (KV api_key:<user>, created in admin settings) which forces that user.
async function apiUser(req, env, claimedUser) {
  const key = req.headers.get("x-api-key") || "";
  const users = await allUsers(env);
  if (key && env.API_KEY && key === env.API_KEY) {
    const user = String(claimedUser || Object.keys(users)[0] || "").trim().toLowerCase();
    return users[user] ? user : null;
  }
  if (key) {
    for (const user of Object.keys(users)) {
      const own = await env.KV.get("api_key:" + user);
      if (own && own === key) return user;
    }
  }
  return null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    // ---- n8n -> dashboard: new completed order ----
    if (path === "/api/orders" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const user = await apiUser(req, env, b.user);
      if (!user) return json({ ok: false, error: "bad api key or unknown user" }, 401);
      const orders = await getOrders(env, user);
      const today = new Date().toISOString().slice(0, 10);
      const number = orders.filter((o) => o.date === today).length + 1;
      const order = {
        id: crypto.randomUUID(), number, date: today, status: "new",
        customer_name: b.customer_name || "", customer_phone: b.customer_phone || "",
        whatsapp_chat_id: b.whatsapp_chat_id || "",
        details: b.details || (typeof b.items === "string" ? b.items : ""),
        items: normalizeItems(b.items, b.details),
        order_uid: b.order_uid || "", file_name: b.file_name || "", file_url: b.file_url || (b.order_uid && await env.KV.get("pdf:" + b.order_uid) ? "/api/orders/pdf?uid=" + encodeURIComponent(b.order_uid) : ""), total: b.total || "", created_at: new Date().toISOString(),
      };
      const cfg = await getConfig(env, user);
      storePricing(order, cfg.paper_prices);
      if (!order.total_egp && order.total_egp !== 0) { order.total_egp = null; }
      orders.push(order);
      await saveOrders(env, user, orders);
      return json({ ok: true, order, paper_prices: cfg.paper_prices });
    }


    // ---- n8n -> dashboard: customer confirmed/cancelled a partial order ----
    if (path === "/api/orders/customer-reply" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const user = await apiUser(req, env, b.user);
      if (!user) return json({ ok: false, error: "bad api key or unknown user" }, 401);
      const decision = b.decision === "cancel" ? "cancel" : b.decision === "confirm" ? "confirm" : null;
      if (!decision) return json({ ok: false, error: "decision confirm|cancel required" }, 400);
      const orders = await getOrders(env, user);
      let order = null;
      if (b.order_id) order = orders.find((o) => o.id === b.order_id && o.status === "awaiting_customer");
      if (!order && b.order_uid) order = orders.find((o) => o.order_uid === b.order_uid && o.status === "awaiting_customer");
      if (!order) {
        const chat = String(b.whatsapp_chat_id || "");
        const phone = String(b.customer_phone || "").replace(/\D/g, "");
        order = orders.slice().reverse().find((o) => o.status === "awaiting_customer" &&
          ((chat && o.whatsapp_chat_id === chat) || (phone && String(o.customer_phone || "").replace(/\D/g, "") === phone)));
      }
      if (!order) return json({ ok: false, error: "no awaiting order for this customer" }, 404);
      if (decision === "confirm") {
        order.status = "confirmed";
        order.customer_confirmed_partial = true;
        removeConfirmedMissing(order);
        const cfg = await getConfig(env, user);
        const sum = storePricing(order, cfg.paper_prices);
        order.updated_at = new Date().toISOString();
        await saveOrders(env, user, orders);
        let message_text = `تمام، أكدنا طلبك رقم ${order.number} بالحاجات المتوفرة وهنبدأ نجهزه، وهنبعتلك لما يبقى جاهز للاستلام.`;
        if (sum.complete) message_text += pricingLines(sum);
        return json({ ok: true, order, message_text, priced_items: sum.complete ? sum.priced_items : [], total_egp: sum.total_egp, paper_prices: cfg.paper_prices });
      }
      order.status = "cancelled";
      order.updated_at = new Date().toISOString();
      await saveOrders(env, user, orders);
      return json({ ok: true, order, message_text: `تمام، لغينا طلبك رقم ${order.number}. لو احتجت حاجة تانية ابعتلنا هنا.` });
    }

    // ---- n8n -> dashboard: customer PDF binary, stored with the order ----
    if (path === "/api/orders/pdf" && req.method === "POST") {
      const form = await req.formData().catch(() => null);
      const uid = form ? String(form.get("order_uid") || "") : "";
      const file = form ? form.get("file") : null;
      if (!uid || !file || typeof file === "string") return json({ ok: false, error: "order_uid and file required" }, 400);
      const buf = await file.arrayBuffer();
      if (!buf.byteLength) return json({ ok: false, error: "empty file" }, 400);
      const user = await apiUser(req, env, String(form.get("user") || ""));
      if (!user) return json({ ok: false, error: "bad api key or unknown user" }, 401);
      await env.KV.put("pdf:" + uid, buf, { expirationTtl: 60 * 60 * 24 * 30 });
      {
        const orders = await getOrders(env, user);
        const o = orders.find((x) => x.order_uid === uid);
        if (o) { o.file_url = "/api/orders/pdf?uid=" + encodeURIComponent(uid); o.file_name = o.file_name || file.name || "order.pdf"; await saveOrders(env, user, orders); }
      }
      return json({ ok: true, order_uid: uid, bytes: buf.byteLength });
    }

    // ---- workflow -> dashboard: fixed paper prices (single source) ----
    // GET /api/paper-prices?user=<account> with x-api-key (master or per-account).
    // Blank/null in the matrix = price unknown; workflow must not invent it.
    if (path === "/api/paper-prices" && req.method === "GET" && req.headers.get("x-api-key")) {
      const user = await apiUser(req, env, url.searchParams.get("user") || "");
      if (!user) return json({ ok: false, error: "bad api key or unknown user" }, 401);
      const cfg = await getConfig(env, user);
      return json({ ok: true, user, currency: "EGP", unit: "per_page", sizes: PAPER_SIZES, paper_prices: cfg.paper_prices });
    }

    // ---- login / logout ----
    if (path === "/api/login" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const username = String(b.username || "").trim().toLowerCase();
      const expected = username ? await effectivePassword(env, username) : null;
      if (!expected || !b.password || expected !== b.password) return json({ ok: false, error: "اسم المستخدم أو كلمة السر غلط" }, 401);
      const token = crypto.randomUUID() + crypto.randomUUID();
      await env.KV.put("session:" + token, username, { expirationTtl: 60 * 60 * 12 });
      // Session cookie (no Max-Age): closing the browser ends the session,
      // and the page also asks for login on every fresh visit.
      return json({ ok: true, user: username }, 200, { "set-cookie": `session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax` });
    }
    if (path === "/api/logout" && req.method === "POST") {
      const c = parseCookies(req);
      if (c.session) await env.KV.delete("session:" + c.session);
      if (c.admin_session) await env.KV.delete("admin_session:" + c.admin_session);
      const h = new Headers({ "content-type": "application/json; charset=utf-8" });
      h.append("set-cookie", "session=; Path=/; Max-Age=0");
      h.append("set-cookie", "admin_session=; Path=/; Max-Age=0");
      return new Response(JSON.stringify({ ok: true }), { headers: h });
    }

    // ---- standalone admin entry (outside user login) ----
    if (path === "/api/admin/login" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const expected = await effectiveAdminPassword(env);
      if (!expected || !b.password || b.password !== expected) return json({ ok: false, error: "كلمة سر الأدمن غلط" }, 401);
      const token = crypto.randomUUID() + crypto.randomUUID();
      await env.KV.put("admin_session:" + token, "__admin__", { expirationTtl: 60 * 60 * 2 });
      return json({ ok: true }, 200, { "set-cookie": `admin_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 2}` });
    }

    // ---- authenticated API ----
    if (path.startsWith("/api/")) {
      const user = await sessionUser(req, env);
      const adm = await adminUser(req, env);
      if (!user && adm !== "__admin__") return json({ ok: false, error: "login required" }, 401);
      if (!user && !path.startsWith("/api/admin/")) return json({ ok: false, error: "login required" }, 401);


      if (path === "/api/orders/pdf" && req.method === "GET") {
        const uid = url.searchParams.get("uid") || "";
        const mine = (await getOrders(env, user)).some((o) => o.order_uid === uid);
        if (!mine) return json({ ok: false, error: "pdf not found" }, 404);
        const buf = uid ? await env.KV.get("pdf:" + uid, "arrayBuffer") : null;
        if (!buf) return json({ ok: false, error: "pdf not found" }, 404);
        return new Response(buf, { headers: { "content-type": "application/pdf", "content-disposition": "inline; filename=order.pdf", "cache-control": "private, no-store" } });
      }
      if (path === "/api/orders" && req.method === "GET") {
        const orders = await getOrders(env, user);
        for (const o of orders) o.items = normalizeItems(o.items, o.details);
        // Legacy confirmed partial orders: clean the missing item out of the
        // displayed order too (archived in removed_items for the sheet).
        if (orders.map((o) => removeConfirmedMissing(o)).some(Boolean)) await saveOrders(env, user, orders);
        const admin = isAdminFor(adm, user);
        const cfg = await getConfig(env, user);
        return json({ ok: true, user, admin_unlocked: admin, config: cfg, paper_prices: cfg.paper_prices, orders: orders.slice().reverse() });
      }
      // ---- admin gate: separate password-only unlock for internal settings ----
      if (path === "/api/admin/unlock" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const expected = await effectiveAdminPassword(env);
        if (!expected || !b.password || b.password !== expected) return json({ ok: false, error: "كلمة سر الأدمن غلط" }, 401);
        const token = crypto.randomUUID() + crypto.randomUUID();
        await env.KV.put("admin_session:" + token, "__admin__", { expirationTtl: 60 * 60 * 2 });
        return json({ ok: true }, 200, { "set-cookie": `admin_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 2}` });
      }
      if (path === "/api/admin/lock" && req.method === "POST") {
        const t = parseCookies(req).admin_session;
        if (t) await env.KV.delete("admin_session:" + t);
        return json({ ok: true }, 200, { "set-cookie": "admin_session=; Path=/; Max-Age=0" });
      }
      if (path === "/api/admin/change-password" && req.method === "POST") {
        if (adm !== user && adm !== "__admin__") return json({ ok: false, error: "admin required" }, 403);
        const b = await req.json().catch(() => ({}));
        const current = await effectiveAdminPassword(env);
        if (!b.current_password || b.current_password !== current) return json({ ok: false, error: "كلمة سر الأدمن الحالية غلط" }, 400);
        if (!b.new_password || String(b.new_password).length < 6) return json({ ok: false, error: "كلمة سر الأدمن الجديدة لازم تكون 6 حروف أو أرقام على الأقل" }, 400);
        await env.KV.put("admin_password", String(b.new_password));
        return json({ ok: true });
      }
      if (path === "/api/change-password" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const current = await effectivePassword(env, user);
        if (!b.current_password || b.current_password !== current) return json({ ok: false, error: "كلمة السر الحالية غلط" }, 400);
        if (!b.new_password || String(b.new_password).length < 4) return json({ ok: false, error: "كلمة السر الجديدة لازم تكون 4 حروف أو أرقام على الأقل" }, 400);
        await env.KV.put("password:" + user, String(b.new_password));
        return json({ ok: true });
      }
      if (path === "/api/admin/users" && req.method === "GET") {
        if (adm !== user && adm !== "__admin__") return json({ ok: false, error: "admin required" }, 403);
        const users = await allUsers(env);
        const list = [];
        for (const u of Object.keys(users)) { const c = await getConfig(env, u); list.push({ username: u, shop_name: c.shop_name, has_own_api_key: Boolean(await env.KV.get("api_key:" + u)) }); }
        return json({ ok: true, users: list });
      }
      if (path === "/api/admin/users" && req.method === "POST") {
        if (adm !== user && adm !== "__admin__") return json({ ok: false, error: "admin required" }, 403);
        const b = await req.json().catch(() => ({}));
        const username = String(b.username || "").trim().toLowerCase();
        if (!/^[a-z0-9_-]{3,32}$/.test(username)) return json({ ok: false, error: "اسم المستخدم حروف إنجليزي وأرقام بس، 3 على الأقل" }, 400);
        if (!b.password || String(b.password).length < 4) return json({ ok: false, error: "كلمة السر 4 على الأقل" }, 400);
        let extra = {};
        try { extra = JSON.parse((await env.KV.get("users_extra")) || "{}"); } catch (e) { extra = {}; }
        extra[username] = String(b.password);
        await env.KV.put("users_extra", JSON.stringify(extra));
        await env.KV.put("user:" + username, String(b.password));
        await env.KV.delete("password:" + username);
        let apiKey = await env.KV.get("api_key:" + username);
        if (!apiKey || b.regenerate_key) {
          apiKey = crypto.randomUUID().replace(/-/g, "");
          await env.KV.put("api_key:" + username, apiKey);
        }
        // Full dashboard for the new account: its own config + its own webhook,
        // stored per username so accounts stay isolated from each other.
        let cfg = await getConfig(env, username);
        if (b.config || b.shop_name) cfg = await saveConfig(env, username, { ...cfg, ...(b.config || {}), shop_name: b.shop_name || (b.config && b.config.shop_name) || cfg.shop_name });
        else if (!(await env.KV.get("config:" + username))) cfg = await saveConfig(env, username, cfg);
        if (Object.prototype.hasOwnProperty.call(b, "n8n_callback_url")) {
          const hook = validWebhook(b.n8n_callback_url);
          if (hook === null) return json({ ok: false, error: "لينك الـwebhook مش صحيح" }, 400);
          await env.KV.put("settings:" + username, JSON.stringify({ n8n_callback_url: hook }));
        }
        return json({ ok: true, username, api_key: apiKey, config: cfg });
      }
      if (path === "/api/admin/users" && req.method === "DELETE") {
        if (adm !== "__admin__") return json({ ok: false, error: "admin required" }, 403);
        const b = await req.json().catch(() => ({}));
        const username = String(b.username || "").trim().toLowerCase();
        let extra = {};
        try { extra = JSON.parse((await env.KV.get("users_extra")) || "{}"); } catch (e) { extra = {}; }
        let base = {};
        try { base = JSON.parse(env.USERS_JSON || "{}"); } catch (e) { base = {}; }
        const ownKey = await env.KV.get("user:" + username);
        if (base[username] && !extra[username] && !ownKey) return json({ ok: false, error: "الحساب ده أساسي، ما ينفعش يتمسح من هنا" }, 400);
        delete extra[username];
        await env.KV.put("users_extra", JSON.stringify(extra));
        for (const k of ["user:", "password:", "api_key:", "config:", "settings:", "orders:"]) await env.KV.delete(k + username);
        return json({ ok: true, username });
      }
      // ---- admin customization panel: per-account config + webhook ----
      if (path === "/api/admin/config" && req.method === "GET") {
        const target = String(url.searchParams.get("user") || user || "").trim().toLowerCase();
        if (!isAdminFor(adm, target)) return json({ ok: false, error: "admin required" }, 403);
        const users = await allUsers(env);
        if (!users[target]) return json({ ok: false, error: "الحساب مش موجود" }, 404);
        const settings = JSON.parse((await env.KV.get("settings:" + target)) || "{}");
        return json({ ok: true, username: target, config: await getConfig(env, target), n8n_callback_url: settings.n8n_callback_url || "" });
      }
      if (path === "/api/admin/config" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const target = String(b.username || user || "").trim().toLowerCase();
        if (!isAdminFor(adm, target)) return json({ ok: false, error: "admin required" }, 403);
        const users = await allUsers(env);
        if (!users[target]) return json({ ok: false, error: "الحساب مش موجود" }, 404);
        const cfg = await saveConfig(env, target, b.config || {});
        let hook;
        if (Object.prototype.hasOwnProperty.call(b, "n8n_callback_url")) {
          hook = validWebhook(b.n8n_callback_url);
          if (hook === null) return json({ ok: false, error: "لينك الـwebhook مش صحيح، لازم يبدأ بـ https://" }, 400);
          // Webhook is stored per username: changing one account never touches another.
          await env.KV.put("settings:" + target, JSON.stringify({ n8n_callback_url: hook }));
        } else {
          hook = (JSON.parse((await env.KV.get("settings:" + target)) || "{}")).n8n_callback_url || "";
        }
        return json({ ok: true, username: target, config: cfg, n8n_callback_url: hook });
      }
      if (path === "/api/settings" && req.method === "GET") {
        const target = String(url.searchParams.get("user") || user || "").trim().toLowerCase();
        if (!isAdminFor(adm, target)) return json({ ok: false, error: "admin required" }, 403);
        return json({ ok: true, username: target, settings: JSON.parse((await env.KV.get("settings:" + target)) || "{}") });
      }
      if (path === "/api/settings" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const target = String(b.username || user || "").trim().toLowerCase();
        if (!isAdminFor(adm, target)) return json({ ok: false, error: "admin required" }, 403);
        const users = await allUsers(env);
        if (!users[target]) return json({ ok: false, error: "الحساب مش موجود" }, 404);
        const hook = validWebhook(b.n8n_callback_url);
        if (hook === null) return json({ ok: false, error: "لينك الـwebhook مش صحيح" }, 400);
        const settings = { n8n_callback_url: hook };
        await env.KV.put("settings:" + target, JSON.stringify(settings));
        return json({ ok: true, username: target, settings });
      }
      if (path === "/api/paper-prices" && req.method === "GET") {
        const cfg = await getConfig(env, user);
        return json({ ok: true, user, currency: "EGP", unit: "per_page", sizes: PAPER_SIZES, paper_prices: cfg.paper_prices });
      }
      if (path === "/api/paper-prices" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const current = await getConfig(env, user);
        const cfg = await saveConfig(env, user, { ...current, paper_prices: sanitizePaperPrices(b.paper_prices || b) });
        return json({ ok: true, user, currency: "EGP", unit: "per_page", sizes: PAPER_SIZES, paper_prices: cfg.paper_prices, config: cfg });
      }
      const pm = path.match(/^\/api\/orders\/([\w-]+)\/pricing$/);
      if (pm && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const orders = await getOrders(env, user);
        const order = orders.find((o) => o.id === pm[1]);
        if (!order) return json({ ok: false, error: "order not found" }, 404);
        removeConfirmedMissing(order);
        const err = applyPricing(order, b.priced_items || b.items_pricing || b.pricing || b.items);
        if (err) return json({ ok: false, error: err }, 400);
        const cfg = await getConfig(env, user);
        const sum = storePricing(order, cfg.paper_prices);
        order.updated_at = new Date().toISOString();
        await saveOrders(env, user, orders);
        return json({ ok: true, order, priced_items: sum.priced_items, unpriced_items: sum.unpriced, total_egp: sum.total_egp, paper_prices: cfg.paper_prices });
      }
      const m = path.match(/^\/api\/orders\/([\w-]+)\/action$/);
      if (m && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const action = b.action;
        if (!MESSAGES[action]) return json({ ok: false, error: "unknown action" }, 400);
        const orders = await getOrders(env, user);
        const order = orders.find((o) => o.id === m[1]);
        if (!order) return json({ ok: false, error: "order not found" }, 404);
        const cfg = await getConfig(env, user);
        if (action === "partial" && !cfg.features.missing) return json({ ok: false, error: "ميزة «الطلب ناقص» مقفولة للحساب ده من لوحة الأدمن" }, 403);
        if ((action === "confirm" || action === "ready" || action === "unavailable") && !cfg.features.status) return json({ ok: false, error: "أزرار الحالة مقفولة للحساب ده من لوحة الأدمن" }, 403);
        removeConfirmedMissing(order);
        // Apply per-item unavailable marks sent from the checklist.
        const current = splitItems(order);
        const markedIdx = new Set(Array.isArray(b.unavailable_indexes) ? b.unavailable_indexes.map(Number) : []);
        const markedNames = new Set(Array.isArray(b.unavailable_items) ? b.unavailable_items.map(String) : []);
        // A fresh missing mark after an earlier partial confirmation starts a
        // new customer-confirmation cycle for the newly missing item.
        if ((markedIdx.size || markedNames.size) && (action === "partial" || action === "ready")) order.customer_confirmed_partial = false;
        if (!cfg.features.missing) { order.items = current.items.map((it) => ({ ...it, unavailable: false })); }
        else if (Array.isArray(b.unavailable_items) || Array.isArray(b.unavailable_indexes)) {
          order.items = current.items.map((it, i) => ({ ...it, unavailable: markedIdx.has(i) || markedNames.has(it.name) }));
        } else {
          order.items = current.items;
        }
        // Owner-filled quantity / unit price ride along with the action.
        const priceErr = applyPricing(order, b.priced_items || b.items_pricing || b.pricing);
        if (priceErr) return json({ ok: false, error: priceErr }, 400);
        // Whole-order غلط: every item counts as unavailable for the sheet/message.
        if (action === "unavailable") {
          order.items = splitItems(order).items.map((it) => ({ ...it, unavailable: true }));
        }
        const parts = splitItems(order);
        const allMissing = parts.unavailable.length > 0 && parts.available.length === 0;
        const someMissing = parts.unavailable.length > 0 && parts.available.length > 0;
        // Ready is blocked until the customer confirms the partial order.
        if (action === "ready" && (order.status === "awaiting_customer" || (someMissing && !order.customer_confirmed_partial))) {
          return json({ ok: false, error: "الطلب متعلق ومستني تأكيد العميل على الباقي، ما ينفعش يبقى جاهز قبل ما يرد" }, 409);
        }
        if (order.status === "cancelled") return json({ ok: false, error: "الطلب ده اتلغى" }, 409);
        if (action === "partial" && !someMissing && !allMissing) {
          return json({ ok: false, error: "علّم على الحاجة الناقصة الأول بـ✗ مش موجود وبعدين دوس «الطلب ناقص»" }, 400);
        }
        if (action === "confirm" && someMissing && !order.customer_confirmed_partial) {
          return json({ ok: false, error: "في حاجات معلّم عليها ناقصة، دوس زرار «الطلب ناقص» عشان نبعت للعميل ونسأله يأكد الباقي" }, 409);
        }
        // Confirmed total is required on confirm/ready: block (but keep the
        // prices already filled) until every available item has a unit price.
        // Partial requests are never blocked and never quote a total early.
        const sum = pricingSummary(splitItems(order).items, cfg.paper_prices);
        if ((action === "confirm" || action === "ready") && !allMissing && sum.unpriced.length) {
          storePricing(order, cfg.paper_prices);
          order.updated_at = new Date().toISOString();
          await saveOrders(env, user, orders);
          return json({ ok: false, error: "اكتب سعر الوحدة بالجنيه لكل حاجة متوفرة الأول عشان نحسب الإجمالي المؤكد ونبعته للعميل (للطباعة: املأ سعر الورق الثابت من الإعدادات أو اكتب سعر الصفحة في الطلب). لسه ناقص سعر: " + sum.unpriced.join("، "), unpriced_items: sum.unpriced }, 400);
        }
        order.unavailable_items = [...new Set([...(Array.isArray(order.removed_items) ? order.removed_items.map(String) : []), ...parts.unavailable])];
        order.available_items = parts.available;
        let effectiveAction = action;
        if (allMissing || action === "unavailable") {
          order.status = "unavailable";
          effectiveAction = "unavailable";
        } else if (someMissing && action === "partial") {
          // Do NOT finalize: ask the customer, order stays pending/متعلق.
          order.customer_confirmed_partial = false;
          order.status = "awaiting_customer";
          effectiveAction = "confirm_request";
        } else if (action === "ready") {
          order.status = "ready";
        } else {
          order.status = "confirmed";
        }
        const finalSum = storePricing(order, cfg.paper_prices);
        const quoteTotal = (effectiveAction === "confirm" || effectiveAction === "ready") && finalSum.complete;
        if (!quoteTotal && effectiveAction !== "confirm" && effectiveAction !== "ready") {
          // No confirmed total is quoted on partial/unavailable messages.
          order.total_egp = finalSum.total_egp;
        }
        order.updated_at = new Date().toISOString();
        await saveOrders(env, user, orders);
        const settings = JSON.parse((await env.KV.get("settings:" + user)) || "{}");
        const payload = {
          user, action: effectiveAction, order_number: order.number, order_id: order.id, order_uid: order.order_uid || "",
          status: order.status,
          customer_name: order.customer_name, customer_phone: order.customer_phone,
          whatsapp_chat_id: order.whatsapp_chat_id, message_text: buildMessage(effectiveAction, order, cfg),
          items: splitItems(order).items, unavailable_items: order.unavailable_items, available_items: parts.available,
          priced_items: quoteTotal ? finalSum.priced_items : [],
          total_egp: quoteTotal ? finalSum.total_egp : null,
          paper_prices: cfg.paper_prices,
          partial: someMissing,
        };
        let callback = "not_configured";
        if (settings.n8n_callback_url) {
          try {
            const r = await fetch(settings.n8n_callback_url, {
              method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
            });
            callback = r.ok ? "sent" : "failed_" + r.status;
          } catch (e) { callback = "failed"; }
        }
        return json({ ok: true, order, callback, payload });
      }
      return json({ ok: false, error: "not found" }, 404);
    }

    return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store, no-cache, must-revalidate" } });
  },
};

const HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>طلبات المكتبة | عبدالله عماد</title>
<style>
*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif}
:root{--green:#0e9f6e;--green-d:#0b7a55;--ink:#14231c;--muted:#64766d;--line:#e2eae5;--bg:#f3f7f4;--red:#dc2626;--blue:#0284c7;--amber:#d97706}
body{margin:0;background:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%20240%20120%27%3E%3Cg%20opacity%3D%270.16%27%3E%3Crect%20x%3D%278%27%20y%3D%2714%27%20width%3D%2786%27%20height%3D%2792%27%20rx%3D%278%27%20fill%3D%27%23bfe3cf%27%2F%3E%3Crect%20x%3D%2718%27%20y%3D%2724%27%20width%3D%2712%27%20height%3D%2734%27%20rx%3D%273%27%20fill%3D%27%230e9f6e%27%2F%3E%3Crect%20x%3D%2734%27%20y%3D%2720%27%20width%3D%2712%27%20height%3D%2738%27%20rx%3D%273%27%20fill%3D%27%23f59e0b%27%2F%3E%3Crect%20x%3D%2750%27%20y%3D%2726%27%20width%3D%2712%27%20height%3D%2732%27%20rx%3D%273%27%20fill%3D%27%230284c7%27%2F%3E%3Crect%20x%3D%2766%27%20y%3D%2722%27%20width%3D%2712%27%20height%3D%2736%27%20rx%3D%273%27%20fill%3D%27%23dc2626%27%2F%3E%3Crect%20x%3D%2716%27%20y%3D%2760%27%20width%3D%2770%27%20height%3D%276%27%20rx%3D%273%27%20fill%3D%27%237fb99a%27%2F%3E%3Crect%20x%3D%2720%27%20y%3D%2772%27%20width%3D%2711%27%20height%3D%2728%27%20rx%3D%273%27%20fill%3D%27%237c3aed%27%2F%3E%3Crect%20x%3D%2735%27%20y%3D%2768%27%20width%3D%2711%27%20height%3D%2732%27%20rx%3D%273%27%20fill%3D%27%230ea5e9%27%2F%3E%3Crect%20x%3D%2750%27%20y%3D%2774%27%20width%3D%2711%27%20height%3D%2726%27%20rx%3D%273%27%20fill%3D%27%23f59e0b%27%2F%3E%3Crect%20x%3D%2765%27%20y%3D%2770%27%20width%3D%2711%27%20height%3D%2730%27%20rx%3D%273%27%20fill%3D%27%230e9f6e%27%2F%3E%3Crect%20x%3D%27118%27%20y%3D%2752%27%20width%3D%27104%27%20height%3D%2742%27%20rx%3D%2710%27%20fill%3D%27%2314231c%27%2F%3E%3Crect%20x%3D%27132%27%20y%3D%2730%27%20width%3D%2776%27%20height%3D%2734%27%20rx%3D%274%27%20fill%3D%27%23ffffff%27%2F%3E%3Crect%20x%3D%27140%27%20y%3D%2740%27%20width%3D%2746%27%20height%3D%275%27%20rx%3D%272%27%20fill%3D%27%230e9f6e%27%2F%3E%3Crect%20x%3D%27132%27%20y%3D%2778%27%20width%3D%2776%27%20height%3D%2734%27%20rx%3D%274%27%20fill%3D%27%23ffffff%27%2F%3E%3Crect%20x%3D%27140%27%20y%3D%2788%27%20width%3D%2752%27%20height%3D%275%27%20rx%3D%272%27%20fill%3D%27%230284c7%27%2F%3E%3Ccircle%20cx%3D%27208%27%20cy%3D%2764%27%20r%3D%275%27%20fill%3D%27%2322c55e%27%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E") left 24px bottom 24px/460px auto no-repeat fixed,radial-gradient(900px 420px at 85% -80px,#d9f2e4 0,transparent 60%),var(--bg);color:var(--ink);min-height:100vh}
header{position:sticky;top:0;z-index:10;background:rgba(255,255,255,.88);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.hwrap{max-width:820px;margin:0 auto;padding:14px 18px;display:flex;align-items:center;gap:12px}
.logo{width:46px;height:46px;border-radius:14px;background:linear-gradient(135deg,var(--green),#0b7a55);color:#fff;display:grid;place-items:center;font-weight:900;font-size:18px;box-shadow:0 8px 20px rgba(14,159,110,.35);flex:none}
h1{font-size:20px;margin:0}.sub{color:var(--muted);font-size:13px;margin-top:2px}
.spacer{flex:1}
main{max-width:820px;margin:0 auto;padding:18px 16px 40px}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:4px 0 14px}
.stat{background:#fff;border:1px solid var(--line);border-radius:16px;padding:12px;text-align:center;box-shadow:0 2px 10px rgba(20,35,28,.04)}
.stat b{font-size:24px;display:block}.stat span{color:var(--muted);font-size:12.5px}
.stat.s-new b{color:var(--amber)}.stat.s-confirmed b{color:var(--green-d)}.stat.s-ready b{color:var(--blue)}
.tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}
.pill{border:1.5px solid var(--line);background:#fff;color:var(--ink);border-radius:999px;padding:9px 16px;font-size:14.5px;font-weight:700;cursor:pointer;flex:none;min-width:0}
.pill.on{background:var(--green);border-color:var(--green);color:#fff}
.search{flex:1;min-width:170px}
.card{background:#fff;border:1px solid var(--line);border-radius:20px;padding:18px;margin-bottom:14px;box-shadow:0 4px 18px rgba(20,35,28,.05)}
.card.is-new{border-right:5px solid var(--amber)}
.top{display:flex;align-items:center;gap:10px}
.num{font-size:23px;font-weight:900}
.time{color:var(--muted);font-size:13px}
.badge{margin-inline-start:auto;padding:5px 13px;border-radius:999px;font-size:13px;font-weight:800;background:#eef2f0;color:var(--muted);white-space:nowrap}
.b-new{background:#fef3c7;color:#92400e}.b-awaiting_customer{background:#ede9fe;color:#5b21b6}.b-cancelled{background:#fee2e2;color:#991b1b}.card.is-awaiting{border-right:5px solid #7c3aed}.stat.s-awaiting b{color:#7c3aed}.b-confirmed{background:#d1fae5;color:#065f46}.b-unavailable{background:#fee2e2;color:#991b1b}.b-ready{background:#e0f2fe;color:#075985}
.who{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.chip{background:#f3f7f4;border:1px solid var(--line);border-radius:12px;padding:8px 12px;font-size:15px}
.chip b{font-weight:800}.chip a{color:var(--green-d);text-decoration:none;font-weight:800}
.items{margin-top:12px;background:#f8faf8;border:1px solid var(--line);border-radius:14px;padding:12px 14px}
.items-title{font-weight:900;font-size:15px;margin-bottom:4px}
.items-hint{color:var(--muted);font-size:13px;margin-bottom:10px;line-height:1.8}
.item{display:flex;align-items:center;gap:10px;width:100%;text-align:right;background:#fff;border:1.5px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:8px;font-size:15.5px;font-weight:700;min-width:0}
.item .box{width:26px;height:26px;flex:none;border:2px solid #b9cdc2;border-radius:8px;display:grid;place-items:center;font-size:17px;font-weight:900;color:#fff;background:#fff}
.item.missing{border-color:#fecaca;background:#fef2f2;color:#991b1b}
.item.missing .box{background:var(--red);border-color:var(--red)}
.item.missing .iname{text-decoration:line-through}
.item .tag{margin-inline-start:auto;font-size:12.5px;font-weight:900;color:var(--red);white-space:nowrap}
.item .iname{flex:1;min-width:0}
.item{flex-wrap:wrap}
.pricerow{display:flex;gap:8px;align-items:flex-end;width:100%;flex-wrap:wrap;margin-top:4px}
.pricerow label{font-size:12.5px;display:block}
.pricerow .pf{flex:1;min-width:96px}
.pricerow input{margin:3px 0 0;padding:10px 12px;font-size:16px;text-align:center}
.pricerow .lt{font-weight:900;color:var(--green-d);white-space:nowrap;padding-bottom:10px}
.item.missing .lt{color:var(--red);text-decoration:line-through}
.grandtotal{margin-top:4px;background:#e7f7ef;border:1.5px solid #a7e3c5;border-radius:12px;padding:12px 14px;font-weight:900;font-size:16.5px;color:var(--green-d);line-height:1.8}
.grandtotal.warn{background:#fffbeb;border-color:#fde68a;color:#92400e;font-size:14.5px}
.ppgrid{display:grid;grid-template-columns:52px 1fr 1fr;gap:8px;align-items:center;margin:8px 0}
.ppgrid b{text-align:center;font-size:16px}
.ppgrid input{margin:0;padding:11px;text-align:center}
.pphead{font-size:13px;color:var(--muted);font-weight:800;text-align:center}
.printmeta{width:100%;color:var(--muted);font-size:13.5px;font-weight:700}
.itembtns{display:flex;gap:6px;flex:none;margin-inline-start:auto}
.itembtns button{flex:none;min-width:0;padding:9px 12px;font-size:14px;border-radius:10px}
.itembtns .yes{background:#e7f7ef;color:var(--green-d);border:1.5px solid #a7e3c5}
.itembtns .yes.on{background:var(--green);color:#fff;border-color:var(--green)}
.itembtns .no2{background:#fff;color:var(--red);border:1.5px solid #fecaca}
.itembtns .no2.on{background:var(--red);color:#fff;border-color:var(--red)}
.bad{background:linear-gradient(135deg,#ef4444,#b91c1c);color:#fff;box-shadow:0 6px 16px rgba(220,38,38,.28)}
.details{margin-top:12px;background:#f8faf8;border:1px dashed #cfe0d5;border-radius:14px;padding:12px 14px;line-height:1.9;font-size:15.5px;white-space:pre-line}
.btns{display:flex;gap:10px;margin-top:16px;flex-wrap:wrap}
button{border:0;border-radius:14px;padding:15px 14px;font-size:16.5px;font-weight:800;cursor:pointer;flex:1;min-width:120px;transition:transform .08s,opacity .15s}
button:active{transform:scale(.98)}
.ok{background:linear-gradient(135deg,#12b981,var(--green-d));color:#fff;box-shadow:0 6px 16px rgba(14,159,110,.3)}
.no{background:#fff;color:var(--red);border:2px solid #fecaca}
.ready{background:linear-gradient(135deg,#0ea5e9,#0369a1);color:#fff;box-shadow:0 6px 16px rgba(2,132,199,.28)}
.partial{background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;box-shadow:0 6px 16px rgba(217,119,6,.3)}
button:disabled{opacity:.5}
input{width:100%;padding:14px 15px;border-radius:14px;border:1.5px solid var(--line);background:#fff;color:var(--ink);font-size:16px;margin:6px 0;outline:none}
input:focus{border-color:var(--green);box-shadow:0 0 0 3px rgba(14,159,110,.15)}
label{font-size:14px;font-weight:700;color:var(--muted)}
.login{max-width:400px;margin:9vh auto;text-align:center;padding:30px 26px}
.login .logo{width:64px;height:64px;font-size:24px;border-radius:20px;margin:0 auto 14px}
.login h2{margin:0 0 4px;font-size:24px}.login p{color:var(--muted);margin:0 0 18px}
.login input{text-align:center}
.err{color:var(--red);min-height:22px;font-size:14.5px;font-weight:700}
.ghost{background:#fff;border:1.5px solid var(--line);color:var(--ink);flex:none;min-width:0;padding:10px 18px;font-size:14.5px}
.empty{text-align:center;color:var(--muted);padding:56px 16px;font-size:17px;background:#fff;border:1.5px dashed #cfe0d5;border-radius:20px;line-height:2}
.empty .big{font-size:40px}
details{margin-bottom:14px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:4px 18px}
summary{cursor:pointer;color:var(--muted);font-weight:800;padding:14px 0}
details .inner{padding-bottom:16px}
.hint{color:var(--muted);font-size:13.5px;line-height:1.9}
#toast{position:fixed;bottom:22px;right:50%;transform:translateX(50%) translateY(80px);background:#14231c;color:#fff;padding:14px 22px;border-radius:14px;font-weight:700;font-size:15px;opacity:0;transition:.3s;z-index:50;max-width:92vw;text-align:center;box-shadow:0 12px 30px rgba(0,0,0,.25)}
#toast.show{transform:translateX(50%) translateY(0);opacity:1}
.foot{text-align:center;color:var(--muted);font-size:13px;margin-top:26px}
.sheet{background:#fff;border:1px solid var(--line);border-radius:18px;padding:18px;margin-bottom:18px;overflow-x:auto}
.sheet h2{margin:0 0 4px;font-size:20px}.sheet .hint{margin-bottom:12px}
table{border-collapse:collapse;width:100%;min-width:720px;font-size:14.5px}
th,td{border:1px solid var(--line);padding:9px 11px;text-align:right;vertical-align:top}
th{background:#eef6f1;color:var(--green-d);font-weight:800;white-space:nowrap}
tr:nth-child(even) td{background:#fafcfa}.miss-name{color:var(--red);font-weight:800}
.adminwrap{max-width:820px;margin:0 auto}
.admincard{text-align:right;padding:24px 22px}
.admincard h2{text-align:center}
.adminsec{border:1px solid var(--line);border-radius:16px;padding:16px;margin:14px 0;background:#fbfdfb}
.adminsec h3{margin:0 0 6px;font-size:18px}
select,textarea{width:100%;padding:14px 15px;border-radius:14px;border:1.5px solid var(--line);background:#fff;color:var(--ink);font-size:16px;margin:6px 0;outline:none;font-family:inherit}
textarea{min-height:74px;line-height:1.8;resize:vertical}
.colorrow{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.colorrow input[type=color]{height:52px;padding:4px;cursor:pointer}
.toggle{display:flex;align-items:center;gap:12px;background:#fff;border:1.5px solid var(--line);border-radius:14px;padding:14px;margin:8px 0;cursor:pointer;font-size:16px;font-weight:800;color:var(--ink)}
.toggle input{width:24px;height:24px;flex:none;accent-color:var(--green);margin:0}
.toggle small{display:block;color:var(--muted);font-weight:600;font-size:13px;margin-top:2px}
@media(max-width:560px){.colorrow{grid-template-columns:1fr}}
.count-badge{background:#fee2e2;color:#991b1b;border-radius:999px;padding:2px 12px;font-weight:800}
@media(max-width:560px){.stats{grid-template-columns:repeat(2,1fr)}button{min-width:100px;font-size:15.5px;padding:14px 8px}.num{font-size:20px}}
</style></head><body>
<div id="app"><main><div class="card login"><div class="logo">AE</div><h2>طلبات المكتبة</h2><p>جاري التحميل…</p></div></main></div><div id="toast"></div>
<script>
const STATUS={new:"جديد",awaiting_customer:"متعلق — مستني تأكيد العميل ⏳",confirmed:"تم التأكيد ✓",unavailable:"غير متوفر ✗",cancelled:"اتلغى ✗",ready:"جاهز للاستلام"};
let filter="active",view="main",query="",ordersCache=[],userCache="",settingsCache={},lastCount=-1,toastTimer=null,adminUnlocked=false,adminGateOpen=false,settingsOpen=false,markedMissing={},priceEdits={},priceDirty={};
let configCache=null,adminUsers=[],adminSelected="",adminConfig=null,adminWebhook="";
function defaultCfg(){return {shop_name:"طلبات المكتبة",primary_color:"#0e9f6e",accent_color:"#0284c7",background_color:"#f3f7f4",texts:{subtitle:"الأحدث فوق، والتأكيد بدوسة زرار",confirm_button:"✓ صح — كله متوفر",missing_button:"⚠️ الطلب ناقص",ready_button:"تم تجهيز الأوردر",footer:"عبدالله عماد | أتمتة بالذكاء الاصطناعي — ai-automation.3bdo.online"},features:{sheet:true,missing:true,status:true,print:true,history:true},paper_prices:{A5:{bw:null,color:null},A4:{bw:null,color:null},A3:{bw:null,color:null},A2:{bw:null,color:null},A1:{bw:null,color:null}}};}
function cfg(){const d=defaultCfg();if(!configCache)return d;return {shop_name:configCache.shop_name||d.shop_name,primary_color:configCache.primary_color||d.primary_color,accent_color:configCache.accent_color||d.accent_color,background_color:configCache.background_color||d.background_color,texts:Object.assign({},d.texts,configCache.texts||{}),features:Object.assign({},d.features,configCache.features||{}),paper_prices:configCache.paper_prices||d.paper_prices};}
function applyConfig(){const c=cfg();const r=document.documentElement.style;r.setProperty("--green",c.primary_color);r.setProperty("--green-d",c.primary_color);r.setProperty("--blue",c.accent_color);r.setProperty("--bg",c.background_color);document.title=c.shop_name+" | عبدالله عماد";if(!c.features.sheet&&view==="sheet")view="main";if(!c.features.history&&view==="history")view="main";}
async function api(p,m,b){const c=new AbortController();const t=setTimeout(()=>c.abort(),6000);try{const r=await fetch(p,{method:m||"GET",headers:{"content-type":"application/json"},body:b?JSON.stringify(b):undefined,signal:c.signal});return await r.json();}catch(e){return {ok:false,error:"الاتصال بطيء، حاول تاني"};}finally{clearTimeout(t);}}
function esc(s){return String(s||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}
function toast(msg){const t=document.getElementById("toast");t.textContent=msg;t.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove("show"),4200);}
function fmtTime(iso){if(!iso)return "";const d=new Date(iso);return d.toLocaleDateString("ar-EG",{day:"numeric",month:"short"})+" — "+d.toLocaleTimeString("ar-EG",{hour:"numeric",minute:"2-digit"});}
function loginView(){
 document.getElementById("app").innerHTML='<main><div class="card login"><h2>طلبات المكتبة</h2><p>سجّل دخولك عشان تشوف الطلبات وتأكدها بدوسة زرار</p>'+
 '<input id="u" placeholder="اسم المستخدم" autocomplete="username" dir="ltr">'+
 '<input id="p" type="password" placeholder="كلمة السر" autocomplete="current-password" dir="ltr" onkeydown="if(event.key===\\'Enter\\')doLogin()">'+
 '<div class="err" id="e"></div><button class="ok" style="width:100%" onclick="doLogin()">دخول</button>'+
 '<button class="ghost" style="width:100%;margin-top:12px;padding:13px" onclick="adminView()">🔒 دخول الأدمن — لوحة التخصيص والحسابات</button>'+'<div class="foot">عبدالله عماد | أتمتة بالذكاء الاصطناعي</div></div></main>';
}

function adminView(){
 document.getElementById("app").innerHTML='<main><div class="card login"><h2>🔒 دخول الأدمن</h2><p>لوحة التخصيص: حسابات، مزايا، نصوص، ألوان، وWebhook لكل حساب لوحده</p>'+
 '<input id="adminloginp" type="password" placeholder="كلمة سر الأدمن" dir="ltr" onkeydown="if(event.key===\\'Enter\\')doAdminLogin()">'+
 '<div class="err" id="e"></div><button class="ok" style="width:100%" onclick="doAdminLogin()">دخول الأدمن</button>'+
 '<button class="ghost" style="width:100%;margin-top:10px;padding:13px" onclick="loginView()">رجوع لتسجيل الدخول</button></div></main>';
}
async function doAdminLogin(){
 const r=await api("/api/admin/login","POST",{password:document.getElementById("adminloginp").value});
 if(r.ok){adminPanelView();}else document.getElementById("e").textContent=r.error||"كلمة سر الأدمن غلط";
}
function adminPanelView(){
 const back=userCache?'<button class="ghost" style="width:100%;margin-top:12px;padding:13px" onclick="load()">رجوع للطلبات</button>':'<button class="ghost" style="width:100%;margin-top:12px;padding:13px" onclick="loginView()">رجوع لتسجيل الدخول</button>';
 document.getElementById("app").innerHTML='<main><div class="adminwrap"><div class="card admincard"><h2>🛠 لوحة تخصيص الأدمن</h2><p style="text-align:center;color:var(--muted)">كل حساب له داشبورد كامل لوحده: طلباته وإعداداته وWebhook بتاعه معزولين عن أي حساب تاني</p>'+
 '<div class="adminsec"><h3>1) إنشاء حساب جديد</h3><div class="hint">اعمل username وكلمة سر واسم المحل، والحساب هيتفتح له داشبورد كامل فاضي بطلباته هو بس.</div>'+
 '<label>اسم المستخدم (إنجليزي)</label><input id="newuser" dir="ltr" placeholder="username">'+
 '<label>كلمة السر</label><input id="newuserpass" dir="ltr" placeholder="كلمة سر الحساب">'+
 '<label>اسم المحل / المكتبة</label><input id="newshop" placeholder="مثال: مكتبة النور">'+
 '<button class="ok" style="width:100%" onclick="addUser()">إنشاء الحساب والداشبورد</button>'+
 '<div class="hint" id="newUserKey" style="margin-top:10px"></div></div>'+
 '<div class="adminsec"><h3>2) اختار الحساب اللي هتخصصه</h3><div class="hint" id="usersList">جاري تحميل الحسابات…</div>'+
 '<select id="adminUserSelect" dir="ltr" onchange="adminSelectUser(this.value)"></select></div>'+
 '<div id="adminConfigBox"><div class="hint">اختار حساب عشان تظهر إعداداته هنا.</div></div>'+
 '<div class="adminsec"><h3>تغيير كلمة سر الأدمن</h3>'+
 '<input id="acur" type="password" placeholder="كلمة سر الأدمن الحالية" dir="ltr">'+
 '<input id="anew" type="password" placeholder="كلمة سر الأدمن الجديدة" dir="ltr">'+
 '<button class="ok" style="width:100%" onclick="changeAdminPass()">تغيير كلمة سر الأدمن</button></div>'+
 back+'</div></div></main>';
 loadUsers();
}
function adminConfigHtml(){
 const c=adminConfig;if(!c)return '<div class="hint">جاري تحميل إعدادات الحساب…</div>';
 const t=c.texts||{},f=c.features||{};
 function tog(id,label,desc,on){return '<label class="toggle"><input type="checkbox" id="'+id+'"'+(on?" checked":"")+'><span>'+label+'<small>'+desc+'</small></span></label>';}
 return '<div class="adminsec"><h3>3) اسم المحل والألوان</h3>'+
 '<label>اسم المحل اللي يظهر فوق في الداشبورد</label><input id="cfg_shop" value="'+esc(c.shop_name||"")+'">'+
 '<div class="colorrow"><div><label>اللون الأساسي</label><input type="color" id="cfg_primary" value="'+esc(c.primary_color||"#0e9f6e")+'"></div>'+
 '<div><label>لون الأزرار التانية</label><input type="color" id="cfg_accent" value="'+esc(c.accent_color||"#0284c7")+'"></div>'+
 '<div><label>لون الخلفية</label><input type="color" id="cfg_bg" value="'+esc(c.background_color||"#f3f7f4")+'"></div></div></div>'+
 '<div class="adminsec"><h3>4) المزايا — شغّل واقفل</h3><div class="hint">المقفولة بتختفي من داشبورد الحساب ده بس، والسيرفر كمان بيرفض تنفيذها.</div>'+
 tog("f_sheet","📊 الشيت","شيت الطلبات المنفذة وشيت النواقص",f.sheet!==false)+
 tog("f_missing","⚠️ الطلب ناقص","تعليم الحاجة الناقصة بـ✗ وزرار إرسال رسالة الناقص للعميل",f.missing!==false)+
 tog("f_status","✅ أزرار الحالة","زرار صح وزرار تم تجهيز الأوردر",f.status!==false)+
 tog("f_print","🖨 الطباعة","زرار طباعة الملف والفاتورة",f.print!==false)+
 tog("f_history","🗂 السجل","صفحة الطلبات اللي خلصت وراحت ورا",f.history!==false)+'</div>'+
 '<div class="adminsec"><h3>5) النصوص اللي تظهر</h3>'+
 '<label>النص اللي تحت اسم المحل</label><input id="t_subtitle" value="'+esc(t.subtitle||"")+'">'+
 '<label>نص زرار التأكيد</label><input id="t_confirm_button" value="'+esc(t.confirm_button||"")+'">'+
 '<label>نص زرار الطلب ناقص</label><input id="t_missing_button" value="'+esc(t.missing_button||"")+'">'+
 '<label>نص زرار الجاهز</label><input id="t_ready_button" value="'+esc(t.ready_button||"")+'">'+
 '<label>نص آخر الصفحة</label><input id="t_footer" value="'+esc(t.footer||"")+'"></div>'+
 '<div class="adminsec"><h3>6) رسائل الواتساب للعميل</h3><div class="hint">اكتب {number} مكان رقم الطلب، و{missing} مكان الحاجات الناقصة.</div>'+
 '<label>رسالة التأكيد</label><textarea id="t_confirm_message">'+esc(t.confirm_message||"")+'</textarea>'+
 '<label>رسالة الجاهز للاستلام</label><textarea id="t_ready_message">'+esc(t.ready_message||"")+'</textarea>'+
 '<label>رسالة الجاهز مع حاجة ناقصة</label><textarea id="t_ready_partial_message">'+esc(t.ready_partial_message||"")+'</textarea>'+
 '<label>رسالة الطلب ناقص</label><textarea id="t_missing_message">'+esc(t.missing_message||"")+'</textarea>'+
 '<label>رسالة مش متوفر خالص</label><textarea id="t_unavailable_message">'+esc(t.unavailable_message||"")+'</textarea></div>'+
 '<div class="adminsec"><h3>7) أسعار الورق الثابتة — جنيه للصفحة</h3><div class="hint">دي المصدر الوحيد لأسعار الطباعة: الـworkflow بيقراها من الداشبورد، والفاضي = السعر مش معروف ومش هيتخترع. سيب الخانة فاضية لو مش عارف سعرها.</div>'+paperPricesHtml("acfg-pp-",c.paper_prices)+'</div>'+
 '<div class="adminsec"><h3>8) Webhook الحساب ده بس</h3><div class="hint">لينك n8n اللي يستقبل دوسات الحساب المختار <b dir="ltr">'+esc(adminSelected)+'</b> ويبعت واتساب. تغييره هنا ما يأثرش على أي حساب تاني.</div>'+
 '<input id="cfg_webhook" dir="ltr" placeholder="https://...app.n8n.cloud/webhook/dashboard-status" value="'+esc(adminWebhook||"")+'"></div>'+
 '<button class="ready" style="width:100%;padding:17px" onclick="saveAdminConfig()">💾 حفظ تخصيص الحساب ده</button>'+
 '<button class="no" style="width:100%;margin-top:12px" onclick="deleteAdminUser()">حذف الحساب المختار نهائيًا</button>';
}
async function adminSelectUser(u){adminSelected=u;adminConfig=null;const box=document.getElementById("adminConfigBox");if(box)box.innerHTML='<div class="hint">جاري تحميل إعدادات '+esc(u)+'…</div>';await loadAdminConfig();}
async function loadAdminConfig(){
 if(!adminSelected)return;
 const r=await api("/api/admin/config?user="+encodeURIComponent(adminSelected));
 const box=document.getElementById("adminConfigBox");if(!box)return;
 if(r.ok){adminConfig=r.config;adminWebhook=r.n8n_callback_url||"";box.innerHTML=adminConfigHtml();}
 else box.innerHTML='<div class="err">'+esc(r.error||"ما قدرناش نجيب الإعدادات")+'</div>';
}
function val(id){const e=document.getElementById(id);return e?e.value:"";}
function checked(id){const e=document.getElementById(id);return e?e.checked:true;}
async function saveAdminConfig(){
 if(!adminSelected){toast("اختار حساب الأول");return;}
 const config={shop_name:val("cfg_shop"),primary_color:val("cfg_primary"),accent_color:val("cfg_accent"),background_color:val("cfg_bg"),paper_prices:collectPaperPrices("acfg-pp-"),
  features:{sheet:checked("f_sheet"),missing:checked("f_missing"),status:checked("f_status"),print:checked("f_print"),history:checked("f_history")},
  texts:{subtitle:val("t_subtitle"),confirm_button:val("t_confirm_button"),missing_button:val("t_missing_button"),ready_button:val("t_ready_button"),footer:val("t_footer"),
   confirm_message:val("t_confirm_message"),ready_message:val("t_ready_message"),ready_partial_message:val("t_ready_partial_message"),missing_message:val("t_missing_message"),unavailable_message:val("t_unavailable_message")}};
 const r=await api("/api/admin/config","POST",{username:adminSelected,config:config,n8n_callback_url:val("cfg_webhook").trim()});
 if(r.ok){adminConfig=r.config;adminWebhook=r.n8n_callback_url||"";if(adminSelected===userCache){configCache=r.config;applyConfig();}toast("اتحفظ تخصيص حساب "+adminSelected+" ✅");loadUsers();}
 else toast(r.error||"ما اتحفظش، جرّب تاني");
}
async function deleteAdminUser(){
 if(!adminSelected)return;
 if(!confirm("متأكد؟ حساب "+adminSelected+" وطلباته وإعداداته هيتمسحوا نهائيًا."))return;
 const r=await api("/api/admin/users","DELETE",{username:adminSelected});
 if(r.ok){toast("اتمسح الحساب ✅");adminSelected="";adminConfig=null;loadUsers();}
 else toast(r.error||"ما اتمسحش");
}
async function doLogin(){
 const r=await api("/api/login","POST",{username:document.getElementById("u").value.trim(),password:document.getElementById("p").value});
 if(r.ok){try{sessionStorage.setItem("dash_unlocked","1");}catch(e){}toast("أهلًا بيك 👋");load();}else document.getElementById("e").textContent=r.error||"بيانات الدخول غلط";
}
async function doLogout(){try{sessionStorage.removeItem("dash_unlocked");}catch(e){}await api("/api/logout","POST",{});lastCount=-1;ordersCache=[];configCache=null;userCache="";applyConfig();loginView();}
function parseLegacyClient(raw){
 const orig=String(raw||"").trim().replace(/^[-•*]\\s*/,"");
 let m=orig.match(/^(\\d{1,4})\\s*[×xX*]\\s*(.+)$/);
 if(m)return {name:m[2].trim(),qty:parseInt(m[1],10)||1};
 m=orig.match(/^(.+?)(?:\\s+[×xX*]\\s*|\\s*[×xX*]\\s+)(\\d{1,4})$/);
 if(m)return {name:m[1].trim(),qty:parseInt(m[2],10)||1};
 return {name:orig.replace(/^\\d+[.)]\\s*/,"").trim(),qty:1};
}
function orderItems(o){
 if(Array.isArray(o.items)&&o.items.length)return o.items.map(it=>{
  if(typeof it==="object"&&it){const p=parseLegacyClient(it.name||"");const q=it.qty??it.quantity??it.count;
   const qty=(q===undefined||q===null||q==="")?p.qty:(parseInt(q,10)||p.qty);
   return {name:p.name,qty:qty,unit_price:(it.unit_price===undefined||it.unit_price===null||it.unit_price==="")?null:Number(it.unit_price),unit_price_override:(it.unit_price_override===undefined||it.unit_price_override===null||it.unit_price_override==="")?null:Number(it.unit_price_override),size:it.size||it.paper_size||null,color_mode:it.color_mode||it.color||null,pages:it.pages?parseInt(it.pages,10):null,copies:it.copies?parseInt(it.copies,10):qty,unavailable:!!it.unavailable};}
  const p=parseLegacyClient(it);return {name:p.name,qty:p.qty,unit_price:null,unit_price_override:null,size:null,color_mode:null,pages:null,copies:p.qty,unavailable:false};
 }).filter(it=>it.name);
 return String(o.details||"").split("\\n").map(l=>l.trim()).filter(Boolean).map(l=>{const p=parseLegacyClient(l);return {name:p.name,qty:p.qty,unit_price:null,unit_price_override:null,size:null,color_mode:null,pages:null,copies:p.qty,unavailable:false};}).filter(it=>it.name);
}
function fmtMoneyClient(n){const v=Math.round(Number(n)*100)/100;return Number.isInteger(v)?String(v):String(v).replace(/0+$/,"").replace(/\\.$/,"");}
const PAPER_SIZES_CLIENT=["A5","A4","A3","A2","A1"];
function paperMatrix(){const m=cfg().paper_prices||{};const out={};for(const sz of PAPER_SIZES_CLIENT){const r=m[sz]||{};out[sz]={bw:(r.bw===undefined?null:r.bw),color:(r.color===undefined?null:r.color)};}return out;}
function isPrintClient(it){return !!(it&&it.size&&it.color_mode&&it.pages);}
function lineCalc(it,e){
 const qty=parseInt(e.qty,10)||1;
 if(isPrintClient(it)){
  const fixed=paperMatrix()[it.size][it.color_mode];
  const ov=(e.unit_price_override===null||e.unit_price_override===undefined||e.unit_price_override==="")?null:Number(e.unit_price_override);
  if(ov!==null)return {line:Math.round(it.pages*qty*ov*100)/100,eff:ov,fixed:fixed};
  if(fixed!==null&&fixed!==undefined)return {line:Math.round(it.pages*qty*Number(fixed)*100)/100,eff:Number(fixed),fixed:fixed};
  if(it.unit_price!==null&&it.unit_price!==undefined)return {line:Math.round(qty*Number(it.unit_price)*100)/100,eff:Number(it.unit_price),fixed:fixed};
  return {line:null,eff:null,fixed:fixed};
 }
 if(e.unit_price===null||e.unit_price===undefined||e.unit_price==="")return {line:null,eff:null};
 return {line:Math.round(qty*Number(e.unit_price)*100)/100,eff:Number(e.unit_price)};
}
function paperPricesHtml(prefix,values){
 const m=values||paperMatrix();
 let h='<div class="ppgrid"><span></span><span class="pphead">أبيض وأسود — جنيه/صفحة</span><span class="pphead">ألوان — جنيه/صفحة</span>';
 for(const sz of PAPER_SIZES_CLIENT){const r=m[sz]||{};
  h+='<b dir="ltr">'+sz+'</b>'+
  '<input id="'+prefix+sz+'-bw" type="number" min="0" step="0.01" inputmode="decimal" placeholder="مش معروف" value="'+(r.bw===null||r.bw===undefined?"":esc(r.bw))+'">'+
  '<input id="'+prefix+sz+'-color" type="number" min="0" step="0.01" inputmode="decimal" placeholder="مش معروف" value="'+(r.color===null||r.color===undefined?"":esc(r.color))+'">';}
 return h+'</div>';
}
function collectPaperPrices(prefix){
 const out={};
 for(const sz of PAPER_SIZES_CLIENT){out[sz]={};
  for(const mode of ["bw","color"]){const el=document.getElementById(prefix+sz+"-"+mode);const v=el?el.value.trim():"";out[sz][mode]=v===""?null:Number(v);}}
 return out;
}
async function savePaperPrices(){
 const r=await api("/api/paper-prices","POST",{paper_prices:collectPaperPrices("pp-")});
 if(r.ok){if(r.config)configCache=r.config;toast("اتحفظت أسعار الورق الثابتة ✅ دي اللي هتتحسب بيها الطباعة");render();}
 else toast(r.error||"ما اتحفظتش أسعار الورق، جرّب تاني");
}
function pricingFor(o){
 const its=orderItems(o);
 if(!priceEdits[o.id]||priceEdits[o.id].length!==its.length)
  priceEdits[o.id]=its.map(it=>({qty:(isPrintClient(it)?(it.copies||it.qty):it.qty)||1,unit_price:it.unit_price,unit_price_override:it.unit_price_override}));
 return priceEdits[o.id];
}
function pricingCalc(o){
 const its=orderItems(o),ed=pricingFor(o),miss=missingSet(o);
 let total=0;const unpriced=[];
 its.forEach((it,i)=>{if(miss.has(i))return;const c=lineCalc(it,ed[i]||{});
  if(c.line===null)unpriced.push(it.name);else total+=c.line;});
 return {total:Math.round(total*100)/100,unpriced:unpriced};
}
function updatePricingUI(id){
 const o=ordersCache.find(x=>x.id===id);if(!o)return;
 const its=orderItems(o),ed=pricingFor(o),miss=missingSet(o);
 its.forEach((it,i)=>{const el=document.getElementById("lt-"+id+"-"+i);if(!el)return;const c=lineCalc(it,ed[i]||{});
  el.textContent=c.line===null?"اكتب السعر":fmtMoneyClient(c.line)+" جنيه";});
 const g=document.getElementById("gt-"+id);if(!g)return;
 const c=pricingCalc(o);
 if(!its.length||miss.size===its.length){g.className="grandtotal warn";g.textContent="مفيش حاجات متوفرة تتحسب في الإجمالي.";}
 else if(c.unpriced.length){g.className="grandtotal warn";g.textContent="المحسوب لحد دلوقتي: "+fmtMoneyClient(c.total)+" جنيه — الإجمالي المؤكد هيتبعت بعد ما تكتب سعر الوحدة لكل حاجة متوفرة. لسه ناقص سعر: "+c.unpriced.join("، ");}
 else{g.className="grandtotal";g.textContent="الإجمالي المؤكد (المتوفر بس): "+fmtMoneyClient(c.total)+" جنيه";}
}
function onPriceInput(id,i,field,value){
 const o=ordersCache.find(x=>x.id===id);if(!o)return;
 const ed=pricingFor(o);if(!ed[i])ed[i]={qty:1,unit_price:null};
 ed[i][field]=value===""?((field==="unit_price"||field==="unit_price_override")?null:""):Number(value);
 priceDirty[id]=true;updatePricingUI(id);
}
let priceSaveTimers={};
function queueSavePricing(id){
 clearTimeout(priceSaveTimers[id]);
 priceSaveTimers[id]=setTimeout(()=>savePricing(id),700);
}
async function savePricing(id){
 const o=ordersCache.find(x=>x.id===id);if(!o||!priceDirty[id])return;
 const its0=orderItems(o);
 const ed=pricingFor(o).map((e,i)=>isPrintClient(its0[i])?{qty:parseInt(e.qty,10)||1,copies:parseInt(e.qty,10)||1,unit_price_override:(e.unit_price_override===""||e.unit_price_override===undefined)?null:e.unit_price_override}:{qty:parseInt(e.qty,10)||1,unit_price:(e.unit_price===""||e.unit_price===undefined)?null:e.unit_price});
 const r=await api("/api/orders/"+id+"/pricing","POST",{priced_items:ed});
 if(r.ok){priceDirty[id]=false;if(r.order){const ix=ordersCache.findIndex(x=>x.id===id);if(ix>=0)ordersCache[ix]=r.order;}}
 else toast(r.error||"ما اتحفظش السعر، جرّب تاني");
}
function missingSet(o){
 if(!markedMissing[o.id])markedMissing[o.id]=new Set(orderItems(o).map((it,i)=>it.unavailable?i:-1).filter(i=>i>=0));
 return markedMissing[o.id];
}
function toggleItem(id,idx){
 const o=ordersCache.find(x=>x.id===id);if(!o)return;
 const set=missingSet(o);
 if(set.has(idx))set.delete(idx);else set.add(idx);
 render();
}
function setItem(id,idx,missing,btn){
 const o=ordersCache.find(x=>x.id===id);if(!o)return;
 const set=missingSet(o);
 if(!missing){set.delete(idx);render();return;}
 set.add(idx);
 // ✗ مش موجود sends WhatsApp about the missing item(s) right away:
 // some missing -> «الطلب ناقص» message + pending; all missing -> unavailable message.
 act(id,"partial",btn);
}
async function act(id,action,btn){
 const o=ordersCache.find(x=>x.id===id);
 const items=o?orderItems(o):[];
 const idx=o?[...missingSet(o)]:[];
 if(o&&(action==="confirm"||action==="ready")&&idx.length<items.length){
  const c=pricingCalc(o);
  if(c.unpriced.length){
   toast("اكتب سعر الوحدة بالجنيه لكل حاجة متوفرة الأول عشان نحسب الإجمالي المؤكد. لسه ناقص سعر: "+c.unpriced.join("، "));
   const first=items.findIndex((it,i)=>!idx.includes(i)&&c.unpriced.includes(it.name));
   const inp=document.getElementById("price-"+id+"-"+first);if(inp){inp.focus();inp.scrollIntoView({block:"center"});}
   return;
  }
 }
 btn.disabled=true;
 const priced=o?pricingFor(o).map((e,i)=>isPrintClient(items[i])?{name:items[i].name,qty:parseInt(e.qty,10)||1,copies:parseInt(e.qty,10)||1,unit_price_override:(e.unit_price_override===""||e.unit_price_override===undefined)?null:e.unit_price_override}:{name:items[i]?items[i].name:"",qty:parseInt(e.qty,10)||1,unit_price:(e.unit_price===""||e.unit_price===undefined)?null:e.unit_price}):[];
 const r=await api("/api/orders/"+id+"/action","POST",{action,unavailable_indexes:idx,unavailable_items:idx.map(i=>items[i]?items[i].name:"").filter(Boolean),priced_items:priced});
 if(r.ok)priceDirty[id]=false;
 if(r.ok&&r.order&&r.order.status==="ready")toast("✅ الأوردر اتجهز واتنقل للسجل 🗂");
 if(r.ok&&r.order&&r.order.status==="awaiting_customer")toast("الطلب بقى متعلق ⏳ واختفى من قدام مؤقتًا لحد ما العميل يرد. بعتنا له اللي مش موجود وسألناه: أكد الأوردر بالباقي ولا لا؟");
 else if(r.ok&&r.callback==="sent")toast("تمام، الحالة اتسجلت ورسالة الواتساب اتبعتت للعميل ✅");
 else if(r.ok&&r.callback==="not_configured")toast("اتسجلت الحالة، بس ربط الواتساب لسه ما اتظبطش فالرسالة ما اتبعتتش.");
 else if(r.ok)toast("اتسجلت الحالة، بس إرسال الواتساب عن طريق n8n فشل. اتأكد إن الـworkflow شغال.");
 else toast(r.error||"حصلت مشكلة، جرّب تاني.");
 load();
}
async function saveSettings(){
 const v=document.getElementById("cb").value.trim();
 const r=await api("/api/settings","POST",{n8n_callback_url:v});
 if(r.ok){settingsCache=r.settings||{n8n_callback_url:v};toast("اتحفظ لينك n8n ✅");}
 else toast("لازم تفتح الإعدادات الداخلية بكلمة سر الأدمن الأول.");
}
function toggleAdminGate(){adminGateOpen=!adminGateOpen;settingsOpen=true;render();if(adminGateOpen){const i=document.getElementById("adminp");if(i)i.focus();}}
async function unlockAdmin(){
 const r=await api("/api/admin/unlock","POST",{password:document.getElementById("adminp").value});
 if(r.ok){adminUnlocked=true;adminGateOpen=false;settingsOpen=true;const s=await api("/api/settings");settingsCache=s.settings||{};toast("اتفتحت الإعدادات الداخلية 🔓");render();loadUsers();}
 else toast(r.error||"كلمة سر الأدمن غلط");
}
async function lockAdmin(){
 await api("/api/admin/lock","POST",{});adminUnlocked=false;settingsCache={};settingsOpen=true;toast("اتقفلت الإعدادات الداخلية 🔒");render();
}
async function changeAdminPass(){
 const r=await api("/api/admin/change-password","POST",{current_password:document.getElementById("acur").value,new_password:document.getElementById("anew").value});
 if(r.ok)toast("اتغيرت كلمة سر الأدمن ✅");
 else toast(r.error||"ما اتغيرتش، جرّب تاني");
}
async function loadUsers(){
 const r=await api("/api/admin/users");
 if(!r.ok){const el=document.getElementById("usersList");if(el)el.textContent="ما قدرناش نجيب الحسابات.";return;}
 adminUsers=r.users||[];
 const el=document.getElementById("usersList");
 if(el)el.innerHTML="الحسابات الحالية: "+adminUsers.map(u=>"<b dir=ltr>"+esc(u.username)+"</b> ("+esc(u.shop_name||"")+")").join("، ");
 const sel=document.getElementById("adminUserSelect");
 if(sel){
  if(!adminUsers.some(u=>u.username===adminSelected))adminSelected=adminUsers.length?adminUsers[0].username:"";
  sel.innerHTML=adminUsers.map(u=>'<option value="'+esc(u.username)+'"'+(u.username===adminSelected?" selected":"")+'>'+esc(u.username)+" — "+esc(u.shop_name||"")+'</option>').join("");
  if(adminSelected&&!adminConfig)loadAdminConfig();
 }
}
async function addUser(){
 const username=document.getElementById("newuser").value.trim();
 const shop=document.getElementById("newshop")?document.getElementById("newshop").value.trim():"";
 const r=await api("/api/admin/users","POST",{username:username,password:document.getElementById("newuserpass").value,shop_name:shop});
 if(r.ok){
  adminSelected=r.username;adminConfig=null;
  document.getElementById("newUserKey").innerHTML="اتعمل حساب <b dir=ltr>"+esc(r.username)+"</b> بداشبورد كامل ✅<br>مفتاح الـAPI الخاص بيه (حطه في نود الداشبورد في الـworkflow بتاع الحساب ده، أو سيب المفتاح العام وغيّر user لـ <b dir=ltr>"+esc(r.username)+"</b>):<br><b dir=ltr>"+esc(r.api_key)+"</b><br>دلوقتي خصّصه من تحت: المزايا والنصوص والألوان والـWebhook بتاعه لوحده.";
  toast("اتعمل الحساب والداشبورد ✅");loadUsers();
 }else toast(r.error||"ما اتعملش الحساب");
}
async function changePass(){
 const cur=document.getElementById("cur").value,nw=document.getElementById("newp").value;
 const r=await api("/api/change-password","POST",{current_password:cur,new_password:nw});
 if(r.ok){toast("اتغيرت كلمة السر ✅ استخدم الجديدة من المرة الجاية");document.getElementById("cur").value="";document.getElementById("newp").value="";}
 else toast(r.error||"ما اتغيرتش، جرّب تاني");
}
function sheetHtml(){
 const done=ordersCache.filter(o=>o.status==="ready").slice().sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||"")));
 let h='<div class="sheet"><h2>📊 شيت الطلبات المنفذة</h2><div class="hint">كل طلب اتجهز واتنقل هنا من القائمة الرئيسية، عشان الطلبات ما تتراكمش قدامك.</div>';
 if(!done.length)h+='<div class="hint">لسه مفيش طلبات منفذة.</div>';
 else{
  h+='<table><thead><tr><th>رقم الطلب</th><th>العميل</th><th>التليفون</th><th>الحاجات المنفذة</th><th>الناقص</th><th>التاريخ</th><th>الحالة</th></tr></thead><tbody>';
  for(const o of done){
   const its=orderItems(o);
   const ok=its.filter(i=>!i.unavailable).map(i=>i.name).join("، ")||"—";
   const miss=[...new Set([...its.filter(i=>i.unavailable).map(i=>i.name),...(Array.isArray(o.removed_items)?o.removed_items:[])])].join("، ")||"—";
   h+='<tr><td><b>'+o.number+'</b></td><td>'+esc(o.customer_name||"—")+'</td><td dir="ltr">'+esc(o.customer_phone||"—")+'</td><td>'+esc(ok)+'</td><td class="miss-name">'+esc(miss)+'</td><td>'+fmtTime(o.created_at)+'</td><td>'+STATUS[o.status]+'</td></tr>';
  }
  h+='</tbody></table>';
 }
 h+='</div>';
 const agg={};
 for(const o of ordersCache){
  const missingNames=new Set([...orderItems(o).filter(it=>it.unavailable).map(it=>it.name),...(Array.isArray(o.removed_items)?o.removed_items:[])]);
  for(const name of missingNames){
   const k=String(name).trim();if(!k)continue;
   if(!agg[k])agg[k]={name:k,count:0,orders:[],customers:[],dates:[]};
   agg[k].count++;agg[k].orders.push(o.number);
   if(o.customer_name)agg[k].customers.push(o.customer_name);
   if(o.created_at)agg[k].dates.push(o.created_at);
  }
 }
 const rows=Object.values(agg).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
 h+='<div class="sheet"><h2>🧾 شيت النواقص — عشان تعرف تجيب إيه</h2><div class="hint">كل حاجة اتعلم عليها «مش موجود» متجمعة هنا بعدد مرات نقصها، والأكتر نقصًا فوق.</div>';
 if(!rows.length)h+='<div class="hint">مفيش نواقص متسجلة، كله متوفر إن شاء الله ✅</div>';
 else{
  h+='<table><thead><tr><th>الحاجة الناقصة</th><th>اتطلبت ومش موجودة</th><th>في طلبات رقم</th><th>العملاء</th><th>آخر مرة</th></tr></thead><tbody>';
  for(const r of rows){
   const last=r.dates.slice().sort().pop();
   h+='<tr><td class="miss-name">✗ '+esc(r.name)+'</td><td><span class="count-badge">'+r.count+' مرة</span></td><td>'+esc([...new Set(r.orders)].join("، "))+'</td><td>'+esc([...new Set(r.customers)].join("، ")||"—")+'</td><td>'+(last?fmtTime(last):"—")+'</td></tr>';
  }
  h+='</tbody></table>';
 }
 return h+'</div>';
}
function setFilter(f){filter=f;render();}
function setView(v){view=v;filter=v==="history"?"history":"active";render();}
function setQuery(v){query=v.trim();render(true);}
function render(keepFocus){
 applyConfig();const C=cfg();
 const counts={new:0,awaiting_customer:0,confirmed:0,ready:0,unavailable:0,cancelled:0};
 for(const o of ordersCache)if(counts[o.status]!==undefined)counts[o.status]++;
 const DONE=["ready","cancelled","unavailable"];
 let list=view==="sheet"?[]:ordersCache.filter(o=>view==="history"?DONE.includes(o.status):!DONE.includes(o.status));
 // Pending (awaiting customer) orders are hidden from the front «الحالية»
 // list so they don't clutter it; they stay reachable via the «متعلق ⏳»
 // pill and reappear in front once the customer replies.
 if(view==="main"&&filter==="active")list=list.filter(o=>o.status!=="awaiting_customer");
 if(view==="main"&&filter!=="active")list=list.filter(o=>o.status===filter);
 if(query)list=list.filter(o=>(String(o.number)+" "+(o.customer_name||"")+" "+(o.customer_phone||"")+" "+(o.details||"")).includes(query));
 const pills=(view==="history"?[]:[["active","الحالية"],["new","جديد"],["awaiting_customer","متعلق ⏳"],["confirmed","تم التأكيد"]])
  .map(p=>'<button class="pill'+(filter===p[0]?" on":"")+'" onclick="setFilter(\\''+p[0]+'\\')">'+p[1]+'</button>').join("")
  +(C.features.history?'<button class="pill'+(view==="history"?" on":"")+'" onclick="setView(\\''+(view==="history"?"main":"history")+'\\')">'+(view==="history"?"📋 الطلبات الحالية":"🗂 السجل")+'</button>':"")
  +(C.features.sheet?'<button class="pill'+(view==="sheet"?" on":"")+'" onclick="setView(\\''+(view==="sheet"?"main":"sheet")+'\\')">'+(view==="sheet"?"📋 الطلبات الحالية":"📊 الشيت")+'</button>':"");
 let h='<header><div class="hwrap"><div class="logo">AE</div><div><h1>'+esc(C.shop_name)+'</h1><div class="sub">أهلًا '+esc(userCache)+' — '+esc(C.texts.subtitle)+'</div></div><div class="spacer"></div>'+
 '<button class="ghost" onclick="doLogout()">خروج</button></div></header><main>'+
 '<div class="stats">'+
 '<div class="stat s-new"><b>'+counts.new+'</b><span>طلب جديد</span></div>'+
 '<div class="stat s-awaiting"><b>'+counts.awaiting_customer+'</b><span>متعلق ⏳</span></div>'+
 '<div class="stat s-confirmed"><b>'+counts.confirmed+'</b><span>تم تأكيده</span></div>'+
 '<div class="stat s-ready"><b>'+counts.ready+'</b><span>جاهز للاستلام</span></div></div>'+
 '<div class="tools">'+pills+'<input class="search" placeholder="دوّر برقم الطلب أو الاسم أو التليفون…" value="'+esc(query)+'" oninput="setQuery(this.value)"></div>'+
 '<details id="settingsBox"'+(settingsOpen?" open":"")+' ontoggle="settingsOpen=this.open"><summary>⚙️ الإعدادات</summary><div class="inner">'+
 '<label>تغيير كلمة السر</label>'+
 '<input id="cur" type="password" placeholder="كلمة السر الحالية" dir="ltr">'+
 '<input id="newp" type="password" placeholder="كلمة السر الجديدة" dir="ltr">'+
 '<button class="ok" style="width:100%;margin-bottom:18px" onclick="changePass()">تغيير كلمة السر</button>'+
 '<label>🖨 أسعار الورق الثابتة — جنيه للصفحة الواحدة</label>'+
 '<div class="hint">املأ سعر الصفحة لكل مقاس. دي الأسعار اللي هتتحسب بيها طلبات الطباعة تلقائيًا (صفحات × نسخ × سعر الصفحة). الخانة الفاضية = السعر مش معروف، ومش هنخترع سعر للعميل.</div>'+
 paperPricesHtml("pp-")+
 '<button class="ok" style="width:100%;margin-bottom:18px" onclick="savePaperPrices()">حفظ أسعار الورق</button>'+
 '<button class="ghost" style="width:100%;padding:14px" onclick="toggleAdminGate()">🔒 الإعدادات الداخلية — للأدمن بس</button>';
 if(adminUnlocked){
  h+='<div style="margin-top:16px"><label>لينك ويب هوك n8n اللي بيستقبل صح / غلط / جاهز ويبعت واتساب</label>'+
  '<input id="cb" dir="ltr" placeholder="https://...app.n8n.cloud/webhook/dashboard-status" value="'+esc(settingsCache.n8n_callback_url||"")+'">'+
  '<button class="ready" style="width:100%;margin-bottom:18px" onclick="saveSettings()">حفظ لينك n8n</button>'+
  '<label>تغيير كلمة سر الأدمن</label>'+
  '<input id="acur" type="password" placeholder="كلمة سر الأدمن الحالية" dir="ltr">'+
  '<input id="anew" type="password" placeholder="كلمة سر الأدمن الجديدة" dir="ltr">'+
  '<button class="ok" style="width:100%;margin-bottom:10px" onclick="changeAdminPass()">تغيير كلمة سر الأدمن</button>'+
  '<label>حسابات المكتبات — كل مكتبة يوزر وباسورد لوحدها وطلباتها لوحدها</label>'+
  '<div class="hint" id="usersList">جاري تحميل الحسابات…</div>'+
  '<input id="newuser" dir="ltr" placeholder="username للمكتبة الجديدة (إنجليزي)">'+
  '<input id="newuserpass" dir="ltr" placeholder="كلمة سر المكتبة الجديدة">'+
  '<button class="ok" style="width:100%;margin-bottom:10px" onclick="addUser()">إضافة / تحديث حساب مكتبة</button>'+
  '<div class="hint" id="newUserKey"></div>'+
  '<button class="ready" style="width:100%;margin-bottom:10px" onclick="adminPanelView()">🛠 لوحة تخصيص الأدمن الكاملة</button>'+
  '<button class="ghost" style="width:100%;padding:13px" onclick="lockAdmin()">🔒 قفل الإعدادات الداخلية</button></div>';
 }else if(adminGateOpen){
  h+='<div style="margin-top:14px"><label>اكتب كلمة سر الأدمن عشان تدخل الإعدادات الداخلية</label>'+
  '<input id="adminp" type="password" placeholder="كلمة سر الأدمن" dir="ltr" onkeydown="if(event.key===\\'Enter\\')unlockAdmin()">'+
  '<button class="ready" style="width:100%" onclick="unlockAdmin()">فتح الإعدادات الداخلية</button></div>';
 }
 h+='</div></details>';
 if(view==="sheet"&&C.features.sheet)h+=sheetHtml();
 else if(!list.length)h+='<div class="empty"><div class="big">📭</div>'+(view==="history"?"السجل فاضي — الطلبات اللي تتجهز هتتنقل هنا لوحدها.":view==="main"&&filter==="active"&&counts.awaiting_customer?"مفيش طلبات قدامك دلوقتي — في "+counts.awaiting_customer+" طلب متعلق مخفي مؤقتًا ومستني رد العميل ⏳ هيظهر هنا لوحده أول ما يرد، أو دوس «متعلق ⏳» فوق لو عايز تشوفه.":ordersCache.length?"مفيش طلبات حالية مطابقة — اللي اتجهز راح السجل 🗂":"لسه مفيش طلبات.<br>أول طلب مؤكد من واتساب هيظهر هنا برقمه على طول.")+'</div>';
 for(const o of list){
  h+='<div class="card'+(o.status==="new"?" is-new":o.status==="awaiting_customer"?" is-awaiting":"")+'"><div class="top"><div><div class="num">طلب رقم '+o.number+'</div><div class="time">'+fmtTime(o.created_at)+'</div></div>'+
  '<span class="badge b-'+o.status+'">'+STATUS[o.status]+'</span></div>';
  if(o.customer_name||o.customer_phone){
   h+='<div class="who">';
   if(o.customer_name)h+='<span class="chip">👤 الاسم: <b>'+esc(o.customer_name)+'</b></span>';
   if(o.customer_phone)h+='<span class="chip">📞 التليفون: <a href="tel:'+esc(o.customer_phone)+'" dir="ltr">'+esc(o.customer_phone)+'</a></span>';
   h+='</div>';
  }
  const its=orderItems(o);
  if(its.length&&C.features.missing){
   const miss=missingSet(o);
   const ed=pricingFor(o);
   h+='<div class="items"><div class="items-title">🧾 حاجات الفاتورة ('+its.length+')</div>'+
   '<div class="items-hint">جنب كل حاجة زرارين: «✓ موجود» و«✗ مش موجود»، وتحت كل حاجة اكتب الكمية وسعر الوحدة بالجنيه. الإجمالي المؤكد بيتحسب من المتوفر بس وبيتبعت للعميل واتساب مع التأكيد.</div>';
   its.forEach((it,i)=>{
    const m=miss.has(i);const e=ed[i]||{qty:it.qty||1,unit_price:it.unit_price,unit_price_override:it.unit_price_override};
    const pr=isPrintClient(it);const lc=lineCalc(it,e);
    const lt=lc.line===null?"اكتب السعر":fmtMoneyClient(lc.line)+" جنيه";
    const priceVal=pr?e.unit_price_override:e.unit_price;
    const priceField=pr?"unit_price_override":"unit_price";
    const pricePlaceholder=pr?(lc.fixed!==null&&lc.fixed!==undefined?"الثابت: "+fmtMoneyClient(lc.fixed):"اكتب سعر الصفحة"):"اكتب السعر";
    h+='<div class="item'+(m?" missing":"")+'"><span class="iname">'+esc(it.name)+'</span><span class="itembtns">'+
    '<button type="button" class="yes'+(m?"":" on")+'" onclick="setItem(\\''+o.id+'\\','+i+',false,this)">✓ موجود</button>'+
    '<button type="button" class="no2'+(m?" on":"")+'" onclick="setItem(\\''+o.id+'\\','+i+',true,this)">✗ مش موجود</button>'+
    '</span>'+
    (pr?'<div class="printmeta">🖨 طباعة '+esc(it.size)+' '+(it.color_mode==="bw"?"أبيض وأسود":"ألوان")+' — '+it.pages+' صفحة'+(lc.fixed!==null&&lc.fixed!==undefined?' × سعر الصفحة الثابت '+fmtMoneyClient(lc.fixed)+' جنيه':' — سعر الورق ده لسه مش متسجل في الإعدادات')+'. لو عايز سعر مختلف للطلب ده بس اكتبه تحت.</div>':"")+
    '<div class="pricerow">'+
    '<div class="pf"><label>'+(pr?"عدد النسخ":"الكمية")+'</label><input type="number" min="1" step="1" inputmode="numeric" value="'+esc(e.qty)+'" oninput="onPriceInput(\\''+o.id+'\\','+i+',\\'qty\\',this.value)" onchange="queueSavePricing(\\''+o.id+'\\')"></div>'+
    '<div class="pf"><label>'+(pr?"سعر الصفحة (جنيه)":"سعر الوحدة (جنيه)")+'</label><input id="price-'+o.id+'-'+i+'" type="number" min="0" step="0.01" inputmode="decimal" placeholder="'+esc(pricePlaceholder)+'" value="'+(priceVal===null||priceVal===undefined?"":esc(priceVal))+'" oninput="onPriceInput(\\''+o.id+'\\','+i+',\\''+priceField+'\\',this.value)" onchange="queueSavePricing(\\''+o.id+'\\')"></div>'+
    '<div class="lt" id="lt-'+o.id+'-'+i+'">'+lt+'</div>'+
    '</div></div>';
   });
   const pc=pricingCalc(o);
   if(miss.size===its.length)h+='<div class="grandtotal warn" id="gt-'+o.id+'">مفيش حاجات متوفرة تتحسب في الإجمالي.</div>';
   else if(pc.unpriced.length)h+='<div class="grandtotal warn" id="gt-'+o.id+'">المحسوب لحد دلوقتي: '+fmtMoneyClient(pc.total)+' جنيه — الإجمالي المؤكد هيتبعت بعد ما تكتب سعر الوحدة لكل حاجة متوفرة. لسه ناقص سعر: '+esc(pc.unpriced.join("، "))+'</div>';
   else h+='<div class="grandtotal" id="gt-'+o.id+'">الإجمالي المؤكد (المتوفر بس): '+fmtMoneyClient(pc.total)+' جنيه</div>';
   if(miss.size&&miss.size<its.length)h+='<div class="items-hint">معلّم على '+miss.size+' من '+its.length+' — دوس زرار «⚠️ الطلب ناقص» وهنبعت للعميل واتساب تلقائيًا باللي مش موجود ونسأله: أكد الأوردر بالباقي ولا لا؟ والطلب هيفضل متعلق لحد ما يرد، وانت ما تتدخلش.</div>';
   if(o.status==="awaiting_customer")h+='<div class="items-hint">⏳ الطلب متعلق ومخفي من القائمة الرئيسية لحد ما العميل يرد على واتساب. لو قال «أكد الأوردر» هيظهر قدامك من جديد من غير الحاجة الناقصة، ولو قال «إلغاء» هيتلغي. زرار الجاهز مقفول لحد ما يرد.</div>';
   if(miss.size===its.length)h+='<div class="items-hint">معلّم على كل الحاجات — كده الطلب كله مش متوفر.</div>';
   h+='</div>';
  }
  if(o.details)h+='<div class="details">'+esc(o.details)+'</div>';
  if(o.file_name)h+='<div class="who"><span class="chip">📄 الملف: <b>'+esc(o.file_name)+'</b></span></div>';
  const canPrint=(o.status==="confirmed"||o.status==="ready");
  if(C.features.print)h+='<div class="print-box" style="margin-top:14px;padding:12px;border:1px dashed #cbd5e1;border-radius:12px"><div class="items-title">📄 ملف الطلب والطباعة</div><div class="btns" style="margin-top:8px">'+(o.file_url?'<button class="ready" '+(canPrint?'':'disabled title="الطباعة تتفتح بعد تأكيد الطلب أو تجهيزه" ')+'onclick="printPdf(\\''+o.id+'\\')">'+(canPrint?'🖨 اطبع الملف':'🔒 اطبع الملف — بعد التأكيد')+'</button>':'')+'<button class="ghost" '+(canPrint?'':'disabled title="الطباعة تتفتح بعد تأكيد الطلب أو تجهيزه" ')+'onclick="printInvoice(\\''+o.id+'\\')">🖨 اطبع الفاتورة</button>'+(o.file_url?'<button class="ghost" '+(canPrint?'':'disabled title="الملف يتفتح بعد تأكيد الطلب أو تجهيزه" ')+'onclick="window.open(\\''+esc(o.file_url)+'\\',\\'_blank\\')">فتح الملف</button>':'')+'</div></div>'+(canPrint?'':'<div class="items-hint">🔒 الطباعة مقفولة لحد ما تدوس تأكيد الطلب أو «تم تجهيز الأوردر».</div>');
  if(o.total_egp!==null&&o.total_egp!==undefined)h+='<div class="who"><span class="chip">الإجمالي المؤكد: <b>'+esc(fmtMoneyClient(o.total_egp))+' جنيه</b></span></div>';
  else if(o.total&&!its.length)h+='<div class="who"><span class="chip">الإجمالي: <b>'+esc(o.total)+'</b></span></div>';
  if(view!=="history"&&(C.features.status||C.features.missing))h+='<div class="btns">'+
  (C.features.status?'<button class="ok" onclick="act(\\''+o.id+'\\',\\'confirm\\',this)">'+esc(C.texts.confirm_button)+'</button>':"")+
  (C.features.status?'<button class="bad" '+(o.status==="cancelled"?'disabled ':'')+'onclick="act(\\''+o.id+'\\',\\'unavailable\\',this)">✗ غلط — مش متوفر</button>':"")+
  (C.features.missing?'<button class="partial" '+(o.status==="cancelled"?'disabled ':'')+'onclick="act(\\''+o.id+'\\',\\'partial\\',this)">'+esc(C.texts.missing_button)+'</button>':"")+
  (C.features.status?'<button class="ready" '+(o.status==="awaiting_customer"||o.status==="cancelled"?'disabled title="مستني تأكيد العميل الأول" ':'')+'onclick="act(\\''+o.id+'\\',\\'ready\\',this)">'+esc(C.texts.ready_button)+'</button>':"")+
  '</div></div>';
 }
 h+='<div class="foot">'+esc(C.texts.footer)+'</div>';
 document.getElementById("app").innerHTML=h+"</main>";
 if(keepFocus){const s=document.querySelector(".search");if(s){s.focus();s.setSelectionRange(s.value.length,s.value.length);}}
}
function printInvoice(id){const o=ordersCache.find(x=>x.id===id);if(!o||(o.status!=="confirmed"&&o.status!=="ready")){toast("🔒 الطباعة تتفتح بعد تأكيد الطلب أو تجهيزه");return;}const its=orderItems(o).filter(it=>!it.unavailable).map(it=>'<li>'+esc(it.name)+' × '+(it.qty||1)+(it.unit_price!==null&&it.unit_price!==undefined?' — '+fmtMoneyClient(it.unit_price)+' جنيه = '+fmtMoneyClient((it.qty||1)*it.unit_price)+' جنيه':'')+'</li>').join('');const w=window.open("","_blank");if(!w)return;w.document.write('<html dir="rtl" lang="ar"><head><title>فاتورة طلب '+o.number+'</title><style>body{font-family:Tahoma,sans-serif;padding:24px;line-height:2}h1{font-size:22px}.box{border:1.5px solid #333;border-radius:12px;padding:16px;white-space:pre-line}</style></head><body><h1>🧾 '+esc(cfg().shop_name)+' — طلب رقم '+o.number+'</h1><p>الاسم: <b>'+esc(o.customer_name||"")+'</b><br>التليفون: <b dir="ltr">'+esc(o.customer_phone||"")+'</b></p><div class="box">'+esc(o.details||"")+'</div>'+(its?'<ul>'+its+'</ul>':'')+(o.file_name?'<p>الملف: '+esc(o.file_name)+'</p>':'')+(o.total_egp!==null&&o.total_egp!==undefined?'<p>الإجمالي المؤكد: <b>'+fmtMoneyClient(o.total_egp)+' جنيه</b></p>':(o.total?'<p>الإجمالي: <b>'+esc(o.total)+'</b></p>':''))+'<script>setTimeout(function(){window.focus();window.print();},400)<\\/script></body></html>');w.document.close();}
function printPdf(id){const o=ordersCache.find(x=>x.id===id);if(!o||!o.file_url||(o.status!=="confirmed"&&o.status!=="ready")){toast("🔒 الطباعة تتفتح بعد تأكيد الطلب أو تجهيزه");return;}const u=o.file_url;const w=window.open("","_blank");if(!w){window.open(u,"_blank");return;}w.document.write('<title>طباعة الملف</title><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe src="'+u+'" onload="setTimeout(function(){window.focus();window.print();},700)"></iframe>');w.document.close();}
async function load(){
 try{
 const r=await api("/api/orders");
 if(!r.ok){loginView();return;}
 if(lastCount>=0&&r.orders.length>lastCount)toast("🔔 وصل طلب جديد رقم "+r.orders[0].number);
 lastCount=r.orders.length;
 ordersCache=r.orders;markedMissing={};
 for(const o of ordersCache){if(!priceDirty[o.id])delete priceEdits[o.id];}userCache=r.user;configCache=r.config||null;adminUnlocked=!!r.admin_unlocked;applyConfig();
 if(adminUnlocked){const s=await api("/api/settings");settingsCache=s.settings||{};}else settingsCache={};
 render();
 if(adminUnlocked)loadUsers();
 }catch(e){loginView();}
}
loginView();
// Fresh visit always asks for login first, even if a session cookie exists.
// Only a login done in this tab (sessionStorage flag) auto-loads on refresh.
let unlocked=false;try{unlocked=sessionStorage.getItem("dash_unlocked")==="1";}catch(e){}
if(unlocked)load();
setInterval(()=>{const a=document.activeElement;if(document.querySelector("header")&&!(a&&(a.tagName==="INPUT"))&&!document.querySelector("details[open]"))load();},10000);
</script></body></html>`;
