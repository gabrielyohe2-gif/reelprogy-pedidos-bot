// Bot oficial WhatsApp (Cloud API de Meta) — Bar Berango
// Sin dependencias: solo Node.js built-ins. Node >= 18 (fetch global).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { MENU, SECTIONS, PREP_MINS } = require('./menu');

// Carga .env simple (sin dotenv)
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.WHATSAPP_TOKEN || '';
const PHONE_ID = process.env.PHONE_NUMBER_ID || '';
const VERIFY = process.env.VERIFY_TOKEN || 'reelprogy-pedidos-2026';
const OWNER = (process.env.OWNER_NUMBER || '34610455347').replace(/\D/g, '');
const BIZUM = process.env.BIZUM_NUMBER || '610455347';
const GRAPH = `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`;

const sessions = new Map(); // waId -> {mode, cart:Map, step, name}
const orders = new Map();   // code -> {code, waId, name, mode, items, total, mins, status}
const seenMsgIds = new Set(); // Meta puede reintentar el webhook: no procesar dos veces el mismo mensaje
const eur = n => n.toFixed(2).replace('.', ',').replace(',00', '') + ' €';

async function send(payload) {
  if (!TOKEN || !PHONE_ID) { console.log('[sin credenciales] enviaría:', JSON.stringify(payload)); return; }
  const r = await fetch(GRAPH, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
  });
  if (!r.ok) console.error('Error enviando:', r.status, await r.text());
}
const text = (to, body) => send({ to, type: 'text', text: { body } });
const buttons = (to, body, btns) => send({ to, type: 'interactive', interactive: {
  type: 'button', body: { text: body },
  action: { buttons: btns.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) },
}});
const list = (to, body, button, sections) => send({ to, type: 'interactive', interactive: {
  type: 'list', body: { text: body }, action: { button, sections },
}});

function session(waId, name) {
  if (!sessions.has(waId)) sessions.set(waId, { mode: null, cart: new Map(), name: name || '' });
  const s = sessions.get(waId); if (name) s.name = name; return s;
}
const cartItems = s => [...s.cart.entries()].map(([id, qty]) => ({ dish: MENU.find(d => d.id === id), qty }));
const cartTotal = s => cartItems(s).reduce((a, i) => a + i.dish.price * i.qty, 0);
const cartMins = () => PREP_MINS; // promedio único: «Listo en unos 25 min»
const cartText = s => cartItems(s).map(i => `• ${i.qty} × ${i.dish.name} — ${eur(i.dish.price * i.qty)}`).join('\n');

