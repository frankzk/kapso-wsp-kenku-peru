// Dashboard de ventas por campana de WhatsApp (Click-to-WhatsApp).
//
// Cruza las ordenes de la tienda (atribuidas con ctwa_ad_id por la funcion
// create-shopify-order: note_attributes en Shopify, metadatos del pedido en
// WooCommerce) con el gasto publicitario de Meta Marketing API para reportar, por
// anuncio y por campana: pedidos, ingresos, gasto, CPA y ROAS.
//
// Tienda: Shopify por defecto. Con STORE_BACKEND=woocommerce (kenku.pe desde el
// 26-10-2026) lee los pedidos de WooCommerce y, mientras siga el token de Shopify,
// suma los de Shopify de antes de su cierre (ver la seccion WooCommerce).
//
// Tambien reporta la CONVERSION de WhatsApp: conversaciones nuevas (Kapso API)
// vs pedidos del bot (source=whatsapp-bot), con tasa por dia. La
// conversion se calcula para rangos cortos (<= MAX_CONV_DAYS dias).
//
// Endpoint PUBLICO protegido por access key (expone datos de ventas):
//   GET /?key=<DASHBOARD_ACCESS_KEY>            -> dashboard HTML
//   GET /?key=<...>&format=json                 -> mismos datos en JSON
//   Parametros de rango: ?days=30  o  ?since=YYYY-MM-DD&until=YYYY-MM-DD
//
// Meta es opcional: si no hay token configurado, el reporte muestra las ventas
// igual (sin gasto/CPA/ROAS) con un aviso para conectar la cuenta.

// Dominio admin de la tienda Kenku (SHOPIFY_SHOP_DOMAIN en la config tiene prioridad).
const DEFAULT_SHOP_DOMAIN = "kenkuperu.myshopify.com";
const DEFAULT_API_VERSION = "2026-04";
const DEFAULT_META_API_VERSION = "v21.0";
const MAX_ORDER_PAGES = 12; // 12 x 250 = 3000 ordenes por rango
const MAX_META_PAGES = 20;
const MAX_CONV_PAGES = 50; // por numero: 50 x 100 = 5000 conversaciones por rango
const MAX_CONV_DAYS = 16;  // la conversion se calcula para rangos <= 16 dias (evita timeouts del worker)
// Numeros de produccion de Kenku Peru ("Kenku Peru 981", "Kenku 451" y
// "Kenku 600", conectados al workflow) mas "Kenku Peru 348" (historico) y sandbox de
// pruebas. Override con WHATSAPP_PHONE_NUMBER_IDS.
const DEFAULT_PHONE_NUMBER_IDS = ["1145171692021464", "1239315459260256", "951608524703564", "1117623181444547", "597907523413541"];
const DEFAULT_DAYS = 30;
const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000; // America/Lima = UTC-5 (sin DST)

async function handler(request, env = globalThis) {
  return handleRequest(request, env);
}

if (typeof addEventListener === "function") {
  addEventListener("fetch", (event) => {
    event.respondWith(handleRequest(event.request, globalThis));
  });
}

async function handleRequest(request, env = globalThis) {
  const params = await readParams(request);
  const wantsJson = params.format === "json" || /application\/json/i.test(request.headers.get("accept") || "");
  // params: storeBackend=woocommerce|shopify sirve para probar la otra tienda sin cambiar el secreto.
  const config = getConfig(env, params);

  // La API key de Kapso del proyecto (la del secreto, ANTES del fallback de abajo)
  // tambien autoriza: quien la tiene ya controla todo el proyecto. Permite leer
  // los reportes por API sin conocer la dashboard key.
  const envKapsoKey = config.kapsoApiKey || "";

  // Fallback: permitir pasar la Kapso API key por parametro (kapso_key) cuando el
  // env del worker no la expone. Solo util para quien ya tiene la dashboard key.
  if (!config.kapsoApiKey && params.kapso_key) config.kapsoApiKey = String(params.kapso_key);

  // Guarda de acceso: si hay key configurada, exigirla. Si no hay key configurada,
  // bloquear por defecto (no exponer ventas por accidente).
  const provided = params.key || request.headers.get("x-dashboard-key") || "";
  const authorized = (config.dashboardKey && provided === config.dashboardKey)
    || (config.internalKey && provided === config.internalKey)
    || (envKapsoKey && provided === envKapsoKey);
  if (!authorized) {
    const body = wantsJson
      ? json({ error: "unauthorized" }, 401)
      : html(renderUnauthorized(), 401);
    return body;
  }

  // Modo ligero SOLO prueba A/B. El reporte completo se cae cuando Meta no esta
  // conectado, asi que la lectura del experimento va aislada aca.
  if (params.only === "ab") {
    const range = resolveRange(params);
    const ab = await fetchAbTest(env, range, config);
    const liftOf = (v) => (ab && ab.A && ab.A.rate && ab[v] && ab[v].rate ? round2(ab[v].rate / ab.A.rate - 1) : null);
    // La C solo cambia el cierre de los leads que entran con "Tengo una
    // consulta", asi que el lift que decide es el de esa columna; el global
    // viene diluido por los leads que reciben exactamente lo mismo que el control.
    const sub = (v, e) => ab?.byEntryType?.[v]?.[e] || null;
    const liftConsulta = (sub("A", "consulta")?.rate && sub("C", "consulta")?.rate)
      ? round2(sub("C", "consulta").rate / sub("A", "consulta").rate - 1)
      : null;
    return json({
      ok: true,
      range: { since: range.since, until: range.until, days: range.days },
      ab,
      liftCvsA: liftOf("C"),
      liftCvsA_soloConsulta: liftConsulta,
      liftBvsA: liftOf("B"),
      // Prueba en curso. Decidir con zCorregida, no con z (ver zDosProporciones),
      // y mirar revenuePerLead ademas de la conversion.
      pruebaD: {
        // Solo pedidos del bot (comparable con el historial).
        liftDvsA: liftOf("D"),
        ...(zDosProporciones(ab?.A, ab?.D) || {}),
        // Bot + asesora: ESTA es la que decide, porque la venta puede terminar
        // cerrandola una persona despues del handoff.
        liftDvsA_total: (ab?.A?.rateTotal && ab?.D?.rateTotal) ? round2(ab.D.rateTotal / ab.A.rateTotal - 1) : null,
        total: zDosProporciones(
          ab?.A ? { leads: ab.A.leads, orders: ab.A.ordersTotal } : null,
          ab?.D ? { leads: ab.D.leads, orders: ab.D.ordersTotal } : null,
        ),
        revenuePerLead: ab?.revenuePerLead ? { A: ab.revenuePerLead.A, D: ab.revenuePerLead.D } : null,
        presentacionesPorFuncion: ab?.presentacionesPorFuncion || null,
      },
      pruebaK: resumenPruebaK(ab),
      note: "D = presentacion enviada por send-presentation (una llamada al modelo en vez de ~18),"
        + " desde 2026-09-26; A = control. Los leads sin telefono (N) no cuentan en ninguna."
        + " A = control (cierra pidiendo ubicacion tras el precio)."
        + " C = a los leads que entran con 'Tengo una consulta' les cierra invitando su duda"
        + " en vez de pedirles logistica; al resto los trata igual que A, por eso mirar"
        + " liftCvsA_soloConsulta y no el global."
        + " B = retirada el 2026-08-25 (precio + cantidad juntos, 22% peor que el control)."
        + " K = prueba T11 (ficha compacta de 2 mensajes; solo leads de anuncio con telefono):"
        + " se compara en pruebaK contra la D DE ANUNCIO, nunca contra la D entera.",
    }, 200);
  }

  // Primer turno sin modelo (send-presentation): pedidos por grupo, codigo vs
  // control, cruzados por TELEFONO con todos los pedidos de Woo (bot, asesora y
  // web). Medicion simetrica desde el 2026-12-04: los dos grupos pasan los
  // mismos filtros antes del sorteo (ver ptRegistrarLead en send-presentation).
  if (params.only === "pt1") {
    return json(await fetchPrimerTurno(env, config, params), 200);
  }

  // Auditoria de ubicaciones (solo lectura): por pedido, canal de Kapta,
  // metodo de pago, zona y si tiene la ubicacion GPS (_cod_ubicacion u otro
  // metadato de ubicacion). Sirve para saber como marca Kapta los pedidos de
  // asesora y si los del bot guardan la ubicacion igual que el formulario web.
  if (params.only === "ubicaciones") {
    return json(await auditarUbicaciones(config, resolveRange(params)), 200);
  }

  // Modo ligero SOLO ventas por anuncio (sin Meta, que tumba el reporte completo
  // cuando la cuenta no esta conectada). Sirve para ver que anuncios trajeron los
  // pedidos en un rango, que es lo que explica los saltos de conversion diaria.
  if (params.only === "ads") {
    const range = resolveRange(params);
    const sales = await fetchOrderAggregates(config, range);
    const ads = [...sales.byAd.values()]
      .map((a) => ({ ...a, revenue: round2(a.revenue), aov: a.orders > 0 ? round2(a.revenue / a.orders) : null }))
      .sort((x, y) => y.orders - x.orders);
    return json({
      ok: true,
      range: { since: range.since, until: range.until, days: range.days },
      botOrders: sales.whatsappOrders,
      attributedOrders: sales.attributedOrders,
      ...(sales.sourceWarnings?.length ? { warnings: sales.sourceWarnings } : {}),
      ads,
    }, 200);
  }

  // Modo auditoria: lista los pedidos del bot uno por uno, con su codigo, su
  // total y sus unidades. Existe porque el AOV agregado NO alcanza para saber si
  // el bot esta cotizando bien: un ticket alto sube igual si vende bundles (lo
  // que queremos) o si inventa precios (lo que nos cuesta). La unica forma de
  // separarlo es mirar total contra unidades pedido por pedido.
  if (params.only === "orders") {
    const range = resolveRange(params);
    const orders = await fetchBotOrders(config, range);
    return json({
      ok: true,
      range: { since: range.since, until: range.until, days: range.days },
      botOrders: orders.length,
      cancelled: orders.filter((o) => o.cancelled).length,
      // Lo facturado de verdad: sin los cancelados, que quedan en S/0.
      revenue: round2(orders.filter((o) => !o.cancelled).reduce((n, o) => n + o.originalTotal, 0)),
      units: orders.reduce((n, o) => n + o.units, 0),
      // Los que NO cuadran con la escalera. Si viene vacio, no hubo precios
      // inventados en el rango; es la unica linea que hay que mirar.
      priceIssues: orders.filter((o) => !o.priceOk).map((o) => o.name),
      ...(orders.nota ? { nota: orders.nota } : {}),
      orders,
    }, 200);
  }

  // Modo ligero SOLO conversion del bot (conversaciones nuevas -> pedidos del bot).
  // Evita fetchMetaInsights (Meta no esta conectado y tumbaba el reporte). Devuelve
  // 200 con los numeros y aisla errores por sub-fetch.
  if (params.only === "conversion") {
    const range = resolveRange(params);
    let sales = null, salesErr = null, conv = null, convErr = null;
    try { sales = await fetchOrderAggregates(config, range); } catch (e) { salesErr = safeError(e); }
    try { conv = await fetchConversationStats(config, range); } catch (e) { convErr = safeError(e); }
    const convByDay = conv && conv.byDay instanceof Map ? Object.fromEntries(conv.byDay) : {};
    const ordByDay = sales && sales.whatsappOrdersByDay instanceof Map ? Object.fromEntries(sales.whatsappOrdersByDay) : {};
    const days = [...new Set([...Object.keys(convByDay), ...Object.keys(ordByDay)])].sort();
    const perDay = days.map((d) => {
      const c = convByDay[d] || 0, o = ordByDay[d] || 0;
      return { day: d, conversations: c, botOrders: o, rate: c > 0 ? round2(o / c) : null };
    });
    const conversations = conv ? conv.total : null;
    const botOrders = sales ? sales.whatsappOrders : null;
    const conversionRate = (conversations && botOrders != null) ? round2(botOrders / conversations) : null;
    // Facturacion y ticket promedio de los pedidos del bot: son la entrada que
    // decide si conviene un modelo mas caro (ver el analisis de margen).
    const botRevenue = sales ? round2(sales.whatsappRevenue) : null;
    const aov = (botOrders && botRevenue != null) ? round2(botRevenue / botOrders) : null;
    return json({
      ok: true,
      range: { since: range.since, until: range.until, days: range.days },
      conversations, botOrders, conversionRate, botRevenue, aov,
      perDay,
      notes: { convTruncated: conv && conv.truncated, convStatsError: conv && conv.error, salesErr, convErr, salesWarnings: sales?.sourceWarnings?.length ? sales.sourceWarnings : undefined },
    }, 200);
  }

  try {
    const range = resolveRange(params);
    const sales = await fetchOrderAggregates(config, range);
    const meta = await fetchMetaInsights(config, range);
    const conv = await fetchConversationStats(config, range);
    const report = buildReport({ sales, meta, conv, range, config });
    report.searchMisses = await fetchSearchMisses(env, range);
    report.abTest = await fetchAbTest(env, range, config);

    // Modo notificacion: empuja un resumen al Telegram del equipo (para el job diario).
    if (params.notify === "telegram") {
      const result = await sendTelegramSummary(config, report);
      return json({ ok: result.ok, notify: "telegram", ...result, range: report.range });
    }

    if (wantsJson) return json(report);
    return html(renderDashboard(report).replace(/__KEY__/g, encodeURIComponent(provided)));
  } catch (error) {
    const payload = { error: "report_error", message: safeError(error) };
    return wantsJson ? json(payload, 500) : html(renderError(payload), 500);
  }
}

