import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { db, transaction } from './database.mjs';
import { mode, buy, claim, ProviderError } from './provider.mjs';
import * as views from './views.mjs';

const sellerUrl = new URL(process.env.SELLER_URL || 'http://localhost:3000');
const redeemUrl = new URL(process.env.REDEEM_URL || 'http://127.0.0.1:3000');
const day = 86400000;
const css = readFileSync(new URL('./static/style.css', import.meta.url));
const pending = new Set();
const attempts = new Map();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const digest = token => createHash('sha256').update(token).digest('hex');
const query = sql => db.prepare(sql);
const value = (fields, name) => fields.get(name)?.trim() || '';
const passwordOK = password => typeof password === 'string' && password.length >= 12 && password.length <= 128;

for (const url of [sellerUrl, redeemUrl]) {
  if (url.href !== url.origin + '/' || !['https:', 'http:'].includes(url.protocol) ||
      (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('Los portales públicos requieren URLs HTTPS sin ruta.');
  }
}
if (sellerUrl.host === redeemUrl.host) throw new Error('Usa dos hosts distintos.');

function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

if (!query("SELECT 1 FROM users WHERE role='admin'").get()) {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !validEmail.test(email) || !passwordOK(password)) {
    throw new Error('Configura ADMIN_EMAIL y ADMIN_PASSWORD de 12 a 128 caracteres.');
  }
  query("INSERT INTO users(email,password,role) VALUES(?,?,'admin')").run(email, passwordHash(password));
}

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
function validate(condition, message, status) {
  if (!condition) throw new RequestError(message, status);
}
function cents(text) {
  validate(/^\d{1,5}(\.\d{1,2})?$/.test(text), 'Ingresa un monto de hasta dos decimales.');
  const [units, fraction = ''] = text.split('.');
  const amount = Number(units) * 100 + Number(fraction.padEnd(2, '0'));
  validate(amount > 0 && amount <= 1000000, 'Monto fuera de rango.');
  return amount;
}
async function fields(req) {
  validate(req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded', 'Formato inválido.', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    validate(size <= 8192, 'Formulario demasiado grande.', 413);
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}
function throttle(key, limit) {
  const now = Date.now();
  if (!attempts.has(key) && attempts.size >= 5000) {
    for (const [item, record] of attempts) if (record.until <= now) attempts.delete(item);
    validate(attempts.size < 5000, 'Demasiadas solicitudes. Espera unos minutos.', 429);
  }
  const record = attempts.get(key);
  const current = record?.until > now ? record : { count: 0, until: now + 300000 };
  current.count++;
  attempts.set(key, current);
  validate(current.count <= limit, 'Demasiados intentos. Espera cinco minutos.', 429);
}
function session(req) {
  const token = /(?:^|;\s*)portal_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  return token ? digest(token) : null;
}
function cookie(res, token, age) {
  res.setHeader('Set-Cookie', `portal_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${sellerUrl.protocol === 'https:' ? '; Secure' : ''}`);
}
function send(res, title, content, options = {}, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(views.page(title, content, { ...options, demo: mode === 'demo' }));
}
function redirect(res, notice) {
  res.writeHead(303, { Location: notice ? '/?m=' + encodeURIComponent(notice) : '/' });
  res.end();
}
function movement(id, seller, amount, description, actor) {
  query('INSERT INTO ledger(id,seller,amount,description,actor) VALUES(?,?,?,?,?)').run(id, seller, amount, description, actor);
}
async function fulfill(order) {
  if (pending.has(order.id)) return 'La generación ya está en proceso.';
  pending.add(order.id);
  try {
    const keys = await buy(order);
    transaction(() => {
      if (!query("UPDATE orders SET status='done' WHERE id=? AND status='pending'").run(order.id).changes) return;
      for (const key of keys) {
        query('INSERT INTO codes(code,order_id,provider_key) VALUES(?,?,?)')
          .run('CP-' + randomBytes(16).toString('hex').toUpperCase(), order.id, key);
      }
    });
    return 'Códigos entregados.';
  } catch (error) {
    if (error instanceof ProviderError && error.code === 'insufficient_balance') {
      transaction(() => {
        if (!query("UPDATE orders SET status='refunded' WHERE id=? AND status='pending'").run(order.id).changes) return;
        query('UPDATE users SET balance=balance+? WHERE id=?').run(order.total, order.seller);
        movement('refund:' + order.id, order.seller, order.total, 'Reintegro por falta de saldo del proveedor', order.seller);
      });
      return 'Proveedor sin saldo. El importe volvió a tu billetera.';
    }
    console.error('Entrega pendiente', order.id, error instanceof ProviderError ? error.code : error.name);
    return 'El pedido quedó pendiente. Puedes reintentar el mismo pedido sin otro descuento.';
  } finally {
    pending.delete(order.id);
  }
}

async function publicPortal(req, res, path, ip) {
  if (path === '/' && req.method === 'GET') return send(res, 'Canjear código', views.redeem());
  validate(path === '/redeem' && req.method === 'POST', 'Página no disponible.', 404);
  throttle('redeem:' + ip, 40);
  const data = await fields(req);
  const code = value(data, 'code').toUpperCase();
  const name = value(data, 'name');
  const device = value(data, 'device');
  try {
    validate(/^CP-[0-9A-F]{32}$/.test(code) && name && name.length <= 60 &&
      ['mobile', 'tv', 'pc'].includes(device), 'Revisa los datos del formulario.');
    const row = query('SELECT codes.*,orders.plan,orders.mode FROM codes JOIN orders ON orders.id=codes.order_id WHERE code=?').get(code);
    validate(row, 'Código inválido.', 404);
    let result;
    if (row.mode === 'demo') {
      result = transaction(() => {
        const today = new Date().toISOString().slice(0, 10);
        const now = Date.now();
        const activated = row.activated ?? now;
        const expiration = activated + (row.plan === 'annual' ? 365 : 30) * day;
        validate(now < expiration, 'El código venció.', 410);
        const used = row.claim_day === today ? row.used : 0;
        validate(used < 15, 'Agotaste los usos de hoy.', 429);
        query('UPDATE codes SET activated=?, claim_day=?, used=? WHERE code=?').run(activated, today, used + 1, code);
        return { demo: true, remaining: 14 - used, expires: new Date(expiration).toISOString() };
      });
    } else {
      validate(mode === 'live', 'Canje temporalmente no disponible.', 503);
      validate(!pending.has(code), 'Ya hay un canje en curso para este código.', 409);
      pending.add(code);
      try {
        result = await claim(row.provider_key, device, name);
        query('UPDATE codes SET activated=COALESCE(activated,?) WHERE code=?').run(Date.now(), code);
      } catch (error) {
        const messages = {
          claim_limit_reached: 'El código alcanzó su límite de usos.',
          no_link_available: 'No hay enlace disponible por el momento.',
          key_inactive: 'Este código está vencido o deshabilitado.',
          link_unverified: 'El proveedor devolvió un enlace de un dominio no configurado.'
        };
        throw new RequestError(messages[error.code] || 'El proveedor no confirmó el canje. Consulta con tu vendedor.', 502);
      } finally {
        pending.delete(code);
      }
    }
    return send(res, 'Canjear código', views.redeem(code, result));
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    return send(res, 'Canjear código', views.redeem(code), { notice: error.message }, error.status);
  }
}

async function sellerPortal(req, res, path, ip, url) {
  const token = session(req);
  const user = token && query('SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=? AND expires>?').get(token, Date.now());
  if (req.method === 'GET' && path === '/') {
    const notice = url.searchParams.get('m')?.slice(0, 180);
    if (!user) return send(res, 'Portal de vendedores', views.login(), { notice });
    const plans = query('SELECT * FROM plans ORDER BY price').all();
    const ledger = query(`SELECT ledger.*,users.email FROM ledger JOIN users ON users.id=ledger.seller
      WHERE ?='admin' OR seller=? ORDER BY ledger.rowid DESC LIMIT 100`).all(user.role, user.id);
    if (user.role === 'admin') {
      const sellers = query("SELECT id,email,balance FROM users WHERE role='seller' ORDER BY email").all();
      return send(res, 'Administración', views.admin(sellers, plans, ledger, randomUUID()), { user, notice });
    }
    const orders = query('SELECT * FROM orders WHERE seller=? ORDER BY rowid DESC LIMIT 100').all(user.id);
    const codes = query(`SELECT code,activated,orders.plan FROM codes JOIN orders ON orders.id=codes.order_id
      WHERE seller=? ORDER BY codes.rowid DESC LIMIT 500`).all(user.id);
    return send(res, 'Panel de vendedor', views.seller(user, plans, orders, codes, ledger, randomUUID()), { user, notice });
  }
  validate(req.method === 'POST', 'Página no disponible.', 404);
  const data = await fields(req);
  if (path === '/login') {
    throttle('login:' + ip, 30);
    const email = value(data, 'email').toLowerCase();
    const password = data.get('password') || '';
    validate(email.length <= 120 && password.length <= 128, 'Credenciales incorrectas.', 401);
    const account = query('SELECT * FROM users WHERE email=?').get(email);
    const saved = account?.password || ('0'.repeat(32) + ':' + '0'.repeat(128));
    const calculated = passwordHash(password, saved.split(':')[0]);
    if (!timingSafeEqual(Buffer.from(saved), Buffer.from(calculated)) || !account) return redirect(res, 'Credenciales incorrectas.');
    const raw = randomBytes(32).toString('hex');
    transaction(() => {
      query('DELETE FROM sessions WHERE expires<=? OR token=?').run(Date.now(), token);
      query('INSERT INTO sessions VALUES(?,?,?)').run(digest(raw), account.id, Date.now() + day);
    });
    cookie(res, raw, 86400);
    return redirect(res);
  }
  validate(user, 'Ingresa a tu cuenta.', 401);
  if (path === '/logout') {
    query('DELETE FROM sessions WHERE token=?').run(token);
    cookie(res, '', 0);
    return redirect(res);
  }
  if (path.startsWith('/admin/')) {
    validate(user.role === 'admin', 'Acceso restringido.', 403);
    if (path === '/admin/sellers') {
      const email = value(data, 'email').toLowerCase();
      const password = data.get('password');
      validate(validEmail.test(email) && email.length <= 120 && passwordOK(password), 'Revisa el correo y la contraseña.');
      const created = query("INSERT OR IGNORE INTO users(email,password,role) VALUES(?,?,'seller')").run(email, passwordHash(password));
      return redirect(res, created.changes ? 'Vendedor creado.' : 'Ese correo ya existe.');
    }
    if (path === '/admin/price') {
      const changed = query('UPDATE plans SET price=? WHERE id=?').run(cents(value(data, 'amount')), value(data, 'plan'));
      validate(changed.changes, 'Plan no encontrado.', 404);
      return redirect(res, 'Precio actualizado.');
    }
    if (path === '/admin/topup') {
      const id = value(data, 'id');
      const target = Number(value(data, 'seller'));
      const note = value(data, 'note');
      const amount = cents(value(data, 'amount'));
      validate(uuid.test(id) && Number.isSafeInteger(target) && target > 0 && note && note.length <= 100, 'Revisa los datos de la recarga.');
      return redirect(res, transaction(() => {
        if (query('SELECT id FROM ledger WHERE id=?').get('topup:' + id)) return 'Esa recarga ya se registró.';
        const changed = query("UPDATE users SET balance=balance+? WHERE id=? AND role='seller'").run(amount, target);
        validate(changed.changes, 'Vendedor no encontrado.', 404);
        movement('topup:' + id, target, amount, 'Recarga · ' + note, user.id);
        return 'Saldo acreditado.';
      }));
    }
  }
  if (['/seller/buy', '/seller/retry'].includes(path)) {
    validate(user.role === 'seller', 'Acceso restringido.', 403);
    const id = value(data, 'id');
    validate(uuid.test(id), 'Pedido inválido.');
    const quantity = Number(value(data, 'quantity'));
    const planId = value(data, 'plan');
    const order = transaction(() => {
      const existing = query('SELECT * FROM orders WHERE id=?').get(id);
      if (existing) {
        validate(existing.seller === user.id, 'Pedido no encontrado.', 404);
        return existing;
      }
      validate(path === '/seller/buy', 'Pedido no encontrado.', 404);
      validate(Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 50, 'Cantidad entre 1 y 50.');
      const plan = query('SELECT * FROM plans WHERE id=?').get(planId);
      validate(plan, 'Selecciona un plan.');
      const total = plan.price * quantity;
      const debit = query('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').run(total, user.id, total);
      validate(debit.changes, 'Saldo insuficiente.');
      query("INSERT INTO orders(id,seller,plan,quantity,total,mode,status) VALUES(?,?,?,?,?,?,'pending')").run(id, user.id, plan.id, quantity, total, mode);
      movement('order:' + id, user.id, -total, 'Compra de códigos · ' + views.planName(plan.id), user.id);
      return query('SELECT * FROM orders WHERE id=?').get(id);
    });
    return redirect(res, order.status === 'pending' ? await fulfill(order) : 'Ese pedido ya está registrado.');
  }
  throw new RequestError('Página no disponible.', 404);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const host = req.headers.host?.toLowerCase();
    const origin = host === sellerUrl.host ? sellerUrl.origin : host === redeemUrl.host ? redeemUrl.origin : null;
    validate(origin, 'Dominio no configurado.', 421);
    const url = new URL(req.url, origin);
    validate(url.origin === origin, 'Ruta inválida.');
    if (req.method === 'POST') validate(req.headers.origin === origin, 'Origen del formulario inválido.', 403);
    if (req.method === 'GET' && url.pathname === '/style.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      return res.end(css);
    }
    // Only trust this header when the configured reverse proxy overwrites it.
    const ip = process.env.TRUST_PROXY === '1' ? req.headers['x-real-ip'] || req.socket.remoteAddress : req.socket.remoteAddress;
    if (origin === redeemUrl.origin) return await publicPortal(req, res, url.pathname, ip);
    return await sellerPortal(req, res, url.pathname, ip, url);
  } catch (error) {
    if (!(error instanceof RequestError)) console.error('Error interno', error.name);
    return send(res, 'No se pudo completar', '<p><a href="/">Volver al inicio</a></p>',
      { notice: error instanceof RequestError ? error.message : 'Intenta nuevamente más tarde.' }, error.status || 500);
  }
});
server.listen(Number(process.env.PORT || 3000), process.env.BIND || '127.0.0.1', () => console.log('Portal listo en puerto', server.address().port));
