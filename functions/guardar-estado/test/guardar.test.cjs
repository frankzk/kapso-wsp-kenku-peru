#!/usr/bin/env node
// Correr: node functions/guardar-estado/test/guardar.test.cjs
const path = require("path");
const assert = require("assert");
require(path.join(__dirname, "..", "index.js"));
const { handler, guardarEstado } = globalThis.__kenkuGuardarEstado;

const casos = [];
const caso = (n, f) => casos.push([n, f]);

caso("las 4 variables en una llamada, con el envoltorio input de Kapso", () => {
  const r = guardarEstado({ input: {
    stage: "producto_mostrado",
    followup_hint: "quedaste viendo el *Black Seed Oil*",
    last_product_title: "SUPER HUMAN Ethiopian Black Seed Oil",
    last_product_handle: "super-human-ethiopian-black-seed-oil",
  } });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.vars, {
    stage: "producto_mostrado",
    followup_hint: "quedaste viendo el *Black Seed Oil*",
    last_product_title: "SUPER HUMAN Ethiopian Black Seed Oil",
    last_product_handle: "super-human-ethiopian-black-seed-oil",
  });
});
caso("solo stage + followup_hint: no toca last_product_*", () => {
  const r = guardarEstado({ input: { stage: "datos_envio", followup_hint: "solo faltan tus datos de envio" } });
  assert.deepStrictEqual(Object.keys(r.vars).sort(), ["followup_hint", "stage"]);
});
caso("sin envoltorio input tambien funciona", () => {
  const r = guardarEstado({ stage: "explorando", followup_hint: "quedaste por contarme que buscas" });
  assert.strictEqual(r.vars.stage, "explorando");
});
caso("etapas fuera de la lista pasan igual que con save_variable", () => {
  for (const s of ["postventa", "esperando_agencia", "comprar_despues"]) {
    assert.strictEqual(guardarEstado({ input: { stage: s } }).vars.stage, s);
  }
});
caso("vacios, null y espacios no se guardan; nada -> ok:false sin vars", () => {
  const r = guardarEstado({ input: { stage: "  ", followup_hint: null } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.vars, undefined);
  assert.strictEqual(guardarEstado({}).ok, false);
});
caso("limpia espacios, baja mayusculas de stage y corta largos", () => {
  const r = guardarEstado({ input: { stage: " Datos_Envio ", followup_hint: "a\n\n b   c", last_product_title: "x".repeat(500) } });
  assert.strictEqual(r.vars.stage, "datos_envio");
  assert.strictEqual(r.vars.followup_hint, "a b c");
  assert.strictEqual(r.vars.last_product_title.length, 200);
});
caso("handler responde JSON con vars", async () => {
  const req = new Request("https://x", { method: "POST", body: JSON.stringify({ input: { stage: "orden_creada" } }) });
  const body = await (await handler(req)).json();
  assert.deepStrictEqual(body, { ok: true, guardado: ["stage"], vars: { stage: "orden_creada" } });
});
caso("body invalido no revienta", async () => {
  const body = await (await handler(new Request("https://x", { method: "POST", body: "no json" }))).json();
  assert.strictEqual(body.ok, false);
});

(async () => {
  let fallos = 0;
  for (const [n, f] of casos) {
    try { await f(); console.log(`ok    ${n}`); } catch (e) { fallos += 1; console.log(`FALLA ${n}\n      ${e.message}`); }
  }
  console.log(`\n${casos.length - fallos}/${casos.length}`);
  process.exit(fallos ? 1 : 0);
})();
