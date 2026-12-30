// Bot oficial WhatsApp (Cloud API de Meta) — Bar Berango
// Sin dependencias: solo Node.js built-ins. Node >= 18 (fetch global).
const http = require('http');
const crypto = require('crypto');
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
// TPV virtual del banco (Redsys): tarjeta + Bizum, dinero directo a la cuenta del bar.
// Se activa poniendo en el entorno las claves que entrega el banco. Sin claves, Bizum manual.
const REDSYS_CODE = process.env.REDSYS_MERCHANT_CODE || '';
const REDSYS_TERM = process.env.REDSYS_TERMINAL || '1';
const REDSYS_KEY = process.env.REDSYS_SECRET_KEY || '';
const REDSYS_URL = process.env.REDSYS_ENV === 'prod'
  ? 'https://sis.redsys.es/sis/realizarPago'
  : 'https://sis-t.redsys.es:25443/sis/realizarPago';
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://reelprogy-pedidos-bot.onrender.com').replace(/\/$/, '');
const tpvActivo = () => Boolean(REDSYS_CODE && REDSYS_KEY);

function redsysFirma(order, paramsB64) {
  // Clave por pedido: 3DES con la clave secreta del comercio (algoritmo oficial Redsys)
  const key = Buffer.from(REDSYS_KEY, 'base64');
  const iv = Buffer.alloc(8, 0);
  const cipher = crypto.createCipheriv('des-ede3-cbc', key, iv);
  cipher.setAutoPadding(false);
  const orderBuf = Buffer.alloc(16, 0); orderBuf.write(order, 'utf8');
  const derived = Buffer.concat([cipher.update(orderBuf), cipher.final()]).slice(0, 24);
  return crypto.createHmac('sha256', derived).update(paramsB64).digest('base64');
}
function redsysParams(order) {
  const params = {
    DS_MERCHANT_AMOUNT: String(Math.round((order.total>200?order.total/100:order.total) * 100)),
    DS_MERCHANT_ORDER: order.code.replace('-', '') + String(Date.now()).slice(-4),
    DS_MERCHANT_MERCHANTCODE: REDSYS_CODE,
    DS_MERCHANT_CURRENCY: '978',
    DS_MERCHANT_TRANSACTIONTYPE: '0',
    DS_MERCHANT_TERMINAL: REDSYS_TERM,
    DS_MERCHANT_MERCHANTURL: PUBLIC_URL + '/redsys/notificacion',
    DS_MERCHANT_URLOK: PUBLIC_URL + '/pago-ok?pedido=' + order.code,
    DS_MERCHANT_URLKO: PUBLIC_URL + '/pago-ko?pedido=' + order.code,
    DS_MERCHANT_MERCHANTNAME: 'Bar Berango',
    DS_MERCHANT_PRODUCTDESCRIPTION: 'Pedido ' + order.code,
    DS_MERCHANT_PAYMETHODS: 'C,z', // C = tarjeta, z = Bizum
  };
  order.redsysOrder = params.DS_MERCHANT_ORDER;
  const b64 = Buffer.from(JSON.stringify(params)).toString('base64');
  return { b64, firma: redsysFirma(params.DS_MERCHANT_ORDER, b64) };
}


// --- Seguridad panel/pedidos web (2026-12-29) ---
// El navegador del cliente NO manda precios, total ni estado: se recalcula
// todo en el servidor desde MENU. Sin OWNER_PIN en el entorno, el panel
// queda cerrado (sin PIN por defecto en el código).
const pinFails = new Map(); // ip -> {n, hasta}
function pinOk(req, pin) {
  const esperado = process.env.OWNER_PIN || '';
  if (!esperado || typeof pin !== 'string' || !pin) return false;
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').toString().split(',')[0].trim();
  const f = pinFails.get(ip);
  if (f && f.hasta > Date.now()) return false;
  const a = Buffer.from(pin), b = Buffer.from(esperado);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (ok) pinFails.delete(ip);
  else {
    const n = (f && f.hasta > Date.now() - 900000 ? f.n : 0) + 1;
    pinFails.set(ip, { n, hasta: n >= 5 ? Date.now() + 900000 : 0 });
  }
  return ok;
}
const normNombre = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/burguer/g, 'burger').replace(/salchipapas/g, 'salchi').replace(/\s+/g, ' ').trim();
const platoPorNombre = new Map(MENU.map(d => [normNombre(d.name), d]));

