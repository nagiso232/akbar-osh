// Akbar Osh — онлайн-заказ и панель ресторана
// Node.js + Express + libSQL. Работает двумя способами:
//  • на своём компьютере: `npm start`, база — файл akbar-osh.db;
//  • на Vercel: база Turso (переменные TURSO_DATABASE_URL и TURSO_AUTH_TOKEN).
// Данные ресторана — в config.js
const express = require('express');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const QRCode = require('qrcode');
const compression = require('compression');
const { createClient } = require('@libsql/client');
const cfg = require('./config');

const ON_VERCEL = Boolean(process.env.VERCEL);
const PORT = process.env.PORT || 3010;

// ================= PIN панели ресторана =================
// Берётся из ADMIN_PIN. На своём компьютере, если ADMIN_PIN не задан, при первом запуске
// создаётся случайный 8-значный PIN и сохраняется в файл admin-pin.txt (в Git не попадает).
// На Vercel файлы не сохраняются, поэтому там ADMIN_PIN обязателен.
const PIN_FILE = path.join(__dirname, 'admin-pin.txt');
function loadAdminPin() {
  if (cfg.adminPin) return String(cfg.adminPin);
  if (ON_VERCEL) return '';
  if (fs.existsSync(PIN_FILE)) return fs.readFileSync(PIN_FILE, 'utf8').trim();
  const pin = String(crypto.randomInt(10_000_000, 100_000_000));
  fs.writeFileSync(PIN_FILE, pin + '\n');
  console.log(`Создан PIN панели ресторана — он в файле ${PIN_FILE}`);
  return pin;
}
const ADMIN_PIN = loadAdminPin();
// Любой PIN принимается; от подбора защищает блокировка после неверных попыток.
const PIN_PROBLEM = !ADMIN_PIN ? 'На сервере не задан ADMIN_PIN — панель ресторана выключена.' : '';
if (PIN_PROBLEM) console.error('⛔ ' + PIN_PROBLEM);

// ================= База данных =================
const DB_URL = process.env.TURSO_DATABASE_URL
  || (ON_VERCEL ? '' : 'file:' + (process.env.DB_FILE || path.join(__dirname, 'akbar-osh.db')).replace(/\\/g, '/'));
const db = DB_URL ? createClient({ url: DB_URL, authToken: process.env.TURSO_AUTH_TOKEN }) : null;

