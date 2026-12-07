#!/usr/bin/env node
// Fase 1 del segundo turno sin modelo: boton "Lima" / "Provincia".
// Correr: node functions/send-presentation/test/zona.test.cjs
const path = require("path");
const assert = require("assert");
require(path.join(__dirname, "..", "index.js"));
const P = globalThis.__kenkuSendPresentation;

const SAVE_FN = "f181c01f-ec3e-4669-af09-54a15a749701";
const TEL = "51965391481";
const resp = (b, status = 200) => ({ ok: status < 400, status, json: async () => b });
const pregunta = (ts = 100) => ({
  id: "q", type: "interactive", timestamp: String(ts),
  interactive: { type: "button", body: { text: "Por cierto 😊, ¿te encuentras en *Lima* o en *provincia*?" },
    action: { buttons: [{ type: "reply", reply: { id: "btn_1", title: "Lima" } }, { type: "reply", reply: { id: "btn_2", title: "Provincia" } }] } },
  kapso: { direction: "outbound", content: "Por cierto 😊, ¿te encuentras en *Lima* o en *provincia*?\nOptions:\n• Lima\n• Provincia" },
});
const toque = (titulo, ts = 110) => ({
  id: "t", type: "interactive", timestamp: String(ts),
  interactive: { type: "button_reply", button_reply: { id: "btn_x", title: titulo } },
  kapso: { direction: "inbound", content: `Selected: ${titulo}`, contact_name: "Edgar Rojas" },
});
const texto = (dir, body, ts) => ({ id: `x${ts}`, type: "text", timestamp: String(ts), text: { body }, kapso: { direction: dir, content: body } });

