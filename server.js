// Akbar Osh — онлайн-заказ и панель ресторана
// Node.js + Express + встроенный SQLite (node:sqlite). Данные ресторана — в config.js
const express = require('express');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const QRCode = require('qrcode');
const compression = require('compression');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('./config');

const PORT = process.env.PORT || 3010;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'akbar-osh.db');

// ================= PIN панели ресторана =================
// Берётся из ADMIN_PIN. Если не задан — при первом запуске создаётся случайный
// 8-значный PIN и сохраняется в файл admin-pin.txt (рядом с server.js, в Git не попадает).
const PIN_FILE = path.join(__dirname, 'admin-pin.txt');
function loadAdminPin() {
  if (cfg.adminPin) return String(cfg.adminPin);
  if (fs.existsSync(PIN_FILE)) return fs.readFileSync(PIN_FILE, 'utf8').trim();
  const pin = String(crypto.randomInt(10_000_000, 100_000_000));
  fs.writeFileSync(PIN_FILE, pin + '\n');
  console.log(`Создан PIN панели ресторана — он в файле ${PIN_FILE}`);
  return pin;
}
const ADMIN_PIN = loadAdminPin();
if (ADMIN_PIN.length < 6 || ['123456', '000000', '111111', '12345678'].includes(ADMIN_PIN)) {
  console.error('⛔ PIN панели слишком простой. Нужно минимум 6 символов и не 123456. Сервер не запущен.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
// IP гостя из заголовка X-Forwarded-For берём только от доверенного прокси:
// - по умолчанию только от программ на этом же компьютере (туннель Cloudflare/SSH);
//   с чужого компьютера в Wi-Fi заголовок подделать нельзя;
// - на Render прокси свой — там доверяем одному прокси (или задайте TRUST_PROXY).
app.set('trust proxy', process.env.TRUST_PROXY || (process.env.RENDER ? 1 : 'loopback'));

// Защитные заголовки: страницу нельзя встроить в чужой сайт (кликджекинг),
// браузер грузит скрипты и данные только с нашего сервера.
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
  if (req.path.startsWith('/api/admin') || req.path === '/admin' || req.path === '/admin.html') {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  }
  next();
});

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;'); // быстрее запись, безопасно для SQLite
app.use(compression()); // gzip: HTML/CSS/JSON уходят в 3–5 раз меньше
app.use(express.json({ limit: '50kb' }));

// ================= База данных =================
db.exec(`
  CREATE TABLE IF NOT EXISTS menu_items (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    category  TEXT NOT NULL,
    name_ru   TEXT NOT NULL,
    name_uz   TEXT NOT NULL DEFAULT '',
    desc_ru   TEXT NOT NULL DEFAULT '',
    desc_uz   TEXT NOT NULL DEFAULT '',
    price     INTEGER NOT NULL CHECK (price >= 0),
    emoji     TEXT NOT NULL DEFAULT '🍽️',
    photo     TEXT NOT NULL DEFAULT '',          -- ссылка на фото (или /img/файл.jpg)
    available INTEGER NOT NULL DEFAULT 1,        -- 0 = «закончилось», скрыто от гостей
    sort      INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS orders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT NOT NULL UNIQUE,             -- короткий номер для гостя, например A7K2
    type       TEXT NOT NULL,                    -- delivery | pickup | table
    name       TEXT NOT NULL,
    phone      TEXT NOT NULL DEFAULT '',
    address    TEXT NOT NULL DEFAULT '',
    table_no   TEXT NOT NULL DEFAULT '',
    comment    TEXT NOT NULL DEFAULT '',
    items      TEXT NOT NULL,                    -- JSON: [{id,name,price,qty}]
    subtotal   INTEGER NOT NULL,
    delivery   INTEGER NOT NULL DEFAULT 0,
    total      INTEGER NOT NULL,
    status     TEXT NOT NULL DEFAULT 'new',      -- new | cooking | ready | on_way | done | cancelled
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

if (db.prepare('SELECT COUNT(*) AS n FROM menu_items').get().n === 0) {
  const ins = db.prepare(`INSERT INTO menu_items (category,name_ru,desc_ru,name_uz,desc_uz,price,emoji,photo,sort)
                          VALUES (?,?,?,?,?,?,?,?,?)`);
  cfg.seedMenu.forEach((m, i) => ins.run(m.category, m.ru[0], m.ru[1], m.uz[0], m.uz[1], m.price, m.emoji, m.photo || '', i));
  console.log(`Меню-образец загружено: ${cfg.seedMenu.length} блюд`);
}

// ================= Удаление личных данных =================
// В завершённых заказах старше keepPersonalDataDays дней стираем имя, телефон, адрес и
// комментарий. Состав, сумма и дата остаются — для статистики этого хватает.
function wipeOldPersonalData() {
  const days = Math.max(1, parseInt(cfg.keepPersonalDataDays, 10) || 90);
  const r = db.prepare(`UPDATE orders SET name='—', phone='', address='', comment=''
    WHERE status IN ('done','cancelled') AND name <> '—'
      AND created_at < datetime('now', ?)`).run(`-${days} days`);
  if (r.changes) bumpOrders();
  if (r.changes) console.log(`Стёрты личные данные в ${r.changes} старых заказах (старше ${days} дн.)`);
}

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at);
  CREATE INDEX IF NOT EXISTS idx_menu_sort ON menu_items(available, sort, id);
`);

