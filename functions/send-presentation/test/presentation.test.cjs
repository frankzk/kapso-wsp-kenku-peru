#!/usr/bin/env node
// Test de send-presentation (fetch y pausas mockeados: no manda nada real).
// Correr: node functions/send-presentation/test/presentation.test.cjs
//
// Lo que se protege: que la variante de control NUNCA reciba la presentacion
// automatica, que los leads sin telefono vayan por `recipient`, que un fallo a
// mitad corte y avise que falta, y que el precio y las promos digan lo mismo
// que despues cotiza quote-order.
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const raiz = path.join(__dirname, "..", "..");
require(path.join(raiz, "send-presentation", "index.js"));
require(path.join(raiz, "quote-order", "index.js"));
require(path.join(raiz, "send-text", "index.js"));
const P = globalThis.__kenkuSendPresentation;
const { quoteGroup } = globalThis.__kenkuQuoteOrder;
const SendText = globalThis.__kenkuSendText;

const LOOKUP_FN = "21cd24f1-ed57-4303-988c-043bf4bc8069";
const MEDIA_FN = "d4e6365e-4736-4e92-872a-259adb6634f2";
const COVERAGE_FN = "05a6107d-6488-4bb3-8088-9f2fce140b5e";

// --- Fixtures: la forma real que devuelven las dos funciones (capturada 2026-09-26) ---
const producto = (over = {}) => ({
  found: true, reliableMatch: true, outOfStock: false,
  product: {
    handle: "magnesio-12-en-1",
    title: "Magnesio 12 en 1 Complex – Cápsulas para Energía, Relajación Muscular y Bienestar Integral (120 Cápsulas)",
    variants: [{ id: "v1", availableForSale: true, price: 149, compareAtPrice: 250 }],
    ...over,
  },
});
const MEDIA_COMPLETA = {
  ok: true, found: true, media: [
    { type: "image", role: "principal", url: "https://cdn/principal.jpg" },
    { type: "image", role: "antes_despues", url: "https://cdn/ad.jpg" },
    { type: "video", role: "video", url: "https://cdn/v.mp4" },
    { type: "image", role: "testimonio", url: "https://cdn/t.jpg" },
  ],
};
const MEDIA_MINIMA = { ok: true, found: true, media: [{ type: "image", role: "principal", url: "https://cdn/p.jpg" }] };

// Reloj simulado: dormir y cada envio lo avanzan, asi se puede probar el tope de
// tiempo sin esperar de verdad.
let enviados, pausas, falloEnvioN, reloj, latencia;
let coberturas;
function mock({ lookup = producto(), media = MEDIA_COMPLETA, latenciaMs = 1700, lookupMs = 0, cobertura = null } = {}) {
  enviados = []; pausas = []; falloEnvioN = null; reloj = 0; latencia = latenciaMs; coberturas = [];
  P.deps.dormir = async (ms) => { pausas.push({ ms, antesDelEnvio: enviados.length }); reloj += ms; };
  P.deps.azar = () => 0.5;
  P.deps.ahora = () => reloj;
  let intentos = 0;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes(`/functions/${LOOKUP_FN}/invoke`)) { reloj += lookupMs; return resp(lookup); }
    if (u.includes(`/functions/${MEDIA_FN}/invoke`)) return resp(media);
    if (u.includes(`/functions/${COVERAGE_FN}/invoke`)) {
      coberturas.push(JSON.parse(opts.body).input);
      return cobertura ? resp(cobertura) : resp({ error: "caido" }, 500);
    }
    if (u.endsWith("/messages")) {
      reloj += latencia;
      const n = intentos; intentos += 1;
      if (falloEnvioN !== null && n === falloEnvioN) return resp({ error: { code: 131000 } }, 400);
      enviados.push(JSON.parse(opts.body));
      return resp({ messages: [{ id: `wamid.${enviados.length}` }] });
    }
    throw new Error(`fetch inesperado: ${u}`);
  };
}
const resp = (b, status = 200) => ({ ok: status < 400, status, json: async () => b });

const CON_TEL = { conversation: { id: "c1", phone_number_id: "1239315459260256", phone_number: "51965391481" } };
const SOLO_BSUID = { conversation: { id: "c2", phone_number_id: "1239315459260256", business_scoped_user_id: "PE.948592654941065" } };

