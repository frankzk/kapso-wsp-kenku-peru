#!/usr/bin/env node
// Primer turno sin modelo (nodo del flujo antes del agente).
// Correr: node functions/send-presentation/test/primer-turno.test.cjs
const path = require("path");
const assert = require("assert");
require(path.join(__dirname, "..", "index.js"));
const P = globalThis.__kenkuSendPresentation;

const LOOKUP_FN = "21cd24f1-ed57-4303-988c-043bf4bc8069";
const MEDIA_FN = "d4e6365e-4736-4e92-872a-259adb6634f2";
const COVERAGE_FN = "05a6107d-6488-4bb3-8088-9f2fce140b5e";
const HANDLE = "purely-nutrient-ethiopian-black-seed-oil";
const TITULO = "SUPER HUMAN Ethiopian Black Seed Oil – Aceite de Semilla Negra Etíope (60 Softgels)";
const BENEFICIO = "Refuerza tus defensas y tu energía desde adentro, de forma natural 🌿";
const TEL = "51965391481";

const resp = (b, status = 200) => ({ ok: status < 400, status, json: async () => b });
const producto = (over = {}) => ({
  found: true, reliableMatch: true, outOfStock: false,
  product: { handle: HANDLE, title: TITULO, variants: [{ id: "v1", availableForSale: true, price: 149, compareAtPrice: 250 }] },
  ...over,
});
const MEDIA = { ok: true, found: true, media: [
  { type: "image", role: "principal", url: "https://cdn/p.jpg" },
  { type: "image", role: "testimonio", url: "https://cdn/t.jpg" },
] };
const entrante = (texto, { hace = 5, type = "text", referral = false, nombre = "Federico Ruiz" } = {}) => ({
  id: `in-${Math.random()}`, type, timestamp: String(Math.floor((AHORA - hace * 1000) / 1000)),
  text: type === "text" ? { body: texto } : undefined, ...(referral ? { referral: { source_id: "1202" } } : {}),
  kapso: { direction: "inbound", content: texto, contact_name: nombre },
});
const saliente = (texto) => ({ id: "out-1", type: "text", timestamp: String(Math.floor(AHORA / 1000) - 2), kapso: { direction: "outbound", content: texto } });

