// Primer turno sin modelo: pedidos por grupo (only=pt1), con Woo y KV simulados.
// Correr: node functions/campaign-report/test/pt1.test.cjs
require("../index.js");
const assert = require("assert");
const api = globalThis.__kenkuCampaignReport;

const meta = (pairs) => Object.entries(pairs).map(([key, value], i) => ({ id: i + 1, key, value }));
const pedido = (id, tel, fechaGmt, total, extra = {}) => ({
  id, number: `KP${id}`, status: "cod-pending", payment_method: "cod", total: String(total), shipping_total: "0.00", currency: "PEN",
  date_created_gmt: fechaGmt, date_paid_gmt: null, billing: { phone: tel }, meta_data: meta(extra.meta || {}),
  line_items: [{ name: "X", quantity: 1, subtotal: String(total), total: String(total) }], refunds: [], ...(extra.order || {}),
});

const ORDERS = [
  // Lead de codigo 900000001 (04-dic 15:00 UTC): pedido del bot a las 16:00 -> cuenta.
  pedido(1, "+51900000001", "2026-12-04T16:00:00", 119, { meta: { source: "whatsapp-bot" } }),
  // El mismo lead compra otra vez el 06 (por asesora): cuenta como pedido, no como otro lead con pedido.
  pedido(2, "900 000 001", "2026-12-06T12:00:00", 238),
  // Lead de control 900000002 (04-dic 18:00 UTC): pedido ANTES del lead -> no cuenta.
  pedido(3, "51900000002", "2026-12-04T10:00:00", 99),
  // Lead de control 900000003: pedido a los 9 dias -> fuera de la ventana de 7.
  pedido(4, "+51900000003", "2026-12-13T20:00:00", 149),
  // Lead de control 900000004: pedido web cancelado -> no cuenta (se informa aparte).
  pedido(5, "+51900000004", "2026-12-05T12:00:00", 149, { order: { status: "cancelled" } }),
  // Lead de control 900000005: pedido web al dia siguiente -> cuenta.
  pedido(6, "+51900000005", "2026-12-05T12:00:00", 149),
  // Telefono que no es lead: no cuenta.
  pedido(7, "+51911111111", "2026-12-05T12:00:00", 500, { meta: { source: "whatsapp-bot" } }),
];

let wooQuery = null;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes("/wp-json/wc/v3/orders")) {
    wooQuery = new URL(u).searchParams;
    return { ok: true, headers: { get: () => "1" }, json: async () => ORDERS };
  }
  return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
};

const store = new Map();
const lead = (dia, grupo, caso, nueve, at) => {
  store.set(`pt1t:${dia}:${grupo}:${caso}:${nueve}`, "1");
  store.set(`pt1p:${nueve}`, JSON.stringify({ grupo, at, dia, caso }));
};
lead("2026-12-04", "codigo", "anuncio", "900000001", "2026-12-04T15:00:00.000Z");
lead("2026-12-04", "control", "anuncio", "900000002", "2026-12-04T18:00:00.000Z");
lead("2026-12-04", "control", "web", "900000003", "2026-12-04T19:00:00.000Z");
lead("2026-12-04", "control", "anuncio", "900000004", "2026-12-04T19:00:00.000Z");
lead("2026-12-04", "control", "organico", "900000005", "2026-12-04T19:00:00.000Z");
lead("2026-12-04", "codigo", "web", "900000006", "2026-12-04T20:00:00.000Z");
lead("2026-12-03", "codigo", "anuncio", "900000007", "2026-12-03T20:00:00.000Z"); // antes del inicio: no entra
store.set("pt1t:2026-12-04:raro:anuncio:900000008", "1"); // grupo desconocido: se ignora
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }),
};

const env = { KV, DASHBOARD_ACCESS_KEY: "K", STORE_BACKEND: "woocommerce", WOO_STORE_URL: "https://woo.test", WOO_CONSUMER_KEY: "ck", WOO_CONSUMER_SECRET: "cs" };

(async () => {
  const config = api.getConfig(env, {});
  // "ahora" = 20-dic: todos los leads del 04 ya cumplieron sus 7 dias.
  const r = await api.fetchPrimerTurno(env, config, { since: "2026-12-01", until: "2026-12-05" }, Date.parse("2026-12-20T12:00:00Z"));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.range, { since: "2026-12-04", until: "2026-12-05", pedidosHasta: "2026-12-13" }, "arranca el 04 aunque pidan antes; pedidos hasta 8 dias despues");
  assert.ok(wooQuery.get("before").startsWith("2026-12-14T05:00"), `ventana de pedidos: ${wooQuery.get("before")}`);

  const { codigo, control } = r.todos;
  assert.strictEqual(codigo.leads, 2);
  assert.strictEqual(control.leads, 4);
  assert.strictEqual(codigo.leadsConPedido, 1);
  assert.strictEqual(codigo.pedidos, 2, "la recompra cuenta como pedido");
  assert.strictEqual(codigo.pedidosBot, 1);
  assert.strictEqual(codigo.revenue, 357);
  assert.strictEqual(codigo.tasa, 0.5);
  assert.strictEqual(control.leadsConPedido, 1, "solo el 005: el 002 compro antes, el 003 fuera de ventana, el 004 cancelado");
  assert.strictEqual(control.revenue, 149);
  assert.strictEqual(control.tasa, 0.25);
  assert.strictEqual(r.todos.lift, 1);
  assert.strictEqual(typeof r.todos.zCorregida, "number");
  assert.strictEqual(r.pedidosCanceladosDeLeads, 1);
  assert.strictEqual(r.maduros.codigo.leads, 2);
  assert.strictEqual(r.maduros.control.leadsConPedido, 1);
  assert.strictEqual(r.porCaso.anuncio.codigo.leadsConPedido, 1);
  assert.strictEqual(r.porCaso.organico.control.leadsConPedido, 1);
  assert.strictEqual(r.porCaso.web.codigo.leads, 1);
  assert.deepStrictEqual(r.detalle.map((d) => d.pedido).sort(), ["#KP1", "#KP2", "#KP6"]);

  // Con "ahora" = 06-dic los leads del 04 todavia no son maduros.
  const r2 = await api.fetchPrimerTurno(env, config, { since: "2026-12-04", until: "2026-12-05" }, Date.parse("2026-12-06T12:00:00Z"));
  assert.strictEqual(r2.maduros.codigo.leads, 0);
  assert.strictEqual(r2.maduros.lift, null);

  // Por el handler, con la key.
  const req = { method: "GET", url: "https://x/?key=K&format=json&only=pt1&since=2026-12-04", headers: { get: () => null } };
  const body = await (await api.handleRequest(req, env)).json();
  assert.strictEqual(body.ok, true);
  assert.strictEqual(body.todos.codigo.leads + body.todos.control.leads, 6);
  const sinKey = await api.handleRequest({ ...req, url: "https://x/?format=json&only=pt1" }, env);
  assert.strictEqual(sinKey.status, 401);
  // La API key de Kapso del secreto autoriza; la que llega por kapso_key (fallback) NO.
  const envK = { ...env, KAPSO_API_KEY: "kap" };
  assert.strictEqual((await api.handleRequest({ ...req, url: "https://x/?key=kap&format=json&only=pt1" }, envK)).status, 200);
  assert.strictEqual((await api.handleRequest({ ...req, url: "https://x/?key=zz&kapso_key=zz&format=json&only=pt1" }, env)).status, 401);
  console.log("ok pt1 (only=pt1): grupos, ventana de 7 dias, cancelados, maduros, por caso y auth");
})().catch((e) => { console.error(e); process.exit(1); });