// El invoke de Kapso (POST) no reenvia el query string al worker; los parametros
// llegan en el body JSON. Leemos de body + query (query sirve para pruebas locales
// o GET directo) y desanidamos `input` por si la llamada viene como tool de agente.
async function readParams(request) {
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams.entries());
  let body = {};
  if (request.method !== "GET") {
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === "object") {
        body = parsed.input && typeof parsed.input === "object" ? { ...parsed, ...parsed.input } : parsed;
      }
    } catch {
      // sin body o no-JSON: ignorar
    }
  }
  const headerKey = request.headers.get("x-dashboard-key");
  return { ...query, ...body, ...(headerKey ? { key: headerKey } : {}) };
}

function getConfig(env = globalThis, params = {}) {
  const g = (a, b) => env[a] || env[b] || globalThis[a] || globalThis[b];
  return {
    storeBackend: resolveStoreBackend(params.storeBackend || params.store_backend, g("STORE_BACKEND", "sTOREBACKEND")),
    wooStoreUrl: String(g("WOO_STORE_URL", "wOOSTOREURL") || "").trim().replace(/\/+$/, ""),
    wooKey: g("WOO_CONSUMER_KEY", "wOOCONSUMERKEY"),
    wooSecret: g("WOO_CONSUMER_SECRET", "wOOCONSUMERSECRET"),
    shopifyClosedAt: g("SHOPIFY_CLOSED_AT", "sHOPIFYCLOSEDAT") || DEFAULT_SHOPIFY_CLOSED_AT,
    shopDomain: g("SHOPIFY_SHOP_DOMAIN", "sHOPIFYSHOPDOMAIN") || DEFAULT_SHOP_DOMAIN,
    apiVersion: g("SHOPIFY_API_VERSION", "sHOPIFYAPIVERSION") || DEFAULT_API_VERSION,
    token: g("SHOPIFY_ADMIN_ACCESS_TOKEN", "sHOPIFYADMINACCESSTOKEN"),
    metaToken: g("META_ACCESS_TOKEN", "mETAACCESSTOKEN"),
    metaAdAccountId: normalizeAdAccountId(g("META_AD_ACCOUNT_ID", "mETAADACCOUNTID")),
    metaApiVersion: g("META_API_VERSION", "mETAAPIVERSION") || DEFAULT_META_API_VERSION,
    dashboardKey: g("DASHBOARD_ACCESS_KEY", "dASHBOARDACCESSKEY"),
    // Segunda llave SOLO para reportes internos (no toca la del dashboard ni el
    // job de Telegram). Permite correr el reporte JSON sin exponer la key publica.
    internalKey: g("INTERNAL_REPORT_KEY", "iNTERNALREPORTKEY"),
    kapsoApiKey: g("KAPSO_API_KEY", "kAPSOAPIKEY"),
    kapsoApiBase: g("KAPSO_API_BASE", "kAPSOAPIBASE") || "https://api.kapso.ai",
    phoneNumberIds: parsePhoneIds(g("WHATSAPP_PHONE_NUMBER_IDS", "wHATSAPPPHONENUMBERIDS")),
    telegramToken: g("TELEGRAM_BOT_TOKEN", "tELEGRAMBOTTOKEN"),
    telegramChatId: g("TELEGRAM_CHAT_ID", "tELEGRAMCHATID"),
  };
}

// El parametro de prueba manda sobre el secreto; sin ninguno (o con otro valor) queda Shopify, como siempre.
function resolveStoreBackend(override, configured) {
  const wanted = String(override || "").trim().toLowerCase();
  if (wanted === "woocommerce" || wanted === "shopify") return wanted;
  return String(configured || "").trim().toLowerCase() === "woocommerce" ? "woocommerce" : "shopify";
}

function parsePhoneIds(value) {
  if (!value) return DEFAULT_PHONE_NUMBER_IDS;
  const ids = String(value).split(",").map((s) => s.trim()).filter(Boolean);
  return ids.length ? ids : DEFAULT_PHONE_NUMBER_IDS;
}

function limaDay(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t - LIMA_OFFSET_MS).toISOString().slice(0, 10);
}

function addDayStr(dateStr) {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

function normalizeAdAccountId(value) {
  if (!value) return null;
  const v = String(value).trim();
  return v.startsWith("act_") ? v.slice(4) : v;
}

// ---------------------------------------------------------------------------
// Rango de fechas (en hora Lima)
// ---------------------------------------------------------------------------

function resolveRange(params) {
  const nowLima = new Date(Date.now() - LIMA_OFFSET_MS);

  // Atajos de periodo (utiles para el resumen diario): "yesterday" reporta el dia
  // de ayer completo en hora Lima; "today" el dia en curso.
  if (params.period === "yesterday" || params.period === "today") {
    const ref = new Date(nowLima);
    if (params.period === "yesterday") ref.setUTCDate(ref.getUTCDate() - 1);
    const day = toDateStr(ref);
    // Misma correccion de ventana que abajo: "ayer" y "hoy" son dias de LIMA.
    return { since: day, until: day, days: 1, ...limaWindowIso(day, day) };
  }

  const until = isValidDate(params.until) ? params.until : toDateStr(nowLima);
  let since;
  let days = clampInt(params.days, 1, 365, DEFAULT_DAYS);

  if (isValidDate(params.since)) {
    since = params.since;
    days = null;
  } else {
    const start = new Date(`${until}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - (days - 1));
    since = toDateStr(start);
  }

  return {
    since,
    until,
    days,
    ...limaWindowIso(since, until),
  };
}

// Los datos se PIDEN en UTC pero se agrupan por dia de LIMA (ver limaDay), asi
// que la ventana UTC tiene que cubrir exactamente los dias de Lima pedidos:
// el dia de Lima X va de X 05:00Z hasta X+1 04:59Z (Peru es UTC-5 fijo, sin DST).
//
// Antes se pedia `${since}T00:00:00Z` .. `${until}T23:59:59Z`, y eso rompia los
// DOS extremos:
//   - al final se perdian las 5 ultimas horas del dia `until` (19:00 a 23:59 de
//     Lima). Medido el 2026-09-06 sobre el 4 de septiembre: 499 conversaciones y
//     8 pedidos contra 607 y 13 reales. Se perdia 18% de las conversaciones pero
//     38% de los pedidos, porque la noche convierte mejor que el promedio: el
//     dia del borde no salia solo incompleto, salia con la tasa hundida. Por eso
//     los cuatro lunes de agosto (que caian en el borde de los tramos) hacian
//     parecer al lunes el peor dia de la semana con 1,93% cuando es 2,38%.
//   - al principio se colaban 5 horas del dia ANTERIOR a `since`, que limaDay
//     bucketeaba como un dia parcial extra con conteos ridiculos.
function limaWindowIso(since, until) {
  return {
    sinceIso: `${since}T05:00:00Z`,
    untilIso: `${addDayStr(until)}T04:59:59Z`,
  };
}

function isValidDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toDateStr(date) {
  return date.toISOString().slice(0, 10);
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ---------------------------------------------------------------------------
// Shopify: agregacion de ventas por anuncio (ctwa_ad_id)
// ---------------------------------------------------------------------------

async function fetchOrderAggregates(config, range) {
  if (config.storeBackend === "woocommerce") return fetchOrderAggregatesWoo(config, range);
  const byAd = new Map();
  let cursor = null;
  let currency = "PEN";
  let ordersScanned = 0;
  let attributedOrders = 0;
  let totalRevenue = 0;
  let attributedRevenue = 0;
  let whatsappOrders = 0;
  let whatsappRevenue = 0;
  const whatsappOrdersByDay = new Map();
  let truncated = false;

  const queryString = `created_at:>='${range.sinceIso}' created_at:<='${range.untilIso}'`;

  const gql = `#graphql
    query CampaignOrders($q: String!, $cursor: String) {
      orders(first: 250, query: $q, after: $cursor, sortKey: CREATED_AT) {
        nodes {
          id
          name
          createdAt
          currentTotalPriceSet { shopMoney { amount currencyCode } }
          customAttributes { key value }
        }
        pageInfo { hasNextPage endCursor }
      }
    }`;

  for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
    const data = await shopifyGraphql(config, gql, { q: queryString, cursor });
    const orders = data.orders?.nodes || [];

    for (const order of orders) {
      ordersScanned += 1;
      const money = order.currentTotalPriceSet?.shopMoney;
      const amount = Number(money?.amount || 0);
      if (money?.currencyCode) currency = money.currencyCode;
      if (Number.isFinite(amount)) totalRevenue += amount;

      const attrs = attributesToMap(order.customAttributes);

      // Pedidos generados por el bot de WhatsApp (create-shopify-order marca source=whatsapp-bot).
      // Es el numerador de la conversion conversaciones -> pedidos.
      if (attrs.source === "whatsapp-bot") {
        whatsappOrders += 1;
        if (Number.isFinite(amount)) whatsappRevenue += amount;
        const day = limaDay(order.createdAt);
        if (day) whatsappOrdersByDay.set(day, (whatsappOrdersByDay.get(day) || 0) + 1);
      }

      const adId = attrs.ctwa_ad_id;
      if (!adId) continue;

      attributedOrders += 1;
      if (Number.isFinite(amount)) attributedRevenue += amount;

      const entry = byAd.get(adId) || {
        adId,
        orders: 0,
        revenue: 0,
        headline: attrs.ctwa_headline || null,
        sourceType: attrs.ctwa_source_type || null,
        sourceUrl: attrs.ctwa_source_url || null,
      };
      entry.orders += 1;
      if (Number.isFinite(amount)) entry.revenue += amount;
      if (!entry.headline && attrs.ctwa_headline) entry.headline = attrs.ctwa_headline;
      byAd.set(adId, entry);
    }

    const pageInfo = data.orders?.pageInfo;
    if (!pageInfo?.hasNextPage) break;
    cursor = pageInfo.endCursor;
    if (page === MAX_ORDER_PAGES - 1) truncated = true;
  }

  return {
    byAd,
    currency,
    ordersScanned,
    attributedOrders,
    totalRevenue,
    attributedRevenue,
    whatsappOrders,
    whatsappRevenue,
    whatsappOrdersByDay,
    truncated,
  };
}

// Los pedidos del bot del rango, en detalle. Comparte la consulta y el filtro
// de fetchOrderAggregates (customAttributes.source === "whatsapp-bot") pero
// ademas trae las lineas, porque sin unidades el total no se puede auditar:
// S/298 esta bien si son 3 unidades de un producto de S/149 y esta mal si es 1.
async function fetchBotOrders(config, range) {
  if (config.storeBackend === "woocommerce") return fetchBotOrdersWoo(config, range);
  const out = [];
  let cursor = null;
  const queryString = `created_at:>='${range.sinceIso}' created_at:<='${range.untilIso}'`;
  const gql = `#graphql
    query BotOrders($q: String!, $cursor: String) {
      orders(first: 250, query: $q, after: $cursor, sortKey: CREATED_AT) {
        nodes {
          name
          createdAt
          # currentTotal es el total DE HOY: un pedido cancelado o reembolsado da
          # 0 aunque se haya creado bien. Sin originalTotal + cancelledAt no se
          # puede distinguir "se cancelo" de "el bot lo creo a precio cero", que
          # son diagnosticos opuestos.
          currentTotalPriceSet { shopMoney { amount } }
          totalPriceSet { shopMoney { amount } }
          # Sin el envio, un pedido de S/20 + S/10 de delivery parece cobrado
          # S/10 por encima del precio de lista. Marco tres pedidos sanos como
          # sospechosos antes de que se agregara este campo.
          totalShippingPriceSet { shopMoney { amount } }
          cancelledAt
          displayFinancialStatus
          customAttributes { key value }
          lineItems(first: 25) { nodes { title quantity originalUnitPriceSet { shopMoney { amount } } } }
        }
        pageInfo { hasNextPage endCursor }
      }
    }`;

  for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
    const data = await shopifyGraphql(config, gql, { q: queryString, cursor });
    for (const order of data.orders?.nodes || []) {
      const attrs = attributesToMap(order.customAttributes);
      if (attrs.source !== "whatsapp-bot") continue;
      const items = (order.lineItems?.nodes || []).map((li) => ({
        title: li.title,
        quantity: li.quantity,
        unitPrice: round2(Number(li.originalUnitPriceSet?.shopMoney?.amount || 0)),
      }));
      const total = Number(order.currentTotalPriceSet?.shopMoney?.amount || 0);
      const originalTotal = Number(order.totalPriceSet?.shopMoney?.amount || 0);
      const shipping = Number(order.totalShippingPriceSet?.shopMoney?.amount || 0);
      const subtotal = originalTotal - shipping;
      const units = items.reduce((n, li) => n + (li.quantity || 0), 0);
      // La escalera del catalogo se audita contra la MERCADERIA, no contra el
      // total: unidad, 3x2 (1 gratis por cada 3 del mismo producto) o 5x3
      // (2 gratis por cada 5). Ambas promos aplican por producto.
      const lista = items.reduce((n, li) => n + li.unitPrice * li.quantity, 0);
      const esperado3x2 = items.reduce((n, li) => n + li.unitPrice * (li.quantity - Math.floor(li.quantity / 3)), 0);
      const esperado5x3 = items.reduce((n, li) => n + li.unitPrice * (li.quantity - 2 * Math.floor(li.quantity / 5)), 0);
      const enEscalera = [lista, esperado3x2, esperado5x3].some((v) => Math.abs(subtotal - v) < 1);
      out.push({
        name: order.name,
        day: limaDay(order.createdAt),
        createdAt: order.createdAt,
        total: round2(total),
        // Lo que se cobro al crearlo. Para auditar precios hay que mirar ESTE,
        // no `total`, que ya viene neteado de cancelaciones y reembolsos.
        originalTotal: round2(originalTotal),
        cancelled: !!order.cancelledAt,
        cancelledAt: order.cancelledAt || null,
        financialStatus: order.displayFinancialStatus || null,
        units,
        // El dato que decide si el precio es sano: ningun pedido puede quedar
        // por encima del precio de lista por unidad.
        shipping: round2(shipping),
        subtotal: round2(subtotal),
        listPrice: round2(lista),
        // true = la mercaderia cuadra con precio de lista, 3x2 o 5x3.
        // false = mirarlo a mano: es candidato a precio inventado.
        priceOk: enEscalera,
        perUnit: units > 0 ? round2(subtotal / units) : null,
        items,
      });
    }
    const pageInfo = data.orders?.pageInfo;
    if (!pageInfo?.hasNextPage) break;
    cursor = pageInfo.endCursor;
  }
  return out;
}

function attributesToMap(customAttributes) {
  const map = {};
  for (const attr of customAttributes || []) {
    if (attr?.key) map[attr.key] = attr.value;
  }
  return map;
}

async function shopifyGraphql(config, query, variables) {
  if (!config.token) throw new Error("Falta SHOPIFY_ADMIN_ACCESS_TOKEN");

  const response = await fetch(`https://${config.shopDomain}/admin/api/${config.apiVersion}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": config.token,
    },
    body: JSON.stringify({ query, variables }),
  });

  const payload = await response.json();
  if (!response.ok || payload.errors?.length) {
    throw new Error(`Shopify: ${JSON.stringify(payload.errors || payload).slice(0, 500)}`);
  }
  return payload.data;
}

