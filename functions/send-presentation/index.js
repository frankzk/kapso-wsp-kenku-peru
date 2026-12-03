// send-presentation: manda la presentacion completa de un producto en UNA sola
// llamada del agente.
//
// Por que existe (COSTOS.md): la presentacion es la misma secuencia para todos
// los productos — saludo, fotos, video, beneficio, precio, testimonio, botones —
// y el agente la ejecutaba mensaje por mensaje, con un `pause` entre cada uno.
// Cada envio y cada pausa es una iteracion del modelo con el prompt entero
// adentro (~22.000 tokens): ~18 llamadas para mandar una plantilla. Aca se
// hacen los envios y las pausas en codigo, y el modelo solo escribe las dos
// lineas que si necesitan criterio: el saludo y el beneficio.
//
// PRINCIPIO: la funcion solo cubre el caso limpio. Ante cualquier duda
// (producto ambiguo, agotado, precio que cambia segun la variante, lead de la
// variante de control) NO manda nada y devuelve ok:false, y el agente presenta
// a mano como siempre. Nunca adivina.
//
// Es la variante "D" del A/B (ver customer-lookup / abVariant). Si el lead no
// es "D" (ni "K", abajo) la funcion se niega por codigo, asi la separacion del
// experimento no depende de que el modelo lea bien una variable.
//
// PRUEBA T11 (brazo "K", ficha compacta de 2 mensajes; PRUEBAS_AB_MIREVA.md):
// a un lead K que viene de anuncio se le manda el MISMO contenido que a D en 2
// mensajes: (1) la foto principal con saludo + beneficio + precio en el pie, y
// (2) los botones con el testimonio de cabecera, la escalera de promos y la
// misma pregunta final. Sin antes/despues ni video. El agente llama igual que en
// D (una vez); el formato lo decide esta funcion leyendo ab_variant. Un K sin
// anuncio recibe la compacta de siempre, igual que D.

// Fuentes de verdad: se INVOCAN las mismas funciones que usa el agente en vez
// de reimplementarlas, para que el precio y las fotos sean exactamente los
// mismos que veria en el camino manual. El precio de shopify-product-lookup sale
// del mismo catalogo publico que usa quote-order para cotizar.
const PRODUCT_LOOKUP_FN = "21cd24f1-ed57-4303-988c-043bf4bc8069";
const MEDIA_LOOKUP_FN = "d4e6365e-4736-4e92-872a-259adb6634f2";
const CHECK_COVERAGE_FN = "05a6107d-6488-4bb3-8088-9f2fce140b5e";
const KAPSO = "https://api.kapso.ai";

// D = presentacion por esta funcion (al 100% desde el 2026-10-25). K = la ficha
// compacta de la prueba T11 (customer-lookup la asigna solo si PRUEBA_K_ACTIVA).
const VARIANTES_TRATAMIENTO = new Set(["D", "K"]);
const VARIANTE_FICHA = "K";

// Limites de Meta: pie de imagen y cuerpo de botones, 1.024 caracteres.
const MAX_CAPTION = 1024;

// Igual que quote-order (FREE_SHIPPING_THRESHOLD, comparacion estricta).
const FREE_SHIPPING_THRESHOLD = 40;

// TIEMPOS. Kapso corta el invoke a los 30 s y le devuelve 500 al agente aunque
// la funcion siga corriendo. Medido el 2026-09-26: una presentacion de 8
// mensajes con pausas de 2-4 s tardo 37 s; llegaron los 8, en orden, y el invoke
// devolvio 500 a los 30,4 s. En produccion ese 500 hace que el agente reintente
// o presente a mano: el cliente recibe la presentacion DOS veces.
//
// Diseño: primero lo que decide si se puede presentar (guardas y lookups) y el
// saludo, que prueba que el canal funciona (ventana de 24 h, destinatario). El
// resto va en segundo plano si el runtime da `waitUntil`, y si no, dentro del
// mismo invoke.
//
// Y el runtime de Kapso NO lo da: medido el 2026-09-26, la funcion corrio por el
// camino sincrono (enCurso:false) y volvio en 17,4 s con los 8 mensajes
// entregados. Por eso el tope se cuenta desde que EMPIEZA el invoke y no desde
// el saludo: si los lookups vienen lentos (el catalogo en frio pagina hasta 20
// veces) no se pueden sumar 22 s de envios encima y pasarse de 30. Deja 5 s de
// margen. Si el runtime algun dia da `waitUntil`, el mismo tope lo mantiene
// seguro igual.
const PRESUPUESTO_TOTAL_MS = 25000;
// Lo que tarda un envio en volver de Meta. Medido: ~1,5-2 s.
const LATENCIA_ENVIO_MS = 1700;

// Ritmo entre mensajes. Esperar no cuesta tokens: lo que costaba era despertar
// al modelo para esperar. El hueco ademas evita que un texto llegue antes que la
// imagen que se mando primero (cada envio se espera antes de mandar el
// siguiente). Mas corto que los 2-4 s del `pause` del prompt por el tope de
// arriba: con latencia normal (7 envios x 1,7 s = 11,9 s) estas pausas suman
// ~9,5 s y entran en los 22 s sin recorte, ~2,9 s entre mensaje y mensaje. Si
// Meta viene lenta, el tope las achica.
const PAUSA_MIN_MS = 1000;
const PAUSA_MAX_MS = 1500;
// El video tarda mas en procesarse del lado de Meta.
const PAUSA_TRAS_VIDEO_MS = 2000;

const deps = {
  dormir: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  azar: () => Math.random(),
  ahora: () => Date.now(),
};