const q = async (sql, ...args) => (await db.execute({ sql, args })).rows;
const one = async (sql, ...args) => (await q(sql, ...args))[0];
const run = (sql, ...args) => db.execute({ sql, args });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS menu_items (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    category  TEXT NOT NULL,
    name_ru   TEXT NOT NULL,
    name_uz   TEXT NOT NULL DEFAULT '',
    desc_ru   TEXT NOT NULL DEFAULT '',
    desc_uz   TEXT NOT NULL DEFAULT '',
    price     INTEGER NOT NULL CHECK (price >= 0),
    emoji     TEXT NOT NULL DEFAULT '🍽️',
    photo     TEXT NOT NULL DEFAULT '',
    available INTEGER NOT NULL DEFAULT 1,
    sort      INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT NOT NULL UNIQUE,
    type       TEXT NOT NULL,
    name       TEXT NOT NULL,
    phone      TEXT NOT NULL DEFAULT '',
    address    TEXT NOT NULL DEFAULT '',
    table_no   TEXT NOT NULL DEFAULT '',
    comment    TEXT NOT NULL DEFAULT '',
    items      TEXT NOT NULL,
    subtotal   INTEGER NOT NULL,
    delivery   INTEGER NOT NULL DEFAULT 0,
    total      INTEGER NOT NULL,
    status     TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Служебное: версия списка заказов (чтобы панель не качала список, если ничего не изменилось)
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`,
  // Защита от подбора PIN и спама. На Vercel память сервера не живёт между запросами,
  // поэтому счётчики хранятся в базе. Вместо IP — его хеш (сам адрес не храним).
  `CREATE TABLE IF NOT EXISTS auth_fails (who TEXT PRIMARY KEY, n INTEGER NOT NULL, first INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS order_hits (who TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_menu_sort ON menu_items(available, sort, id)`,
  `CREATE INDEX IF NOT EXISTS idx_hits ON order_hits(who, ts)`,
  `INSERT OR IGNORE INTO meta (key, value) VALUES ('orders_version', 1)`,
];

async function init() {
  if (!db) throw new Error('no_db');
  await db.batch(SCHEMA, 'write');
  // Добавлено позже: хеш секрета, с которым гость может отменить свой заказ
  try { await db.execute('ALTER TABLE orders ADD COLUMN cancel_hash TEXT'); }
  catch (e) { if (!/duplicate column/i.test(String(e.message))) throw e; }
  const empty = (await one('SELECT COUNT(*) AS n FROM menu_items')).n === 0;
  if (empty) {
    // Транзакция: если два запуска начнутся одновременно, меню не задвоится
    const tx = await db.transaction('write');
    try {
      if ((await tx.execute('SELECT COUNT(*) AS n FROM menu_items')).rows[0].n === 0) {
        for (const [i, m] of cfg.seedMenu.entries()) {
          await tx.execute({
            sql: `INSERT INTO menu_items (category,name_ru,desc_ru,name_uz,desc_uz,price,emoji,photo,sort) VALUES (?,?,?,?,?,?,?,?,?)`,
            args: [m.category, m.ru[0], m.ru[1], m.uz[0], m.uz[1], m.price, m.emoji, m.photo || '', i],
          });
        }
        console.log(`Меню загружено: ${cfg.seedMenu.length} блюд`);
      }
      await tx.commit();
    } finally { tx.close(); }
  }
}
let ready = null;
const ensureReady = () => (ready ??= init().catch((e) => { ready = null; throw e; }));

// ================= Приложение =================
const app = express();
app.disable('x-powered-by');
// IP гостя из X-Forwarded-For берём только от доверенного прокси:
// на Vercel/Render — от их прокси, на своём компьютере — только от туннеля на этом же ПК.
app.set('trust proxy', process.env.TRUST_PROXY || (ON_VERCEL || process.env.RENDER ? 1 : 'loopback'));

app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': [
      "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https:", "connect-src 'self'", "font-src 'self'",
      "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/admin') || req.path === '/admin' || req.path === '/admin.html') {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  }
  next();
});
if (!ON_VERCEL) app.use(compression()); // на Vercel сжимает сам хостинг
app.use(express.json({ limit: '50kb' }));

// Все запросы к API ждут, пока база готова (на Vercel — при каждом «холодном» старте)
app.use(async (req, res, next) => {
  if (!req.path.startsWith('/api/') && req.path !== '/' && req.path !== '/index.html') return next();
  try { await ensureReady(); next(); } catch (e) {
    console.error('База данных недоступна:', e.message);
    res.status(503).json({ error: e.message === 'no_db' ? 'Не настроена база данных: задайте TURSO_DATABASE_URL и TURSO_AUTH_TOKEN' : 'База данных недоступна' });
  }
});

// Ошибки в async-обработчиках передаём в общий обработчик
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ================= Помощники =================
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const STATUSES = ['new', 'cooking', 'ready', 'on_way', 'done', 'cancelled'];
const TYPES = cfg.orderTypes;
const parseOrder = (o) => { if (!o) return o; const { cancel_hash, ...rest } = o; return { ...rest, items: JSON.parse(o.items) }; };
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// Соль для хеша IP — из секретов сервера, а не из кода (код открыт на GitHub)
const SALT = process.env.HASH_SALT || sha256('ip|' + ADMIN_PIN + '|' + (process.env.TURSO_DATABASE_URL || ''));

// ---------- Сессии панели ----------
// PIN вводится один раз: в ответ сервер выдаёт подписанный пропуск на 12 часов.
// Дальше браузер ходит с пропуском, а PIN нигде не хранится. Сменили PIN — все пропуска недействительны.
const SESSION_MS = 12 * 60 * 60 * 1000;
const SESSION_KEY = sha256('session|' + ADMIN_PIN + '|' + (process.env.SESSION_SECRET || process.env.TURSO_AUTH_TOKEN || crypto.randomBytes(32).toString('hex')));
const sign = (exp) => crypto.createHmac('sha256', SESSION_KEY).update(String(exp)).digest('base64url');
const newSession = () => { const exp = Date.now() + SESSION_MS; return `${exp}.${sign(exp)}`; };
function validSession(tok) {
  const [exp, mac] = String(tok || '').split('.');
  if (!exp || !mac || !(Number(exp) > Date.now())) return false;
  const a = Buffer.from(mac), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const who = (ip) => crypto.createHash('sha256').update(SALT + '|' + ip).digest('hex').slice(0, 24);
// Некоторые туннели (localhost.run) не сообщают настоящий IP: все гости — 127.0.0.1.
const isLoopback = (ip) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
const sharedIp = (req) => isLoopback(req.ip) && !req.get('x-forwarded-for');

const bumpOrders = () => run(`UPDATE meta SET value = value + 1 WHERE key='orders_version'`);
const ordersVersion = async () => Number((await one(`SELECT value FROM meta WHERE key='orders_version'`)).value);

async function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += abc[crypto.randomInt(abc.length)];
    if (!(await one('SELECT 1 AS x FROM orders WHERE code=?', c))) return c;
  }
}

function deliveryFee(type, subtotal) {
  if (type !== 'delivery') return 0;
  if (cfg.freeDeliveryFrom && subtotal >= cfg.freeDeliveryFrom) return 0;
  return cfg.deliveryFee;
}

// ---------- Защита от подбора PIN ----------
// 5 ошибок с одного адреса → блок на 15 минут. Больше 30 ошибок за 15 минут со всех
// адресов → вход закрыт для всех на 15 минут.
const LOCK_MS = 15 * 60 * 1000;
async function requireAdmin(req, res, next) {
  if (PIN_PROBLEM) return res.status(503).json({ error: PIN_PROBLEM });
  const auth = String(req.get('authorization') || '');
  if (auth.startsWith('Bearer ')) {
    return validSession(auth.slice(7)) ? next() : res.status(401).json({ error: 'session' });
  }
  const now = Date.now();
  const me = who(req.ip);
  const [mine, all] = await Promise.all([
    one('SELECT * FROM auth_fails WHERE who=?', me),
    one(`SELECT * FROM auth_fails WHERE who='*'`),
  ]);
  const lockedUntil = Math.max(Number(mine?.locked_until || 0), Number(all?.locked_until || 0));
  if (lockedUntil > now) {
    res.set('Retry-After', Math.ceil((lockedUntil - now) / 1000));
    return res.status(429).json({ error: 'locked', minutes: Math.ceil((lockedUntil - now) / 60000) });
  }
  const pin = Buffer.from(String(req.get('x-admin-pin') || ''));
  const real = Buffer.from(ADMIN_PIN);
  if (pin.length !== real.length || !crypto.timingSafeEqual(pin, real)) {
    const fresh = (r) => r && now - Number(r.first) < LOCK_MS;
    const n = (fresh(mine) ? Number(mine.n) : 0) + 1;
    const nAll = (fresh(all) ? Number(all.n) : 0) + 1;
    const upsert = `INSERT INTO auth_fails (who,n,first,locked_until) VALUES (?,?,?,?)
      ON CONFLICT(who) DO UPDATE SET n=excluded.n, first=excluded.first, locked_until=excluded.locked_until`;
    await db.batch([
      { sql: upsert, args: [me, n, fresh(mine) ? Number(mine.first) : now, n >= 5 ? now + LOCK_MS : 0] },
      { sql: upsert, args: ['*', nAll > 30 ? 0 : nAll, fresh(all) ? Number(all.first) : now, nAll > 30 ? now + LOCK_MS : 0] },
    ], 'write');
    if (n >= 5) console.warn('⚠ Подбор PIN: адрес заблокирован на 15 минут');
    if (nAll > 30) console.warn('⚠ Много неверных PIN — вход в панель закрыт на 15 минут');
    return res.status(403).json({ error: 'Неверный PIN', left: Math.max(0, 5 - n) });
  }
  if (mine) await run('DELETE FROM auth_fails WHERE who=?', me);
  next();
}
const admin = h(requireAdmin);

// ---------- Защита от спама: не больше 5 заказов за 10 минут с одного адреса ----------
async function rateLimited(req) {
  const me = who(req.ip);
  const since = Date.now() - 10 * 60 * 1000;
  const n = Number((await one('SELECT COUNT(*) AS n FROM order_hits WHERE who=? AND ts>?', me, since)).n);
  if (n >= (sharedIp(req) ? 30 : 5)) return true;
  await run('INSERT INTO order_hits (who, ts) VALUES (?, ?)', me, Date.now());
  return false;
}

// ---------- Уборка: старые счётчики и личные данные ----------
// В выполненных и отменённых заказах старше keepPersonalDataDays дней стираем имя, телефон,
// адрес и комментарий. Состав, сумма и дата остаются — для статистики этого хватает.
async function cleanup() {
  const days = Math.max(1, parseInt(cfg.keepPersonalDataDays, 10) || 90);
  const [wiped] = await db.batch([
    { sql: `UPDATE orders SET name='—', phone='', address='', comment=''
            WHERE status IN ('done','cancelled') AND name <> '—' AND created_at < datetime('now', ?)`, args: [`-${days} days`] },
    { sql: 'DELETE FROM order_hits WHERE ts < ?', args: [Date.now() - 24 * 60 * 60 * 1000] },
    // Секрет отмены нужен только пока заказ «Новый»
    { sql: `UPDATE orders SET cancel_hash=NULL WHERE status <> 'new' AND cancel_hash IS NOT NULL`, args: [] },
    { sql: 'DELETE FROM auth_fails WHERE locked_until < ? AND first < ?', args: [Date.now(), Date.now() - LOCK_MS] },
  ], 'write');
  if (wiped.rowsAffected) {
    await bumpOrders();
    console.log(`Стёрты личные данные в ${wiped.rowsAffected} старых заказах (старше ${days} дн.)`);
  }
  return { wiped: wiped.rowsAffected };
}

async function notifyTelegram(o) {
  if (!cfg.telegramBotToken || !cfg.telegramChatId) return;
  const typeName = { delivery: '🚗 Доставка', pickup: '🛍 С собой', table: '🍽 За столиком' }[o.type];
  const lines = [
    `🆕 Заказ #${o.code} — ${typeName}`,
    ...o.items.map((i) => `• ${i.name} × ${i.qty}`),
    `Итого: ${o.total.toLocaleString('ru-RU')} ${cfg.currency.ru}`,
    `👤 ${o.name}${o.phone ? ', ' + o.phone : ''}`,
    o.address && `📍 ${o.address}`,
    o.table_no && `Стол: ${o.table_no}`,
    o.comment && `💬 ${o.comment}`,
  ].filter(Boolean);
  try {
    // На Vercel функция «засыпает» после ответа, поэтому ждём отправку (но не дольше 3 секунд)
    await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegramChatId, text: lines.join('\n') }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (e) {
    console.warn('Telegram: не удалось отправить уведомление —', e.message);
  }
}

// ================= Главная страница =================
// На своём компьютере вшиваем данные ресторана и меню прямо в HTML — меню показывается
// без двух лишних запросов. На Vercel главную отдаёт CDN, а страница сама запросит данные.
const INDEX_FILE = path.join(__dirname, 'public', 'index.html');
// «<» заменяем на \x3c (это тот же символ для JavaScript), чтобы текст из базы не закрыл тег </script>
const INDEX_HTML = fs.readFileSync(INDEX_FILE, 'utf8');
const safeJson = (v) => JSON.stringify(v).split('<').join('\\x3c');
function publicInfo() {
  const { adminPin, telegramBotToken, telegramChatId, seedMenu, keepPersonalDataDays, ...pub } = cfg;
  return { ...pub, telegramNotify: Boolean(telegramBotToken && telegramChatId) };
}
app.get(['/', '/index.html'], h(async (req, res) => {
  const boot = { info: publicInfo(), menu: await q('SELECT * FROM menu_items WHERE available=1 ORDER BY sort, id') };
  const preload = cfg.heroPhoto ? `<link rel="preload" as="image" href="${cfg.heroPhoto}" fetchpriority="high">` : '';
  res.set('Cache-Control', 'no-cache').type('html')
    .send(INDEX_HTML.replace('<!--BOOT-->', `${preload}<script>window.__BOOT__=${safeJson(boot)}</script>`));
}));

// Статика для своего компьютера (на Vercel папку public раздаёт CDN, см. vercel.json)
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  setHeaders(res, file) {
    if (file.includes(`${path.sep}img${path.sep}`)) res.set('Cache-Control', 'public, max-age=604800');
    else if (file.endsWith('.css')) res.set('Cache-Control', 'public, max-age=3600');
    else res.set('Cache-Control', 'no-cache');
  },
}));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// QR-код для столика: ведёт на сайт с уже выбранным «За столиком №N».
app.get('/qr/table/:n.svg', h(async (req, res) => {
  const n = str(req.params.n, 10).replace(/[^\w-]/g, '');
  if (!n) return res.status(400).end();
  const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const svg = await QRCode.toString(`${base}/?table=${encodeURIComponent(n)}`, {
    type: 'svg', margin: 1, color: { dark: '#2a1d14', light: '#ffffff' },
  });
  res.set('Cache-Control', 'public, max-age=86400').type('image/svg+xml').send(svg);
}));