// Por defecto el lead viene de un anuncio (ventana gratis de Meta): secuencia
// completa. Los casos de la compacta pasan vars sin ad_referral_*.
const DE_ANUNCIO = { ad_referral_ad_id: "120253987459770120" };
async function correr({ vars = { ab_variant: "D", ...DE_ANUNCIO }, wa = CON_TEL, input = {}, execCtx = null } = {}) {
  const payload = {
    input: { product: "magnesio-12-en-1", saludo: "¡Hola Federico! Soy *Akemi* de Kenku 😊", beneficio: "Recupera tu energía y mejora tu descanso de forma natural 🌿", ...input },
    whatsapp_context: wa,
    execution_context: { vars },
  };
  const res = await P.handleRequest({ text: async () => JSON.stringify(payload) }, { KAPSO_API_KEY: "k-test" }, execCtx);
  return JSON.parse(await res.text());
}
const tipos = () => enviados.map((b) => b.type);

const casos = [];
const caso = (nombre, fn) => casos.push([nombre, fn]);

// --- La separacion del experimento ---
caso("variante A: se niega y no manda nada", async () => {
  mock(); const r = await correr({ vars: { ab_variant: "A" } });
  assert.strictEqual(r.reason, "variante_control"); assert.strictEqual(enviados.length, 0);
});
caso("sin variante: se niega (lead sin telefono o viejo)", async () => {
  mock(); const r = await correr({ vars: {} });
  assert.strictEqual(r.reason, "variante_control"); assert.strictEqual(enviados.length, 0);
});
caso("variante N (sin telefono, fuera del experimento): se niega", async () => {
  mock(); const r = await correr({ vars: { ab_variant: "N" } });
  assert.strictEqual(r.reason, "variante_control");
});

// --- La secuencia ---
caso("media completa: 8 pasos en el orden del prompt", async () => {
  mock(); const r = await correr();
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.enviados, ["saludo", "foto_principal", "foto_antes_despues", "video", "beneficio", "precio", "testimonio", "pregunta_final"]);
  assert.deepStrictEqual(tipos(), ["text", "image", "image", "video", "text", "text", "image", "interactive"]);
  assert.strictEqual(enviados[3].video.caption, "Mira este video corto del *Magnesio 12 en 1 Complex* 🎬");
  assert.strictEqual(enviados[6].image.caption, "Lo que dicen nuestros clientes 💬");
  assert.ok(!("caption" in enviados[2].image), "la foto antes/despues va sin caption");
});
caso("solo foto principal: omite sin avisar lo que no hay", async () => {
  mock({ media: MEDIA_MINIMA }); const r = await correr();
  assert.deepStrictEqual(r.enviados, ["saludo", "foto_principal", "beneficio", "precio", "pregunta_final"]);
});
caso("sin ninguna media: los textos y los botones van igual", async () => {
  mock({ media: null }); const r = await correr();
  assert.deepStrictEqual(r.enviados, ["saludo", "beneficio", "precio", "pregunta_final"]);
});
caso("pregunta final sin direccion: Lima / Provincia", async () => {
  mock(); await correr();
  const i = enviados.at(-1).interactive;
  assert.strictEqual(i.body.text, "Por cierto 😊, ¿te encuentras en *Lima* o en *provincia*?");
  assert.deepStrictEqual(i.action.buttons.map((b) => b.reply.title), ["Lima", "Provincia"]);
});
caso("pregunta final con direccion conocida: la confirma", async () => {
  mock(); await correr({ vars: { ab_variant: "D", ...DE_ANUNCIO, known_address: "Av. Arequipa 123, Lince" } });
  const i = enviados.at(-1).interactive;
  assert.ok(i.body.text.includes("Av. Arequipa 123, Lince"));
  assert.deepStrictEqual(i.action.buttons.map((b) => b.reply.title), ["Si, la misma", "Cambiar direccion"]);
});

