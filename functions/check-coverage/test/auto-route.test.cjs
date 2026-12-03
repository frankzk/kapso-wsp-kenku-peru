#!/usr/bin/env node
// Decision auto-route del primer turno sin modelo.
// Correr: node functions/check-coverage/test/auto-route.test.cjs
const path = require("path");
const assert = require("assert");
require(path.join(__dirname, "..", "index.js"));
const { routeFollowup } = globalThis.__kenkuCheckCoverage;
const ruta = async (auto_present, edges = ["presentado", "agente"]) => JSON.parse(await (await routeFollowup({
  available_edges: edges, execution_context: { vars: { auto_present }, system: {} },
}, {})).text());
(async () => {
  let r = await ruta({ ok: true, auto: true, vars: {} });
  assert.strictEqual(r.next_edge, "presentado"); assert.strictEqual(r.reason, "presentacion_sin_modelo");
  r = await ruta(JSON.stringify({ ok: true, auto: true }));
  assert.strictEqual(r.next_edge, "presentado", "respuesta guardada como texto JSON");
  for (const v of [{ ok: false, auto: true, reason: "apagado" }, { ok: true }, { ok: true, auto: true, dryRun: true },
    { ok: false, auto: true, reason: "envio_parcial" }, undefined, null, "", "basura", 7]) {
    r = await ruta(v);
    assert.strictEqual(r.next_edge, "agente", JSON.stringify(v));
  }
  assert.strictEqual((await ruta({ ok: false, auto: true, reason: "apagado" })).reason, "apagado");
  console.log("ok    auto-route: solo una presentacion completa salta al agente\n\n1/1");
})().catch((e) => { console.log("FALLA", e.message); process.exit(1); });