// ---------------------------------------------------------------------------
// WooCommerce (kenku.pe desde la apertura del lunes 26-10-2026)
//
// Con STORE_BACKEND=woocommerce (secreto de la funcion; para probar, el parametro
// storeBackend=woocommerce) los pedidos salen de la API REST de WooCommerce
// (GET /wp-json/wc/v3/orders con WOO_STORE_URL, WOO_CONSUMER_KEY y
// WOO_CONSUMER_SECRET, Basic Auth; basta una clave de Lectura). create-shopify-order
// guarda en los metadatos del pedido los mismos atributos que en Shopify
// (source=whatsapp-bot, ctwa_ad_id, ctwa_headline...), asi que todo se cuenta igual.
//
// Periodo mixto: los pedidos de Shopify NO se migraron a WooCommerce, asi que cada
// pedido vive en una sola tienda y sumar las dos no duplica nada. WooCommerce se
// lee para todo el rango; Shopify, mientras siga SHOPIFY_ADMIN_ACCESS_TOKEN, solo
// para la parte del rango anterior a su cierre (SHOPIFY_CLOSED_AT, por defecto
// 2026-10-28T00:00:00Z = martes 27-10 a las 19:00 de Lima): asi cuentan tambien los
// pedidos que entren a Shopify el lunes y el martes. Si Shopify ya no responde, el
// reporte sale igual, con un aviso. Un rango que empieza despues del cierre no
// llama a Shopify.
// ---------------------------------------------------------------------------

const DEFAULT_SHOPIFY_CLOSED_AT = "2026-10-28T00:00:00Z";
const WOO_PER_PAGE = 100;
const MAX_WOO_PAGES = 30; // 30 x 100 = 3000 pedidos por rango, el mismo tope que en Shopify
const WOO_PARALLEL_PAGES = 4;
const WOO_TIMEOUT_MS = 20000;
const WOO_FIELDS = "id,number,status,total,currency,shipping_total,date_created_gmt,date_paid_gmt,payment_method,billing,meta_data,line_items,refunds";
// No son pedidos: los fallidos y los borradores del checkout de bloques.
const WOO_SKIP_STATUSES = new Set(["failed", "checkout-draft"]);