// --- Zona del boton de la web: no se pregunta Lima/provincia, se pide la promo ---
const WEB = "Hola, quiero pedir Magnesio. Soy de La Libertad / Sánchez Carrión / Huamachuco. https://kenku.pe/products/magnesio-12-en-1";
const COD = { cashOnDelivery: true, shippingMode: "contraentrega", advanceAmount: 0, courier: null };
const SHALOM = { cashOnDelivery: false, shippingMode: "agencia", advanceAmount: 30, courier: "Shalom" };
caso("zona contraentrega: el precio dice pagas al recibir y la pregunta solo pide la promo", async () => {
  mock({ cobertura: COD });
  const r = await correr({ input: { ubicacion: "Lima / Lima / San Juan de Lurigancho" } });
  assert.deepStrictEqual(coberturas[0], { region: "Lima", province: "Lima", district: "San Juan de Lurigancho" });
  const i = enviados.at(-1).interactive;
  assert.strictEqual(i.body.text, "¿Qué promoción prefieres? 😊");
  assert.deepStrictEqual(i.action.buttons.map((b) => b.reply.title), ["1 unidad (S/ 149)", "3x2 (S/ 298)", "5x3 (S/ 447)"]);
  const precio = enviados.find((b) => b.text?.body.startsWith("*Magnesio")).text.body;
  assert.ok(precio.includes("🏠 A *San Juan de Lurigancho* te lo llevamos a tu puerta y *pagas al recibir*."), precio);
  assert.ok(!precio.includes("mayoría de zonas"), precio);
  assert.ok(/NO preguntes Lima\/provincia/.test(r.message));
});
caso("zona por agencia: el precio explica Shalom y el adelanto, y NO promete pagar al recibir", async () => {
  mock({ cobertura: SHALOM });
  await correr({ input: { ubicacion: WEB } });
  assert.strictEqual(enviados.at(-1).interactive.body.text, "¿Qué promoción prefieres? 😊");
  const precio = enviados.find((b) => b.text?.body.startsWith("*Magnesio")).text.body;
  assert.ok(precio.includes("📦 A *Huamachuco* lo enviamos por agencia *Shalom*: separas tu pedido con un adelanto de *S/ 30* (se descuenta del total) y el saldo lo pagas al recoger."), precio);
  assert.ok(!precio.includes("pagas al recibir"), precio);
});
caso("zona con check-coverage caido: pide la promo sin prometer forma de pago", async () => {
  mock({ cobertura: null });
  await correr({ input: { ubicacion: WEB } });
  assert.strictEqual(enviados.at(-1).interactive.body.text, "¿Qué promoción prefieres para tu envío a *Huamachuco*? 😊");
  assert.ok(enviados.find((b) => b.text?.body.startsWith("*Magnesio")).text.body.includes("en la mayoría de zonas *pagas al recibir*"));
});
caso("ubicacion incompleta: Lima/provincia de siempre y sin consultar cobertura", async () => {
  mock({ cobertura: COD });
  await correr({ input: { ubicacion: "La Libertad / Huamachuco" } });
  assert.strictEqual(coberturas.length, 0);
  assert.deepStrictEqual(enviados.at(-1).interactive.action.buttons.map((b) => b.reply.title), ["Lima", "Provincia"]);
});
caso("compacta con zona: promo en la pregunta final con el testimonio arriba", async () => {
  mock({ cobertura: SHALOM });
  await correr({ vars: { ab_variant: "D" }, input: { ubicacion: WEB } });
  const i = enviados.at(-1).interactive;
  assert.strictEqual(i.header.type, "image");
  assert.ok(i.body.text.includes("¿Qué promoción prefieres?"));
  assert.deepStrictEqual(i.action.buttons.map((b) => b.reply.title), ["1 unidad (S/ 149)", "3x2 (S/ 298)", "5x3 (S/ 447)"]);
});
caso("zona de la web manda sobre la direccion guardada", async () => {
  mock({ cobertura: COD });
  await correr({ vars: { ab_variant: "D", ...DE_ANUNCIO, known_address: "Av. Arequipa 123, Lince" }, input: { ubicacion: "Lima / Lima / Ate" } });
  assert.strictEqual(enviados.at(-1).interactive.body.text, "¿Qué promoción prefieres? 😊");
  assert.ok(enviados.find((b) => b.text?.body.startsWith("*Magnesio")).text.body.includes("*Ate*"));
});