async function handler(request, env = globalThis, execCtx = null) {
  return handleRequest(request, env, execCtx);
}

if (typeof addEventListener === "function") {
  addEventListener("fetch", (event) => {
    event.respondWith(handleRequest(event.request, globalThis, event));
  });
}

async function handleRequest(request, env = globalThis, execCtx = null) {
  const inicio = deps.ahora();
  const limite = inicio + PRESUPUESTO_TOTAL_MS;
  const payload = await readJson(request);
  const input = isPlainObject(payload.input) ? payload.input : payload;
  const ctx = contexto(payload, input, env);

  // --- Guardas: todo lo que no sea el caso limpio vuelve al camino manual ---

  const variante = String(ctx.vars.ab_variant || "").trim().toUpperCase();
  ctx.variante = variante;
  if (!VARIANTES_TRATAMIENTO.has(variante)) {
    return rechazo("variante_control",
      "Este cliente es de la variante de control: NO uses esta herramienta. Presenta a mano como siempre (PRESENTACION DE PRODUCTO).");
  }
  if (!ctx.apiKey || !ctx.phoneNumberId || !(ctx.to || ctx.bsuid)) {
    return rechazo("sin_contexto", "No pude identificar el chat. Presenta a mano como siempre (PRESENTACION DE PRODUCTO).");
  }

  const producto = String(input.product || input.handle || input.producto || "").trim();
  if (!producto) {
    return rechazo("sin_producto", "Falta `product` (el handle de shopify_product_lookup). Presenta a mano como siempre.");
  }

  const saludo = sanitize(input.saludo || input.greeting || "").clean;
  const beneficio = sanitize(input.beneficio || input.benefit || "").clean;
  if (!saludo || !beneficio) {
    return rechazo("faltan_textos",
      "Faltan `saludo` y/o `beneficio` (o eran narracion interna). Vuelve a llamar con las dos lineas escritas para el cliente.");
  }
  // El beneficio va ANTES del precio a proposito: si trae precio, promo o link
  // arruina la secuencia.
  if (/S\/\s?\d|https?:\/\/|3x2|5x3/i.test(beneficio)) {
    return rechazo("beneficio_con_precio",
      "El `beneficio` no puede traer precio, promos ni links: es una linea sobre el RESULTADO para el cliente. Reescribela y vuelve a llamar.");
  }

  // El boton de la web (desde 2026-10-30) ya trae "Soy de Region / Provincia /
  // Distrito": con la zona conocida no se pregunta Lima/provincia; se consulta la
  // cobertura junto con los lookups y la presentacion cierra pidiendo la promo.
  const zona = parseUbicacion(input.ubicacion ?? input.zona);
  const [lookup, medios, coberturaRaw] = await Promise.all([
    invocar(PRODUCT_LOOKUP_FN, { product: producto, message: producto }, ctx.apiKey),
    invocar(MEDIA_LOOKUP_FN, { product: producto, presentation: true, includeVideo: true }, ctx.apiKey),
    zona ? invocar(CHECK_COVERAGE_FN, { region: zona.region, province: zona.provincia, district: zona.distrito }, ctx.apiKey) : null,
  ]);
  const cobertura = zona ? leerCobertura(coberturaRaw) : null;

  const precio = precioUnico(lookup);
  if (!precio.ok) return rechazo(precio.reason, precio.message);

  const titulo = String(lookup.product.title || "").trim();
  const nombre = sanitize(input.nombre || input.name || "").clean || nombreCorto(titulo);
  const unidad = unidadDe(titulo);
  const media = Array.isArray(medios?.media) ? medios.media : [];

  // Conversacion que Meta cobra (no vino de un anuncio): la misma presentacion
  // en menos mensajes. Ver conversacionPaga.
  const compacta = conversacionPaga(ctx.vars);
  // La ficha K solo existe para leads de anuncio; sin anuncio, compacta de siempre.
  const ficha = variante === VARIANTE_FICHA && !compacta;
  const pasos = armarSecuencia({
    variante,
    compacta,
    saludo,
    beneficio,
    nombre,
    media,
    precio: precio.precio,
    antes: precio.antes,
    unidad,
    knownAddress: String(ctx.vars.known_address || "").trim(),
    zona,
    cobertura,
  });

  // Si los lookups ya se comieron el tiempo, no se arranca: no hay que dejar
  // una presentacion a medias ni arriesgar el corte de los 30 s. Como todavia no
  // salio nada, el agente puede presentar a mano sin duplicar.
  // `critico` marca la foto de la ficha K: lleva el precio, no es material opcional.
  const criticos = pasos.filter((p) => p.tipo === "text" || p.tipo === "buttons" || p.critico).length;
  if (limite - deps.ahora() < criticos * LATENCIA_ENVIO_MS * 1.5) {
    await registrar(env, ctx, "sin_tiempo");
    return rechazo("sin_tiempo", "No se envio nada (el catalogo tardo demasiado). Presenta a mano como siempre (PRESENTACION DE PRODUCTO).");
  }

  // --- Fase 1: el saludo. Prueba que el canal funciona. ---

  const primero = await enviar(pasos[0], ctx);
  if (!primero.ok) {
    await registrar(env, ctx, "fallo_inicial");
    return json({
      ok: false,
      reason: "envio_fallido",
      fallo: { paso: pasos[0].paso, error: primero.error },
      message: "No se envio nada. Presenta a mano como siempre (PRESENTACION DE PRODUCTO).",
    });
  }

  // --- Fase 2, en segundo plano: el resto, con tope de tiempo. ---

  const resto = enviarResto(pasos, ctx, env, primero.ms, limite, primero.respaldo ? [pasos[0].paso] : []);
  const producto_ = { handle: lookup.product.handle, titulo, precio: precio.precio };

  if (execCtx && typeof execCtx.waitUntil === "function") {
    execCtx.waitUntil(resto);
    return json({
      ok: true,
      sent: true,
      enCurso: true,
      producto: producto_,
      compacta,
      pasos: pasos.map((p) => p.paso),
      ...(ficha ? { variante } : {}),
      message: (ficha
        ? "Presentacion en curso: la ficha (foto con saludo, beneficio y precio) ya salio y las promociones con la"
          + " pregunta final con botones se estan enviando solo en los proximos segundos. Esta variante NO lleva video"
          + " ni foto de antes/despues a proposito: no los mandes."
        : "Presentacion en curso: el saludo ya salio y el resto (fotos, video, beneficio, precio, testimonio"
          + " y la pregunta final con botones) se esta enviando solo en los proximos segundos.")
        + " NO mandes nada mas"
        + " en este turno ni repitas nada de eso." + AVISO_ESTADO_GUARDADO
        + notaZona(zona, cobertura),
      zona: zona || undefined,
      cobertura: cobertura || undefined,
      vars: varsDePresentacion(nombre, producto_),
    });
  }

  // Sin waitUntil (tests, u otro runtime) se espera todo antes de responder.
  const r = await resto;
  return json({
    ok: r.ok,
    sent: true,
    enCurso: false,
    producto: producto_,
    compacta,
    ...(ficha ? { variante } : {}),
    ...r,
    duracionTotalMs: deps.ahora() - inicio,
    // Solo si salio COMPLETA: con envio parcial el agente termina a mano y guarda el.
    ...(r.ok ? { vars: varsDePresentacion(nombre, producto_) } : {}),
    message: r.ok
      ? (ficha ? "Presentacion enviada completa en 2 mensajes (ficha con foto y precio + promociones con la pregunta"
        + " final con botones); esta variante NO lleva video ni antes/despues a proposito. NO repitas nada de eso."
        : "Presentacion enviada completa, incluida la pregunta final con botones. NO repitas nada de eso.")
        + AVISO_ESTADO_GUARDADO + notaZona(zona, cobertura)
      : `Se enviaron ${r.enviados.join(", ")} y fallo "${r.fallo.paso}". Manda a mano SOLO lo que falta (campo pendientes), en ese orden, y sigue normal. No repitas lo que ya se envio.`,
  });
}