async function fetchConTiempo(url, options = {}, ms = WOO_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") throw new Error(`timeout ${ms}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// La parte del rango que todavia cae en Shopify (antes del cierre), o null si no
// hay token o el rango empieza despues del cierre.
function shopifyPart(config, range) {
  if (!config.token) return null;
  const closeMs = Date.parse(config.shopifyClosedAt);
  if (!Number.isFinite(closeMs)) return range;
  if (Date.parse(range.sinceIso) >= closeMs) return null;
  if (Date.parse(range.untilIso) < closeMs) return range;
  return { ...range, untilIso: new Date(closeMs - 1000).toISOString().replace(/\.\d{3}Z$/, "Z") };
}

function asShopify(config) {
  return { ...config, storeBackend: "shopify" };
}

// Pedidos de WooCommerce del rango, normalizados. Una sola lectura por rango y por
// llamada (el reporte completo la usa para las ventas y para el cruce A/D).
function fetchWooOrders(config, range) {
  if (!config.wooStoreUrl || !config.wooKey || !config.wooSecret) {
    return Promise.reject(new Error("Falta WOO_STORE_URL, WOO_CONSUMER_KEY o WOO_CONSUMER_SECRET"));
  }
  config.wooCache = config.wooCache || new Map();
  const key = `${range.sinceIso}|${range.untilIso}`;
  if (!config.wooCache.has(key)) {
    const pending = loadWooOrders(config, range);
    pending.catch(() => config.wooCache.delete(key));
    config.wooCache.set(key, pending);
  }
  return config.wooCache.get(key);
}

async function loadWooOrders(config, range) {
  const auth = `Basic ${btoa(`${config.wooKey}:${config.wooSecret}`)}`;
  // En UTC (dates_are_gmt), con la misma ventana de dias de Lima que Shopify y sin
  // depender de la zona horaria del sitio. "after" y "before" son exclusivos.
  const after = new Date(Date.parse(range.sinceIso) - 1000).toISOString().slice(0, 19);
  const before = new Date(Date.parse(range.untilIso) + 1000).toISOString().slice(0, 19);
  const readPage = async (page) => {
    const query = new URLSearchParams({
      after,
      before,
      dates_are_gmt: "true",
      status: "any",
      per_page: String(WOO_PER_PAGE),
      page: String(page),
      orderby: "date",
      order: "asc",
      _fields: WOO_FIELDS,
    });
    const response = await fetchConTiempo(`${config.wooStoreUrl}/wp-json/wc/v3/orders?${query}`, {
      headers: { Authorization: auth, Accept: "application/json", "User-Agent": "Kenku-Kapso-Report/1.0" },
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`WooCommerce ${response.status}: ${text.slice(0, 200)}`);
    }
    const batch = await response.json();
    const totalPages = parseInt(response.headers.get("x-wp-totalpages") || "1", 10);
    return { batch: Array.isArray(batch) ? batch : [], totalPages: Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 1 };
  };

  const first = await readPage(1);
  const lastPage = Math.min(first.totalPages, MAX_WOO_PAGES);
  const raw = [...first.batch];
  for (let page = 2; page <= lastPage; page += WOO_PARALLEL_PAGES) {
    const group = [];
    for (let p = page; p < page + WOO_PARALLEL_PAGES && p <= lastPage; p += 1) group.push(readPage(p));
    for (const result of await Promise.all(group)) raw.push(...result.batch);
  }

  const seen = new Set();
  const orders = [];
  for (const order of raw) {
    if (!order || seen.has(order.id)) continue;
    seen.add(order.id);
    const normalized = normalizeWooOrder(order);
    if (normalized) orders.push(normalized);
  }
  return { orders, truncated: first.totalPages > MAX_WOO_PAGES };
}

// Pedido de WooCommerce con los mismos datos que se leen de Shopify, o null si no
// cuenta como pedido.
function normalizeWooOrder(order) {
  if (WOO_SKIP_STATUSES.has(order.status)) return null;
  // Pago en linea (Flow) que nunca se pago: en Shopify seria un checkout abandonado,
  // no un pedido. Los contra entrega cuentan siempre, como en Shopify.
  const paid = Boolean(order.date_paid_gmt);
  if (order.payment_method && order.payment_method !== "cod" && !paid && (order.status === "pending" || order.status === "cancelled")) return null;
  const total = Number(order.total || 0);
  const refunded = (order.refunds || []).reduce((sum, refund) => sum + Math.abs(Number(refund?.total || 0)), 0);
  const cancelled = order.status === "cancelled";
  // Como currentTotalPriceSet de Shopify: el total de hoy (0 si se cancelo o se reembolso).
  const current = cancelled || order.status === "refunded" ? 0 : Math.max(0, total - refunded);
  return {
    id: order.id,
    name: `#${order.number || order.id}`,
    createdAt: order.date_created_gmt ? `${String(order.date_created_gmt).slice(0, 19)}Z` : null,
    status: order.status || null,
    amount: round2(current),
    originalTotal: round2(total),
    shipping: round2(Number(order.shipping_total || 0)),
    currency: order.currency || null,
    cancelled,
    paid,
    phone: order.billing?.phone || "",
    attrs: attributesToMap(order.meta_data),
    items: (order.line_items || []).map((line) => {
      const quantity = Number(line.quantity || 0);
      // subtotal = antes de la promo (precio de lista), como originalUnitPriceSet de Shopify.
      return { title: line.name, quantity, unitPrice: quantity > 0 ? round2(Number(line.subtotal || 0) / quantity) : 0 };
    }),
  };
}

function emptyAggregate() {
  return {
    byAd: new Map(),
    currency: "PEN",
    ordersScanned: 0,
    attributedOrders: 0,
    totalRevenue: 0,
    attributedRevenue: 0,
    whatsappOrders: 0,
    whatsappRevenue: 0,
    whatsappOrdersByDay: new Map(),
    truncated: false,
  };
}

// La misma cuenta que fetchOrderAggregates hace con cada pedido de Shopify.
function addOrderToAggregate(agg, order) {
  agg.ordersScanned += 1;
  const amount = order.amount;
  if (order.currency) agg.currency = order.currency;
  if (Number.isFinite(amount)) agg.totalRevenue += amount;
  const attrs = order.attrs || {};
  if (attrs.source === "whatsapp-bot") {
    agg.whatsappOrders += 1;
    if (Number.isFinite(amount)) agg.whatsappRevenue += amount;
    const day = limaDay(order.createdAt);
    if (day) agg.whatsappOrdersByDay.set(day, (agg.whatsappOrdersByDay.get(day) || 0) + 1);
  }
  const adId = attrs.ctwa_ad_id;
  if (!adId) return;
  agg.attributedOrders += 1;
  if (Number.isFinite(amount)) agg.attributedRevenue += amount;
  const entry = agg.byAd.get(adId) || {
    adId,
    orders: 0,
    revenue: 0,
    headline: attrs.ctwa_headline || null,
    sourceType: attrs.ctwa_source_type || null,
    sourceUrl: attrs.ctwa_source_url || null,
  };
  entry.orders += 1;
  if (Number.isFinite(amount)) entry.revenue += amount;
  if (!entry.headline && attrs.ctwa_headline) entry.headline = attrs.ctwa_headline;
  agg.byAd.set(adId, entry);
}

function mergeAggregate(target, other) {
  for (const field of ["ordersScanned", "attributedOrders", "totalRevenue", "attributedRevenue", "whatsappOrders", "whatsappRevenue"]) {
    target[field] += other[field] || 0;
  }
  if (!target.ordersScanned && other.currency) target.currency = other.currency;
  for (const [day, count] of other.whatsappOrdersByDay || []) {
    target.whatsappOrdersByDay.set(day, (target.whatsappOrdersByDay.get(day) || 0) + count);
  }
  for (const [adId, entry] of other.byAd || []) {
    const mine = target.byAd.get(adId);
    if (!mine) {
      target.byAd.set(adId, { ...entry });
      continue;
    }
    mine.orders += entry.orders;
    mine.revenue += entry.revenue;
    if (!mine.headline && entry.headline) mine.headline = entry.headline;
    if (!mine.sourceType && entry.sourceType) mine.sourceType = entry.sourceType;
    if (!mine.sourceUrl && entry.sourceUrl) mine.sourceUrl = entry.sourceUrl;
  }
  target.truncated = target.truncated || Boolean(other.truncated);
}

async function fetchOrderAggregatesWoo(config, range) {
  const woo = await fetchWooOrders(config, range);
  const agg = emptyAggregate();
  for (const order of woo.orders) addOrderToAggregate(agg, order);
  agg.truncated = woo.truncated;
  agg.sourceWarnings = [];
  agg.sources = { woocommerce: woo.orders.length, shopify: null };
  const part = shopifyPart(config, range);
  if (part) {
    try {
      const shop = await fetchOrderAggregates(asShopify(config), part);
      mergeAggregate(agg, shop);
      agg.sources.shopify = shop.ordersScanned;
    } catch (error) {
      agg.sourceWarnings.push(`No se pudieron leer los pedidos de Shopify de antes del cierre (se muestran solo los de WooCommerce): ${safeError(error)}`);
    }
  }
  return agg;
}

// Los pedidos del bot en detalle (modo only=orders), con la misma auditoria de
// precios que fetchBotOrders hace en Shopify.
async function fetchBotOrdersWoo(config, range) {
  const woo = await fetchWooOrders(config, range);
  const out = woo.orders.filter((order) => order.attrs.source === "whatsapp-bot").map(wooBotOrderRow);
  let nota = null;
  const part = shopifyPart(config, range);
  if (part) {
    try {
      out.push(...await fetchBotOrders(asShopify(config), part));
    } catch (error) {
      nota = `pedidos de Shopify de antes del cierre sin leer: ${safeError(error)}`;
    }
  }
  out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (nota) out.nota = nota;
  return out;
}

function wooBotOrderRow(order) {
  const items = order.items;
  const subtotal = order.originalTotal - order.shipping;
  const units = items.reduce((n, li) => n + (li.quantity || 0), 0);
  // Escalera del catalogo contra la MERCADERIA: unidad, 3x2 o 5x3, por producto.
  const lista = items.reduce((n, li) => n + li.unitPrice * li.quantity, 0);
  const esperado3x2 = items.reduce((n, li) => n + li.unitPrice * (li.quantity - Math.floor(li.quantity / 3)), 0);
  const esperado5x3 = items.reduce((n, li) => n + li.unitPrice * (li.quantity - 2 * Math.floor(li.quantity / 5)), 0);
  const enEscalera = [lista, esperado3x2, esperado5x3].some((v) => Math.abs(subtotal - v) < 1);
  return {
    name: order.name,
    day: limaDay(order.createdAt),
    createdAt: order.createdAt,
    total: round2(order.amount),
    originalTotal: round2(order.originalTotal),
    cancelled: order.cancelled,
    cancelledAt: null,
    financialStatus: order.status === "refunded" ? "REFUNDED" : order.paid ? "PAID" : "PENDING",
    status: order.status,
    units,
    shipping: round2(order.shipping),
    subtotal: round2(subtotal),
    listPrice: round2(lista),
    priceOk: enEscalera,
    perUnit: units > 0 ? round2(subtotal / units) : null,
    items,
  };
}

// ---------------------------------------------------------------------------
// Meta Marketing API: gasto por anuncio (opcional)
// ---------------------------------------------------------------------------

async function fetchMetaInsights(config, range) {
  if (!config.metaToken || !config.metaAdAccountId) {
    return { configured: false, byAd: new Map(), accountCurrency: null };
  }

  const byAd = new Map();
  let accountCurrency = null;
  const fields = "ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,inline_link_clicks,account_currency";
  const timeRange = encodeURIComponent(JSON.stringify({ since: range.since, until: range.until }));
  let nextUrl = `https://graph.facebook.com/${config.metaApiVersion}/act_${config.metaAdAccountId}/insights`
    + `?level=ad&fields=${fields}&time_range=${timeRange}&limit=500&access_token=${encodeURIComponent(config.metaToken)}`;

  try {
    for (let page = 0; page < MAX_META_PAGES && nextUrl; page += 1) {
      const response = await fetch(nextUrl, { headers: { Accept: "application/json" } });
      const payload = await response.json();
      if (!response.ok || payload.error) {
        const msg = payload?.error?.message || `HTTP ${response.status}`;
        return { configured: true, error: msg, byAd, accountCurrency };
      }
      for (const row of payload.data || []) {
        if (!row.ad_id) continue;
        if (!accountCurrency && row.account_currency) accountCurrency = row.account_currency;
        const existing = byAd.get(row.ad_id);
        const spend = Number(row.spend || 0);
        if (existing) {
          existing.spend += Number.isFinite(spend) ? spend : 0;
          existing.impressions += Number(row.impressions || 0);
          existing.linkClicks += Number(row.inline_link_clicks || 0);
        } else {
          byAd.set(row.ad_id, {
            adId: row.ad_id,
            adName: row.ad_name || null,
            adsetName: row.adset_name || null,
            campaignId: row.campaign_id || null,
            campaignName: row.campaign_name || null,
            spend: Number.isFinite(spend) ? spend : 0,
            impressions: Number(row.impressions || 0),
            linkClicks: Number(row.inline_link_clicks || 0),
          });
        }
      }
      nextUrl = payload.paging?.next || null;
    }
    return { configured: true, byAd, accountCurrency };
  } catch (error) {
    return { configured: true, error: safeError(error), byAd, accountCurrency };
  }
}

// ---------------------------------------------------------------------------
// Kapso: conteo de conversaciones (denominador de la conversion)
// ---------------------------------------------------------------------------

async function fetchConversationStats(config, range) {
  const byDay = new Map();
  if (!config.kapsoApiKey) {
    return { configured: false, total: 0, byDay, truncated: false, skipped: false, error: null };
  }

  // Solo para rangos cortos: contar conversaciones paginando puede ser pesado.
  const spanDays = Math.round((Date.parse(range.untilIso) - Date.parse(range.sinceIso)) / 86400000) + 1;
  if (spanDays > MAX_CONV_DAYS) {
    return { configured: true, total: 0, byDay, truncated: false, skipped: true, error: null };
  }

  const sinceMs = Date.parse(range.sinceIso);
  const untilMs = Date.parse(range.untilIso);
  let total = 0;
  let truncated = false;

  const buildUrl = (phoneId, cursor) => {
    let u = `${config.kapsoApiBase}/platform/v1/whatsapp/conversations`
      + `?phone_number_id=${encodeURIComponent(phoneId)}`
      + `&created_after=${encodeURIComponent(range.sinceIso)}&created_before=${encodeURIComponent(range.untilIso)}&limit=100`;
    if (cursor) u += `&after=${encodeURIComponent(cursor)}`;
    return u;
  };

  try {
    for (const phoneId of config.phoneNumberIds) {
      let url = buildUrl(phoneId, null);
      for (let page = 0; page < MAX_CONV_PAGES && url; page += 1) {
        const response = await fetch(url, { headers: { "X-API-Key": config.kapsoApiKey, "Content-Type": "application/json" } });
        if (!response.ok) return { configured: true, total, byDay, truncated, skipped: false, error: `HTTP ${response.status}` };
        const payload = await response.json();
        const rows = payload?.data || [];
        for (const c of rows) {
          const created = c.created_at || c.createdAt || c.kapso?.created_at;
          const ts = created ? Date.parse(created) : null;
          // Cuenta como "nueva en el rango" si su creacion cae dentro. Si no trae
          // fecha, la contamos igual (esta activa en el rango).
          if (ts != null && (ts < sinceMs || ts > untilMs)) continue;
          total += 1;
          const day = ts != null ? new Date(ts - LIMA_OFFSET_MS).toISOString().slice(0, 10) : range.until;
          byDay.set(day, (byDay.get(day) || 0) + 1);
        }
        const nextCursor = payload?.paging?.cursors?.after || payload?.paging?.next;
        if (!nextCursor) break;
        if (page === MAX_CONV_PAGES - 1) { truncated = true; break; }
        url = buildUrl(phoneId, nextCursor);
      }
    }
    return { configured: true, total, byDay, truncated, skipped: false, error: null };
  } catch (error) {
    return { configured: true, total, byDay, truncated, skipped: false, error: safeError(error) };
  }
}

// ---------------------------------------------------------------------------
// Construccion del reporte (puro, testeable)
// ---------------------------------------------------------------------------


// Busquedas de producto que NO encontraron nada en el periodo (las registran
// shopify-product-lookup y product-media-lookup en KV como search_miss:*).
// Sirve para detectar errores ortograficos reales y alimentar sinonimos.
async function fetchSearchMisses(env, range) {
  try {
    const kv = env.KV || globalThis.KV;
    if (!kv) return { available: false, items: [] };
    const sinceMs = new Date(`${range.since}T00:00:00-05:00`).getTime();
    const untilMs = new Date(`${range.until}T23:59:59-05:00`).getTime();
    const counts = new Map();
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const list = await kv.list({ prefix: "search_miss:", cursor, limit: 1000 });
      for (const entry of list.keys || []) {
        const ts = Number((entry.name.split(":")[1]) || 0);
        if (ts < sinceMs || ts > untilMs) continue;
        const raw = await kv.get(entry.name);
        if (!raw) continue;
        let record;
        try { record = JSON.parse(raw); } catch { continue; }
        const query = String(record.q || "").toLowerCase().trim();
        if (!query) continue;
        const item = counts.get(query) || { query, count: 0, reasons: new Set(), lastAt: "" };
        item.count += 1;
        if (record.reason) item.reasons.add(record.reason);
        if (record.at && record.at > item.lastAt) item.lastAt = record.at;
        counts.set(query, item);
      }
      if (list.list_complete || !list.cursor) break;
      cursor = list.cursor;
    }
    const items = [...counts.values()]
      .map((item) => ({ query: item.query, count: item.count, reasons: [...item.reasons], lastAt: item.lastAt }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 25);
    return { available: true, items };
  } catch (error) {
    return { available: false, items: [], error: safeError(error) };
  }
}

// Prueba A/B del arranque: cruza ab_lead:* (leads asignados por customer-lookup)
// con ab_order:* (pedidos creados) para medir conversion por variante.
// A = presentacion completa de una (control); B = gancho + pregunta primero.
async function fetchAbTest(env, range, config = getConfig(env)) {
  try {
    const kv = env.KV || globalThis.KV;
    if (!kv) return { available: false };
    // Las claves llevan todo en el NOMBRE, asi que basta con listar: un kv.get
    // por clave tumbaba al worker cuando habia miles de leads acumulados.
    //   abx_lead:<dia>:<variante>:<entry_type>:<conversationId>
    //   abx_order:<dia>:<variante>:<conversationId>:<pedido>
    // El entry_type solo esta en el lead, asi que los pedidos se le cruzan por
    // conversationId. Claves del formato viejo (sin esos segmentos) siguen
    // contando en el total y caen en "otro".
    const blank = () => ({ leads: 0, orders: 0 });
    // K = brazo de la prueba T11 (ficha compacta, desde customer-lookup PRUEBA_K_ACTIVA).
    const tally = { A: blank(), B: blank(), C: blank(), D: blank(), K: blank() };
    const revenueOf = { A: 0, B: 0, C: 0, D: 0, K: 0 };   // variante -> ingreso de sus pedidos
    const byEntry = {};                       // variante -> entry_type -> {leads, orders}
    // variante -> canal ("anuncio" | "organico" | "?" en claves anteriores a T11)
    // -> {leads, orders, ordersAsesora, revenue}. La K solo se reparte en anuncio:
    // su control es la D DE ANUNCIO, no la D entera (la organica compra ~2x).
    const byCanal = {};
    const canalOfConv = new Map();            // conversationId -> canal
    const bumpCanal = (variant, canal, field, n = 1) => {
      byCanal[variant] = byCanal[variant] || {};
      byCanal[variant][canal] = byCanal[variant][canal] || { leads: 0, orders: 0, ordersAsesora: 0, revenue: 0 };
      byCanal[variant][canal][field] += n;
    };
    const entryOfConv = new Map();            // conversationId -> entry_type
    const leadKeyOfConv = new Map();          // conversationId -> nombre de la clave abx_lead (su valor trae `at`)
    // Segundo eje, independiente del A/C: prueba del empuje al 3x2.
    // Se mide por conversion Y por ticket: empujar el 3x2 puede convertir menos
    // y aun asi dejar mas, porque el envio se paga una sola vez por pedido.
    const promoTally = {};                    // P1|P2 -> {leads, orders, revenue, units}
    const promoOfConv = new Map();            // conversationId -> P1|P2
    const bumpPromo = (p, field, n) => {
      promoTally[p] = promoTally[p] || { leads: 0, orders: 0, revenue: 0, units: 0 };
      promoTally[p][field] += n;
    };
    const bump = (variant, entry, field) => {
      byEntry[variant] = byEntry[variant] || {};
      byEntry[variant][entry] = byEntry[variant][entry] || blank();
      byEntry[variant][entry][field] += 1;
    };

    let cursor;
    for (let page = 0; page < 20; page += 1) {
      const list = await kv.list({ prefix: "abx_lead:", cursor, limit: 1000 });
      for (const entry of list.keys || []) {
        const parts = String(entry.name || "").split(":");
        const [, day, variant] = parts;
        if (!day || !tally[variant]) continue;
        if (day < range.since || day > range.until) continue;
        // 5 segmentos = con entry_type; 6 = ademas con el eje de promo; 7 = ademas
        // con el canal (desde T11); 4 = viejo.
        const entryType = parts.length >= 5 ? parts[3] : "otro";
        const promo = parts.length >= 6 ? parts[4] : "?";
        const canal = parts.length >= 7 ? parts[5] : "?";
        const convId = parts[parts.length - 1];
        entryOfConv.set(convId, entryType);
        canalOfConv.set(convId, canal);
        if (!leadKeyOfConv.has(convId)) leadKeyOfConv.set(convId, entry.name);
        promoOfConv.set(convId, promo);
        tally[variant].leads += 1;
        bump(variant, entryType, "leads");
        bumpCanal(variant, canal, "leads");
        bumpPromo(promo, "leads", 1);
      }
      if (list.list_complete || !list.cursor) break;
      cursor = list.cursor;
    }

    cursor = undefined;
    for (let page = 0; page < 20; page += 1) {
      const list = await kv.list({ prefix: "abx_order:", cursor, limit: 1000 });
      for (const entry of list.keys || []) {
        const name = String(entry.name || "");
        const parts = name.split(":");
        const [, day, variant] = parts;
        if (!day || !tally[variant]) continue;
        if (day < range.since || day > range.until) continue;
        tally[variant].orders += 1;
        // 5 segmentos = formato nuevo (trae conversationId antes del pedido).
        const convId = parts.length >= 5 ? parts[3] : null;
        bump(variant, (convId && entryOfConv.get(convId)) || "otro", "orders");
        // Un kv.get POR PEDIDO es asumible (son ~200 cada dos semanas); lo que
        // tumbaba al worker eran los miles de leads. Se necesita para el ticket:
        // el eje del 3x2 no se puede juzgar solo por conversion.
        let promo = (convId && promoOfConv.get(convId)) || null;
        let total = null, units = null;
        try {
          const raw = await kv.get(name);
          if (raw) {
            const v = JSON.parse(raw) || {};
            promo = v.promo || promo;
            if (Number.isFinite(v.total)) total = v.total;
            if (Number.isFinite(v.units)) units = v.units;
          }
        } catch {
          // si el valor no se puede leer, el pedido igual cuenta para conversion
        }
        if (total != null) revenueOf[variant] += total;
        const canalPedido = (convId && canalOfConv.get(convId)) || "?";
        bumpCanal(variant, canalPedido, "orders");
        if (total != null) bumpCanal(variant, canalPedido, "revenue", total);
        bumpPromo(promo || "?", "orders", 1);
        if (total != null) bumpPromo(promo || "?", "revenue", total);
        if (units != null) bumpPromo(promo || "?", "units", units);
      }
      if (list.list_complete || !list.cursor) break;
      cursor = list.cursor;
    }

    // Pedidos que NO creo el bot (los cierra una asesora desde el dashboard tras
    // un handoff). Se suman aparte: `orders` sigue siendo solo del bot, igual que
    // en todo el historial, y `ordersTotal` agrega los de asesora.
    const asesora = await pedidosDeAsesora(config, kv, range, leadKeyOfConv);
    for (const [variant, v] of Object.entries(asesora.porVariante)) {
      if (!tally[variant]) continue;
      tally[variant].ordersAsesora = v.orders;
      revenueOf[variant] += v.revenue;
    }
    for (const p of asesora.detalle) {
      if (!tally[p.variant]) continue;
      bumpCanal(p.variant, p.canal || "?", "ordersAsesora");
      bumpCanal(p.variant, p.canal || "?", "revenue", p.total || 0);
    }
    const rate = (v) => (v.leads > 0 ? v.orders / v.leads : null);
    const withRate = (v) => {
      const ordersTotal = v.orders + (v.ordersAsesora || 0);
      return { ...v, ordersAsesora: v.ordersAsesora || 0, ordersTotal, rate: rate(v), rateTotal: v.leads > 0 ? ordersTotal / v.leads : null };
    };
    const presentaciones = await contarPresentacionesPorVariante(kv, range);
    const breakdown = {};
    for (const [variant, entries] of Object.entries(byEntry)) {
      breakdown[variant] = {};
      for (const [entryType, v] of Object.entries(entries)) breakdown[variant][entryType] = withRate(v);
    }
    return {
      available: true,
      A: withRate(tally.A),
      B: withRate(tally.B),
      C: withRate(tally.C),
      // Prueba A/D (send-presentation, desde 2026-09-26). La N (leads sin
      // telefono) queda fuera a proposito: ver abVariant en customer-lookup.
      D: withRate(tally.D),
      // Prueba T11 (ficha compacta). Comparar contra byCanal.D.anuncio, no contra D.
      K: withRate(tally.K),
      byCanal: Object.fromEntries(Object.entries(byCanal).map(([variant, canales]) => [variant,
        Object.fromEntries(Object.entries(canales).map(([canal, v]) => [canal, {
          ...withRate(v), revenuePerLead: v.leads ? round2(v.revenue / v.leads) : null,
        }]))])),
      telefonos: await contarTelefonos(kv, range),
      revenuePerLead: Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, v.leads ? round2(revenueOf[k] / v.leads) : null])),
      presentacionesPorFuncion: presentaciones.total,
      presentacionesPorVariante: presentaciones.porVariante,
      pedidosAsesora: asesora.detalle,
      pedidosAsesoraNota: asesora.nota,
      // Desglose por como entro el lead: la variante C solo cambia el cierre de
      // los leads "consulta", asi que la comparacion que importa es esa columna;
      // el total esta diluido por los leads que no reciben ningun cambio.
      byEntryType: breakdown,
      // Eje independiente del 3x2. `aov` y `unitsPerOrder` son el criterio real:
      // P2 puede tener menos conversion que P1 y aun asi ganar.
      promoTest: Object.fromEntries(Object.entries(promoTally).map(([k, v]) => [k, {
        ...v,
        rate: v.leads > 0 ? v.orders / v.leads : null,
        aov: v.orders > 0 ? round2(v.revenue / v.orders) : null,
        unitsPerOrder: v.orders > 0 ? round2(v.units / v.orders) : null,
        revenuePerLead: v.leads > 0 ? round2(v.revenue / v.leads) : null,
      }])),
    };
  } catch (error) {
    return { available: false, error: safeError(error) };
  }
}