// --- Compacta: conversacion que Meta cobra (sin anuncio) ---
const PAGA = { ab_variant: "D" };
caso("sin anuncio: 5 mensajes con TODO el contenido", async () => {
  mock(); const r = await correr({ vars: PAGA });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.compacta, true);
  assert.deepStrictEqual(r.enviados, ["foto_con_saludo", "foto_antes_despues", "video", "precio", "pregunta_final"]);
  assert.deepStrictEqual(tipos(), ["image", "image", "video", "text", "interactive"]);
  assert.strictEqual(enviados[0].image.caption, "¡Hola Federico! Soy *Akemi* de Kenku 😊\n\nRecupera tu energía y mejora tu descanso de forma natural 🌿");
  assert.strictEqual(enviados[0].image.link, "https://cdn/principal.jpg");
  const i = enviados.at(-1).interactive;
  assert.deepStrictEqual(i.header, { type: "image", image: { link: "https://cdn/t.jpg" } });
  assert.strictEqual(i.body.text, "Lo que dicen nuestros clientes 💬\n\nPor cierto 😊, ¿te encuentras en *Lima* o en *provincia*?");
  assert.deepStrictEqual(i.action.buttons.map((b) => b.reply.title), ["Lima", "Provincia"]);
});
caso("con anuncio: la secuencia de siempre, sin cabecera en los botones", async () => {
  mock(); const r = await correr();
  assert.strictEqual(r.compacta, false);
  assert.ok(!("header" in enviados.at(-1).interactive));
  assert.strictEqual(enviados.filter((b) => b.type === "text").length, 3);
});
caso("cualquier ad_referral_* cuenta como anuncio", async () => {
  const { conversacionPaga } = P;
  assert.strictEqual(conversacionPaga({}), true);
  assert.strictEqual(conversacionPaga({ ad_referral_ad_id: null, ad_referral_headline: "" }), true);
  for (const k of ["ad_referral_ad_id", "ad_referral_headline", "ad_referral_product_handle", "ad_referral_source_url"]) {
    assert.strictEqual(conversacionPaga({ [k]: "x" }), false, k);
  }
});
caso("sin anuncio y solo foto principal: 3 mensajes", async () => {
  mock({ media: MEDIA_MINIMA }); const r = await correr({ vars: PAGA });
  assert.deepStrictEqual(r.enviados, ["foto_con_saludo", "precio", "pregunta_final"]);
  assert.ok(!("header" in enviados.at(-1).interactive), "sin testimonio no hay cabecera");
  assert.strictEqual(enviados.at(-1).interactive.body.text, "Por cierto 😊, ¿te encuentras en *Lima* o en *provincia*?");
});
caso("sin anuncio y sin fotos: saludo y beneficio en UN texto", async () => {
  mock({ media: null }); const r = await correr({ vars: PAGA });
  assert.deepStrictEqual(r.enviados, ["saludo_beneficio", "precio", "pregunta_final"]);
  assert.strictEqual(enviados[0].text.body, "¡Hola Federico! Soy *Akemi* de Kenku 😊\n\nRecupera tu energía y mejora tu descanso de forma natural 🌿");
});
caso("sin anuncio: si Meta rechaza la cabecera, la pregunta sale igual sin ella", async () => {
  mock(); falloEnvioN = 4; // 0 foto, 1 antes/despues, 2 video, 3 precio, 4 botones con cabecera
  const r = await correr({ vars: PAGA });
  assert.strictEqual(r.ok, true);
  const i = enviados.at(-1).interactive;
  assert.ok(!("header" in i));
  assert.strictEqual(i.body.text, "Por cierto 😊, ¿te encuentras en *Lima* o en *provincia*?");
});
caso("sin anuncio: falla la foto con el saludo -> nada enviado, presenta a mano", async () => {
  mock(); falloEnvioN = 0;
  const r = await correr({ vars: PAGA });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "envio_fallido"); assert.strictEqual(enviados.length, 0);
});
caso("sin anuncio con direccion conocida: la confirma con el testimonio arriba", async () => {
  mock(); await correr({ vars: { ...PAGA, known_address: "Av. Arequipa 123, Lince" } });
  const i = enviados.at(-1).interactive;
  assert.ok(i.body.text.startsWith("Lo que dicen nuestros clientes 💬"));
  assert.ok(i.body.text.includes("Av. Arequipa 123, Lince"));
  assert.deepStrictEqual(i.action.buttons.map((b) => b.reply.title), ["Si, la misma", "Cambiar direccion"]);
});

