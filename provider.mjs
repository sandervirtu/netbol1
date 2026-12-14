import { randomUUID } from 'node:crypto';

export const mode = process.env.PROVIDER_MODE || 'demo';
if (!['demo', 'live'].includes(mode)) throw new Error('PROVIDER_MODE inválido');
const apiKey = process.env.PROVIDER_API_KEY;
const base = process.env.PROVIDER_BASE_URL?.replace(/\/+$/, '');
const allowed = new Set((process.env.PROVIDER_LINK_HOSTS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
if (mode === 'live' && (!apiKey || !base || new URL(base).protocol !== 'https:' || !allowed.size)) {
  throw new Error('Configura la URL HTTPS, la clave API y los dominios permitidos del proveedor.');
}

export class ProviderError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function call(path, { body, id } = {}) {
  const headers = { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' };
  if (id) headers['Idempotency-Key'] = id;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET', headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error', signal: AbortSignal.timeout(40000)
  });
  const json = await response.json();
  if (!response.ok) throw new ProviderError(json.error?.code);
  return json.data;
}

export async function buy(order) {
  if (order.mode !== mode) throw new Error('El pedido pertenece a otro modo');
  if (mode === 'demo') return Array.from({ length: order.quantity }, () => 'DEMO-' + randomUUID());
  const monthly = order.plan === 'monthly';
  const data = await call(monthly ? '/v1/access-keys' : '/v1/premium12-keys', {
    id: order.id,
    body: monthly ? { quantity: order.quantity, multiplier: 1 } : { quantity: order.quantity }
  });
  const keys = data?.keys;
  if (!Array.isArray(keys) || keys.length !== order.quantity ||
      new Set(keys).size !== keys.length || keys.some(key => typeof key !== 'string' || !key)) {
    throw new Error('Respuesta de compra inesperada');
  }
  return keys;
}

export async function claim(key, device, name) {
  const path = '/v1/access-keys/' + encodeURIComponent(key);
  const status = await call(path);
  if (status.status === 'not_activated') await call(path + '/activate', { body: { holder_name: name } });
  else if (status.status !== 'active') throw new ProviderError('key_inactive');
  const data = await call(path + '/claim', { body: { device } });
  const link = new URL(data.link);
  if (link.protocol !== 'https:' || link.username || link.password || !allowed.has(link.hostname)) {
    throw new ProviderError('link_unverified');
  }
  return { link: link.href, remaining: data.claims?.remaining, expires: data.link_expires_at };
}