async function home(to, s) {
  await buttons(to,
    `¡Hola${s.name ? ' ' + s.name.split(' ')[0] : ''}! 👋 Bienvenido a *Bar Berango* 🇨🇴\nComida colombiana en Barakaldo. ¿Qué quieres hacer?`,
    [{ id: 'llevar', title: '🛍️ Para llevar' }, { id: 'comer', title: '🍽️ Comer aquí' }, { id: 'carta', title: '📋 Ver carta' }]);
  await buttons(to, 'También puedes:', [{ id: 'ubicacion', title: '📍 Ubicación' }, { id: 'carrito', title: '🛒 Mi pedido' }]);
}
async function showSections(to) {
  await list(to, 'Elige una sección de la carta 👇', 'Ver secciones',
    [{ title: 'Carta Bar Berango', rows: SECTIONS.map(sec => ({
      id: 'sec:' + sec, title: sec, description: MENU.filter(d => d.sec === sec).length + ' platos' })) }]);
}
async function showSection(to, sec) {
  const dishes = MENU.filter(d => d.sec === sec);
  await list(to, `*${sec}* — toca un plato para añadirlo 👇`, 'Ver platos',
    [{ title: sec.slice(0, 24), rows: dishes.map(d => ({
      id: 'dish:' + d.id, title: d.name.slice(0, 24),
      description: `${eur(d.price)} · ⏱ Listo en unos ${PREP_MINS} min` })) }]);
}
async function showCart(to, s) {
  if (!s.cart.size) { await text(to, 'Tu pedido está vacío. Elige platos de la carta 👇'); return showSections(to); }
  await buttons(to,
    `🛒 *Tu pedido* (${s.mode === 'comer' ? 'para comer aquí' : 'para llevar'})\n${cartText(s)}\n\n*Total: ${eur(cartTotal(s))}*\n⏱ Listo en unos ${PREP_MINS} min desde que confirmemos tu Bizum.\n⚠️ *Pago primero:* si no pagas, el pedido no sale a cocina.`,
    [{ id: 'confirmar', title: '✅ Confirmar pedido' }, { id: 'carta', title: '➕ Añadir más' }, { id: 'vaciar', title: '🗑️ Vaciar' }]);
}
async function confirmOrder(to, s) {
  if (!s.cart.size) return showSections(to);
  if (!s.mode) s.mode = 'llevar';
  let code; do { code = 'BB-' + Math.floor(1000 + Math.random() * 9000); } while (orders.has(code));
  const order = { code, waId: to, name: s.name, mode: s.mode, items: cartText(s),
    total: cartTotal(s), mins: PREP_MINS, status: 'PENDIENTE_DE_PAGO', enCocina: false };
  orders.set(code, order); s.cart.clear();
  await buttons(to,
    `🧾 *Pedido ${code}* — ⏳ *PENDIENTE DE PAGO*\n${order.items}\n*Total: ${eur(order.total)}*\n\n💳 *Pago primero:* haz un *Bizum de ${eur(order.total)}* al *${BIZUM}* con concepto *${code}* y pulsa «Ya hice el Bizum».\n⚠️ Sin pago confirmado, el pedido *no sale a cocina*. Cuando el bar vea tu Bizum y lo confirme, entra en cocina (⏱ Listo en unos ${order.mins} min).`,
    [{ id: 'pagado:' + code, title: '✅ Ya hice el Bizum' }]);
  await text(OWNER,
    `🔔 *Nuevo pedido ${code}* — ⏳ *PENDIENTE DE PAGO — NO PREPARAR*\n(${order.mode === 'comer' ? 'comer aquí' : 'para llevar'}) Cliente: ${order.name || 'sin nombre'} (${to})\n${order.items}\n*Total: ${eur(order.total)}* · ⏱ Listo en unos ${order.mins} min tras confirmar\nEsperando Bizum al ${BIZUM}, concepto ${code}.\n⚠️ No sale a cocina hasta que veas el Bizum y respondas: *CONFIRMAR ${code}* (o RECHAZAR ${code})`);
}

async function ownerCommand(textBody) {
  const m = textBody.trim().toUpperCase().match(/^(CONFIRMAR|RECHAZAR)\s+(BB-\d{4})$/);
  if (!m) return false;
  const [, action, code] = m; const o = orders.get(code);
  if (!o) { await text(OWNER, `No encuentro el pedido ${code}.`); return true; }
  if (o.status === 'EN_COCINA') { await text(OWNER, `El pedido ${code} ya está en cocina.`); return true; }
  if (o.status === 'RECHAZADO') { await text(OWNER, `El pedido ${code} ya fue rechazado; no sale a cocina.`); return true; }
  if (action === 'CONFIRMAR') {
    // ÚNICA puerta a cocina: el dueño ha visto el Bizum en su banco.
    o.status = 'EN_COCINA'; o.enCocina = true;
    await text(o.waId, `✅ *¡Bizum recibido!* Tu pedido *${code}* está confirmado y sale a cocina.\n⏱ Listo en unos ${o.mins} min. ¡Gracias! 🇨🇴`);
    await text(OWNER, `✅ Pedido ${code} confirmado: sale a cocina y cliente avisado.`);
  } else {
    o.status = 'RECHAZADO'; o.enCocina = false;
    await text(o.waId, `⚠️ No hemos recibido el Bizum del pedido *${code}*. Revisa el importe (${eur(o.total)}), el número ${BIZUM} y el concepto ${code}, y vuelve a intentarlo. Si ya lo hiciste, escríbenos por aquí.`);
    await text(OWNER, `❌ Pedido ${code} rechazado y avisado al cliente.`);
  }
  return true;
}