let enviados, historial, kv, guardados, falla;
function mock({ mensajes, zona = "on" }) {
  enviados = []; historial = mensajes; guardados = []; falla = false;
  kv = new Map([["pt2_zona", zona]]);
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("/messages?conversation_id=")) return resp({ data: historial });
    if (u.includes(`/functions/${SAVE_FN}/invoke`)) {
      const input = JSON.parse(opts.body).input; guardados.push(input);
      return resp({ ok: true, vars: { order_region: input.region, order_province: input.provincia, order_phone: "965391481" } });
    }
    if (u.endsWith("/messages")) {
      if (falla) return resp({ error: { code: 131000 } }, 400);
      enviados.push(JSON.parse(opts.body)); return resp({ messages: [{ id: "wamid.1" }] });
    }
    throw new Error(`fetch inesperado: ${u}`);
  };
}
const KV = { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
const VARS = { presentacion_auto: "SI: el sistema ya le envio ... Quedo pendiente la pregunta.", stage: "producto_mostrado", last_user_input: "Selected: Lima" };
async function nodo(vars = VARS, conv = {}) {
  const payload = {
    flow_events: [],
    whatsapp_context: { conversation: { id: "c1", phone_number_id: "1239315459260256", phone_number: TEL, ...conv } },
    execution_context: { vars: { ab_variant: "D", ...vars } },
  };
  const res = await P.handleRequest({ text: async () => JSON.stringify(payload) }, { KAPSO_API_KEY: "k", KV }, null);
  return JSON.parse(await res.text());
}

const casos = [];
const caso = (n, f) => casos.push([n, f]);
caso("Lima: pregunta el distrito, guarda region/provincia y el estado; auto-route lo da por atendido", async () => {
  mock({ mensajes: [texto("outbound", "queda en *S/ 149*", 98), pregunta(), toque("Lima")] });
  const r = await nodo();
  assert.strictEqual(r.ok, true); assert.strictEqual(r.auto, true); assert.strictEqual(r.caso, "boton_lima");
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(enviados[0].text.body, "¡Genial, Edgar! 🙌 ¿A qué *distrito* de Lima sería la entrega?");
  assert.strictEqual(enviados[0].to, TEL);
  assert.deepStrictEqual(guardados, [{ conversationId: "c1", region: "Lima", provincia: "Lima", phone: TEL }]);
  assert.strictEqual(r.vars.order_region, "Lima"); assert.strictEqual(r.vars.order_province, "Lima");
  assert.strictEqual(r.vars.stage, "datos_envio");
  assert.strictEqual(r.vars.followup_hint, "quedaste por decirme tu distrito en Lima");
  assert.ok(r.vars.presentacion_auto.startsWith("SI: ") && /toco \*Lima\*/.test(r.vars.presentacion_auto));
  assert.ok(kv.has(`pt1:${new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10)}:zona_lima:c1`));
});
caso("Provincia: pregunta distrito y provincia, sin guardar zona", async () => {
  mock({ mensajes: [pregunta(), toque("Provincia")] });
  const r = await nodo({ ...VARS, last_user_input: "Selected: Provincia" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(enviados[0].text.body, "¡Perfecto, Edgar! 🙌 ¿De qué *distrito* y *provincia* nos escribes? Así te confirmo la forma de entrega exacta 😊");
  assert.strictEqual(guardados.length, 0);
  assert.strictEqual(r.vars.followup_hint, "quedaste por decirme tu distrito y provincia");
});
caso("presentacion del agente (presentacion_auto 'ninguna'): tambien, sin tocar esa variable", async () => {
  mock({ mensajes: [pregunta(), toque("Lima")] });
  const r = await nodo({ ...VARS, presentacion_auto: "ninguna" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.vars.presentacion_auto, undefined);
});
caso("BSUID: va en recipient y no manda telefono a save-order-state", async () => {
  mock({ mensajes: [pregunta(), toque("Lima")] });
  const r = await nodo(VARS, { phone_number: "", business_scoped_user_id: "PE.948592654941065" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(enviados[0].recipient, "PE.948592654941065"); assert.strictEqual(enviados[0].to, undefined);
  assert.deepStrictEqual(guardados[0], { conversationId: "c1", region: "Lima", provincia: "Lima" });
});
caso("todo lo demas lo atiende el agente", async () => {
  const agente = async (vars, mensajes, zona = "on") => {
    mock({ mensajes, zona }); const r = await nodo(vars);
    assert.strictEqual(r.ok, false, JSON.stringify(r)); assert.strictEqual(r.reason, "ya_evaluado"); assert.strictEqual(enviados.length, 0);
  };
  const base = [pregunta(), toque("Lima")];
  await agente(VARS, base, "off");                                           // interruptor apagado
  await agente({ ...VARS, last_user_input: "Lima" }, base);                   // escribio "Lima" (no es el boton)
  await agente({ ...VARS, last_user_input: "Selected: 1 unidad (S/ 149)" }, base);
  await agente({ ...VARS, stage: "datos_envio" }, base);                      // ya avanzo
  await agente(VARS, [pregunta(), texto("inbound", "soy de Arequipa", 105), toque("Lima")]); // algo en el medio
  await agente(VARS, [pregunta(), toque("Lima"), texto("inbound", "y cuanto demora?", 112)]); // escribio algo despues
  await agente(VARS, [texto("outbound", "¿Te lo enviamos a Av. Peru 123?", 100), toque("Lima")]); // otra pregunta
});
caso("si el envio falla, atiende el agente y no guarda nada", async () => {
  mock({ mensajes: [pregunta(), toque("Lima")] }); falla = true;
  const r = await nodo();
  assert.strictEqual(r.reason, "ya_evaluado"); assert.strictEqual(guardados.length, 0);
});
caso("autoAdmin: zona on/off", async () => {
  mock({ mensajes: [], zona: "off" });
  const ctx = { apiKey: "k" };
  assert.strictEqual((await P.autoAdmin({ KAPSO_API_KEY: "k", zona: "on" }, { KV }, ctx)).zona, "on");
  assert.strictEqual((await P.autoAdmin({ KAPSO_API_KEY: "k", zona: "x" }, { KV }, ctx)).reason, "zona_invalida");
  assert.strictEqual((await P.autoAdmin({ KAPSO_API_KEY: "mal", zona: "off" }, { KV }, ctx)).reason, "no_autorizado");
});

(async () => {
  let ok = 0;
  for (const [n, f] of casos) { try { await f(); ok += 1; } catch (e) { console.error(`✗ ${n}\n  ${e.stack}`); } }
  console.log(`${ok}/${casos.length}`);
  if (ok !== casos.length) process.exit(1);
})();