// --- Ritmo ---
caso("pausa entre cada envio, nunca antes del primero", async () => {
  mock(); await correr();
  assert.strictEqual(pausas.length, enviados.length - 1);
  assert.ok(pausas.every((p) => p.antesDelEnvio >= 1));
});
caso("pausa mas larga despues del video", async () => {
  mock(); await correr();
  // Despues del paso 4 (video) va la pausa mas larga. El valor exacto depende de
  // cuanto presupuesto queda, asi que se prueba la propiedad, no el numero.
  assert.ok(pausas.every((p, i) => i === 3 || pausas[3].ms > p.ms), JSON.stringify(pausas.map((p) => p.ms)));
  assert.strictEqual(pausas[3].ms, 2000, "a latencia normal no se recorta");
  assert.ok(pausas.filter((_, i) => i !== 3).every((p) => p.ms >= 1000 && p.ms <= 1500));
});

// --- Destinatario (la leccion BSUID de CLAUDE.md) ---
caso("lead con telefono: va en `to`", async () => {
  mock(); await correr();
  assert.ok(enviados.every((b) => b.to === "51965391481" && !("recipient" in b)));
});
caso("lead solo con BSUID: va en `recipient`, nunca en `to`", async () => {
  mock(); await correr({ wa: SOLO_BSUID });
  assert.ok(enviados.length > 0);
  assert.ok(enviados.every((b) => b.recipient === "PE.948592654941065" && !("to" in b)));
});

// --- Falla a mitad ---
caso("falla el video: se salta y sigue (el material era opcional)", async () => {
  mock(); falloEnvioN = 3;
  const r = await correr();
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.omitidos, ["video"]);
  assert.deepStrictEqual(r.enviados, ["saludo", "foto_principal", "foto_antes_despues", "beneficio", "precio", "testimonio", "pregunta_final"]);
  assert.strictEqual(enviados.at(-1).type, "interactive", "la pregunta final igual sale");
});
caso("falla un texto (el precio): corta y dice que falta", async () => {
  mock(); falloEnvioN = 5;
  const r = await correr();
  assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "envio_parcial");
  assert.deepStrictEqual(r.enviados, ["saludo", "foto_principal", "foto_antes_despues", "video", "beneficio"]);
  assert.strictEqual(r.vars, undefined, "envio parcial: el agente termina a mano y guarda el");
  assert.strictEqual(r.fallo.paso, "precio");
  assert.deepStrictEqual(r.pendientes.map((p) => p.paso), ["precio", "testimonio", "pregunta_final"]);
  assert.strictEqual(enviados.length, 5, "no siguio mandando despues del error");
  assert.ok(r.pendientes[0].texto.startsWith("*Magnesio 12 en 1 Complex* queda en"));
});
caso("falla el saludo: no se mando nada, presenta a mano", async () => {
  mock(); falloEnvioN = 0;
  const r = await correr();
  assert.strictEqual(r.reason, "envio_fallido"); assert.strictEqual(enviados.length, 0);
  assert.ok(r.message.startsWith("No se envio nada"));
});

// --- Dos fases: el invoke vuelve rapido y el resto sale en segundo plano ---
// Compuerta: en el mock todo resuelve al instante, asi que sin esto el "segundo
// plano" se adelantaria antes de que el test mire. Retiene la primera pausa.
function compuerta() {
  let soltar; const abierta = new Promise((r) => { soltar = r; });
  const dormirOriginal = P.deps.dormir;
  P.deps.dormir = async (ms) => { await abierta; return dormirOriginal(ms); };
  return soltar;
}

caso("con waitUntil: responde tras el saludo y el resto sale despues", async () => {
  mock();
  const soltar = compuerta();
  const pendientes = [];
  const r = await correr({ execCtx: { waitUntil: (p) => pendientes.push(p) } });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.enCurso, true);
  assert.strictEqual(enviados.length, 1, "al responder solo salio el saludo");
  assert.strictEqual(enviados[0].text.body.startsWith("¡Hola Federico!"), true);
  assert.strictEqual(pendientes.length, 1);
  soltar();
  const fin = await pendientes[0];
  assert.strictEqual(fin.ok, true); assert.strictEqual(enviados.length, 8);
  assert.ok(r.message.includes("NO mandes nada mas"));
});
caso("con waitUntil: si falla el saludo NO deja nada corriendo", async () => {
  mock(); falloEnvioN = 0;
  const pendientes = [];
  const r = await correr({ execCtx: { waitUntil: (p) => pendientes.push(p) } });
  assert.strictEqual(r.ok, false); assert.strictEqual(pendientes.length, 0); assert.strictEqual(enviados.length, 0);
});