// Envia pasos[1..] en orden. Una foto o un video que falla se SALTA (el
// material ya era opcional: "omite sin avisar"); un texto o los botones que
// fallan CORTAN, porque sin precio o sin pregunta final la presentacion no
// sirve y algo esta roto de fondo.
async function enviarResto(pasos, ctx, env, latenciaSaludo, limite, respaldos = []) {
  const inicio = deps.ahora();
  const enviados = [pasos[0].paso];
  const omitidos = [];
  // Pasos de la ficha K que salieron como texto porque Meta rechazo la foto o los
  // botones (ver `respaldo`). D nunca los tiene.
  const conRespaldo = () => (respaldos.length ? { respaldoTexto: respaldos } : {});
  // La latencia se estima con la OBSERVADA (arranca con la del saludo), no con
  // una constante: si Meta viene lenta hoy, las pausas tienen que achicarse
  // desde el primer mensaje y no recien cuando ya no queda tiempo.
  const latencias = Number.isFinite(latenciaSaludo) && latenciaSaludo > 0 ? [latenciaSaludo] : [];
  const latencia = () => (latencias.length
    ? Math.max(LATENCIA_ENVIO_MS, latencias.reduce((a, b) => a + b, 0) / latencias.length)
    : LATENCIA_ENVIO_MS);
  for (let i = 1; i < pasos.length; i += 1) {
    const paso = pasos[i];
    const previo = pasos[i - 1];
    const nominal = previo.tipo === "video" ? PAUSA_TRAS_VIDEO_MS : pausa();
    const quedan = pasos.length - i;
    // La pausa puede ser completa mientras a los pasos que siguen les quede al
    // menos su pausa minima; si no alcanza, se achica hasta cero.
    const holgura = limite - deps.ahora() - quedan * latencia() - (quedan - 1) * PAUSA_MIN_MS;
    await deps.dormir(Math.max(0, Math.min(nominal, Math.floor(holgura))));

    // Si ya no alcanza el tiempo para todo, se sacrifica primero lo opcional
    // (fotos, video, testimonio) y NUNCA el precio ni la pregunta final: sin la
    // pregunta con botones la presentacion no pide nada y el lead se enfria.
    const esMedia = paso.tipo === "image" || paso.tipo === "video";
    const criticosRestantes = pasos.slice(i).filter((p) => p.tipo === "text" || p.tipo === "buttons").length;
    if (esMedia && limite - deps.ahora() < (criticosRestantes + 1) * latencia()) {
      omitidos.push(paso.paso);
      continue;
    }

    const res = await enviar(paso, ctx);
    if (Number.isFinite(res.ms)) latencias.push(res.ms);
    if (res.respaldo) respaldos.push(paso.paso);
    if (res.ok) { enviados.push(paso.paso); continue; }
    if (paso.tipo === "image" || paso.tipo === "video") { omitidos.push(paso.paso); continue; }

    await registrar(env, ctx, "parcial");
    return {
      ok: false,
      reason: "envio_parcial",
      enviados,
      omitidos,
      ...conRespaldo(),
      fallo: { paso: paso.paso, error: res.error },
      pendientes: pasos.slice(i).map(describir),
      duracionMs: deps.ahora() - inicio,
    };
  }
  await registrar(env, ctx, omitidos.length ? "completa_sin_media" : "completa");
  return { ok: true, enviados, omitidos, ...conRespaldo(), duracionMs: deps.ahora() - inicio };
}