// ================= Публичный API =================
// Меню и инфо одинаковы для всех: CDN Vercel держит их 15 секунд — меньше запросов к базе
const edgeCache = (res) => res.set('Cache-Control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=30');
app.get('/api/info', (req, res) => { edgeCache(res); res.json(publicInfo()); });
app.get('/api/menu', h(async (req, res) => { edgeCache(res); res.json(await q('SELECT * FROM menu_items WHERE available=1 ORDER BY sort, id')); }));

app.post('/api/orders', h(async (req, res) => {
  const b = req.body || {};
  const type = str(b.type, 20);
  const name = str(b.name, 60);
  const phone = str(b.phone, 30);
  const address = str(b.address, 200);
  const table_no = str(b.table_no, 10);
  const comment = str(b.comment, 300);

  if (!TYPES.includes(type)) return res.status(400).json({ error: 'bad_type' });
  if (!name) return res.status(400).json({ error: 'need_name' });
  if (type !== 'table' && phone.replace(/\D/g, '').length < 9) return res.status(400).json({ error: 'need_phone' });
  if (type === 'delivery' && address.length < 5) return res.status(400).json({ error: 'need_address' });
  if (type === 'table' && !table_no) return res.status(400).json({ error: 'need_table' });

  // Цены всегда берём из базы, а не от браузера
  const wanted = (Array.isArray(b.items) ? b.items.slice(0, 50) : [])
    .map((it) => ({ id: parseInt(it.id, 10) || 0, qty: Math.min(Math.max(parseInt(it.qty, 10) || 0, 0), 50) }))
    .filter((it) => it.qty > 0);
  if (!wanted.length) return res.status(400).json({ error: 'empty' });
  const ids = [...new Set(wanted.map((w) => w.id))];
  const rows = await q(`SELECT * FROM menu_items WHERE available=1 AND id IN (${ids.map(() => '?').join(',')})`, ...ids);
  const byId = new Map(rows.map((m) => [Number(m.id), m]));
  if (wanted.some((w) => !byId.has(w.id))) return res.status(400).json({ error: 'item_unavailable' });
  const items = wanted.map((w) => { const m = byId.get(w.id); return { id: Number(m.id), name: m.name_ru, price: Number(m.price), qty: w.qty }; });

  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  if (type === 'delivery' && subtotal < cfg.minOrder) return res.status(400).json({ error: 'min_order' });
  if (await rateLimited(req)) return res.status(429).json({ error: 'too_many' });
  const delivery = deliveryFee(type, subtotal);
  const code = await newCode();
  // Секрет для отмены знает только браузер гостя; в базе — лишь его хеш
  const cancelToken = crypto.randomBytes(18).toString('base64url');
  const r = await run(`INSERT INTO orders (code,type,name,phone,address,table_no,comment,items,subtotal,delivery,total,cancel_hash)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, type, name, phone, address, table_no, comment, JSON.stringify(items), subtotal, delivery, subtotal + delivery, sha256(cancelToken));
  await bumpOrders();
  const order = parseOrder(await one('SELECT * FROM orders WHERE id=?', Number(r.lastInsertRowid)));
  await notifyTelegram(order);
  res.status(201).json({ code: order.code, total: order.total, cancelToken });
}));

// Гость может отменить свой заказ, пока ресторан его не принял (статус «Новый»).
// Нужен секрет, выданный при оформлении, — номер заказа сам по себе не подходит.
app.post('/api/orders/:code/cancel', h(async (req, res) => {
  const code = str(req.params.code, 8).toUpperCase();
  const token = str(req.body?.token, 64);
  const o = await one('SELECT status, cancel_hash FROM orders WHERE code=?', code);
  const hash = token ? sha256(token) : '';
  if (!o || !o.cancel_hash || hash.length !== o.cancel_hash.length
      || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(o.cancel_hash))) return res.status(403).json({ error: 'forbidden' });
  const r = await run(`UPDATE orders SET status='cancelled', updated_at=datetime('now') WHERE code=? AND status='new'`, code);
  if (!r.rowsAffected) return res.status(409).json({ error: 'too_late', status: o.status });
  await bumpOrders();
  res.json({ ok: true });
}));

// Гость видит только статус и состав своего заказа (без телефона и адреса)
app.get('/api/orders/:code', h(async (req, res) => {
  const o = await one('SELECT code,type,items,subtotal,delivery,total,status,created_at FROM orders WHERE code=?',
    str(req.params.code, 8).toUpperCase());
  if (!o) return res.status(404).json({ error: 'not_found' });
  res.json(parseOrder(o));
}));

// ================= Панель ресторана =================
// Вход: PIN → пропуск. weakPin — подсказка в панели, что PIN стоит сделать длиннее.
app.post('/api/admin/check', admin, (req, res) => res.json({
  ok: true, token: newSession(), weakPin: ADMIN_PIN.length < 6 || new Set(ADMIN_PIN).size === 1 || "01234567890".includes(ADMIN_PIN),
}));

app.get('/api/admin/orders', admin, h(async (req, res) => {
  if (req.query.scope === 'archive') {
    return res.json((await q(`SELECT * FROM orders WHERE status IN ('done','cancelled') ORDER BY id DESC LIMIT 200`)).map(parseOrder));
  }
  const version = await ordersVersion();
  if (Number(req.query.v) === version) return res.json({ version, unchanged: true });
  res.json({ version, orders: (await q(`SELECT * FROM orders WHERE status NOT IN ('done','cancelled') ORDER BY id`)).map(parseOrder) });
}));

app.patch('/api/admin/orders/:id', admin, h(async (req, res) => {
  const status = str(req.body?.status, 20);
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'bad_status' });
  const r = await run(`UPDATE orders SET status=?, updated_at=datetime('now') WHERE id=?`, status, Number(req.params.id) || 0);
  if (!r.rowsAffected) return res.status(404).json({ error: 'not_found' });
  await bumpOrders();
  res.json(parseOrder(await one('SELECT * FROM orders WHERE id=?', Number(req.params.id))));
}));

app.get('/api/admin/stats', admin, h(async (req, res) => {
  // «Сегодня» и «вчера» считаем по времени Узбекистана (UTC+5), а не сервера
  const tz = process.env.TZ_OFFSET || '+5 hours';
  const day = (d) => one(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue FROM orders
     WHERE status='done' AND date(created_at, ?) = date('now', ?, ?)`, tz, tz, d);
  const [today, yesterday, active, top] = await Promise.all([
    day('+0 days'), day('-1 days'),
    one(`SELECT COUNT(*) AS n FROM orders WHERE status NOT IN ('done','cancelled')`),
    q(`SELECT json_extract(j.value,'$.name') AS dish, SUM(json_extract(j.value,'$.qty')) AS qty
       FROM orders o, json_each(o.items) j
       WHERE o.status='done' AND o.created_at >= datetime('now','-30 days')
       GROUP BY dish ORDER BY qty DESC LIMIT 5`),
  ]);
  res.json({ today, yesterday, active: active.n, top: top.map((r) => ({ name: r.dish, qty: r.qty })) });
}));