// --- El tope de tiempo del segundo plano ---
caso("Meta muy lenta: salta lo opcional y NUNCA el precio ni la pregunta final", async () => {
  mock({ latenciaMs: 4000 }); const r = await correr();
  assert.strictEqual(r.ok, true);
  assert.ok(r.omitidos.length > 0, "algo opcional se tuvo que saltar");
  assert.ok(r.omitidos.every((p) => ["foto_principal", "foto_antes_despues", "video", "testimonio"].includes(p)), r.omitidos.join());
  for (const critico of ["saludo", "beneficio", "precio", "pregunta_final"]) assert.ok(r.enviados.includes(critico), critico);
  assert.ok(r.duracionTotalMs <= 25000 + 4000, `tardo ${r.duracionTotalMs} ms`);
});
caso("catalogo lento: si no alcanza el tiempo, NO arranca (nada enviado)", async () => {
  mock({ lookupMs: 20000 }); const r = await correr();
  assert.strictEqual(r.reason, "sin_tiempo");
  assert.strictEqual(enviados.length, 0, "no salio ni el saludo: el agente presenta a mano sin duplicar");
});
caso("catalogo lento Y Meta lenta: el total no pasa los 30 s del corte de Kapso", async () => {
  mock({ lookupMs: 9000, latenciaMs: 3000 }); const r = await correr();
  if (r.reason === "sin_tiempo") { assert.strictEqual(enviados.length, 0); return; }
  assert.ok(r.duracionTotalMs < 30000, `tardo ${r.duracionTotalMs} ms`);
  for (const critico of ["saludo", "beneficio", "precio", "pregunta_final"]) assert.ok(r.enviados.includes(critico), critico);
});
// El tope es de 25 s desde que EMPIEZA el invoke: Kapso corta a los 30 y el
// runtime no da waitUntil, asi que todo corre adentro (medido 2026-09-26).
caso("latencia normal: todo entra en 25 s desde el inicio del invoke", async () => {
  mock({ latenciaMs: 1700, lookupMs: 2000 }); const r = await correr();
  assert.ok(r.duracionTotalMs <= 25000, `tardo ${r.duracionTotalMs} ms`);
  assert.ok(pausas.every((p) => p.ms > 0), "con tiempo de sobra, pausas normales");
});
caso("Meta lenta: las pausas se achican antes que pasarse", async () => {
  mock({ latenciaMs: 3000 }); const r = await correr();
  // 7 envios de 3 s ya son 21 s: casi no queda lugar para pausas.
  const totalPausas = pausas.reduce((n, p) => n + p.ms, 0);
  assert.ok(totalPausas < 2000, `pausas totales ${totalPausas} ms`);
  assert.ok(r.duracionTotalMs <= 25000 + 3000, `tardo ${r.duracionTotalMs} ms`);
  assert.strictEqual(r.ok, true, "igual se manda todo");
});

// --- Casos que NO son limpios: se devuelven al agente sin mandar nada ---
caso("agotado", async () => {
  mock({ lookup: { ...producto(), outOfStock: true } }); const r = await correr();
  assert.strictEqual(r.reason, "agotado"); assert.strictEqual(enviados.length, 0);
});
caso("busqueda ambigua", async () => {
  mock({ lookup: { ...producto(), reliableMatch: false } }); const r = await correr();
  assert.strictEqual(r.reason, "producto_ambiguo"); assert.strictEqual(enviados.length, 0);
});
caso("no encontrado / lookup caido", async () => {
  mock({ lookup: null }); const r = await correr();
  assert.strictEqual(r.reason, "producto_no_encontrado"); assert.strictEqual(enviados.length, 0);
});
caso("precio distinto segun variante", async () => {
  mock({ lookup: producto({ variants: [
    { availableForSale: true, price: 149 }, { availableForSale: true, price: 179 },
  ] }) });
  const r = await correr();
  assert.strictEqual(r.reason, "precio_variable"); assert.strictEqual(enviados.length, 0);
});
caso("variante agotada con otro precio no cuenta", async () => {
  mock({ lookup: producto({ variants: [
    { availableForSale: true, price: 149, compareAtPrice: 250 }, { availableForSale: false, price: 179 },
  ] }) });
  const r = await correr();
  assert.strictEqual(r.ok, true);
});
caso("beneficio con precio: se rechaza", async () => {
  mock(); const r = await correr({ input: { beneficio: "Solo S/ 149 y te cambia la vida" } });
  assert.strictEqual(r.reason, "beneficio_con_precio"); assert.strictEqual(enviados.length, 0);
});
caso("saludo que es pura narracion: se rechaza", async () => {
  mock(); const r = await correr({ input: { saludo: "Ahora procedo con el shopify_product_lookup" } });
  assert.strictEqual(r.reason, "faltan_textos"); assert.strictEqual(enviados.length, 0);
});