function buildReport({ sales, meta, conv, range, config }) {
  const adIds = new Set([...sales.byAd.keys(), ...meta.byAd.keys()]);
  const sameCurrency = !meta.accountCurrency || meta.accountCurrency === sales.currency;

  const ads = [];
  for (const adId of adIds) {
    const s = sales.byAd.get(adId);
    const m = meta.byAd.get(adId);
    const orders = s?.orders || 0;
    const revenue = s?.revenue || 0;
    const spend = m?.spend || 0;
    ads.push({
      adId,
      adName: m?.adName || null,
      adsetName: m?.adsetName || null,
      campaignId: m?.campaignId || null,
      campaignName: m?.campaignName || null,
      headline: s?.headline || null,
      sourceUrl: s?.sourceUrl || null,
      orders,
      revenue: round2(revenue),
      spend: round2(spend),
      impressions: m?.impressions || 0,
      linkClicks: m?.linkClicks || 0,
      cpa: orders > 0 && spend > 0 ? round2(spend / orders) : null,
      roas: spend > 0 ? round2(revenue / spend) : null,
      aov: orders > 0 ? round2(revenue / orders) : null,
    });
  }
  ads.sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);

  // Agrupar por campana (cae a "(sin campana / Meta no conectado)" cuando no hay match)
  const campaignMap = new Map();
  for (const ad of ads) {
    const key = ad.campaignId || ad.campaignName || "__none__";
    const label = ad.campaignName || (meta.configured ? "(anuncio sin campana)" : "(conecta Meta para ver campana)");
    const c = campaignMap.get(key) || { campaignId: ad.campaignId, campaignName: label, orders: 0, revenue: 0, spend: 0, ads: 0 };
    c.orders += ad.orders;
    c.revenue += ad.revenue;
    c.spend += ad.spend;
    c.ads += 1;
    campaignMap.set(key, c);
  }
  const campaigns = [...campaignMap.values()].map((c) => ({
    ...c,
    revenue: round2(c.revenue),
    spend: round2(c.spend),
    cpa: c.orders > 0 && c.spend > 0 ? round2(c.spend / c.orders) : null,
    roas: c.spend > 0 ? round2(c.revenue / c.spend) : null,
    aov: c.orders > 0 ? round2(c.revenue / c.orders) : null,
  })).sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);

  const totalSpend = round2(ads.reduce((sum, a) => sum + a.spend, 0));
  const totals = {
    ordersScanned: sales.ordersScanned,
    attributedOrders: sales.attributedOrders,
    attributionRate: sales.ordersScanned > 0 ? round2(sales.attributedOrders / sales.ordersScanned) : 0,
    totalRevenue: round2(sales.totalRevenue),
    attributedRevenue: round2(sales.attributedRevenue),
    organicRevenue: round2(sales.totalRevenue - sales.attributedRevenue),
    organicOrders: sales.ordersScanned - sales.attributedOrders,
    totalSpend,
    overallCpa: sales.attributedOrders > 0 && totalSpend > 0 ? round2(totalSpend / sales.attributedOrders) : null,
    overallRoas: totalSpend > 0 ? round2(sales.attributedRevenue / totalSpend) : null,
  };

  const conversation = buildConversion(conv || { configured: false, byDay: new Map() }, sales, range);

  const warnings = [];
  if (conversation.configured && conversation.error) warnings.push(`No se pudo leer conversaciones de Kapso: ${conversation.error}`);
  if (conversation.truncated) warnings.push("Conteo de conversaciones parcial (se alcanzo el limite de paginas); acota el rango para mayor exactitud.");
  if (!conversation.configured) warnings.push("Falta KAPSO_API_KEY en la funcion: no se puede calcular la conversion (conversaciones -> pedidos).");
  if (!meta.configured) warnings.push("Meta Marketing API no esta conectada: se muestran ventas atribuidas, pero sin gasto, CPA ni ROAS. Configura META_ACCESS_TOKEN y META_AD_ACCOUNT_ID para activarlo.");
  if (meta.configured && meta.error) warnings.push(`No se pudo leer Meta Ads: ${meta.error}`);
  for (const warning of sales.sourceWarnings || []) warnings.push(warning);
  const tienda = config?.storeBackend === "woocommerce" ? "la tienda" : "Shopify";
  if (!sameCurrency) warnings.push(`La moneda de ${tienda} (${sales.currency}) difiere de la de Meta (${meta.accountCurrency}); CPA y ROAS pueden no ser comparables.`);
  if (sales.truncated) warnings.push(`Se alcanzo el limite de ${MAX_ORDER_PAGES * 250} ordenes; acota el rango de fechas para ver todo.`);

  return {
    range: { since: range.since, until: range.until, days: range.days },
    currency: sales.currency,
    metaConfigured: meta.configured,
    metaCurrency: meta.accountCurrency,
    sameCurrency,
    totals,
    conversation,
    campaigns,
    ads,
    warnings,
    // Solo con STORE_BACKEND=woocommerce: de que tienda salio cada parte (shopify=null: no se consulto).
    ...(sales.sources ? { storeBackend: "woocommerce", orderSources: sales.sources } : {}),
    generatedAt: new Date(Date.now() - LIMA_OFFSET_MS).toISOString().replace("T", " ").slice(0, 16) + " (Lima)",
  };
}