function readMenuItem(b) {
  const item = {
    category: str(b.category, 30),
    name_ru: str(b.name_ru, 80), name_uz: str(b.name_uz, 80),
    desc_ru: str(b.desc_ru, 200), desc_uz: str(b.desc_uz, 200),
    price: Math.max(parseInt(b.price, 10) || 0, 0),
    emoji: str(b.emoji, 8) || '🍽️',
    photo: str(b.photo, 300),
    available: b.available === false || b.available === 0 ? 0 : 1,
    sort: parseInt(b.sort, 10) || 0,
  };
  if (!cfg.categories.some((c) => c.id === item.category) || !item.name_ru) return null;
  // Фото — только свои файлы из /img/ или https-ссылка
  if (item.photo && !/^(https:\/\/[^\s"'<>]+|\/img\/[\w.-]+)$/.test(item.photo)) item.photo = '';
  return item;
}
const MENU_COLS = ['category', 'name_ru', 'name_uz', 'desc_ru', 'desc_uz', 'price', 'emoji', 'photo', 'available', 'sort'];

app.get('/api/admin/menu', admin, h(async (req, res) => res.json(await q('SELECT * FROM menu_items ORDER BY sort, id'))));

app.post('/api/admin/menu', admin, h(async (req, res) => {
  const m = readMenuItem(req.body || {});
  if (!m) return res.status(400).json({ error: 'Нужны категория и название' });
  const r = await run(`INSERT INTO menu_items (${MENU_COLS.join(',')}) VALUES (${MENU_COLS.map(() => '?').join(',')})`,
    ...MENU_COLS.map((c) => m[c]));
  res.status(201).json(await one('SELECT * FROM menu_items WHERE id=?', Number(r.lastInsertRowid)));
}));

app.put('/api/admin/menu/:id', admin, h(async (req, res) => {
  const m = readMenuItem(req.body || {});
  if (!m) return res.status(400).json({ error: 'Нужны категория и название' });
  const id = Number(req.params.id) || 0;
  const r = await run(`UPDATE menu_items SET ${MENU_COLS.map((c) => c + '=?').join(',')} WHERE id=?`,
    ...MENU_COLS.map((c) => m[c]), id);
  if (!r.rowsAffected) return res.status(404).json({ error: 'not_found' });
  res.json(await one('SELECT * FROM menu_items WHERE id=?', id));
}));

app.delete('/api/admin/menu/:id', admin, h(async (req, res) => {
  await run('DELETE FROM menu_items WHERE id=?', Number(req.params.id) || 0);
  res.json({ ok: true });
}));

// ================= Уборка по расписанию =================
// На Vercel её раз в сутки вызывает Cron (см. vercel.json) с секретом CRON_SECRET.
app.get('/api/cron/cleanup', h(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const got = Buffer.from(String(req.get('authorization') || ''));
  const want = Buffer.from(`Bearer ${secret}`);
  if (!secret || got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(401).json({ error: 'unauthorized' });
  res.json(await cleanup());
}));

// Общий обработчик ошибок: гостю — короткое сообщение, подробности — в лог
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'server_error' });
});

module.exports = app;

// ================= Запуск на своём компьютере =================
if (require.main === module && !ON_VERCEL) {
  ensureReady().then(() => cleanup()).then(() => {
    setInterval(() => cleanup().catch((e) => console.error(e)), 6 * 60 * 60 * 1000).unref();
    app.listen(PORT, () => {
      const lan = Object.values(os.networkInterfaces()).flat()
        .find((n) => n && n.family === 'IPv4' && !n.internal)?.address;
      console.log(`\n🍚 ${cfg.name} запущен`);
      console.log(`   Сайт для гостей:   http://localhost:${PORT}`);
      console.log(`   Панель ресторана:  http://localhost:${PORT}/admin  (PIN: ${cfg.adminPin ? 'из ADMIN_PIN' : 'в файле admin-pin.txt'})`);
      if (lan) console.log(`   С телефона (та же Wi-Fi): http://${lan}:${PORT}`);
    });
  }).catch((e) => { console.error('Не удалось запустить:', e); process.exit(1); });
}
