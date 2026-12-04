#!/usr/bin/env node
// "precio?" mientras el primer turno sin modelo enviaba el precio: no despertar al agente.
// Correr: node functions/loop-guard/test/precio.test.cjs
const path = require("path");
const assert = require("assert");
require(path.join(__dirname, "..", "index.js"));
const LG = globalThis.__kenkuLoopGuard;

const msg = (dir, ts, text, extra = {}) => ({ id: `m${ts}`, timestamp: String(ts), type: "text", text: { body: text }, kapso: { direction: dir, content: text }, ...extra });
const VARS = { presentacion_auto: "SI: el sistema ya le envio...", stage: "producto_mostrado", presentacion_auto_ts: "1000" };
// Caso real 3489e3c9 (04-dic): presentacion 1001-1024, "Precio" a los 1020, precio a los 1022.
const PRESENTACION = [
  msg("inbound", 1000, "Hola, quiero pedir Magnesio 12 en 1 Complex https://kenku.pe/products/magnesio"),
  msg("outbound", 1010, "¡Hola Richard! 👋 Gracias por escribirnos"),
  msg("outbound", 1017, "Image attached (magnesio.jpg)", { type: "image" }),
  msg("outbound", 1022, "*Magnesio 12 en 1 Complex* queda en *S/ 149* por unidad (antes *S/ 250*) con *envío gratis*"),
  msg("outbound", 1024, "¿Qué promoción prefieres? 😊\nOptions:\n• 1 unidad (S/ 149)\n• 3x2 (S/ 298)", { type: "interactive" }),
];
const con = (...extra) => [...PRESENTACION, ...extra];

const casos = [];
const caso = (n, f) => casos.push([n, f]);
caso("los 3 casos reales del 04-dic: ya respondido", () => {
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1020, "Precio")), VARS), "m1020");
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1026, "Cuánto cuesta")), VARS), "m1026");
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1038, "Cuanto esta el producto")), VARS), "m1038");
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1030, "hola, cuál es el precio?"), msg("inbound", 1031, "precio x favor")), VARS), "m1031");
});
caso("cualquier otra cosa va al agente", () => {
  for (const t of ["cuanto cuesta el envio a Arequipa?", "precio por mayor", "cuanto cuestan 2 frascos", "Selected: Lima", "Huachipa", "Soy hipertenso habría algún problema?", "precio y como se toma"]) {
    assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1026, t)), VARS), null, t);
  }
  // precio + otra pregunta en rafaga: al agente aunque la ultima sea "precio"
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1025, "hacen envios a Piura?"), msg("inbound", 1027, "precio")), VARS), null);
  // audio
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1026, "", { type: "audio" })), VARS), null);
});
caso("pasados 90 s del precio ya no se asume: al agente", () => {
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1115, "precio?")), VARS), null, "ultimo precio a los 1024 + 90");
  assert.strictEqual(LG.precioYaEnviado(con(msg("inbound", 1114, "precio?")), VARS), "m1114");
});
caso("solo si la presentacion la hizo el codigo y nada avanzo", () => {
  const m = con(msg("inbound", 1020, "Precio"));
  assert.strictEqual(LG.precioYaEnviado(m, { ...VARS, presentacion_auto: "ninguna" }), null);
  assert.strictEqual(LG.precioYaEnviado(m, { ...VARS, presentacion_auto: "PARCIAL: ..." }), null);
  assert.strictEqual(LG.precioYaEnviado(m, { ...VARS, stage: "datos_envio" }), null);
  assert.strictEqual(LG.precioYaEnviado(m, { ...VARS, presentacion_auto_ts: undefined }), null);
  // sin mensaje con precio despues de lo contestado (presentacion parcial sin precio)
  assert.strictEqual(LG.precioYaEnviado(PRESENTACION.slice(0, 3).concat(msg("inbound", 1020, "Precio")), VARS), null);
  // nada nuevo del cliente
  assert.strictEqual(LG.precioYaEnviado(PRESENTACION, VARS), null);
});
caso("handler: ya_respondido solo si el flujo tiene esa salida, y deja la marca", async () => {
  const store = new Map();
  const KV = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: con(msg("inbound", 1020, "Precio")) }) });
  const req = (edges) => new Request("https://x", { method: "POST", body: JSON.stringify({
    available_edges: edges,
    whatsapp_context: { conversation: { id: "c1", phone_number_id: "p1" } },
    execution_context: { vars: { ...VARS, followup_generation: "m1020" } },
  }) });
  const env = { KAPSO_API_KEY: "k", KV };
  let r = await (await LG.handleRequest(req(["atender", "silencio", "ya_respondido"]), env)).json();
  assert.strictEqual(r.next_edge, "ya_respondido");
  assert.deepStrictEqual(r.reasons, ["precio_ya_enviado"]);
  assert.strictEqual(r.vars.followup_generation, "m1020");
  assert.strictEqual(store.get("precio_ya_enviado:c1:m1020"), "1");
  r = await (await LG.handleRequest(req(["atender", "silencio"]), { KAPSO_API_KEY: "k", KV })).json();
  assert.strictEqual(r.next_edge, "atender", "sin la salida nueva en el flujo, se atiende como antes");
});

(async () => {
  let ok = 0;
  for (const [n, f] of casos) { try { await f(); ok += 1; } catch (e) { console.error(`✗ ${n}\n  ${e.message}`); } }
  console.log(`${ok}/${casos.length}`);
  if (ok !== casos.length) process.exit(1);
})();