// ---------------------------------------------------------------------------
// Armado de la secuencia. Es el orden de PRESENTACION DE PRODUCTO del prompt:
// Msg 1 saludo, 2 principal, 3 antes/despues, 5 video, 5b beneficio, 6 precio,
// 7 testimonio, 8 botones. Los pasos de media se omiten sin avisar si no hay
// material; los de texto van siempre.
// ---------------------------------------------------------------------------

function armarSecuencia({ variante = "D", compacta = false, saludo, beneficio, nombre, media, precio, antes, unidad, knownAddress, zona = null, cobertura = null }) {
  const porRol = (rol) => media.find((m) => m && m.role === rol && (m.url || m.mediaUrl));
  const url = (m) => m.url || m.mediaUrl;
  const pasos = [];
  const principal = porRol("principal");
  const testimonio = porRol("testimonio");
  const pregunta = zona
    ? preguntaPromo({ zona, cobertura, precio, unidad })
    : knownAddress
    ? { texto: `¿Te lo enviamos a ${knownAddress}, como la vez pasada? 😊`, botones: ["Si, la misma", "Cambiar direccion"] }
    : { texto: "Por cierto 😊, ¿te encuentras en *Lima* o en *provincia*?", botones: ["Lima", "Provincia"] };

  if (variante === VARIANTE_FICHA && !compacta) {
    return secuenciaFicha({ saludo, beneficio, nombre, precio, antes, unidad, zona, cobertura, pregunta, principal, testimonio, url });
  }

  if (compacta) {
    // El MISMO contenido, sin sacar nada, en menos mensajes: saludo y beneficio
    // van al pie de la foto principal, y el testimonio como imagen de cabecera
    // de la pregunta final. Una presentacion completa pasa de 8 mensajes a 5.
    const intro = `${saludo}\n\n${beneficio}`;
    pasos.push(principal
      ? { paso: "foto_con_saludo", tipo: "image", body: { link: url(principal), caption: intro } }
      : { paso: "saludo_beneficio", tipo: "text", body: { body: intro } });
    const antesDespuesC = porRol("antes_despues");
    if (antesDespuesC) pasos.push({ paso: "foto_antes_despues", tipo: "image", body: { link: url(antesDespuesC) } });
    const videoC = porRol("video");
    if (videoC) pasos.push({ paso: "video", tipo: "video", body: { link: url(videoC), caption: `Mira este video corto del *${nombre}* 🎬` } });
    pasos.push({ paso: "precio", tipo: "text", body: { body: lineaPrecio({ nombre, precio, antes, unidad, zona, cobertura }) } });
    const sinCabecera = botones(pregunta.texto, pregunta.botones);
    pasos.push(testimonio
      ? {
        paso: "pregunta_final",
        tipo: "buttons",
        body: { ...botones(`Lo que dicen nuestros clientes 💬\n\n${pregunta.texto}`, pregunta.botones), header: { type: "image", image: { link: url(testimonio) } } },
        // Si Meta rechaza la cabecera, la pregunta sale igual sin el testimonio.
        sinCabecera,
      }
      : { paso: "pregunta_final", tipo: "buttons", body: sinCabecera });
    return pasos;
  }

  pasos.push({ paso: "saludo", tipo: "text", body: { body: saludo } });

  if (principal) pasos.push({ paso: "foto_principal", tipo: "image", body: { link: url(principal), caption: nombre } });

  const antesDespues = porRol("antes_despues");
  if (antesDespues) pasos.push({ paso: "foto_antes_despues", tipo: "image", body: { link: url(antesDespues) } });

  const video = porRol("video");
  if (video) pasos.push({ paso: "video", tipo: "video", body: { link: url(video), caption: `Mira este video corto del *${nombre}* 🎬` } });

  pasos.push({ paso: "beneficio", tipo: "text", body: { body: beneficio } });
  pasos.push({ paso: "precio", tipo: "text", body: { body: lineaPrecio({ nombre, precio, antes, unidad, zona, cobertura }) } });

  if (testimonio) pasos.push({ paso: "testimonio", tipo: "image", body: { link: url(testimonio), caption: "Lo que dicen nuestros clientes 💬" } });

  pasos.push({ paso: "pregunta_final", tipo: "buttons", body: botones(pregunta.texto, pregunta.botones) });

  return pasos;
}