// Conversion WhatsApp: conversaciones nuevas en el rango -> pedidos del bot.
function buildConversion(conv, sales, range) {
  const days = [];
  let d = range.since;
  let guard = 0;
  while (d <= range.until && guard < 90) {
    const c = conv.byDay.get(d) || 0;
    const o = sales.whatsappOrdersByDay ? (sales.whatsappOrdersByDay.get(d) || 0) : 0;
    days.push({ day: d, conversations: c, orders: o, rate: c > 0 ? round2(o / c) : null });
    d = addDayStr(d);
    guard += 1;
  }
  const conversations = conv.total || 0;
  const orders = sales.whatsappOrders || 0;
  return {
    configured: Boolean(conv.configured),
    skipped: Boolean(conv.skipped),
    truncated: Boolean(conv.truncated),
    error: conv.error || null,
    conversations,
    orders,
    revenue: round2(sales.whatsappRevenue || 0),
    rate: conversations > 0 ? round2(orders / conversations) : null,
    byDay: days,
  };
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Render HTML
// ---------------------------------------------------------------------------


function renderAbTest(report) {
  const ab = report.abTest;
  if (!ab || !ab.available) return "";
  const pct = (r) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
  const row = (name, desc, v) => `
    <tr><td><b>${name}</b><div class="sub">${desc}</div></td><td class="num">${v.leads}</td><td class="num">${v.orders}</td><td class="num">${pct(v.rate)}</td></tr>`;
  let winner = "";
  if (ab.A.rate != null && ab.B.rate != null && (ab.A.leads + ab.B.leads) >= 40) {
    if (ab.B.rate > ab.A.rate) winner = "🅱️ La variante B (gancho) va ganando.";
    else if (ab.A.rate > ab.B.rate) winner = "🅰️ La variante A (control) va ganando.";
    else winner = "Empate por ahora.";
  } else {
    winner = "Aún pocos datos — deja correr el experimento unos días antes de decidir.";
  }
  return `
  <h2>Prueba A/B del arranque</h2>
  <p class="sub">A = presentación completa de una · B = gancho + "¿es para ti o para alguien más?" antes de presentar. ${escapeHtml(winner)}</p>
  <table>
    <thead><tr><th>Variante</th><th class="num">Leads</th><th class="num">Pedidos</th><th class="num">Conversión</th></tr></thead>
    <tbody>${row("A — control", "presenta todo de una", ab.A)}${row("B — gancho", "pregunta primero", ab.B)}</tbody>
  </table>`;
}

function renderSearchMisses(report) {
  const data = report.searchMisses || { available: false, items: [] };
  if (!data.available) return "";
  const rows = data.items.length
    ? data.items.map((m) => `
      <tr><td>${escapeHtml(m.query)}</td><td class="num">${m.count}</td><td>${escapeHtml((m.reasons || []).join(", "))}</td></tr>`).join("")
    : `<tr><td colspan="3">Sin búsquedas fallidas en el periodo 🎉</td></tr>`;
  return `
  <h2>Búsquedas no encontradas</h2>
  <p class="sub">Lo que los clientes escribieron y el bot no pudo resolver a un producto — candidatos a sinónimos o alias (tags en Shopify).</p>
  <table>
    <thead><tr><th>Consulta del cliente</th><th class="num">Veces</th><th>Motivo</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderDashboard(report) {
  const cur = report.currency;
  const t = report.totals;
  const rangeLinks = [7, 14, 30, 90].map((d) => {
    const active = report.range.days === d ? " active" : "";
    return `<a class="chip${active}" href="?key=__KEY__&days=${d}">${d}d</a>`;
  }).join("");

  const warningsHtml = report.warnings.length
    ? `<div class="warnings">${report.warnings.map((w) => `<div class="warn">⚠️ ${escapeHtml(w)}</div>`).join("")}</div>`
    : "";

  const cards = [
    card("Ingresos atribuidos", money(t.attributedRevenue, cur), `${t.attributedOrders} pedidos por anuncio`),
    report.metaConfigured ? card("Gasto publicitario", money(t.totalSpend, cur), "Meta Ads") : card("Gasto publicitario", "—", "Conecta Meta"),
    report.metaConfigured ? card("ROAS global", t.overallRoas != null ? `${t.overallRoas}x` : "—", "ingreso / gasto") : card("ROAS global", "—", "Conecta Meta"),
    report.metaConfigured ? card("CPA global", t.overallCpa != null ? money(t.overallCpa, cur) : "—", "gasto / pedido") : card("CPA global", "—", "Conecta Meta"),
    card("Ingresos totales", money(t.totalRevenue, cur), `${t.ordersScanned} pedidos en total`),
    card("% atribuido", `${Math.round(t.attributionRate * 100)}%`, `${t.organicOrders} pedidos organicos`),
  ].join("");

  const campaignRows = report.campaigns.length
    ? report.campaigns.map((c) => `
      <tr>
        <td>${escapeHtml(c.campaignName)}</td>
        <td class="num">${c.orders}</td>
        <td class="num">${money(c.revenue, cur)}</td>
        <td class="num">${report.metaConfigured ? money(c.spend, cur) : "—"}</td>
        <td class="num">${c.cpa != null ? money(c.cpa, cur) : "—"}</td>
        <td class="num">${roasCell(c.roas)}</td>
        <td class="num">${c.aov != null ? money(c.aov, cur) : "—"}</td>
      </tr>`).join("")
    : `<tr><td colspan="7" class="empty">Sin ventas atribuidas en este rango.</td></tr>`;

  const adRows = report.ads.length
    ? report.ads.map((a) => `
      <tr>
        <td>
          <div class="adname">${escapeHtml(a.adName || a.headline || "(anuncio sin nombre)")}</div>
          <div class="admeta">${escapeHtml(a.campaignName || "")} ${a.campaignName ? "·" : ""} <span class="mono">${escapeHtml(a.adId)}</span></div>
        </td>
        <td class="num">${a.orders}</td>
        <td class="num">${money(a.revenue, cur)}</td>
        <td class="num">${report.metaConfigured ? money(a.spend, cur) : "—"}</td>
        <td class="num">${a.cpa != null ? money(a.cpa, cur) : "—"}</td>
        <td class="num">${roasCell(a.roas)}</td>
      </tr>`).join("")
    : `<tr><td colspan="6" class="empty">Sin datos en este rango.</td></tr>`;

  const conv = report.conversation || { configured: false };
  let conversionSection = "";
  if (conv.configured && !conv.skipped) {
    const convCards = [
      card("Conversaciones", `${conv.conversations}${conv.truncated ? "+" : ""}`, "nuevas en el periodo"),
      card("Pedidos WhatsApp", `${conv.orders}`, money(conv.revenue, cur)),
      card("Tasa de conversión", conv.rate != null ? `${Math.round(conv.rate * 100)}%` : "—", "pedidos / conversaciones"),
    ].join("");
    const convRows = (conv.byDay || []).map((r) => `
      <tr><td>${escapeHtml(r.day)}</td><td class="num">${r.conversations}</td><td class="num">${r.orders}</td><td class="num">${r.rate != null ? Math.round(r.rate * 100) + "%" : "—"}</td></tr>`).join("");
    conversionSection = `
    <section>
      <h2>Conversión WhatsApp (conversaciones → pedidos)</h2>
      <section class="cards">${convCards}</section>
      <div class="tablewrap"><table>
        <thead><tr><th>Día</th><th class="num">Conversaciones</th><th class="num">Pedidos WA</th><th class="num">Tasa</th></tr></thead>
        <tbody>${convRows || `<tr><td colspan="4" class="empty">Sin datos en este rango.</td></tr>`}</tbody>
      </table></div>
    </section>`;
  } else if (conv.skipped) {
    conversionSection = `<section><h2>Conversión WhatsApp</h2><div class="warn">Disponible para rangos de hasta ${MAX_CONV_DAYS} días. Acota el rango (ej. <a href="?key=__KEY__&days=7">7d</a>) para ver la conversión por día.</div></section>`;
  }

  const body = `
    <header>
      <h1>📊 Ventas por campaña · WhatsApp</h1>
      <div class="sub">Kenku Perú · ${escapeHtml(report.range.since)} → ${escapeHtml(report.range.until)} · generado ${escapeHtml(report.generatedAt)}</div>
      <div class="chips">${rangeLinks}</div>
    </header>
    ${warningsHtml}
    <section class="cards">${cards}</section>
    ${conversionSection}
    <section>
      <h2>Por campaña</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>Campaña</th><th class="num">Pedidos</th><th class="num">Ingresos</th><th class="num">Gasto</th><th class="num">CPA</th><th class="num">ROAS</th><th class="num">Ticket prom.</th></tr></thead>
        <tbody>${campaignRows}</tbody>
      </table></div>
    </section>
    <section>
      <h2>Por anuncio</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>Anuncio</th><th class="num">Pedidos</th><th class="num">Ingresos</th><th class="num">Gasto</th><th class="num">CPA</th><th class="num">ROAS</th></tr></thead>
        <tbody>${adRows}</tbody>
      </table></div>
    </section>
    ${renderAbTest(report)}
    ${renderSearchMisses(report)}
    <footer>Datos: ${report.storeBackend === "woocommerce" ? "WooCommerce y Shopify antes de su cierre" : "Shopify"} (ventas atribuidas vía ctwa_ad_id) + Meta Marketing API (gasto). <a href="?key=__KEY__&days=${report.range.days || 30}&format=json">Ver JSON</a></footer>`;

  return pageShell(body);
}

function card(label, value, hint) {
  return `<div class="cardbox"><div class="cardlabel">${escapeHtml(label)}</div><div class="cardvalue">${escapeHtml(String(value))}</div><div class="cardhint">${escapeHtml(hint)}</div></div>`;
}

function roasCell(roas) {
  if (roas == null) return "—";
  const cls = roas >= 2 ? "good" : roas >= 1 ? "ok" : "bad";
  return `<span class="roas ${cls}">${roas}x</span>`;
}

function pageShell(body) {
  return `<!doctype html><html lang="es"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ventas por campaña · Kenku</title>
<style>
:root{--bg:#0f1115;--card:#171a21;--line:#262a33;--txt:#e7e9ee;--mut:#9aa3b2;--accent:#6ea8fe;--good:#3ddc97;--bad:#ff6b6b;--ok:#ffd166}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;padding:24px}
header h1{margin:0 0 4px;font-size:22px}.sub{color:var(--mut);font-size:13px}
.chips{margin-top:12px;display:flex;gap:8px}.chip{padding:6px 12px;border:1px solid var(--line);border-radius:999px;color:var(--mut);text-decoration:none;font-size:13px}
.chip.active{background:var(--accent);color:#0b0d10;border-color:var(--accent);font-weight:600}
.warnings{margin:16px 0}.warn{background:#2a230f;border:1px solid #5a4a1a;color:#ffd98a;padding:8px 12px;border-radius:8px;margin-bottom:6px;font-size:13px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}
.cardbox{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
.cardlabel{color:var(--mut);font-size:12px}.cardvalue{font-size:24px;font-weight:700;margin:4px 0}.cardhint{color:var(--mut);font-size:12px}
h2{font-size:16px;margin:24px 0 8px}
.tablewrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:10px 12px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
th.num,td.num{text-align:right}th{color:var(--mut);font-weight:600;font-size:12px}
tr:last-child td{border-bottom:none}.empty{color:var(--mut);text-align:center}
.adname{font-weight:600}.admeta{color:var(--mut);font-size:12px}.mono{font-family:ui-monospace,monospace}
.roas{font-weight:700}.roas.good{color:var(--good)}.roas.ok{color:var(--ok)}.roas.bad{color:var(--bad)}
footer{margin-top:24px;color:var(--mut);font-size:12px}footer a,.cardhint a{color:var(--accent)}
</style></head><body>${body}</body></html>`;
}

function renderUnauthorized() {
  return pageShell(`<header><h1>🔒 Acceso restringido</h1><div class="sub">Falta o es incorrecta la clave de acceso (?key=...).</div></header>`);
}

function renderError(payload) {
  return pageShell(`<header><h1>⚠️ Error</h1><div class="sub">${escapeHtml(payload.message || "Error")}</div></header>`);
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function money(amount, currency) {
  const symbol = currency === "PEN" ? "S/ " : currency === "USD" ? "$ " : `${currency} `;
  const n = Number(amount || 0);
  return symbol + n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function html(markup, status = 200) {
  return new Response(markup, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// ---------------------------------------------------------------------------
// Resumen a Telegram (job diario)
// ---------------------------------------------------------------------------

async function sendTelegramSummary(config, report) {
  if (!config.telegramToken || !config.telegramChatId) {
    return { ok: false, reason: "missing_telegram_config" };
  }
  const text = buildTelegramSummary(report);
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: config.telegramChatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    if (!res.ok) {
      let description = "";
      try { const d = await res.json(); description = d && d.description ? String(d.description) : ""; } catch {}
      return { ok: false, reason: "telegram_error", status: res.status, description };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: "request_failed", error: safeError(err) };
  }
}

function buildTelegramSummary(report) {
  const cur = report.currency;
  const t = report.totals;
  const L = [];
  L.push("📊 <b>Ventas por campaña · Kenku</b>");
  L.push(`🗓️ ${escapeHtml(report.range.since)} → ${escapeHtml(report.range.until)}`);
  L.push("");
  L.push(`💰 <b>Ingresos totales:</b> ${money(t.totalRevenue, cur)} (${t.ordersScanned} pedidos)`);
  L.push(`🎯 <b>Atribuido a anuncios:</b> ${money(t.attributedRevenue, cur)} (${t.attributedOrders} ped · ${Math.round(t.attributionRate * 100)}%)`);
  if (report.metaConfigured) {
    let line = `📣 <b>Gasto:</b> ${money(t.totalSpend, cur)}`;
    if (t.overallRoas != null) line += ` · <b>ROAS:</b> ${t.overallRoas}x`;
    if (t.overallCpa != null) line += ` · <b>CPA:</b> ${money(t.overallCpa, cur)}`;
    L.push(line);
  }
  const top = report.campaigns.slice(0, 5);
  if (top.length) {
    L.push("");
    L.push("<b>Top campañas:</b>");
    top.forEach((c, i) => {
      const roas = c.roas != null ? ` · ROAS ${c.roas}x` : "";
      L.push(`${i + 1}. ${escapeHtml(c.campaignName)} — ${c.orders} ped · ${money(c.revenue, cur)}${roas}`);
    });
  } else if (t.attributedOrders === 0) {
    L.push("");
    L.push("ℹ️ Aún sin ventas atribuidas a anuncios en este rango.");
  }
  if (!report.metaConfigured) {
    L.push("");
    L.push("<i>Conecta Meta Ads para ver gasto, CPA y ROAS.</i>");
  }
  const ab = report.abTest;
  if (ab && ab.available && (ab.A.leads + ab.B.leads) > 0) {
    const pct = (r) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
    L.push("");
    L.push("🧪 <b>A/B arranque</b> (conversión leads→pedidos):");
    L.push(`• A control: ${ab.A.orders}/${ab.A.leads} (${pct(ab.A.rate)})`);
    L.push(`• B gancho: ${ab.B.orders}/${ab.B.leads} (${pct(ab.B.rate)})`);
  }
  const misses = report.searchMisses;
  if (misses && misses.available && misses.items.length) {
    L.push("");
    L.push("🔎 <b>Busquedas no encontradas</b> (candidatas a sinonimos):");
    misses.items.slice(0, 5).forEach((m) => L.push(`• "${escapeHtml(m.query)}" (${m.count}x)`));
  }
  return L.join("\n");
}

function safeError(error) {
  return error instanceof Error ? error.message : String(error);
}

// Pedidos del rango que NO creo el bot y cuyo telefono es el de un lead del
// experimento A/D (clave abx_phone:<9 digitos> que escribe customer-lookup).
// Sin esto el A/D solo veia las ventas que cierra el bot: el primer pedido de D
// (#KP136948, 26-sep) lo cerro una asesora y quedo afuera. Reglas:
//  - solo cuentan telefonos de leads A/D: un pedido web de alguien que nunca
//    hablo con el bot no entra (no tiene clave);
//  - el pedido tiene que ser del mismo dia del lead o posterior;
//  - las claves existen desde el 2026-09-26: leads anteriores no se pueden
//    cruzar, por eso el A/D se cuenta desde el 27.
// Ignora el error de Shopify (sin token, etc.): devuelve vacio y lo dice en `nota`.
// Con STORE_BACKEND=woocommerce los pedidos salen de WooCommerce y, si sigue el
// token, tambien de Shopify para la parte del rango anterior a su cierre.
async function pedidosDeAsesora(config, kv, range, leadKeyOfConv = new Map()) {
  const porVariante = {};
  const detalle = [];
  const woo = config?.storeBackend === "woocommerce";
  if (!woo && !config?.token) return { porVariante, detalle, nota: "sin token de Shopify: no se cruzaron pedidos de asesora" };
  try {
    const candidatos = [];
    const notas = [];
    if (woo) {
      for (const w of (await fetchWooOrders(config, range)).orders) {
        if (w.attrs.source === "whatsapp-bot") continue;
        const nueve = String(w.phone || "").replace(/\D/g, "").slice(-9);
        // Mismo formato que el pedido de Shopify, para el cruce de abajo.
        if (nueve.length === 9) candidatos.push({ o: { name: w.name, createdAt: w.createdAt, totalPriceSet: { shopMoney: { amount: w.originalTotal } } }, nueve });
      }
    }
    const parteShopify = woo ? shopifyPart(config, range) : range;
    if (parteShopify) {
      try {
        candidatos.push(...await candidatosAsesoraShopify(config, parteShopify));
      } catch (error) {
        if (!woo) throw error;
        notas.push(`pedidos de Shopify de antes del cierre sin cruzar: ${safeError(error)}`);
      }
    }
    // kv.get en tandas: son decenas de pedidos, no miles.
    for (let i = 0; i < candidatos.length; i += 25) {
      const tanda = candidatos.slice(i, i + 25);
      const vals = await Promise.all(tanda.map((c) => kv.get(`abx_phone:${c.nueve}`).catch(() => null)));
      for (let j = 0; j < tanda.length; j += 1) {
        const c = tanda[j];
        if (!vals[j]) continue;
        let lead;
        try { lead = JSON.parse(vals[j]); } catch { continue; }
        const dia = limaDay(c.o.createdAt);
        if (!lead?.variant || !dia) continue;
        // El pedido tiene que ser POSTERIOR al primer contacto del lead, a la
        // hora exacta, no solo del mismo dia: #KP136850 (26-sep) se hizo a la
        // manana y el cliente recien entro como lead D a la tarde. La hora sale
        // de la clave del telefono (`at`, desde el 27-sep) o, para las claves
        // anteriores, del valor de la clave del lead de esa conversacion.
        const desde = lead.at || await horaDelLead(kv, leadKeyOfConv, lead.conversationId);
        if (desde ? c.o.createdAt < desde : (lead.day && dia < lead.day)) continue;
        const total = Number(c.o.totalPriceSet?.shopMoney?.amount || 0);
        porVariante[lead.variant] = porVariante[lead.variant] || { orders: 0, revenue: 0 };
        porVariante[lead.variant].orders += 1;
        if (Number.isFinite(total)) porVariante[lead.variant].revenue += total;
        detalle.push({ name: c.o.name, day: dia, variant: lead.variant, ...(lead.canal ? { canal: lead.canal } : {}), total: round2(total) });
      }
    }
    return { porVariante, detalle, nota: notas.length ? notas.join("; ") : null };
  } catch (error) {
    return { porVariante, detalle, nota: `no se pudieron cruzar pedidos de asesora: ${safeError(error)}` };
  }
}

// Pedidos de Shopify del rango que no creo el bot, con el celular (9 digitos).
async function candidatosAsesoraShopify(config, range) {
  const queryString = `created_at:>='${range.sinceIso}' created_at:<='${range.untilIso}'`;
  const gql = `#graphql
    query PedidosNoBot($q: String!, $cursor: String) {
      orders(first: 250, query: $q, after: $cursor, sortKey: CREATED_AT) {
        nodes {
          name
          createdAt
          phone
          customer { phone }
          shippingAddress { phone }
          totalPriceSet { shopMoney { amount } }
          customAttributes { key value }
        }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  const candidatos = [];
  let cursor = null;
  for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
    const data = await shopifyGraphql(config, gql, { q: queryString, cursor });
    for (const o of data.orders?.nodes || []) {
      if (attributesToMap(o.customAttributes).source === "whatsapp-bot") continue;
      const nueve = String(o.phone || o.customer?.phone || o.shippingAddress?.phone || "").replace(/\D/g, "").slice(-9);
      if (nueve.length === 9) candidatos.push({ o, nueve });
    }
    const pi = data.orders?.pageInfo;
    if (!pi?.hasNextPage) break;
    cursor = pi.endCursor;
  }
  return candidatos;
}

// Hora exacta del primer contacto de un lead, leida del valor de su clave
// abx_lead (logAbLead guarda `at` desde siempre). null si no esta en el rango.
async function horaDelLead(kv, leadKeyOfConv, conversationId) {
  const k = conversationId && leadKeyOfConv.get(conversationId);
  if (!k) return null;
  try { return JSON.parse((await kv.get(k)) || "{}").at || null; } catch { return null; }
}

// Adopcion de send-presentation: cuantas presentaciones de la variante D
// salieron por la funcion (completa o parcial). Sin esto no se distingue "D no
// convierte distinto" de "el agente casi nunca uso la herramienta".
//
// Devuelve el total (como siempre) y `porVariante` separando D y K: la clave de
// K lleva la variante despues del resultado (abx_present:<dia>:<resultado>:K:<conv>);
// la de D no lleva nada (4 segmentos) y cuenta como D. Es el chequeo de adopcion de T11.
async function contarPresentacionesPorVariante(kv, range) {
  const nuevo = () => ({ completa: 0, completa_sin_media: 0, parcial: 0, fallo_inicial: 0, sin_tiempo: 0 });
  const out = nuevo();
  const porV = { D: nuevo(), K: nuevo() };
  try {
    let cursor;
    for (let page = 0; page < 20; page += 1) {
      const list = await kv.list({ prefix: "abx_present:", cursor, limit: 1000 });
      for (const entry of list.keys || []) {
        const parts = String(entry.name || "").split(":");
        const [, day, resultado] = parts;
        if (!day || day < range.since || day > range.until) continue;
        if (!(resultado in out)) continue;
        out[resultado] += 1;
        const variante = parts.length >= 5 ? parts[3] : "D";
        if (porV[variante]) porV[variante][resultado] += 1;
      }
      if (list.list_complete || !list.cursor) break;
      cursor = list.cursor;
    }
  } catch {
    // best effort
  }
  return { total: out, porVariante: porV };
}

// Telefonos UNICOS por variante y canal en el rango (clave abx_tel:<dia>:<variante>:<canal>:<9 digitos>
// que escribe customer-lookup desde la prueba T11). La lectura de T11 es por
// telefono: un cliente que abre dos conversaciones cuenta una vez. Si un mismo
// telefono aparece en dos celdas, cuenta en la PRIMERA en que entro (KV lista
// en orden lexicografico, o sea por dia).
async function contarTelefonos(kv, range) {
  const out = {};
  const vistos = new Set();
  try {
    let cursor;
    for (let page = 0; page < 50; page += 1) {
      const list = await kv.list({ prefix: "abx_tel:", cursor, limit: 1000 });
      for (const entry of list.keys || []) {
        const [, day, variant, canal, nueve] = String(entry.name || "").split(":");
        if (!day || !nueve || day < range.since || day > range.until) continue;
        if (vistos.has(nueve)) continue;
        vistos.add(nueve);
        out[variant] = out[variant] || {};
        out[variant][canal] = (out[variant][canal] || 0) + 1;
      }
      if (list.list_complete || !list.cursor) break;
      cursor = list.cursor;
    }
  } catch {
    // best effort
  }
  return out;
}

// Prueba T11 (D vs K, ficha compacta de 2 mensajes). La K solo se reparte entre
// leads de ANUNCIO con telefono, asi que el control es la D de anuncio: comparar
// contra la D entera mezclaria los organicos (que compran ~2x) y daria un K
// artificialmente peor. Lo que decide es `total` (bot + asesora) con zCorregida;
// la lectura definitiva es por telefono a 7 dias (script offline, recalculando
// el brazo con brazoFicha de customer-lookup). `telefonos` sirve para vigilar el
// volumen y el 50/50; `presentaciones` es la adopcion (K tiene que salir por la
// funcion desde el dia 1). null si no hay ni un lead K en el rango.
function resumenPruebaK(ab) {
  const D = ab?.byCanal?.D?.anuncio;
  const K = ab?.byCanal?.K?.anuncio;
  if (!K?.leads) return null;
  return {
    D_anuncio: D || null,
    K_anuncio: K,
    liftKvsD: (D?.rate && K.rate != null) ? round2(K.rate / D.rate - 1) : null,
    ...(zDosProporciones(D, K) || {}),
    liftKvsD_total: (D?.rateTotal && K.rateTotal != null) ? round2(K.rateTotal / D.rateTotal - 1) : null,
    total: zDosProporciones(
      D ? { leads: D.leads, orders: D.ordersTotal } : null,
      { leads: K.leads, orders: K.ordersTotal },
    ),
    revenuePerLead: { D: D?.revenuePerLead ?? null, K: K.revenuePerLead },
    telefonos: { D: ab?.telefonos?.D?.anuncio || 0, K: ab?.telefonos?.K?.anuncio || 0 },
    presentaciones: ab?.presentacionesPorVariante || null,
  };
}

// ---------------------------------------------------------------------------
// Primer turno sin modelo: pedidos por grupo (only=pt1)
// ---------------------------------------------------------------------------
// send-presentation escribe, una vez por telefono, pt1t:<dia>:<grupo>:<caso>:<9>
// (para contar con kv.list) y pt1p:<9> = {grupo, at, dia, caso, ...} (para la
// hora exacta del lead). Un pedido cuenta para su lead si es del mismo celular,
// no esta cancelado, es POSTERIOR al lead (a la hora) y cae dentro de los 7 dias.
// "maduros" = leads que ya cumplieron sus 7 dias: es la lectura que decide; la de
// todos los leads subestima la tasa de los mas nuevos (igual en los dos grupos).
const PT1_INICIO = "2026-12-04";
const PT1_VENTANA_MS = 7 * 24 * 3600 * 1000;

async function fetchPrimerTurno(env, config, params, ahora = Date.now()) {
  const kv = env.KV || globalThis.KV;
  if (!kv) return { ok: false, error: "sin KV" };
  const base = resolveRange(params);
  const since = base.since < PT1_INICIO ? PT1_INICIO : base.since;
  const until = base.until < since ? since : base.until;
  const hoy = limaDay(new Date(ahora).toISOString());
  const corteMaduro = limaDay(new Date(ahora - PT1_VENTANA_MS - 24 * 3600 * 1000).toISOString());

  const leads = new Map(); // nueve -> {grupo, caso, dia}
  let cursor;
  for (let page = 0; page < 50; page += 1) {
    const list = await kv.list({ prefix: "pt1t:", cursor, limit: 1000 });
    for (const entry of list.keys || []) {
      const [, dia, grupo, caso, nueve] = String(entry.name || "").split(":");
      if (!dia || !nueve || dia < since || dia > until) continue;
      if (grupo !== "codigo" && grupo !== "control") continue;
      if (!leads.has(nueve)) leads.set(nueve, { grupo, caso: caso || "?", dia });
    }
    if (list.list_complete || !list.cursor) break;
    cursor = list.cursor;
  }

  // Pedidos desde el inicio del rango hasta 7 dias despues de su fin (o hoy).
  let hastaPedidos = until;
  for (let i = 0; i < 8 && hastaPedidos < hoy; i += 1) hastaPedidos = addDayStr(hastaPedidos);
  let pedidos = [];
  let nota = null;
  try {
    pedidos = (await fetchWooOrders(config, { since, until: hastaPedidos, ...limaWindowIso(since, hastaPedidos) })).orders;
  } catch (error) {
    nota = `no se pudieron leer los pedidos: ${safeError(error)}`;
  }
  const candidatos = [];
  let cancelados = 0;
  for (const o of pedidos) {
    const nueve = String(o.phone || "").replace(/\D/g, "").slice(-9);
    if (nueve.length !== 9 || !leads.has(nueve) || !o.createdAt) continue;
    if (o.cancelled) { cancelados += 1; continue; }
    candidatos.push({ o, nueve });
  }
  // La hora exacta del lead (pt1p) solo para los telefonos con pedido.
  const horaDe = new Map();
  const tels = [...new Set(candidatos.map((c) => c.nueve))];
  for (let i = 0; i < tels.length; i += 25) {
    const tanda = tels.slice(i, i + 25);
    const vals = await Promise.all(tanda.map((n) => kv.get(`pt1p:${n}`).catch(() => null)));
    tanda.forEach((n, j) => {
      try { const v = JSON.parse(vals[j] || "null"); if (v?.at) horaDe.set(n, v.at); } catch { /* sin hora */ }
    });
  }

  const celda = () => ({ leads: 0, leadsConPedido: 0, pedidos: 0, pedidosBot: 0, revenue: 0 });
  const grupos = { codigo: celda(), control: celda() };
  const maduros = { codigo: celda(), control: celda() };
  const porCaso = {};
  const conPedido = new Set();
  const detalle = [];
  for (const [nueve, l] of leads) {
    grupos[l.grupo].leads += 1;
    if (l.dia <= corteMaduro) maduros[l.grupo].leads += 1;
    porCaso[l.caso] = porCaso[l.caso] || { codigo: celda(), control: celda() };
    porCaso[l.caso][l.grupo].leads += 1;
  }
  for (const { o, nueve } of candidatos) {
    const l = leads.get(nueve);
    const at = horaDe.get(nueve);
    const desde = at ? Date.parse(at) : Date.parse(`${l.dia}T05:00:00Z`);
    const t = Date.parse(o.createdAt);
    if (!(t >= desde && t <= desde + PT1_VENTANA_MS)) continue;
    const bot = o.attrs?.source === "whatsapp-bot";
    const celdas = [grupos[l.grupo], porCaso[l.caso][l.grupo]];
    if (l.dia <= corteMaduro) celdas.push(maduros[l.grupo]);
    const primero = !conPedido.has(nueve);
    conPedido.add(nueve);
    for (const c of celdas) {
      c.pedidos += 1;
      if (bot) c.pedidosBot += 1;
      c.revenue += Number(o.originalTotal || 0);
      if (primero) c.leadsConPedido += 1;
    }
    detalle.push({ pedido: o.name, grupo: l.grupo, caso: l.caso, diaLead: l.dia, dia: limaDay(o.createdAt), bot, total: round2(Number(o.originalTotal || 0)) });
  }
  const cerrar = (c) => ({
    ...c,
    revenue: round2(c.revenue),
    tasa: c.leads ? round2(c.leadsConPedido / c.leads) : null,
    revenuePorLead: c.leads ? round2(c.revenue / c.leads) : null,
  });
  const comparar = (g) => {
    const a = { leads: g.control.leads, orders: g.control.leadsConPedido };
    const b = { leads: g.codigo.leads, orders: g.codigo.leadsConPedido };
    return {
      control: cerrar(g.control),
      codigo: cerrar(g.codigo),
      lift: (a.leads && b.leads && a.orders) ? round2((b.orders / b.leads) / (a.orders / a.leads) - 1) : null,
      ...(zDosProporciones(a, b) || {}),
    };
  };
  return {
    ok: true,
    range: { since, until, pedidosHasta: hastaPedidos },
    todos: comparar(grupos),
    maduros: { corte: corteMaduro, ...comparar(maduros) },
    porCaso: Object.fromEntries(Object.entries(porCaso).map(([k, g]) => [k, comparar(g)])),
    pedidosCanceladosDeLeads: cancelados,
    ...(nota ? { nota } : {}),
    detalle,
    note: "Un lead por telefono; pedido = cualquier pedido de Woo (bot, asesora o web) del mismo celular,"
      + " no cancelado, dentro de los 7 dias siguientes al lead. Decide `maduros` (leads con sus 7 dias"
      + " cumplidos) con zCorregida (|z| >= 1,96). El codigo tambien baja el costo del modelo (~47% por"
      + " conversacion), asi que empatar en pedidos ya es ganar.",
  };
}

// ---------------------------------------------------------------------------
// Auditoria de ubicaciones (only=ubicaciones)
// ---------------------------------------------------------------------------
const UBICACION_META_RE = /ubic|gps|lat|lng|long|mapa|map|coord|location/i;

async function auditarUbicaciones(config, range) {
  if (!config.wooStoreUrl || !config.wooKey || !config.wooSecret) return { ok: false, error: "sin_woo" };
  const auth = `Basic ${btoa(`${config.wooKey}:${config.wooSecret}`)}`;
  const after = new Date(Date.parse(range.sinceIso) - 1000).toISOString().slice(0, 19);
  const before = new Date(Date.parse(range.untilIso) + 1000).toISOString().slice(0, 19);
  const pedidos = [];
  for (let page = 1; page <= 10; page += 1) {
    const q = new URLSearchParams({ after, before, dates_are_gmt: "true", status: "any", per_page: "100", page: String(page), orderby: "date", order: "desc",
      _fields: "id,number,status,date_created_gmt,payment_method,payment_method_title,billing,shipping,shipping_lines,meta_data,created_via" });
    const r = await fetchConTiempo(`${config.wooStoreUrl}/wp-json/wc/v3/orders?${q}`, { headers: { Authorization: auth, Accept: "application/json" } });
    if (!r.ok) return { ok: false, error: `woo ${r.status}` };
    const lote = await r.json();
    pedidos.push(...(Array.isArray(lote) ? lote : []));
    if (!Array.isArray(lote) || lote.length < 100) break;
  }
  const meta = (o, k) => (o.meta_data || []).find((m) => m.key === k)?.value;
  const resumen = {};
  const clavesUbicacion = {};
  const ejemplos = {};
  for (const o of pedidos) {
    const canal = String(meta(o, "kapta_channel") || meta(o, "source") || o.created_via || "?");
    const region = String(o.shipping?.state || o.billing?.state || "?");
    const ciudad = String(o.shipping?.city || o.billing?.city || "?");
    const envio = (o.shipping_lines || []).map((l) => l.method_title).join(" + ") || "?";
    const conUbic = meta(o, "_cod_ubicacion");
    const k = `${canal} | ${o.payment_method || "?"} | ${o.status}`;
    resumen[k] = resumen[k] || { pedidos: 0, conCodUbicacion: 0, lima: 0, limaConUbicacion: 0 };
    resumen[k].pedidos += 1;
    const esLima = /lima/i.test(region) || /^LIM$/i.test(region);
    if (esLima) resumen[k].lima += 1;
    if (conUbic) { resumen[k].conCodUbicacion += 1; if (esLima) resumen[k].limaConUbicacion += 1; }
    for (const m of o.meta_data || []) {
      if (!UBICACION_META_RE.test(m.key)) continue;
      const ck = `${canal} :: ${m.key}`;
      clavesUbicacion[ck] = (clavesUbicacion[ck] || 0) + 1;
      if (!ejemplos[ck]) ejemplos[ck] = { pedido: `#${o.number}`, valor: String(typeof m.value === "string" ? m.value : JSON.stringify(m.value)).slice(0, 220) };
    }
    const ek = `${canal} :: zona`;
    if (!ejemplos[ek]) ejemplos[ek] = { pedido: `#${o.number}`, region, ciudad, envio, metodo: o.payment_method_title || o.payment_method, created_via: o.created_via, claves: (o.meta_data || []).map((m) => m.key).filter((x) => !x.startsWith("_wc")).slice(0, 40) };
  }
  return { ok: true, range: { since: range.since, until: range.until }, total: pedidos.length, resumen, clavesUbicacion, ejemplos };
}

// z de dos proporciones, y la misma dividida por 1,51: las tasas diarias de este
// proyecto estan 2,28x sobredispersas respecto de la binomial (EXPERIMENTOS.md),
// asi que la z binomial sola sobreestima la significancia. Decidir con la
// corregida: |z| >= 1,96 es el 95%.
function zDosProporciones(a, b) {
  if (!a?.leads || !b?.leads) return null;
  const p1 = a.orders / a.leads;
  const p2 = b.orders / b.leads;
  const p = (a.orders + b.orders) / (a.leads + b.leads);
  const se = Math.sqrt(p * (1 - p) * (1 / a.leads + 1 / b.leads));
  if (!se) return null;
  const z = (p2 - p1) / se;
  return { z: round2(z), zCorregida: round2(z / 1.51) };
}

globalThis.__kenkuCampaignReport = { buildReport, buildConversion, buildTelegramSummary, fetchOrderAggregates, fetchBotOrders, fetchMetaInsights, fetchConversationStats, handleRequest, handler, resolveRange, normalizeWooOrder, shopifyPart, getConfig, resumenPruebaK, fetchPrimerTurno, auditarUbicaciones };