const sessions = new Map(); // waId -> {mode, cart:Map, step, name}
const orders = new Map();   // code -> {code, waId, name, mode, items, total, mins, status}
const seenMsgIds = new Set(); // Meta puede reintentar el webhook: no procesar dos veces el mismo mensaje
const eur = n => { if(n>200)n=n/100; return n.toFixed(2).replace('.', ',').replace(',00', '') + ' €'; };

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
  if (tpvActivo()) {
    await send({ to, type: 'interactive', interactive: { type: 'cta_url',
      body: { text: `🧾 *Pedido ${code}* — ⏳ *PENDIENTE DE PAGO*\n${order.items}\n*Total: ${eur(order.total)}*\n\n💳 Pulsa *Pagar* y paga con *tarjeta o Bizum* en la página segura del banco. El dinero llega directo a la cuenta del bar.\n⚠️ Sin pago, el pedido *no sale a cocina*.` },
      action: { name: 'cta_url', parameters: { display_text: '💳 Pagar ' + eur(order.total), url: PUBLIC_URL + '/pagar/' + code } } } });
    await text(OWNER, `🔔 *Nuevo pedido ${code}* — ⏳ *PENDIENTE DE PAGO — NO PREPARAR*\n(${order.mode === 'comer' ? 'comer aquí' : 'para llevar'}) Cliente: ${order.name || 'sin nombre'} (${to})\n${order.items}\n*Total: ${eur(order.total)}*\nEsperando pago con tarjeta/Bizum en el TPV del banco. Te aviso solo cuando el banco confirme.`);
    return;
  }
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
      credenciales: Boolean(TOKEN && PHONE_ID), tpv_banco: tpvActivo(), webhook: '/webhook' }));
  }
  if (req.method === 'GET' && url.pathname.startsWith('/pagar/')) {
    const code = decodeURIComponent(url.pathname.slice(7));
    const o = orders.get(code);
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    if (!o) return res.end('<h2>Pedido no encontrado</h2>');
    if (o.status === 'EN_COCINA') return res.end('<h2>✅ Pedido ya pagado y en cocina</h2>');
    if (!tpvActivo()) return res.end('<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;background:#111;color:#fff;text-align:center;padding:40px 20px"><h2>Bar Berango</h2><p>Pedido '+code+'</p><h1>'+eur(o.total)+'</h1><p>El pago con tarjeta se activa cuando el bar conecte su TPV del banco.</p><p><a href="/demo" style="color:#ff7a00">Volver a la carta</a></p></body>');
    const { b64, firma } = redsysParams(o);
    return res.end(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pagar pedido ${code}</title></head>
<body style="font-family:sans-serif;text-align:center;padding:40px 20px;background:#111;color:#fff">
<h2>Bar Berango</h2><p>Pedido ${code} · Total ${eur(o.total)}</p><p>Te llevamos a la página segura del banco para pagar con tarjeta o Bizum…</p>
<form id="f" method="post" action="${REDSYS_URL}">
<input type="hidden" name="Ds_SignatureVersion" value="HMAC_SHA256_V1">
<input type="hidden" name="Ds_MerchantParameters" value="${b64}">
<input type="hidden" name="Ds_Signature" value="${firma}">
<button style="background:#f5a623;border:0;padding:16px 32px;font-size:18px;border-radius:12px">💳 Pagar ${eur(o.total)}</button></form>
<script>document.getElementById('f').submit()</script></body></html>`);
  }
  if (req.method === 'GET' && (url.pathname === '/pago-ok' || url.pathname === '/pago-ko')) {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    return res.end(url.pathname === '/pago-ok'
      ? '<h2 style="font-family:sans-serif;text-align:center;padding:40px">✅ Pago recibido. Tu pedido sale a cocina. Vuelve a WhatsApp.</h2>'
      : '<h2 style="font-family:sans-serif;text-align:center;padding:40px">⚠️ Pago no completado. Tu pedido no sale a cocina. Vuelve a WhatsApp e inténtalo otra vez.</h2>');
  }
  if (req.method === 'POST' && url.pathname === '/redsys/notificacion') {
    let data = ''; req.on('data', c => data += c);
    req.on('end', async () => {
      res.writeHead(200); res.end('OK');
      try {
        const form = new URLSearchParams(data);
        const paramsB64 = form.get('Ds_MerchantParameters') || '';
        const firma = form.get('Ds_Signature') || '';
        const datos = JSON.parse(Buffer.from(paramsB64, 'base64').toString('utf8'));
        const esperada = redsysFirma(datos.Ds_Order, paramsB64)
          .replace(/\+/g, '-').replace(/\//g, '_');
        if (esperada !== firma) { console.error('Redsys: firma no válida'); return; }
        const o = [...orders.values()].find(x => x.redsysOrder === datos.Ds_Order);
        if (!o) return;
        if (parseInt(datos.Ds_Response, 10) < 100) {
          // ÚNICA puerta a cocina con TPV: el banco confirma el cobro.
          o.status = 'EN_COCINA'; o.enCocina = true;
          await text(o.waId, `✅ *¡Pago recibido!* Tu pedido *${o.code}* está confirmado y sale a cocina.\n⏱ Listo en unos ${o.mins} min. ¡Gracias! 🇨🇴`);
          await text(OWNER, `✅ *Pedido ${o.code} PAGADO* (${eur(o.total)}) en el TPV del banco. Sale a cocina.\n${o.items}`);
        } else {
          await text(OWNER, `⚠️ Pago rechazado en el TPV para el pedido ${o.code}. No sale a cocina.`);
        }
      } catch (e) { console.error(e); }
    });
    return;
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


  if (req.method === 'POST' && url.pathname === '/api/pedido-web') {
    let d=''; req.on('data',c=>{ d+=c; if(d.length>20000) req.destroy(); });
    req.on('end',async()=>{ try{
      const b=JSON.parse(d);
      const code=String(b.code||'');
      if(!/^BB-[A-Z0-9]{4,8}$/.test(code)){ res.writeHead(400,{'Content-Type':'application/json'}); return res.end('{"ok":false}'); }
      const estado = b.estado==='bizum_avisado' ? 'bizum_avisado' : 'esperando_bizum';
      const previo = orders.get(code);
      if(previo && (previo.estado==='EN_COCINA' || previo.estado==='RECHAZADO')){
        res.writeHead(409,{'Content-Type':'application/json'}); return res.end('{"ok":false}');
      }
      if(previo){ // segundo aviso del mismo pedido: no se tocan platos ni total
        previo.estado = estado;
        res.writeHead(200,{'Content-Type':'application/json'}); return res.end(JSON.stringify({ok:true,total:previo.total}));
      }
      const items=[];
      for(const i of (Array.isArray(b.items)?b.items:[]).slice(0,32)){
        const plato = platoPorNombre.get(normNombre(i && i.name));
        const qty = Math.floor(Number(i && i.qty));
        if(!plato || !(qty>=1 && qty<=20)){ res.writeHead(400,{'Content-Type':'application/json'}); return res.end('{"ok":false}'); }
        items.push({name:plato.name, qty, price:plato.price});
      }
      if(!items.length){ res.writeHead(400,{'Content-Type':'application/json'}); return res.end('{"ok":false}'); }
      const total = items.reduce((a,i)=>a+i.price*i.qty,0); // total del servidor, nunca el del cliente
      orders.set(code,{code,total,estado,items,enCocina:false});
      await text(OWNER,`🛎️ Pedido ${code} — ${estado}\n${items.map(i=>i.qty+'× '+i.name).join('\n')}\nTotal: ${total} €\nNO PREPARAR hasta confirmar Bizum en tu panel.`);
      res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true,total}));
    }catch(e){ res.writeHead(500); res.end('{}'); } });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/panel') { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Panel dueño</title><body style="font-family:system-ui;background:#111;color:#fff;padding:16px"><div style="display:flex;justify-content:space-between;align-items:center"><h1>Panel de pedidos</h1><div style="font-weight:900;letter-spacing:2px;opacity:.35;font-size:22px">REELPROGY</div></div><p style="color:#aaa">Bar Berango · pedidos en vivo</p><input id="pin" type="password" placeholder="PIN" style="padding:12px;width:100%"><button onclick="if(window.Notification)Notification.requestPermission();try{window._ac=new (window.AudioContext||window.webkitAudioContext)();window._ac.resume()}catch(e){}cargar()" style="padding:12px;width:100%;margin:8px 0;background:#ff7a00;color:#fff;border:0;border-radius:10px">Ver pedidos</button><div id="lista"></div><script>async function cargar(){let r=await fetch('/api/pedidos?pin='+document.getElementById('pin').value);let j=await r.json();const esc=t=>String(t??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));let n=j.length;if(window._n!==undefined&&n>window._n){try{let a=window._ac||new AudioContext();a.resume();for(let i=0;i<3;i++){let o=a.createOscillator();o.connect(a.destination);o.frequency.value=880;o.start(a.currentTime+i*0.7);o.stop(a.currentTime+i*0.7+0.5)}}catch(e){} if(navigator.vibrate)navigator.vibrate([300,100,300]); if(window.Notification&&Notification.permission==='granted')new Notification('Pedido nuevo Bar Berango')}window._n=n;document.getElementById('lista').innerHTML=j.map((o,idx)=>'<div style="background:#222;padding:12px;border-radius:12px;margin:8px 0"><b>'+String(idx).padStart(2,'0')+'</b> · '+esc(o.code)+' · '+o.total+' € · '+esc(o.estado)+'<br>'+(o.items||[]).map(i=>i.qty+'× '+esc(i.name||'')).join('<br>')+'<br><button onclick="act(\\''+o.code+'\\',\\'confirmar\\')" style="background:#25d366;padding:12px;border:0;border-radius:10px;margin:6px">✅ CONFIRMAR Bizum</button><button onclick="act(\\''+o.code+'\\',\\'rechazar\\')" style="background:#e33;color:#fff;padding:12px;border:0;border-radius:10px">❌ RECHAZAR</button></div>').join('')||'Sin pedidos'}async function act(code,accion){await fetch('/api/confirmar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,accion,pin:document.getElementById('pin').value})});cargar()}setInterval(()=>{if(document.getElementById('pin').value)cargar()},8000)</script></body>`); return; }
  if (req.method === 'GET' && url.pathname === '/api/pedidos') { if(!pinOk(req,url.searchParams.get('pin')||'')){res.writeHead(401);return res.end('[]')} res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify([...orders.values()]));return; }
  if (req.method === 'POST' && url.pathname === '/api/confirmar') { let d='';req.on('data',c=>d+=c);req.on('end',()=>{try{const b=JSON.parse(d);if(!pinOk(req,b.pin)){res.writeHead(401);return res.end('{}')}const o=orders.get(b.code);if(o){o.estado=b.accion==='confirmar'?'EN_COCINA':'RECHAZADO';o.enCocina=b.accion==='confirmar'}res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(o||{}))}catch(e){res.writeHead(500);res.end('{}')}});return; }
  if (req.method === 'GET' && url.pathname === '/kim') { try{ const html=fs.readFileSync(path.join(__dirname,'kim.html')); res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(html);}catch(e){res.writeHead(500);res.end('no')} return; }
  if (req.method === 'GET' && url.pathname.startsWith('/videos/')) { const f=path.join(__dirname,'videos',path.basename(url.pathname)); try{const st=fs.statSync(f);res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':st.size,'Cache-Control':'public, max-age=86400'});fs.createReadStream(f).pipe(res);}catch(e){res.writeHead(404);res.end('')} return; }
  if (req.method === 'GET' && url.pathname === '/demo') { try{ const html=fs.readFileSync(path.join(__dirname,'demo.html')); res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(html);}catch(e){res.writeHead(500);res.end('demo no encontrada')} return; }
  if (false && req.method === 'GET' && url.pathname === '/demo-old') {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    res.end(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bar Berango — Pedidos</title>
<style>body{margin:0;font-family:system-ui;background:#111;color:#fff}header{background:linear-gradient(160deg,#ff7a00,#1a0d00);padding:28px 16px;text-align:center}h1{margin:0;font-size:34px}.pill{display:inline-block;background:#fff2;color:#fff;padding:6px 10px;border-radius:99px;margin:4px}main{max-width:640px;margin:auto;padding:16px}h2{color:#ffb25e}.dish{display:flex;justify-content:space-between;align-items:center;background:#1e1e1e;border-radius:14px;padding:12px;margin:8px 0}button{background:#ff7a00;color:#fff;border:0;border-radius:99px;padding:10px 16px;font-weight:700}.qty button{width:36px;height:36px;padding:0}#bar{position:sticky;bottom:0;background:#000;padding:14px;text-align:center}#pay{background:#25d366;width:100%;font-size:18px;padding:16px}input{width:100%;padding:12px;border-radius:10px;border:0;margin:6px 0;box-sizing:border-box}</style></head>
<body><header><h1>Bar Berango</h1><p>Comida colombiana · Barakaldo</p><span class="pill">Bizum</span><span class="pill">Tarjeta · pasarela oficial</span><span class="pill">Listo en unos 25 min</span></header>
<main id="menu"></main><main><input id="nombre" placeholder="Tu nombre"><input id="telefono" placeholder="Tu WhatsApp"></main>
<div id="bar"><div id="total">Total: 0 €</div><button id="pay" onclick="pedir()">Confirmar y pagar</button><div id="msg"></div></div>
<script>
let MENU=${JSON.stringify(MENU)},cart={};
(function(m){let secs=[...new Set(m.map(d=>d.sec))];document.getElementById('menu').innerHTML=secs.map(sec=>'<h2>'+sec+'</h2>'+m.filter(d=>d.sec==sec).map(d=>'<div class="dish"><div><b>'+d.name+'</b><br>'+d.price+' € · 25 min</div><div class="qty"><button onclick="add(\''+d.id+'\',-1)">−</button> <span id="q-'+d.id+'">0</span> <button onclick="add(\''+d.id+'\',1)">+</button></div></div>').join('')).join('')})(MENU);
function add(id,n){cart[id]=Math.max(0,(cart[id]||0)+n);document.getElementById('q-'+id).textContent=cart[id];let t=MENU.reduce((a,d)=>a+d.price*(cart[d.id]||0),0);document.getElementById('total').textContent='Total: '+t+' €'}
async function pedir(){let items=Object.entries(cart).filter(([k,v])=>v>0).map(([id,qty])=>({id,qty}));if(!items.length)return alert('Elige un plato');let r=await fetch('/api/pedido',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items,nombre:document.getElementById('nombre').value,telefono:document.getElementById('telefono').value})});let j=await r.json();let n=j.length;if(window._n!==undefined&&n>window._n){try{let a=window._ac||new AudioContext();a.resume();for(let i=0;i<3;i++){let o=a.createOscillator();o.connect(a.destination);o.frequency.value=880;o.start(a.currentTime+i*0.7);o.stop(a.currentTime+i*0.7+0.5)}}catch(e){} if(navigator.vibrate)navigator.vibrate([300,100,300]); if(window.Notification&&Notification.permission==='granted')new Notification('Pedido nuevo Bar Berango')}window._n=n;document.getElementById('msg').innerHTML='<p>Pedido <b>'+j.code+'</b> · '+j.total+' €<br>Si no pagas, no se cocina.</p><a href="'+j.payUrl+'"><button style="background:#25d366;width:100%;padding:16px">Pagar con tarjeta o Bizum</button></a><p>O Bizum al 610 455 347, concepto '+j.code+'</p>'}
</script></body></html>`);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/menu') { res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify(MENU)); return; }
  if (req.method === 'POST' && url.pathname === '/api/pedido') {
    let data=''; req.on('data',c=>data+=c); req.on('end',async()=>{
      try{ const b=JSON.parse(data); const items=(b.items||[]).map(i=>{const d=MENU.find(x=>x.id===i.id); return d?{...d,qty:Math.max(1,parseInt(i.qty)||1)}:null}).filter(Boolean);
      if(!items.length){res.writeHead(400);return res.end('{}')}
      const total=items.reduce((a,d)=>a+d.price*d.qty,0); const code='BB-'+Math.floor(1000+Math.random()*9000);
      orders.set(code,{code,items,total,estado:'PENDIENTE_DE_PAGO',enCocina:false,nombre:b.nombre||'',telefono:b.telefono||'',origen:'web'});
      await text(OWNER,`🛎️ Pedido web ${code} — PENDIENTE DE PAGO, NO PREPARAR\n${items.map(d=>`${d.qty}× ${d.name}`).join('\n')}\nTotal: ${total} €\nCliente: ${b.nombre||''} ${b.telefono||''}`);
      res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify({code,total,payUrl:PUBLIC_URL+'/pagar/'+code}));
      }catch(e){res.writeHead(500);res.end('{}')}
    }); return;
  }
  res.writeHead(404); res.end();
});
server.listen(PORT, () => {
  console.log(`Bot REELPROGY Pedidos escuchando en puerto ${PORT} (webhook: /webhook, salud: /health)`);
  if (!TOKEN || !PHONE_ID) console.log('AVISO: faltan WHATSAPP_TOKEN y/o PHONE_NUMBER_ID en el entorno; el bot recibe pero no puede responder por WhatsApp.');
});