// Готовые (скомпилированные один раз) запросы — не разбираем SQL на каждый запрос
const Q = {
  menuPublic: db.prepare('SELECT * FROM menu_items WHERE available=1 ORDER BY sort, id'),
  menuAll: db.prepare('SELECT * FROM menu_items ORDER BY sort, id'),
  menuOne: db.prepare('SELECT * FROM menu_items WHERE id=?'),
  menuAvailable: db.prepare('SELECT * FROM menu_items WHERE id=? AND available=1'),
  orderById: db.prepare('SELECT * FROM orders WHERE id=?'),
  orderCodeExists: db.prepare('SELECT 1 FROM orders WHERE code=?'),
  orderForGuest: db.prepare('SELECT code,type,items,subtotal,delivery,total,status,created_at FROM orders WHERE code=?'),
  orderInsert: db.prepare(`INSERT INTO orders (code,type,name,phone,address,table_no,comment,items,subtotal,delivery,total)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
  orderSetStatus: db.prepare(`UPDATE orders SET status=?, updated_at=datetime('now') WHERE id=?`),
  ordersActive: db.prepare(`SELECT * FROM orders WHERE status NOT IN ('done','cancelled') ORDER BY id`),
  ordersArchive: db.prepare(`SELECT * FROM orders WHERE status IN ('done','cancelled') ORDER BY id DESC LIMIT 200`),
  statsDay: db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue FROM orders
     WHERE status='done' AND created_at >= datetime(date('now','localtime',?), 'utc')
       AND created_at <  datetime(date('now','localtime',?,'+1 day'), 'utc')`),
  statsActive: db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status NOT IN ('done','cancelled')`),
  statsTop: db.prepare(`SELECT json_extract(j.value,'$.name') AS dish, SUM(json_extract(j.value,'$.qty')) AS qty
     FROM orders o, json_each(o.items) j
     WHERE o.status='done' AND o.created_at >= datetime('now','-30 days')
     GROUP BY dish ORDER BY qty DESC LIMIT 5`),
};

// Номер версии списка заказов: панель спрашивает «что-то изменилось?» и, если нет,
// получает крошечный ответ вместо всего списка.
let ordersVersion = Date.now();
const bumpOrders = () => { ordersVersion += 1; };

wipeOldPersonalData();
setInterval(wipeOldPersonalData, 6 * 60 * 60 * 1000).unref();

const STATUSES = ['new', 'cooking', 'ready', 'on_way', 'done', 'cancelled'];
const TYPES = cfg.orderTypes;

// ================= Помощники =================
const str = (v, max) => String(v ?? '').trim().slice(0, max);

// Защита от подбора PIN: 5 ошибок с одного IP → блок на 15 минут.
// И общий предохранитель: больше 30 ошибок за 15 минут со всех адресов → вход закрыт для всех на 15 минут.
const LOCK_MS = 15 * 60 * 1000;
const pinFails = new Map(); // ip -> { n, first, lockedUntil }
let globalFails = [];
let globalLockUntil = 0;

function requireAdmin(req, res, next) {
  const now = Date.now();
  const ip = req.ip;
  const rec = pinFails.get(ip);
  const lockedUntil = Math.max(rec?.lockedUntil || 0, globalLockUntil);
  if (lockedUntil > now) {
    res.set('Retry-After', Math.ceil((lockedUntil - now) / 1000));
    return res.status(429).json({ error: 'locked', minutes: Math.ceil((lockedUntil - now) / 60000) });
  }
  const pin = Buffer.from(String(req.get('x-admin-pin') || ''));
  const real = Buffer.from(ADMIN_PIN);
  if (pin.length !== real.length || !crypto.timingSafeEqual(pin, real)) {
    const r = rec && now - rec.first < LOCK_MS ? rec : { n: 0, first: now, lockedUntil: 0 };
    r.n += 1;
    if (r.n >= 5) { r.lockedUntil = now + LOCK_MS; console.warn(`⚠ Подбор PIN с ${ip}: заблокирован на 15 минут`); }
    pinFails.set(ip, r);
    globalFails = globalFails.filter((t) => now - t < LOCK_MS);
    globalFails.push(now);
    if (globalFails.length > 30) { globalLockUntil = now + LOCK_MS; globalFails = []; console.warn('⚠ Много неверных PIN — вход в панель закрыт на 15 минут'); }
    return res.status(403).json({ error: 'Неверный PIN', left: Math.max(0, 5 - r.n) });
  }
  pinFails.delete(ip);
  next();
}

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += abc[crypto.randomInt(abc.length)];
    if (!Q.orderCodeExists.get(c)) return c;
  }
}

function deliveryFee(type, subtotal) {
  if (type !== 'delivery') return 0;
  if (cfg.freeDeliveryFrom && subtotal >= cfg.freeDeliveryFrom) return 0;
  return cfg.deliveryFee;
}

const parseOrder = (o) => o && { ...o, items: JSON.parse(o.items) };

// Простая защита от спама: не больше 5 заказов за 10 минут с одного адреса
const hits = new Map();
// раз в 10 минут чистим старые записи, чтобы память не росла
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) if (!list.some((t) => now - t < 10 * 60 * 1000)) hits.delete(ip);
  for (const [ip, r] of pinFails) if (r.lockedUntil < now && now - r.first > LOCK_MS) pinFails.delete(ip);
}, 10 * 60 * 1000).unref();
// Некоторые туннели (например localhost.run) не сообщают настоящий IP гостя —
// тогда все гости выглядят как один адрес 127.0.0.1. В этом случае лимит общий и мягче.
const isLoopback = (ip) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
function rateLimited(ip, shared) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  list.push(now);
  hits.set(ip, list);
  return list.length > (shared ? 30 : 5);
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
    await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegramChatId, text: lines.join('\n') }),
    });
  } catch (e) {
    console.warn('Telegram: не удалось отправить уведомление —', e.message);
  }
}

// ================= Публичный API =================
function publicInfo() {
  const { adminPin, telegramBotToken, telegramChatId, seedMenu, keepPersonalDataDays, ...pub } = cfg;
  return { ...pub, telegramNotify: Boolean(telegramBotToken && telegramChatId) };
}
app.get('/api/info', (req, res) => res.json(publicInfo()));

app.get('/api/menu', (req, res) => res.json(Q.menuPublic.all()));

app.post('/api/orders', (req, res) => {
  if (rateLimited(req.ip, isLoopback(req.ip) && !req.get('x-forwarded-for'))) return res.status(429).json({ error: 'too_many' });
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
  const items = [];
  for (const it of Array.isArray(b.items) ? b.items.slice(0, 50) : []) {
    const qty = Math.min(Math.max(parseInt(it.qty, 10) || 0, 0), 50);
    const m = Q.menuAvailable.get(parseInt(it.id, 10) || 0);
    if (!qty) continue;
    if (!m) return res.status(400).json({ error: 'item_unavailable' });
    items.push({ id: m.id, name: m.name_ru, price: m.price, qty });
  }
  if (!items.length) return res.status(400).json({ error: 'empty' });

  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  if (type === 'delivery' && subtotal < cfg.minOrder) return res.status(400).json({ error: 'min_order' });
  const delivery = deliveryFee(type, subtotal);
  const code = newCode();
  const r = Q.orderInsert.run(code, type, name, phone, address, table_no, comment, JSON.stringify(items), subtotal, delivery, subtotal + delivery);
  const order = parseOrder(Q.orderById.get(r.lastInsertRowid));
  bumpOrders();
  notifyTelegram(order);
  res.status(201).json({ code: order.code, total: order.total });
});

// Гость видит только статус и состав своего заказа (без телефона и адреса)
app.get('/api/orders/:code', (req, res) => {
  const o = Q.orderForGuest.get(str(req.params.code, 8).toUpperCase());
  if (!o) return res.status(404).json({ error: 'not_found' });
  res.json(parseOrder(o));
});

// ================= Панель ресторана =================
app.post('/api/admin/check', requireAdmin, (req, res) => res.json({ ok: true }));

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  if (req.query.scope === 'archive') return res.json(Q.ordersArchive.all().map(parseOrder));
  if (Number(req.query.v) === ordersVersion) return res.json({ version: ordersVersion, unchanged: true });
  res.json({ version: ordersVersion, orders: Q.ordersActive.all().map(parseOrder) });
});

app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const status = str(req.body?.status, 20);
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'bad_status' });
  const r = Q.orderSetStatus.run(status, req.params.id);
  if (!r.changes) return res.status(404).json({ error: 'not_found' });
  bumpOrders();
  res.json(parseOrder(Q.orderById.get(req.params.id)));
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  res.json({
    today: Q.statsDay.get('+0 days', '+0 days'),
    yesterday: Q.statsDay.get('-1 days', '-1 days'),
    active: Q.statsActive.get().n,
    top: Q.statsTop.all().map((r) => ({ name: r.dish, qty: r.qty })),
  });
});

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
  if (item.photo && !/^(https?:\/\/|\/)/.test(item.photo)) item.photo = '';
  return item;
}

app.get('/api/admin/menu', requireAdmin, (req, res) => {
  res.json(Q.menuAll.all());
});

app.post('/api/admin/menu', requireAdmin, (req, res) => {
  const m = readMenuItem(req.body || {});
  if (!m) return res.status(400).json({ error: 'Нужны категория и название' });
  const r = db.prepare(`INSERT INTO menu_items (category,name_ru,name_uz,desc_ru,desc_uz,price,emoji,photo,available,sort)
    VALUES (:category,:name_ru,:name_uz,:desc_ru,:desc_uz,:price,:emoji,:photo,:available,:sort)`).run(m);
  res.status(201).json(Q.menuOne.get(r.lastInsertRowid));
});

app.put('/api/admin/menu/:id', requireAdmin, (req, res) => {
  const m = readMenuItem(req.body || {});
  if (!m) return res.status(400).json({ error: 'Нужны категория и название' });
  const r = db.prepare(`UPDATE menu_items SET category=:category,name_ru=:name_ru,name_uz=:name_uz,desc_ru=:desc_ru,
    desc_uz=:desc_uz,price=:price,emoji=:emoji,photo=:photo,available=:available,sort=:sort WHERE id=:id`)
    .run({ ...m, id: Number(req.params.id) });
  if (!r.changes) return res.status(404).json({ error: 'not_found' });
  res.json(Q.menuOne.get(req.params.id));
});

app.delete('/api/admin/menu/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM menu_items WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ================= Главная страница =================
// Данные ресторана и меню вшиваем прямо в HTML: браузеру не нужно делать ещё 2 запроса
// перед показом меню (через туннель/медленный интернет это экономит ~1 секунду).
const INDEX_TEMPLATE = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
const safeJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
function sendIndex(req, res) {
  const boot = { info: publicInfo(), menu: Q.menuPublic.all() };
  const preload = cfg.heroPhoto ? `<link rel="preload" as="image" href="${cfg.heroPhoto}" fetchpriority="high">` : '';
  res.set('Cache-Control', 'no-cache').type('html')
    .send(INDEX_TEMPLATE.replace('<!--BOOT-->', `${preload}<script>window.__BOOT__=${safeJson(boot)}</script>`));
}
app.get(['/', '/index.html'], sendIndex);

// Статика: фото кешируются на неделю, CSS — на час (с проверкой ETag), HTML — всегда свежий
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  setHeaders(res, file) {
    if (file.includes(`${path.sep}img${path.sep}`)) res.set('Cache-Control', 'public, max-age=604800');
    else if (file.endsWith('.css')) res.set('Cache-Control', 'public, max-age=3600');
    else res.set('Cache-Control', 'no-cache');
  },
}));

// QR-код для столика: ведёт на сайт с уже выбранным «За столиком №N».
// Адрес сайта берётся из PUBLIC_URL (после публикации) или из текущего запроса.
app.get('/qr/table/:n.svg', async (req, res) => {
  const n = str(req.params.n, 10).replace(/[^\w-]/g, '');
  if (!n) return res.status(400).end();
  const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const svg = await QRCode.toString(`${base}/?table=${encodeURIComponent(n)}`, {
    type: 'svg', margin: 1, color: { dark: '#2a1d14', light: '#ffffff' },
  });
  res.set('Cache-Control', 'public, max-age=86400').type('image/svg+xml').send(svg);
});

app.get('/admin', (req, res) =>res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// ================= Запуск =================
app.listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .find((n) => n && n.family === 'IPv4' && !n.internal)?.address;
  console.log(`\n🍚 ${cfg.name} запущен`);
  console.log(`   Сайт для гостей:   http://localhost:${PORT}`);
  console.log(`   Панель ресторана:  http://localhost:${PORT}/admin  (PIN: ${cfg.adminPin ? 'из ADMIN_PIN' : 'в файле admin-pin.txt'})`);
  if (lan) console.log(`   С телефона (та же Wi-Fi): http://${lan}:${PORT}`);
});
