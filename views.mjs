const brand = process.env.BRAND || 'ClavePortal';
const redeemUrl = process.env.REDEEM_URL || 'http://127.0.0.1:3000';
export function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
export const money = cents => '$' + (cents / 100).toFixed(2);
export const planName = id => ({ monthly: '30 días', annual: '365 días' })[id];
export const hidden = (name, value) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`;
export const form = (action, fields, button) => `<form method="post" action="${action}">${fields}<button>${button}</button></form>`;
const panel = (title, content) => `<section><h2>${title}</h2>${content}</section>`;
const table = (headers, rows) => rows.length ? `<div class="table"><table><thead><tr>${headers.map(name => `<th>${name}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">Todavía no hay registros.</p>';

export function page(title, content, { user, notice, demo } = {}) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · ${escape(brand)}</title><link rel="stylesheet" href="/style.css"></head><body>
  <header><a class="brand" href="/"><span aria-hidden="true">◇</span> ${escape(brand)}</a>${user ? form('/logout', '', 'Salir') : ''}</header>
  <main><h1>${escape(title)}</h1>${demo ? '<p class="status">Modo de prueba</p>' : ''}${notice ? `<p class="notice" role="status">${escape(notice)}</p>` : ''}${content}</main></body></html>`;
}
export function login() {
  return panel('Ingresar', form('/login', '<label>Correo<input name="email" type="email" maxlength="120" autocomplete="username" required></label><label>Contraseña<input name="password" type="password" maxlength="128" autocomplete="current-password" required></label>', 'Entrar'));
}
export function admin(sellers, plans, ledger, id) {
  const options = sellers.map(seller => `<option value="${seller.id}">${escape(seller.email)}</option>`).join('');
  return `<div class="grid">${panel('Crear vendedor', form('/admin/sellers', '<label>Correo<input name="email" type="email" maxlength="120" required></label><label>Contraseña inicial<input name="password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label>', 'Crear cuenta'))}
  ${panel('Acreditar saldo', sellers.length ? form('/admin/topup', hidden('id', id) + `<label>Vendedor<select name="seller">${options}</select></label><label>Monto en USD<input name="amount" type="number" min="0.01" max="10000" step="0.01" required></label><label>Referencia<input name="note" maxlength="100" required></label>`, 'Acreditar') : '<p>Crea un vendedor para acreditar saldo.</p>')}
  ${panel('Precios mayoristas', plans.map(plan => form('/admin/price', hidden('plan', plan.id) + `<label>${planName(plan.id)} · USD<input name="amount" type="number" min="0.01" max="10000" step="0.01" value="${(plan.price / 100).toFixed(2)}" required></label>`, 'Guardar precio')).join(''))}</div>
  ${panel('Vendedores', table(['Correo', 'Saldo USD'], sellers.map(seller => [escape(seller.email), money(seller.balance)])))}
  ${panel('Movimientos recientes', table(['Vendedor', 'Monto USD', 'Detalle', 'Fecha UTC'], ledger.map(row => [escape(row.email), money(row.amount), escape(row.description), escape(row.created)]))) }`;
}
export function seller(user, plans, orders, codes, ledger, id) {
  const options = plans.map(plan => `<option value="${escape(plan.id)}">${planName(plan.id)} · ${money(plan.price)} USD por código</option>`).join('');
  return `<div class="grid">${panel('Saldo disponible', `<p class="balance">${money(user.balance)} <small>USD</small></p><p class="muted">Las recargas las acredita el administrador.</p>`)}
  ${panel('Generar códigos', form('/seller/buy', hidden('id', id) + `<label>Plan<select name="plan">${options}</select></label><label>Cantidad<input name="quantity" type="number" min="1" max="50" value="1" required></label>`, 'Generar'))}</div>
  ${panel('Códigos emitidos', `<p>Portal para tus clientes: <a href="${escape(redeemUrl)}">${escape(redeemUrl)}</a></p>` + table(['Código de canje', 'Plan', 'Estado'], codes.map(row => [`<code>${escape(row.code)}</code>`, planName(row.plan), row.activated ? 'Canjeado' : 'Disponible'])))}
  ${panel('Pedidos', table(['Fecha UTC', 'Cantidad', 'Total USD', 'Estado'], orders.map(row => [escape(row.created), row.quantity, money(row.total),
    row.status === 'pending' ? 'Pendiente · ' + form('/seller/retry', hidden('id', row.id), 'Reintentar') : row.status === 'done' ? 'Entregado' : 'Reintegrado'])))}
  ${panel('Movimientos', table(['Fecha UTC', 'Monto USD', 'Detalle'], ledger.map(row => [escape(row.created), money(row.amount), escape(row.description)]))) }`;
}
export function redeem(code = '', result) {
  return `<div class="redeem">${panel('Tu código de acceso', '<p>Pega el código que recibiste de tu vendedor.</p>' +
    form('/redeem', `<label>Código<input name="code" value="${escape(code)}" maxlength="50" required autocomplete="off" spellcheck="false"></label><label>Nombre<input name="name" maxlength="60" required autocomplete="given-name"></label><label>Dispositivo<select name="device"><option value="mobile">Celular</option><option value="tv">Televisor</option><option value="pc">Computadora</option></select></label>`, 'Canjear y generar enlace'))}
    ${result ? panel('Resultado del canje', `${result.demo ? '<p>Canje simulado. Este código no abre un servicio externo.</p>' : `<p><a class="button" rel="noreferrer noopener" target="_blank" href="${escape(result.link)}">Abrir enlace</a></p>`}<p>Usos restantes: ${escape(result.remaining ?? 'No informado')}</p>${result.expires ? `<p>Vencimiento: ${escape(result.expires)}</p>` : ''}`) : ''}</div>`;
}