async function handle(waId, name, msg) {
  const s = session(waId, name);
  let id = '', body = '';
  if (msg.type === 'text') body = msg.text.body || '';
  if (msg.type === 'interactive') {
    const i = msg.interactive;
    id = (i.button_reply && i.button_reply.id) || (i.list_reply && i.list_reply.id) || '';
  }
  if (waId === OWNER && body && await ownerCommand(body)) return;

  if (id === 'llevar' || id === 'comer') { s.mode = id; await text(waId, id === 'llevar' ? '🛍️ Pedido para llevar. Elige tus platos:' : '🍽️ Pedido para comer aquí. Elige tus platos:'); return showSections(waId); }
  if (id === 'carta') return showSections(waId);
  if (id === 'carrito') return showCart(waId, s);
  if (id === 'vaciar') { s.cart.clear(); await text(waId, 'Pedido vaciado.'); return home(waId, s); }
  if (id === 'confirmar') return confirmOrder(waId, s);
  if (id === 'ubicacion') return text(waId, '📍 *Bar Berango*\nEnkartaciones Kalea 17, Barakaldo\n📞 Reservas: 657 550 810\nhttps://maps.google.com/?q=Bar+Berango+Enkartaciones+17+Barakaldo');
  if (id.startsWith('sec:')) return showSection(waId, id.slice(4));
  if (id.startsWith('dish:')) {
    const dish = MENU.find(d => d.id === id.slice(5));
    if (!dish) return showSections(waId);
    s.cart.set(dish.id, (s.cart.get(dish.id) || 0) + 1);
    await buttons(waId, `✅ Añadido: *${dish.name}* (${eur(dish.price)} · ⏱ Listo en unos ${PREP_MINS} min)\n🛒 Total ahora: *${eur(cartTotal(s))}*`,
      [{ id: 'carrito', title: '🛒 Ver pedido' }, { id: 'carta', title: '➕ Seguir añadiendo' }]);
    return;
  }
  if (id.startsWith('pagado:')) {
    const code = id.slice(7); const o = orders.get(code);
    if (o && o.status === 'PENDIENTE_DE_PAGO') {
      o.status = 'BIZUM_AVISADO'; // sigue sin salir a cocina hasta CONFIRMAR del dueño
      await text(waId, `⏳ ¡Gracias! Tu pedido *${code}* sigue *pendiente de pago*: estamos comprobando tu Bizum. No entra en cocina hasta que el bar lo confirme; te avisamos por aquí.`);
      await text(OWNER, `💸 El cliente dice que ya hizo el Bizum del pedido *${code}* (${eur(o.total)}, concepto ${code}). ⏳ *NO PREPARAR todavía.*\nRevisa tu banco: solo si lo ves, responde *CONFIRMAR ${code}* y sale a cocina. Si no llegó: *RECHAZAR ${code}*.`);
    } else await text(waId, 'Ese pedido ya está en marcha. Si necesitas algo, escríbenos.');
    return;
  }
  // Texto libre: comandos simples o saludo
  const t = body.trim().toLowerCase();
  if (t === 'carta' || t === 'menu' || t === 'menú') return showSections(waId);
  if (t === 'pedido' || t === 'carrito') return showCart(waId, s);
  return home(waId, s);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/webhook') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && token === VERIFY) { res.writeHead(200); return res.end(challenge); }
    res.writeHead(403); return res.end('Forbidden');
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    res.writeHead(200, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({ ok: true, bot: 'REELPROGY Pedidos — Bar Berango',
      credenciales: Boolean(TOKEN && PHONE_ID), webhook: '/webhook' }));
  }
  if (req.method === 'POST' && url.pathname === '/webhook') {
    let data = ''; req.on('data', c => data += c);
    req.on('end', async () => {
      res.writeHead(200); res.end('EVENT_RECEIVED');
      try {
        const body = JSON.parse(data);
        for (const entry of body.entry || [])
          for (const change of entry.changes || []) {
            const v = change.value || {};
            const name = v.contacts && v.contacts[0] && v.contacts[0].profile && v.contacts[0].profile.name;
            for (const msg of v.messages || []) {
              if (msg.id && seenMsgIds.has(msg.id)) continue; // reintento de Meta
              if (msg.id) { seenMsgIds.add(msg.id); if (seenMsgIds.size > 5000) seenMsgIds.clear(); }
              await handle(msg.from, name, msg);
            }
            // v.statuses (entregado/leído) se ignoran a propósito
          }
      } catch (e) { console.error(e); }
    });
    return;
  }
  res.writeHead(404); res.end();
});
server.listen(PORT, () => {
  console.log(`Bot REELPROGY Pedidos escuchando en puerto ${PORT} (webhook: /webhook, salud: /health)`);
  if (!TOKEN || !PHONE_ID) console.log('AVISO: faltan WHATSAPP_TOKEN y/o PHONE_NUMBER_ID en el entorno; el bot recibe pero no puede responder por WhatsApp.');
});