// Brazo K de la prueba T11: el contenido de D, en el mismo orden, en 2 mensajes.
//   1. foto principal; pie = saludo + beneficio + la primera linea del precio
//      (precio, envio gratis, pago al recibir, garantia). Sin la escalera: en un
//      pie largo WhatsApp la esconderia tras "Leer mas" (riesgo de la ficha).
//   2. botones; cabecera = testimonio (si hay), cuerpo = la escalera de promos,
//      la linea de envio de la zona (si vino del boton de la web) y la MISMA
//      pregunta final que D, con los mismos botones.
// Sin antes/despues ni video. Respaldos: sin foto principal, el pie va como
// texto; si Meta rechaza la foto, se reintenta como texto; si rechaza la
// cabecera, botones sin ella (igual que la compacta); y si rechaza los botones,
// la pregunta sale como texto. Nunca se queda sin precio ni sin pregunta.
function secuenciaFicha({ saludo, beneficio, nombre, precio, antes, unidad, zona, cobertura, pregunta, principal, testimonio, url }) {
  const { cabeza, envio, escalera } = partesPrecio({ nombre, precio, antes, unidad, zona, cobertura });
  const pie = pieFicha(saludo, beneficio, cabeza);
  const pasos = [principal
    ? { paso: "ficha", tipo: "image", critico: true, body: { link: url(principal), caption: pie }, respaldo: { tipo: "text", body: { body: pie } } }
    : { paso: "ficha", tipo: "text", body: { body: pie } }];

  const cuerpo = [escalera, ...(envio ? [envio] : []), pregunta.texto].join("\n\n");
  const sinCabecera = botones(cuerpo, pregunta.botones);
  const respaldo = { tipo: "text", body: { body: cuerpo } };
  pasos.push(testimonio
    ? { paso: "pregunta_final", tipo: "buttons", body: { ...sinCabecera, header: { type: "image", image: { link: url(testimonio) } } }, sinCabecera, respaldo }
    : { paso: "pregunta_final", tipo: "buttons", body: sinCabecera, respaldo });
  return pasos;
}

// Pie de la foto de la ficha, dentro de los 1.024 de Meta. Con los topes del
// prompt (saludo <=350, beneficio <=400) siempre entra; si el modelo se pasa, se
// recorta el saludo/beneficio y NUNCA la linea del precio. Se mide en unidades
// UTF-16 (.length), que es >= a los caracteres que cuenta Meta: queda del lado seguro.
function pieFicha(saludo, beneficio, cabeza) {
  const intro = `${saludo}\n\n${beneficio}`;
  const completo = `${intro}\n\n${cabeza}`;
  if (completo.length <= MAX_CAPTION) return completo;
  const lugar = MAX_CAPTION - cabeza.length - 2 - 1; // "\n\n" + "…"
  const letras = Array.from(intro);
  while (letras.length && letras.join("").length > lugar) letras.pop();
  return `${letras.join("").trimEnd()}…\n\n${cabeza}`;
}

// Desde el 2026-10-01 Meta cobra cada mensaje de servicio (US$0,03). Las
// conversaciones que vienen de un anuncio (click-to-WhatsApp) estan en la
// ventana gratuita de 72 h y no pagan; esas siguen con la secuencia de siempre.
// customer-lookup deja las ad_referral_* cuando el lead entro por un anuncio.
// Medido 22-28 sep: ~17% de las que Meta marco gratis no traian la variable;
// esas reciben la compacta sin ahorro, pero sin perder contenido.
function conversacionPaga(vars) {
  return !["ad_referral_ad_id", "ad_referral_headline", "ad_referral_product_handle", "ad_referral_source_url"]
    .some((k) => String(vars?.[k] ?? "").trim());
}

// Msg 6 del prompt. El ladder es el mismo que calcula quote-order: 3 unidades
// pagan 2, 5 pagan 3 (ver countFreeUnits).
function lineaPrecio({ nombre, precio, antes, unidad, zona = null, cobertura = null }) {
  const { cabeza, envio, escalera } = partesPrecio({ nombre, precio, antes, unidad, zona, cobertura });
  return [cabeza, ...(envio ? ["", envio] : []), "", escalera].join("\n");
}

// Las tres piezas del mensaje del precio por separado: D las junta en un texto
// (lineaPrecio) y la ficha K las reparte entre el pie de la foto y los botones.
function partesPrecio({ nombre, precio, antes, unidad, zona = null, cobertura = null }) {
  let cabeza = `*${nombre}* queda en *${soles(precio)}* por ${unidad.sing}`;
  if (antes && antes > precio) cabeza += ` (antes *${soles(antes)}*)`;
  if (precio > FREE_SHIPPING_THRESHOLD) cabeza += " con *envío gratis* 📦";
  // Con la zona y su cobertura conocidas, la forma de pago va dicha aca mismo
  // (contraentrega o adelanto por agencia) y la pregunta final solo pide la promo.
  // Sin cobertura confirmada se mantiene la frase general.
  const envio = zona && cobertura ? lineaEnvio(zona, cobertura) : "";
  if (envio) cabeza += " y *garantía de 30 días* 🛡️ 😊.";
  else cabeza += ", en la mayoría de zonas *pagas al recibir* y con *garantía de 30 días* 🛡️ 😊.";
  const escalera = [
    "🔥 Promociones disponibles:",
    `• 1 ${unidad.sing}: *${soles(precio)}*`,
    `• 3x2: Lleva 3 ${unidad.plur} por *${soles(precio * 2)}* (pagas solo 2)`,
    `• 5x3: Lleva 5 ${unidad.plur} por *${soles(precio * 3)}* (pagas solo 3)`,
  ].join("\n");
  return { cabeza, envio, escalera };
}

// "Soy de La Libertad / Sánchez Carrión / Huamachuco." (texto del boton de la
// web) o un objeto {region, provincia, distrito}. Sin las tres partes no hay zona:
// mejor preguntar Lima/provincia que adivinar.
function parseUbicacion(valor) {
  if (!valor) return null;
  let partes;
  if (isPlainObject(valor)) {
    partes = [valor.region || valor.departamento, valor.provincia || valor.province, valor.distrito || valor.district];
  } else {
    const texto = String(valor).replace(/https?:\/\/\S+/g, "").replace(/^.*\bsoy de\s+/i, "");
    partes = texto.split("/");
  }
  partes = partes.map((p) => String(p || "").replace(/[.\s]+$/, "").trim());
  if (partes.length !== 3 || partes.some((p) => !p || p.length > 60)) return null;
  const [region, provincia, distrito] = partes;
  return { region, provincia, distrito };
}