// --- El precio: tiene que decir lo mismo que despues cotiza quote-order ---
caso("linea de precio exacta (con ancla y envio gratis)", async () => {
  const t = P.lineaPrecio({ nombre: "Magnesio 12 en 1 Complex", precio: 149, antes: 250, unidad: P.unidadDe("Magnesio") });
  assert.strictEqual(t, [
    "*Magnesio 12 en 1 Complex* queda en *S/ 149* por unidad (antes *S/ 250*) con *envío gratis* 📦, en la mayoría de zonas *pagas al recibir* y con *garantía de 30 días* 🛡️ 😊.",
    "",
    "🔥 Promociones disponibles:",
    "• 1 unidad: *S/ 149*",
    "• 3x2: Lleva 3 unidades por *S/ 298* (pagas solo 2)",
    "• 5x3: Lleva 5 unidades por *S/ 447* (pagas solo 3)",
  ].join("\n"));
});
caso("sin envio gratis a S/40 o menos (mismo umbral que quote-order)", async () => {
  const src = fs.readFileSync(path.join(raiz, "quote-order", "index.js"), "utf8");
  const umbral = Number(src.match(/FREE_SHIPPING_THRESHOLD\s*=\s*(\d+)/)[1]);
  const u = P.unidadDe("x");
  assert.ok(!P.lineaPrecio({ nombre: "X", precio: umbral, unidad: u }).includes("envío gratis"));
  assert.ok(P.lineaPrecio({ nombre: "X", precio: umbral + 1, unidad: u }).includes("envío gratis"));
});
caso("3x2 y 5x3 iguales a los de quote-order", async () => {
  for (const precio of [149, 99, 134.1, 35]) {
    const t = P.lineaPrecio({ nombre: "X", precio, unidad: P.unidadDe("x") });
    for (const q of [3, 5]) {
      const esperado = quoteGroup([{ productTitle: "X", quantity: q, unitPrice: precio }]).subtotalAfterDiscount;
      const montos = [...t.matchAll(new RegExp(`Lleva ${q} unidades por \\*S/ ([\\d.]+)\\*`, "g"))].map((m) => Number(m[1]));
      assert.deepStrictEqual(montos, [esperado], `precio ${precio}, ${q} unidades`);
    }
  }
});
caso("sin ancla si no hay compareAt", async () => {
  assert.ok(!P.lineaPrecio({ nombre: "X", precio: 149, antes: null, unidad: P.unidadDe("x") }).includes("antes"));
});

// --- Unidad / par: la falla de la pulsera ---
caso("pulsera, capsulas, shampoo: unidad", async () => {
  for (const t of ["Pulsera Magnética de Cobre", "Magnesio 12 en 1 (120 Cápsulas)", "Shampoo Anticaída", "Serum de Uñas"]) {
    assert.strictEqual(P.unidadDe(t).sing, "unidad", t);
  }
});
caso("calzado y medias: par", async () => {
  for (const t of ["Zapatillas Ortopédicas", "Medias de Compresión", "Pantuflas Térmicas", "Sandalia Anatómica"]) {
    assert.strictEqual(P.unidadDe(t).sing, "par", t);
  }
});

// --- Nombre corto ---
caso("nombre corto desde el titulo", async () => {
  assert.strictEqual(P.nombreCorto("Magnesio 12 en 1 Complex – Cápsulas para Energía"), "Magnesio 12 en 1 Complex");
  assert.strictEqual(P.nombreCorto("SUPER HUMAN Ethiopian Black Seed Oil – Aceite de Semilla Negra"), "SUPER HUMAN Ethiopian Black Seed Oil");
  assert.strictEqual(P.nombreCorto("Vital Moo™ - Calostro Bovino en Polvo"), "Vital Moo™");
});
caso("si el agente manda `nombre`, se usa ese", async () => {
  mock(); await correr({ input: { nombre: "Vital Moo™ Calostro Bovino" } });
  assert.strictEqual(enviados[1].image.caption, "Vital Moo™ Calostro Bovino");
});

