import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('admin acredita, vendedor genera y cliente canjea en otro host', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'portal-'));
  const port = 34000 + Math.floor(Math.random() * 12000);
  const seller = 'http://localhost:' + port;
  const redeem = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: String(port), BIND: '127.0.0.1', SELLER_URL: seller, REDEEM_URL: redeem,
      DATABASE: join(folder, 'test.sqlite'), PROVIDER_MODE: 'demo', ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'test-admin-password' }
  });
  const exit = once(server, 'exit');
  try {
    await Promise.race([once(server.stdout, 'data'), exit.then(() => { throw new Error('No arrancó'); })]);
    const get = (origin, cookie) => fetch(origin, { headers: cookie ? { cookie } : {} });
    const post = (origin, path, data, cookie, formOrigin = origin) => fetch(origin + path, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams(data),
      headers: { origin: formOrigin, ...(cookie ? { cookie } : {}) }
    });
    const login = async (email, password) => {
      const response = await post(seller, '/login', { email, password });
      assert.equal(response.status, 303);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const admin = await login('admin@example.com', 'test-admin-password');
    assert.equal((await post(seller, '/admin/sellers', { email: 'seller@example.com', password: 'test-seller-password' }, admin)).status, 303);
    const vendor = await login('seller@example.com', 'test-seller-password');
    assert.equal((await post(seller, '/admin/topup', {}, vendor)).status, 403);
    assert.equal((await post(seller, '/admin/topup', {}, admin, redeem)).status, 403);
    const adminPage = await (await get(seller, admin)).text();
    const topup = { id: adminPage.match(/name="id" value="([^"]+)"/)[1], seller: '2', amount: '2.00', note: 'Prueba' };
    await post(seller, '/admin/topup', topup, admin);
    await post(seller, '/admin/topup', topup, admin);
    const vendorPage = await (await get(seller, vendor)).text();
    assert.match(vendorPage, /\$2\.00/);
    const order = { id: vendorPage.match(/name="id" value="([^"]+)"/)[1], plan: 'monthly', quantity: '2' };
    const responses = await Promise.all([post(seller, '/seller/buy', order, vendor), post(seller, '/seller/buy', order, vendor)]);
    assert.deepEqual(responses.map(response => response.status), [303, 303]);
    const bought = await (await get(seller, vendor)).text();
    assert.match(bought, /\$0\.80/);
    const codes = bought.match(/CP-[0-9A-F]{32}/g);
    assert.equal(codes.length, 2);
    assert.equal(new Set(codes).size, 2);
    assert.equal((await post(redeem, '/admin/topup', {}, admin)).status, 404);
    assert.equal((await post(seller, '/redeem', {}, vendor)).status, 404);
    const result = await post(redeem, '/redeem', { code: codes[0], name: 'Cliente', device: 'mobile' });
    assert.equal(result.status, 200);
    assert.match(await result.text(), /Usos restantes: 14/);
    const overBudget = { ...order, id: crypto.randomUUID(), quantity: '2' };
    assert.equal((await post(seller, '/seller/buy', overBudget, vendor)).status, 400);
  } finally {
    server.kill();
    await exit;
    await rm(folder, { recursive: true, force: true });
  }
});