// La respuesta de check-coverage, reducida a lo que decide el mensaje. Si la
// consulta fallo, null: se pregunta la promo sin prometer forma de pago.
function leerCobertura(res) {
  if (!res || typeof res.cashOnDelivery !== "boolean") return null;
  if (res.cashOnDelivery) return { cod: true };
  return { cod: false, courier: String(res.courier || "Shalom"), adelanto: Number(res.advanceAmount) || 0 };
}

function lineaEnvio(zona, cobertura) {
  const lugar = `*${zona.distrito}*`;
  if (cobertura.cod) return `🏠 A ${lugar} te lo llevamos a tu puerta y *pagas al recibir*.`;
  const adelanto = cobertura.adelanto > 0
    ? `separas tu pedido con un adelanto de *${soles(cobertura.adelanto)}* (se descuenta del total) y el saldo lo pagas al recoger`
    : "lo pagas al recoger";
  return `📦 A ${lugar} lo enviamos por agencia *${cobertura.courier}*: ${adelanto}.`;
}

// La forma de pago ya va en el mensaje del precio; aca solo se pide la promo. Si
// la cobertura no se pudo confirmar, se nombra la zona para que no parezca que se
// ignoro lo que dijo el cliente.
function preguntaPromo({ zona, cobertura, precio, unidad }) {
  const texto = cobertura ? "¿Qué promoción prefieres? 😊" : `¿Qué promoción prefieres para tu envío a *${zona.distrito}*? 😊`;
  return {
    texto,
    botones: [`1 ${unidad.sing} (${soles(precio)})`, `3x2 (${soles(precio * 2)})`, `5x3 (${soles(precio * 3)})`],
  };
}

function notaZona(zona, cobertura) {
  if (!zona) return "";
  const modo = cobertura ? (cobertura.cod ? "contraentrega" : `agencia ${cobertura.courier}, adelanto S/${cobertura.adelanto}`) : "cobertura no confirmada";
  return ` La zona ya vino en el mensaje (${zona.region} / ${zona.provincia} / ${zona.distrito}; ${modo}) y la pregunta`
    + " final ya pidio la promo: guarda region, provincia y distrito con save_order_state. NO preguntes Lima/provincia ni el distrito.";
}

function botones(bodyText, titulos) {
  return {
    type: "button",
    body: { text: bodyText.slice(0, 1024) },
    action: {
      buttons: titulos.map((t, i) => ({ type: "reply", reply: { id: `btn_${i + 1}`, title: t.slice(0, 20) } })),
    },
  };
}

// "par" SOLO para calzado y medias; todo lo demas es "unidad". Es la regla del
// prompt, y la falla que la origino (el bot ofrecio "1 par" de una pulsera) es
// justo el tipo de error que el codigo no comete. Se mira el titulo porque en
// este catalogo `productType` viene vacio.
const PAR_RE = /\b(zapatillas?|zapatos?|sandalias?|botas?|botines?|pantuflas?|medias?|calcetines?)\b/i;

function unidadDe(titulo) {
  return PAR_RE.test(sinTildes(titulo))
    ? { sing: "par", plur: "pares" }
    : { sing: "unidad", plur: "unidades" };
}

// "Magnesio 12 en 1 Complex – Capsulas para..." -> "Magnesio 12 en 1 Complex".
// Solo se usa si el agente no manda `nombre`.
// ESTADO GUARDADO POR LA HERRAMIENTA (2026-12-03). Kapso aplica al flujo las
// `vars` que devuelve una funcion (verificado con agendar_retoma y
// guardar-estado), asi que tras una presentacion completa el agente ya no gasta
// una llamada al modelo en guardar_estado: en 295 de 295 presentaciones medidas
// guardaba exactamente esto (stage producto_mostrado, el hint del producto y
// last_product_*). El primer turno es el 75% del gasto de IA.
const AVISO_ESTADO_GUARDADO = " El estado (stage, followup_hint, last_product_title y last_product_handle) YA quedo"
  + " guardado por esta herramienta: NO llames guardar_estado. Llama complete_task.";

function varsDePresentacion(nombre, producto) {
  const corto = recortarNombre(nombre || nombreCorto(producto.titulo));
  return {
    stage: "producto_mostrado",
    followup_hint: `quedaste viendo ${articulo(corto)} *${corto}*`,
    last_product_title: String(producto.titulo || "").slice(0, 200),
    last_product_handle: String(producto.handle || "").slice(0, 200),
  };
}

// El hint va en los seguimientos ("{hint} — ¿te quedó alguna duda?"): corto.
function recortarNombre(nombre) {
  const t = String(nombre || "").replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();
  if (t.length <= 45) return t;
  const corte = t.slice(0, 45);
  const espacio = corte.lastIndexOf(" ");
  return (espacio >= 20 ? corte.slice(0, espacio) : corte).trim();
}

const MASCULINOS_EN_A = new Set(["omega", "alfa", "alpha", "ultra", "mega", "extra", "magma", "aroma", "pijama", "sofa", "sistema"]);

function articulo(nombre) {
  const primera = String(nombre || "").trim().split(/\s+/)[0].toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");
  if (primera.endsWith("as") && primera.length > 4) return "las";
  if (primera.endsWith("a") && !MASCULINOS_EN_A.has(primera)) return "la";
  return "el";
}

function nombreCorto(titulo) {
  const t = String(titulo || "").trim();
  const corte = t.split(/\s[–—-]\s/)[0].trim();
  return (corte.length >= 4 ? corte : t).slice(0, 80);
}

