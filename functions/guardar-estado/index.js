// guardar-estado: guarda en UNA llamada las variables de estado que el agente
// antes guardaba de a una con save_variable (stage, followup_hint,
// last_product_title, last_product_handle).
//
// Por que existe (2026-11-28): Kapso obliga a una herramienta por llamada al
// modelo, y cada llamada reenvia ~26.000 tokens. Guardar esas 4 variables por
// separado eran 4 llamadas; save_variable era el 45% de todas las llamadas a
// herramientas del agente (23-26 nov). Esta funcion las devuelve en `vars`, que
// Kapso aplica al flujo apenas responde (verificado con agendar_retoma), asi que
// los seguimientos leen vars.stage y vars.followup_hint igual que antes.
//
// Semantica identica a save_variable: no valida la lista de etapas (el agente
// usa algunas fuera de la lista del prompt y check-coverage las lee por
// subcadena); solo limpia tipos y largos. No llama a ninguna API.

const LIMITES = {
  stage: 60,
  followup_hint: 300,
  last_product_title: 200,
  last_product_handle: 200,
};

async function handler(request) {
  let payload = {};
  try {
    payload = await request.json();
  } catch {
    payload = {};
  }
  return json(guardarEstado(payload));
}

function guardarEstado(payload) {
  const input = unwrapInput(payload);
  const vars = {};
  for (const [nombre, max] of Object.entries(LIMITES)) {
    const valor = limpiar(input[nombre], max);
    if (valor !== null) vars[nombre] = nombre === "stage" ? valor.toLowerCase() : valor;
  }
  if (!Object.keys(vars).length) {
    return {
      ok: false,
      message: "No llego ningun valor. Pasa stage y followup_hint (y last_product_title/last_product_handle si presentaste un producto) dentro de input.",
    };
  }
  return { ok: true, guardado: Object.keys(vars), vars };
}

function unwrapInput(payload) {
  if (payload && typeof payload.input === "object" && payload.input !== null) return payload.input;
  return payload || {};
}

function limpiar(valor, max) {
  if (valor === undefined || valor === null) return null;
  const texto = String(valor).replace(/\s+/g, " ").trim();
  if (!texto) return null;
  return texto.slice(0, max);
}

function json(body) {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

globalThis.__kenkuGuardarEstado = { handler, guardarEstado, LIMITES };