const AHORA = 1796300000000;
let enviados, reloj, historial, kv, falloEnvioN, lookups;
function mock({ mensajes, lookup = producto(), pct = "100", beneficio = BENEFICIO, cobertura = null } = {}) {
  enviados = []; reloj = AHORA; historial = mensajes; falloEnvioN = null; lookups = 0;
  kv = new Map([["pt1_pct", pct]]);
  if (beneficio) kv.set(`pt1_beneficio:${HANDLE}`, beneficio);
  P.deps.dormir = async (ms) => { reloj += ms; };
  P.deps.azar = () => 0.5;
  P.deps.ahora = () => reloj;
  let intentos = 0;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("/messages?conversation_id=")) return historial ? resp({ data: historial }) : resp({ error: "x" }, 500);
    if (u.includes(`/functions/${LOOKUP_FN}/invoke`)) { lookups += 1; return resp(lookup); }
    if (u.includes(`/functions/${MEDIA_FN}/invoke`)) return resp(MEDIA);
    if (u.includes(`/functions/${COVERAGE_FN}/invoke`)) return cobertura ? resp(cobertura) : resp({ error: "caido" }, 500);
    if (u.endsWith("/messages")) {
      reloj += 1700; const n = intentos; intentos += 1;
      if (falloEnvioN !== null && n === falloEnvioN) return resp({ error: { code: 131000 } }, 400);
      enviados.push(JSON.parse(opts.body));
      return resp({ messages: [{ id: `wamid.${enviados.length}` }] });
    }
    throw new Error(`fetch inesperado: ${u}`);
  };
}
const KV = { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
const DE_ANUNCIO = { ad_referral_ad_id: "1202", ad_referral_headline: "El poder de la semilla negra", ad_referral_body: "Black Seed Oil de SUPER HUMAN", ad_referral_product_handle: HANDLE };
async function nodo({ vars = {}, extra = {} } = {}) {
  const payload = {
    flow_events: [],
    whatsapp_context: { conversation: { id: "c1", phone_number_id: "1239315459260256", phone_number: TEL } },
    execution_context: { vars: { ab_variant: "D", stage: "explorando", ...vars } },
    ...extra,
  };
  const res = await P.handleRequest({ text: async () => JSON.stringify(payload) }, { KAPSO_API_KEY: "k-test", KV }, null);
  return JSON.parse(await res.text());
}

const casos = [];
const caso = (n, f) => casos.push([n, f]);

caso("anuncio enlazado + saludo predeterminado: presenta sin modelo", async () => {
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true })] });
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.auto, true); assert.strictEqual(r.caso, "anuncio");
  assert.strictEqual(enviados[0].text.body, "¡Hola Federico! Soy *Akemi* de Kenku 😊");
  assert.ok(enviados.some((b) => b.type === "text" && b.text.body === BENEFICIO), "manda el beneficio guardado");
  assert.strictEqual(enviados.at(-1).type, "interactive", "cierra con la pregunta con botones");
  assert.strictEqual(r.vars.stage, "producto_mostrado");
  assert.strictEqual(r.vars.last_product_handle, HANDLE);
  assert.ok(r.vars.presentacion_auto.startsWith("SI: "), r.vars.presentacion_auto);
  assert.ok(/Lima o en provincia/.test(r.vars.presentacion_auto));
  assert.ok(/^\d{10}$/.test(r.vars.presentacion_auto_ts), "hora del ultimo mensaje contestado");
  assert.ok(kv.has("pt1_lock:c1"), "deja candado contra duplicados");
});
caso("pidio precio: el saludo lo reconoce", async () => {
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true, nombre: "kelita❤️" }), entrante("Precio", { hace: 2, nombre: "kelita❤️" })] });
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(enviados[0].text.body, "¡Hola! Soy *Akemi* de Kenku 😊 Ahí abajo te dejo el precio y las promos 👇");
});
caso("boton de la web con zona: presenta y cierra pidiendo la promo", async () => {
  const texto = `Hola, quiero pedir ${TITULO}. Soy de La Libertad / Trujillo / Trujillo. https://kenku.pe/products/${HANDLE}`;
  mock({ mensajes: [entrante(texto)], cobertura: { cashOnDelivery: true, shippingMode: "contraentrega" } });
  const r = await nodo();
  assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual(r.caso, "web");
  assert.ok(/save_order_state/.test(r.vars.presentacion_auto) && /La Libertad \/ Trujillo \/ Trujillo/.test(r.vars.presentacion_auto));
  assert.ok(/promoci[oó]n/i.test(JSON.stringify(enviados.at(-1))), "la pregunta final pide la promo");
});
caso("apagado (sin valor, off o 0): no lee el historial ni envia", async () => {
  for (const pct of ["off", "0", null]) {
    mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true })], pct });
    if (pct === null) kv.delete("pt1_pct");
    globalThis.fetch = async () => { throw new Error("no deberia llamar a la red"); };
    const r = await nodo({ vars: DE_ANUNCIO });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "apagado");
    assert.strictEqual(r.vars.presentacion_auto, "ninguna");
  }
});
caso("turnos siguientes: corta sin red y sin tocar variables", async () => {
  mock({ mensajes: [] });
  globalThis.fetch = async () => { throw new Error("no deberia llamar a la red"); };
  let r = await nodo({ vars: { ...DE_ANUNCIO, presentacion_auto: "ninguna" } });
  assert.strictEqual(r.reason, "ya_evaluado"); assert.strictEqual(r.vars, undefined);
  r = await nodo({ vars: { ...DE_ANUNCIO, stage: "datos_envio" } });
  assert.strictEqual(r.reason, "no_es_primer_turno");
});
caso("van al agente: postventa, anuncio sin enlazar, organico, mensaje con contenido, audio, ya hay respuesta nuestra", async () => {
  const hola = [entrante("¡Hola! Quiero más información", { referral: true })];
  mock({ mensajes: hola });
  assert.strictEqual((await nodo({ vars: { ...DE_ANUNCIO, recent_order_name: "#KP1" } })).reason, "postventa");
  mock({ mensajes: hola });
  assert.strictEqual((await nodo({ vars: { ...DE_ANUNCIO, ad_referral_product_handle: null } })).reason, "anuncio_sin_enlazar");
  mock({ mensajes: [entrante("Hola buenas tardes")] });
  assert.strictEqual((await nodo()).reason, "organico");
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true }), entrante("soy de Arequipa, hacen envios?", { hace: 1 })] });
  assert.strictEqual((await nodo({ vars: DE_ANUNCIO })).reason, "mensaje_con_contenido");
  mock({ mensajes: [entrante("", { type: "audio", referral: true })] });
  assert.strictEqual((await nodo({ vars: DE_ANUNCIO })).reason, "no_es_texto");
  mock({ mensajes: [...hola, saliente("¡Hola! Soy Akemi")] });
  assert.strictEqual((await nodo({ vars: DE_ANUNCIO })).reason, "ya_hay_mensajes_nuestros");
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true, hace: 3600 })] });
  assert.strictEqual((await nodo({ vars: DE_ANUNCIO })).reason, "mensaje_viejo");
  assert.strictEqual(enviados.length, 0, "en ninguno se envio nada");
});
caso("sin linea de beneficio guardada, agotado o variante K: al agente, sin enviar", async () => {
  const hola = [entrante("¡Hola! Quiero más información", { referral: true })];
  mock({ mensajes: hola, beneficio: null });
  let r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "sin_beneficio"); assert.strictEqual(enviados.length, 0);
  mock({ mensajes: hola, lookup: producto({ outOfStock: true }) });
  r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "agotado"); assert.strictEqual(enviados.length, 0);
  mock({ mensajes: hola });
  r = await nodo({ vars: { ...DE_ANUNCIO, ab_variant: "K" } });
  assert.strictEqual(r.reason, "variante"); assert.strictEqual(enviados.length, 0);
});
caso("candado: una segunda ejecucion de la misma conversacion no duplica", async () => {
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true })] });
  kv.set("pt1_lock:c1", "1");
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "candado"); assert.strictEqual(enviados.length, 0);
});
caso("reparto por porcentaje: estable por telefono y cerca del porcentaje", async () => {
  const n = Array.from({ length: 20000 }, (_, i) => P.ptBucket(`519${String(i * 7919 + 12345).padStart(8, "0")}`) < 20).filter(Boolean).length;
  assert.ok(Math.abs(n / 20000 - 0.2) < 0.01, `${n / 200}%`);
  const dentro = P.ptBucket(TEL) < 50;
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true })], pct: "50" });
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, dentro);
  if (!dentro) { assert.strictEqual(r.reason, "fuera_del_porcentaje"); assert.strictEqual(enviados.length, 0); }
});
caso("falla el precio a mitad: PARCIAL, con lo enviado y lo que falta", async () => {
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true })] });
  falloEnvioN = 3;
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "envio_parcial");
  assert.ok(r.vars.presentacion_auto.startsWith("PARCIAL: "), r.vars.presentacion_auto);
  assert.strictEqual(r.vars.stage, undefined, "no marca producto_mostrado: el agente completa");
});
caso("historial caido o excepcion: responde ok:false, nunca revienta", async () => {
  mock({ mensajes: null });
  assert.strictEqual((await nodo({ vars: DE_ANUNCIO })).reason, "sin_historial");
  mock({ mensajes: [] });
  globalThis.fetch = async () => { throw new Error("red caida"); };
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "error");
});
caso("el agente sigue igual: su llamada con input no entra al primer turno y su linea queda solo como candidata", async () => {
  mock({ mensajes: [], beneficio: null });
  const payload = {
    input: { product: HANDLE, saludo: "¡Hola! Soy *Akemi* de Kenku 😊", beneficio: "Linea escrita por el agente 🌿" },
    whatsapp_context: { conversation: { id: "c9", phone_number_id: "1239315459260256", phone_number: TEL } },
    execution_context: { vars: { ab_variant: "D", ...DE_ANUNCIO } },
  };
  const r = JSON.parse(await (await P.handleRequest({ text: async () => JSON.stringify(payload) }, { KAPSO_API_KEY: "k-test", KV }, null)).text());
  assert.strictEqual(r.ok, true); assert.strictEqual(r.auto, undefined);
  assert.strictEqual(kv.get(`pt1_beneficio:${HANDLE}`), undefined, "nunca se usa sin revisar");
  assert.strictEqual(kv.get(`pt1_candidato:${HANDLE}`), "Linea escrita por el agente 🌿");
});
caso("autoAdmin: sin la clave no cambia nada; con la clave fija porcentaje y beneficios", async () => {
  mock({ mensajes: [] });
  const llamar = async (autoAdmin) => JSON.parse(await (await P.handleRequest({ text: async () => JSON.stringify({ input: { autoAdmin } }) }, { KAPSO_API_KEY: "k-test", KV }, null)).text());
  let r = await llamar({ pct: 50, KAPSO_API_KEY: "otra" });
  assert.strictEqual(r.ok, false); assert.strictEqual(kv.get("pt1_pct"), "100");
  r = await llamar({ pct: 20, beneficios: { "h-1": "Linea buena ✨", "h-2": "Solo S/ 99 hoy" }, ver: ["h-1"], KAPSO_API_KEY: "k-test" });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.pct, "20"); assert.strictEqual(r.guardados, 1);
  assert.deepStrictEqual(r.rechazados, ["h-2"]); assert.strictEqual(r.beneficios["h-1"], "Linea buena ✨");
  r = await llamar({ borrar: ["h-1", "h-x"], KAPSO_API_KEY: "k-test" });
  assert.strictEqual(r.borrados, 1); assert.ok(!kv.has("pt1_beneficio:h-1"));
  r = await llamar({ pct: "off", KAPSO_API_KEY: "k-test" });
  assert.strictEqual(kv.get("pt1_pct"), "off");
});
caso("sombra: mira la conversacion como estaba antes de nuestro primer mensaje y no envia", async () => {
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true, hace: 86400 }), { ...saliente("¡Hola! Soy Akemi"), timestamp: String(Math.floor(AHORA / 1000) - 86300) }, entrante("Lima", { hace: 80000 })], pct: "off" });
  const sombra = { conversation_id: "c1", phone_number_id: "1239315459260256", phone_number: TEL, vars: { ab_variant: "D", stage: "explorando", ...DE_ANUNCIO } };
  const r = JSON.parse(await (await P.handleRequest({ text: async () => JSON.stringify({ input: { primerTurnoSombra: sombra } }) }, { KAPSO_API_KEY: "k-test", KV }, null)).text());
  assert.strictEqual(r.dryRun, true); assert.strictEqual(r.reason, "presentaria"); assert.strictEqual(r.handle, HANDLE);
  assert.strictEqual(r.ok, false, "la sombra nunca cuenta como presentado");
  assert.strictEqual(enviados.length, 0); assert.ok(!kv.has("pt1_lock:c1"));
});
caso("medicion: el control pasa los MISMOS filtros que el codigo antes del sorteo", async () => {
  // Telefono que cae fuera del porcentaje con pct=1 (casi todos).
  const fuera = P.ptBucket(TEL) >= 1;
  assert.ok(fuera, "el telefono de prueba debe caer fuera con pct=1");
  const hola = [entrante("¡Hola! Quiero más información", { referral: true })];
  mock({ mensajes: hola, pct: "1", beneficio: null });
  let r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "sin_beneficio", "sin linea no cuenta como control");
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true }), entrante("soy de Arequipa, hacen envios?", { hace: 1 })], pct: "1" });
  r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "mensaje_con_contenido", "con contenido propio no cuenta como control");
  mock({ mensajes: hola, pct: "1", lookup: producto({ outOfStock: true }) });
  r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "agotado");
  assert.ok(![...kv.keys()].some((k) => k.startsWith("pt1p:")), "ninguno de esos queda registrado como lead");
});
caso("medicion: registra el lead por telefono con su grupo, una sola vez", async () => {
  const hola = [entrante("¡Hola! Quiero más información", { referral: true })];
  mock({ mensajes: hola, pct: "1" });
  let r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.reason, "fuera_del_porcentaje");
  const nueve = TEL.slice(-9);
  const lead = JSON.parse(kv.get(`pt1p:${nueve}`));
  assert.strictEqual(lead.grupo, "control"); assert.strictEqual(lead.caso, "anuncio"); assert.strictEqual(lead.handle, HANDLE);
  assert.ok([...kv.keys()].some((k) => k.startsWith("pt1t:") && k.endsWith(`:control:anuncio:${nueve}`)));
  assert.strictEqual(enviados.length, 0, "al control no se le envia nada");
  // segunda vez, ahora en el grupo del codigo: no se pisa el primer sorteo
  kv.set("pt1_pct", "100");
  r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(JSON.parse(kv.get(`pt1p:${nueve}`)).grupo, "control");
});
caso("medicion: en el grupo del codigo queda registrado como codigo", async () => {
  mock({ mensajes: [entrante("¡Hola! Quiero más información", { referral: true })], pct: "100" });
  const r = await nodo({ vars: DE_ANUNCIO });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(JSON.parse(kv.get(`pt1p:${TEL.slice(-9)}`)).grupo, "codigo");
});
caso("lecturas del mensaje: boton de la web, nombre y palabras propias", () => {
  const w = P.ptLeerWeb("Hola, quiero pedir X. Soy de Ica / Chincha / Pueblo Nuevo. https://kenku.pe/products/pulsera-magn%C3%A9tica?variant=1");
  assert.deepStrictEqual(w, { handle: "pulsera-magnética", ubicacion: "Ica / Chincha / Pueblo Nuevo" });
  assert.strictEqual(P.ptLeerWeb("Tengo una consulta https://kenku.pe/products/x"), null, "con consulta va al agente");
  assert.strictEqual(P.ptNombre({}, "Federico Ruiz"), "Federico");
  assert.strictEqual(P.ptNombre({}, "MARIA"), "Maria");
  for (const malo of ["El solitario", "kelita❤️", "cesarcastillo545", "51965391481", "Don Pepe", ""]) assert.strictEqual(P.ptNombre({}, malo), "", malo);
  assert.deepStrictEqual(P.ptPalabrasPropias("¡Hola! 😊 Quiero más información sobre el Shampoo Biru. Precio", ["Shampoo Birú Anticaspa"]), []);
  assert.deepStrictEqual(P.ptPalabrasPropias("cuanto vale y como se toma", []), ["como", "toma"]);
});

(async () => {
  let fallos = 0;
  for (const [n, f] of casos) {
    try { await f(); console.log(`ok    ${n}`); } catch (e) { fallos += 1; console.log(`FALLA ${n}\n      ${String(e.message).split("\n")[0]}`); }
  }
  console.log(`\n${casos.length - fallos}/${casos.length}`);
  process.exit(fallos ? 1 : 0);
})();