// El precio tiene que ser UNO. Si las variantes disponibles tienen precios
// distintos, "queda en S/ X" seria mentira para alguna: se deja al agente.
function precioUnico(lookup) {
  if (!lookup || lookup.found !== true || !lookup.product) {
    return { ok: false, reason: "producto_no_encontrado", message: "No encontre el producto. Presenta a mano como siempre (PRESENTACION DE PRODUCTO)." };
  }
  if (lookup.reliableMatch === false) {
    return { ok: false, reason: "producto_ambiguo", message: "La busqueda no es inequivoca. Resuelve el producto con shopify_product_lookup y presenta a mano." };
  }
  if (lookup.outOfStock) {
    return { ok: false, reason: "agotado", message: "El producto esta agotado: aplica las reglas de STOCK del prompt. NO lo presentes." };
  }
  const disponibles = (lookup.product.variants || []).filter((v) => v && v.availableForSale !== false && Number.isFinite(Number(v.price)));
  if (!disponibles.length) {
    return { ok: false, reason: "sin_precio", message: "No hay precio disponible. Presenta a mano como siempre." };
  }
  const precios = [...new Set(disponibles.map((v) => Number(v.price)))];
  if (precios.length > 1) {
    return { ok: false, reason: "precio_variable", message: "El precio cambia segun la variante. Presenta a mano como siempre (PRESENTACION DE PRODUCTO)." };
  }
  const antesSet = [...new Set(disponibles.map((v) => Number(v.compareAtPrice)).filter((n) => Number.isFinite(n) && n > 0))];
  return { ok: true, precio: precios[0], antes: antesSet.length === 1 ? antesSet[0] : null };
}

function soles(n) {
  const v = Math.round(Number(n) * 100) / 100;
  return `S/ ${Number.isInteger(v) ? String(v) : v.toFixed(2)}`;
}

function pausa() {
  return Math.round(PAUSA_MIN_MS + deps.azar() * (PAUSA_MAX_MS - PAUSA_MIN_MS));
}

function describir(p) {
  if (p.tipo === "text") return { paso: p.paso, tipo: "texto", texto: p.body.body };
  if (p.tipo === "buttons") {
    return {
      paso: p.paso,
      tipo: "botones",
      bodyText: p.body.body.text,
      botones: p.body.action.buttons.map((b) => b.reply.title),
      ...(p.body.header ? { headerImage: p.body.header.image.link } : {}),
    };
  }
  return { paso: p.paso, tipo: p.tipo, url: p.body.link, caption: p.body.caption || "" };
}

// ---------------------------------------------------------------------------
// Envio y contexto. Misma resolucion de destinatario que send-text: los leads
// que entran por username no tienen telefono, solo BSUID, y van en `recipient`.
// Con `to` Meta responde 200 con messageId y el mensaje muere despues con 131026.
// ---------------------------------------------------------------------------

async function enviar(paso, ctx) {
  let res = await enviarUno(paso, ctx);
  if (!res.ok && paso.sinCabecera) {
    const reintento = await enviarUno({ ...paso, body: paso.sinCabecera }, ctx);
    res = { ...reintento, ms: (res.ms || 0) + (reintento.ms || 0), sinCabecera: reintento.ok };
  }
  // Solo la ficha K trae `respaldo`: el mismo texto como mensaje de texto simple.
  if (!res.ok && paso.respaldo) {
    const comoTexto = await enviarUno({ ...paso, ...paso.respaldo }, ctx);
    res = { ...comoTexto, ms: (res.ms || 0) + (comoTexto.ms || 0), respaldo: comoTexto.ok };
  }
  return res;
}