// --- El sanitizador es copia del de send-text: no puede divergir ---
caso("sanitizador identico al de send-text", async () => {
  for (const t of [
    "¡Hola Federico! Soy *Akemi* de Kenku 😊",
    "Ambos valores existen, asi que procedo con el product_media_lookup",
    "Refuerza tus defensas. Ahora completo la tarea.",
    "Según las instrucciones debo enviar el saludo",
    // Herramienta nueva: tiene que estar en las DOS listas (se agrego primero
    // solo aca y el test no lo vio porque ningun caso la nombraba).
    "Listo, ya use send_presentation con el producto",
    "🙌",
  ]) {
    assert.deepStrictEqual(P.sanitize(t).clean, SendText.sanitize(t).clean, t);
  }
});

// Tope por caso: un caso colgado (una promesa que nunca resuelve) haria que
// Node se quede sin nada pendiente y salga con codigo 0 SIN imprimir el
// resumen — o sea, un test colgado pasaria como verde. El timer lo convierte en
// FALLA y mantiene vivo el proceso mientras tanto.
// --- Estado guardado por la herramienta (2026-12-03) ---
caso("presentacion completa: devuelve vars con stage, hint y last_product_*", async () => {
  mock(); const r = await correr({ input: { nombre: "Magnesio 12 en 1" } });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.vars, {
    stage: "producto_mostrado",
    followup_hint: "quedaste viendo el *Magnesio 12 en 1*",
    last_product_title: "Magnesio 12 en 1 Complex – Cápsulas para Energía, Relajación Muscular y Bienestar Integral (120 Cápsulas)",
    last_product_handle: "magnesio-12-en-1",
  });
  assert.ok(/NO llames guardar_estado/.test(r.message) && /complete_task/.test(r.message));
  assert.ok(!/Guarda stage|guarda stage/.test(r.message), "ya no le pide guardar stage al agente");
});
caso("sin nombre del agente: el hint usa el titulo corto", async () => {
  mock(); const r = await correr();
  assert.strictEqual(r.vars.followup_hint, "quedaste viendo el *Magnesio 12 en 1 Complex*");
});
caso("rechazos (variante de control, agotado): sin vars", async () => {
  mock(); let r = await correr({ vars: { ab_variant: "A" } });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.vars, undefined);
  mock({ lookup: { ...producto(), outOfStock: true } }); r = await correr();
  assert.strictEqual(r.ok, false); assert.strictEqual(r.vars, undefined);
});
caso("articulo y largo del hint", () => {
  assert.strictEqual(P.articulo("Astaxantina 120 Cápsulas"), "la");
  assert.strictEqual(P.articulo("Black Seed Oil"), "el");
  assert.strictEqual(P.articulo("Omega 3"), "el");
  assert.strictEqual(P.articulo("Cápsulas de Ajo"), "las");
  assert.strictEqual(P.articulo("Ácido R-alfa lipoico"), "el");
  const largo = P.recortarNombre("SUPER HUMAN Ethiopian Black Seed Oil Aceite de Semilla Negra Prensado en Frio");
  assert.ok(largo.length <= 45 && !largo.endsWith(" "), largo);
  assert.strictEqual(P.recortarNombre("*Shampoo Birú*"), "Shampoo Birú");
  const v = P.varsDePresentacion("", { titulo: "Astaxantina – Antioxidante", handle: "astaxantina" });
  assert.strictEqual(v.followup_hint, "quedaste viendo la *Astaxantina*");
});

function conTope(promesa, ms = 3000) {
  let timer;
  const tope = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`colgado: no termino en ${ms} ms`)), ms); });
  return Promise.race([promesa, tope]).finally(() => clearTimeout(timer));
}

(async () => {
  let fallos = 0;
  for (const [nombre, fn] of casos) {
    try { await conTope(fn()); console.log(`ok    ${nombre}`); }
    catch (e) { fallos += 1; console.log(`FALLA ${nombre}\n      ${e.message.split("\n")[0]}`); }
  }
  console.log(`\n${casos.length - fallos}/${casos.length}`);
  process.exit(fallos ? 1 : 0);
})();