async function enviarUno(paso, ctx) {
  const body = {
    messaging_product: "whatsapp",
    ...(ctx.to ? { to: ctx.to } : { recipient: ctx.bsuid }),
  };
  if (paso.tipo === "text") Object.assign(body, { type: "text", text: paso.body });
  else if (paso.tipo === "image") Object.assign(body, { type: "image", image: limpiarCaption(paso.body) });
  else if (paso.tipo === "video") Object.assign(body, { type: "video", video: limpiarCaption(paso.body) });
  else if (paso.tipo === "buttons") Object.assign(body, { type: "interactive", interactive: paso.body });

  const t0 = deps.ahora();
  try {
    const response = await fetch(`${KAPSO}/meta/whatsapp/v24.0/${ctx.phoneNumberId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": ctx.apiKey },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    const ms = deps.ahora() - t0;
    if (!response.ok) return { ok: false, ms, error: `${response.status} ${JSON.stringify(result).slice(0, 200)}` };
    return { ok: true, ms, messageId: result?.messages?.[0]?.id || null };
  } catch (error) {
    return { ok: false, ms: deps.ahora() - t0, error: String(error?.message || error).slice(0, 200) };
  }
}

function limpiarCaption(media) {
  return media.caption ? media : { link: media.link };
}

function contexto(payload, input, env) {
  const conv = payload.whatsapp_context?.conversation || {};
  const ec = payload.execution_context || {};
  return {
    apiKey: env.KAPSO_API_KEY || env.kAPSOAPIKEY || globalThis.KAPSO_API_KEY || "",
    phoneNumberId: conv.phone_number_id
      || payload.whatsapp_context?.phone_number_id
      || ec.system?.whatsapp_config?.phone_number_id
      || ec.context?.phone_number_id || "",
    to: conv.phone_number || ec.context?.phone_number || "",
    bsuid: conv.business_scoped_user_id || ec.context?.business_scoped_user_id
      || conv.businessScopedUserId || ec.context?.businessScopedUserId || "",
    conversationId: conv.id || ec.context?.conversation_id || "",
    vars: isPlainObject(ec.vars) ? ec.vars : (isPlainObject(payload.vars) ? payload.vars : {}),
  };
}

async function invocar(functionId, input, apiKey) {
  try {
    const response = await fetch(`${KAPSO}/platform/v1/functions/${functionId}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify({ input }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return null;
    return body?.data ?? body;
  } catch {
    return null;
  }
}

// Registro de adopcion: cuantas presentaciones de la variante D salieron por la
// funcion. Sin esto no se puede separar "D no convierte distinto" de "el agente
// casi nunca uso la herramienta".
//
// La K lleva la variante DESPUES del resultado (abx_present:<dia>:<resultado>:K:<conv>):
// campaign-report lee dia y resultado por posicion, asi el conteo total no se
// rompe, y la clave de D queda exactamente como antes.
async function registrar(env, ctx, resultado) {
  try {
    const kv = env.KV || globalThis.KV;
    if (!kv || !ctx.conversationId) return;
    const day = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const variante = ctx.variante === VARIANTE_FICHA ? `${VARIANTE_FICHA}:` : "";
    await kv.put(`abx_present:${day}:${resultado}:${variante}${ctx.conversationId}`, "1", { expirationTtl: 90 * 24 * 3600 });
  } catch {
    // best effort
  }
}

// ---------------------------------------------------------------------------
// Sanitizador de narracion: COPIA de send-text (las funciones no comparten
// modulos). Las dos lineas que escribe el agente pasan por el mismo filtro que
// cualquier send_text. Si cambia alla, cambiar aca: el test compara las dos.
// ---------------------------------------------------------------------------

const TOOL_NAMES = [
  "complete_task", "handoff_to_human", "save_variable", "get_variable",
  "enter_waiting", "send_media", "send_notification_to_user", "send_text",
  "get_whatsapp_context", "get_current_datetime", "get_execution_metadata",
  "product_media_lookup", "shopify_product_lookup", "check_coverage",
  "create_shopify_order", "customer_lookup", "send_buttons", "send_payment",
  "quote_order", "notify_team", "loop_guard", "campaign_report",
  "send_presentation",
];

const PROCESS_PATTERNS = [
  /\bprocedo\s+con\b/i,
  /\bahora\s+(procedo|llamo|completo|envio|uso)\b/i,
  /\bvoy\s+a\s+(llamar|usar|ejecutar|invocar)\b/i,
  /\bprimero\s+(llamo|voy\s+a\s+llamar)\b/i,
  /\bpaso\s+\d+\s*:/i,
  /\bel\s+resultado\s+(muestra|devolvio|indica)\b/i,
  /\bambos\s+valores\s+existen\b/i,
  /\bla\s+herramienta\s+(devolvio|indica|dice)\b/i,
  /\b(el\s+)?lookup\s+(devolvio|muestra)\b/i,
  /\bhago\s+el\s+lookup\b/i,
  /\bdejame\s+revisar\b/i,
  /\bcompleto\s+la\s+tarea\b/i,
  /\bfinalizar\s+la\s+tarea\b/i,
  /\bsegun\s+(las\s+)?instrucciones\b/i,
  /\bdebo\s+(llamar|usar|ejecutar|invocar|enviar)\b/i,
  /\bno\s+fue\s+encontrado\s+en\s+la\s+busqueda\b/i,
  /\bbusqueda\s+de\s+medios\b/i,
  /\bno\s+(devolvio|arrojo)\s+(resultados|nada|datos)\b/i,
  /\b(la\s+)?(busqueda|consulta)\s+no\s+(devolvio|arrojo|encontro)\b/i,
];

function sinTildes(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function looksLikeNarration(fragment) {
  const text = sinTildes(fragment);
  if (!text.trim()) return false;
  const lower = text.toLowerCase();
  for (const tool of TOOL_NAMES) if (lower.includes(tool)) return true;
  for (const re of PROCESS_PATTERNS) if (re.test(text)) return true;
  return false;
}

function splitFragments(text) {
  const parts = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) { parts.push(line); continue; }
    const chunks = line.match(/[^.!?]+[.!?]*\s*/g) || [line];
    for (const c of chunks) parts.push(c);
    parts.push("\n");
  }
  return parts;
}

function hasNoRealContent(text) {
  return String(text || "").replace(/[^\p{L}\p{N}]/gu, "").length < 3;
}

function sanitize(text) {
  try {
    const original = String(text == null ? "" : text);
    if (!original.trim()) return { clean: "", removed: [] };
    const removed = [];
    let clean = splitFragments(original)
      .map((frag) => {
        if (frag === "\n" || !frag.trim()) return frag;
        if (looksLikeNarration(frag)) { removed.push(frag.trim()); return ""; }
        return frag;
      })
      .join("");
    clean = clean.replace(/\n{3,}/g, "\n\n").trim();
    if (hasNoRealContent(clean)) return { clean: "", removed: removed.length ? removed : [original.trim()] };
    return { clean, removed };
  } catch {
    return { clean: String(text == null ? "" : text), removed: [], failed: true };
  }
}

// ---------------------------------------------------------------------------

function rechazo(reason, message) {
  return json({ ok: false, sent: false, reason, message });
}

async function readJson(request) {
  try {
    const text = await request.text();
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

globalThis.__kenkuSendPresentation = {
  handler, handleRequest, armarSecuencia, conversacionPaga, parseUbicacion, leerCobertura, preguntaPromo, lineaPrecio, partesPrecio, pieFicha, precioUnico, unidadDe, nombreCorto, sanitize, deps, varsDePresentacion, articulo, recortarNombre,
};
