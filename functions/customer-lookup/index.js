const DEFAULT_SHOP_DOMAIN = "kenkuperu.myshopify.com";
const DEFAULT_API_VERSION = "2026-04";

// Tiempos limite (2026-10-14). El nodo init-customer corta a los 30s y, si
// corta, la ejecucion muere y el lead se queda SIN respuesta del bot (3 leads
// de anuncio el 2026-10-13 23:11-23:17, cuando Shopify/Kapso estaban lentos).
// Ningun fetch tenia limite y la busqueda hace hasta 5 consultas en serie, asi
// que cada llamada lleva su tope y la busqueda entera un presupuesto: mejor
// tratar al lead como cliente nuevo que dejarlo sin atender.
const SHOPIFY_TIMEOUT_MS = 6000;
const SEARCH_BUDGET_MS = 15000;
const REFERRAL_TIMEOUT_MS = 8000;
const ALERT_TIMEOUT_MS = 4000;

// WooCommerce (kenku.pe desde la apertura del lunes 26-10-2026). Con
// STORE_BACKEND=woocommerce (secreto de la funcion; para probar, storeBackend en
// el input) el cliente se busca en los pedidos de WooCommerce por su celular
// (billing.phone, con o sin +51) y, mientras siga SHOPIFY_ADMIN_ACCESS_TOKEN, en
// Shopify en paralelo. Los clientes de Shopify NO se migraron: sin Shopify solo se
// reconoce a quien compro en la tienda nueva.
const WOO_TIMEOUT_MS = 6000;
const WOO_SEARCH_LIMIT = 20;
// No son compras: fallidos y borradores del checkout de bloques.
const WOO_SKIP_STATUSES = new Set(["failed", "checkout-draft", "trash"]);
// Codigo de departamento de WooCommerce -> nombre para el resumen de la direccion.
const WOO_STATE_NAMES = {
  AMA: "Amazonas", ANC: "Áncash", APU: "Apurímac", ARE: "Arequipa", AYA: "Ayacucho", CAJ: "Cajamarca",
  CAL: "Callao", CUS: "Cusco", HUV: "Huancavelica", HUC: "Huánuco", ICA: "Ica", JUN: "Junín",
  LAL: "La Libertad", LAM: "Lambayeque", LIM: "Lima", LMA: "Lima", LOR: "Loreto", MDD: "Madre de Dios",
  MOQ: "Moquegua", PAS: "Pasco", PIU: "Piura", PUN: "Puno", SAM: "San Martín", TAC: "Tacna",
  TUM: "Tumbes", UCA: "Ucayali",
};

async function fetchConTiempo(url, options = {}, ms = 6000) {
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

// Mapa deterministico anuncio (CTWA) -> handle del producto real. El titular/
// cuerpo del anuncio NO siempre resuelve por busqueda (ej. "Adios Irritacion
// Post-Afeitado" o "hongos en pies" caian en productos equivocados o en un set
// generico de suplementos), asi que fijamos el producto por el ad_id.
// Para agregar un anuncio nuevo: pon su Source ID (ad_id) -> handle del producto.
const AD_PRODUCT_MAP = {
  "120249262673040056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (variante)
  "120249262502140056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (variante)
  "120248946836410056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (variante)
  "120248946835720056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (variante)
  "120249262500370056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (variante)
  "120249262464100056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (variante)
  "120249114207730056": "iced-coffee-cafe-funcional-con-probioticos-activos-y-prebioticos-naturales-para-equilibrio-intestinal-y-microbiota-saludable-500-g-superhuman™",  // Digestion ligera en 10 segundos (variante)
  "120249116041530056": "iced-coffee-cafe-funcional-con-probioticos-activos-y-prebioticos-naturales-para-equilibrio-intestinal-y-microbiota-saludable-500-g-superhuman™",  // Digestion ligera en 10 segundos (confirmado por el dueno)
  "120249262670440056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",  // Noches Mas Tranquilas (confirmado por el dueno, SKU 456153444)
  "120248448610150056": "true-beauty-aceite-post-afeitado-donut-glaseado",           // Adios Irritacion Post-Afeitado
  "120249183604400267": "nails-repairing-suero-reparador-de-unas",                    // Elimina Hongos en Pies
  "120249183576750267": "nails-repairing-suero-reparador-de-unas",                    // Elimina Hongos en Pies (variante)
  "120249921111920267": "nails-repairing-suero-reparador-de-unas",                    // Elimina Hongos en Pies (variante)
  "120253622143320066": "nails-repairing-suero-reparador-de-unas",                    // Elimina Hongos en Pies (variante Terbifin, confirmado por el dueno)
  "120253622095980066": "nails-repairing-suero-reparador-de-unas",                    // Elimina Hongos en Pies (variante Terbifin, confirmado por el dueno)
  "120250561081440066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra
  "120250269305230267": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120249751052160267": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120253592159240066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120253592247800066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120253592159250066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120253592159230066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120253592247790066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120253592159130066": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels", // El poder de la semilla negra (variante -> Black Seed Oil)
  "120250238762300267": "nattokinase-mejora-la-circulacion-arterial-90-capsulas", // Lee esto si tienes la presion alta (Nattokinase)
  "120253556996440120": "sugar-control-gotas-liquidas-de-berberina-y-curcuma-30-ml", // Equilibrio de azucar para tu dia a dia (SUGAR CONTROL - Berberina y Curcuma)
  "120253553230980120": "sugar-control-gotas-liquidas-de-berberina-y-curcuma-30-ml", // Equilibrio de azucar para tu dia a dia (variante -> SUGAR CONTROL)
  "120246240033570250": "feel-virgin-gel-intimo-reafirmante-e-hidratante-con-aloe-vera-y-acido-hialuronico-30-ml", // FEEL VIRGIN – Gel Intimo
  "120248517618300056": "kojic-acid-turmeric-cleansing-pads",                        // Ilumina Tu Piel Apagada
  "120248448453350056": "hair-™-capsulas-para-crecimiento-capilar-con-hierro-hemo-biotina-y-quercetina-para-crecimiento-densidad-y-fuerza-formula-avanzada-natural-120-capsulas-superhuman™", // Recupera Fuerza y Densidad (Hair+)
  "120248592918830056": "hair-™-capsulas-para-crecimiento-capilar-con-hierro-hemo-biotina-y-quercetina-para-crecimiento-densidad-y-fuerza-formula-avanzada-natural-120-capsulas-superhuman™", // Recupera Fuerza y Densidad (variante -> Hair+)
  "120253283957870120": "shampoo-de-cebolla-rebrota-fortalecimiento-capilar-y-control-de-caida-con-romero-y-canela", // Mas densidad, menos caida (Shampoo de Cebolla REBROTA — confirmado por el dueno)
  "120248136956750056": "shampoo-biru-anticaspa-ideaslabco",                          // ¿Cansado de la caspa...? (Shampoo Biru Anticaspa)
  "120248136956730056": "shampoo-biru-anticaspa-ideaslabco",                          // ¿Cansado de la caspa...? (variante -> Shampoo Biru Anticaspa)
  "120248299887110056": "shampoo-biru-anticaspa-ideaslabco",                          // ¿Cansado de la caspa...? (variante -> Shampoo Biru Anticaspa)
  "120248446351820056": "truefem-balance-capsulas-para-el-equilibrio-hormonal-y-bienestar-femenino-60-capsulas-superhuman™", // Recupera Tu Equilibrio Diario (TrueFem Balance)
  "120248592509430056": "saffron-advanced-capsulas-naturales-para-elevar-el-animo-y-reducir-el-estres-frasco-60-capsulas-superhuman™", // Recupera Tu Equilibrio Diario (variante -> Saffron+ Advanced, confirmado por el dueno)
  "120248592492790056": "saffron-advanced-capsulas-naturales-para-elevar-el-animo-y-reducir-el-estres-frasco-60-capsulas-superhuman™", // Recupera Tu Equilibrio Diario (variante -> Saffron+ Advanced, confirmado por el dueno)
  "120248645582130056": "saffron-advanced-capsulas-naturales-para-elevar-el-animo-y-reducir-el-estres-frasco-60-capsulas-superhuman™", // Recupera Tu Equilibrio Diario (variante -> Saffron+ Advanced, confirmado por el dueno)
  "120253351277920120": "sovexa-cayenne-pepper-suplemento-botanico-para-circulacion-saludable-60-capsulas", // Piernas menos pesadas al final del dia (Cayenne Pepper)
  "120253351779620120": "suplemento-natural-para-higado-y-puede-favorecer-el-drenaje-del", // Drenaje linfatico suave y natural (LINFOVIT - Higado y Drenaje Linfatico)
  "120253351973130120": "suplemento-natural-para-higado-y-puede-favorecer-el-drenaje-del", // Drenaje linfatico suave y natural (variante -> LINFOVIT)
  "120253052315900120": "keratina-romero-ortiga-biotina-champu-nutritivo-y-regenerador-para-cabello-grueso-y-voluminoso-220-ml-tgideas™", // Revive Tu Cabello (Shampoo de Romero - Keratina+Romero+Ortiga+Biotina)
  "120253294318240120": "keratina-romero-ortiga-biotina-champu-nutritivo-y-regenerador-para-cabello-grueso-y-voluminoso-220-ml-tgideas™", // Revive Tu Cabello (variante -> Shampoo de Romero)
  "120253239645720120": "superhuman-focus-nootropico-natural-para-un-maximo-rendimiento-mental-potenciador-de-memoria-y-productividad", // Potencia tu enfoque diario (Focus+)
  "120253239652220120": "superhuman-focus-nootropico-natural-para-un-maximo-rendimiento-mental-potenciador-de-memoria-y-productividad", // Potencia tu enfoque diario (Focus+, variante)
  "120248370663120056": "prozenith-pro-capsules-capsulas-metabolicas-para-control-de-antojos-y-bienestar-metabolico-60-capsulas-superhuman™", // Controla tus antojos naturalmente (Prozenix Pro)
  "120248370653000056": "prozenith-pro-capsules-capsulas-metabolicas-para-control-de-antojos-y-bienestar-metabolico-60-capsulas-superhuman™", // Controla tus antojos naturalmente (variante -> Prozenix Pro)
  "120248563525800056": "magnesio-12-en-1-complex-capsulas-para-energia-relajacion-muscular-y-bienestar-integral-120-capsulas-superhuman™", // 12 Tipos de Magnesio (Magnesio 12 en 1 Complex)
  "120248592862470056": "magnesio-12-en-1-complex-capsulas-para-energia-relajacion-muscular-y-bienestar-integral-120-capsulas-superhuman™", // 12 Tipos de Magnesio (variante -> Magnesio 12 en 1 Complex)
  "120248519247800056": "kojic-acid-turmeric-cleansing-pads",                          // Ilumina Tu Piel Apagada (variante -> KojicPads)
  "120253082365510120": "nails-repairing-suero-reparador-de-unas",                    // Energia Sin Estimulantes (asignacion TEMPORAL por el dueno mientras corrige el anuncio)
  // 2026-12-03 (confirmado por el dueno): en 227 de 227 conversaciones del 29-nov al 2-dic el agente presento este producto.
  "120249652446500056": "aceite-corporal-magic-100-ml-rellena-tensa-reafirma-e-hidrata-tu-piel", // Reafirma e Hidrata Hoy (Aceite Corporal Magic)
  "120252904020210120": "nails-repairing-suero-reparador-de-unas",                    // Energia Sin Estimulantes (asignacion TEMPORAL por el dueno mientras corrige el anuncio)
  "120253082365500120": "nails-repairing-suero-reparador-de-unas",                    // Energia Sin Estimulantes (el creativo es el serum de hongos; el titular del enlace es de otro producto)
  "120252904445640120": "nails-repairing-suero-reparador-de-unas",                    // Energia Sin Estimulantes (4a variante; creativo del serum de hongos, confirmado por el dueno)
  // Agregados 2026-10-08, confirmados por el dueno: el texto de cada anuncio nombra el producto.
  "120248951609020250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120248951696410250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120248951851310250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120248951896670250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249015480410250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249015486920250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249130662500250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249131804010250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249131806310250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249131849470250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120249131869370250": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120254375108560066": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120254375115900066": "astaxantina-antioxidante-de-alta-potencia-120-capsulas", // 🔥 2 Unidades GRATIS (Astaxantina)
  "120248946823740056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120248946833320056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249262339190056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249262661240056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249262677660056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249279846750056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249279848360056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249279864460056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249279881130056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249279884230056": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz", // 🌙 Noches Más Tranquilas (Happy Kids)
  "120249263905810056": "magnesio-puro-spray-mineral-de-magnesio-para-alivio-muscular-sueno-y-estres-frasco-de-237-ml", // 🌙 Tu Ritual Antes De Dormir (Magnesio Puro Spray)
  "120249263966720056": "magnesio-puro-spray-mineral-de-magnesio-para-alivio-muscular-sueno-y-estres-frasco-de-237-ml", // 🌙 Tu Ritual Antes De Dormir (Magnesio Puro Spray)
  "120249283314910056": "magnesio-puro-spray-mineral-de-magnesio-para-alivio-muscular-sueno-y-estres-frasco-de-237-ml", // 🌙 Tu Ritual Antes De Dormir (Magnesio Puro Spray)
  "120249283327990056": "magnesio-puro-spray-mineral-de-magnesio-para-alivio-muscular-sueno-y-estres-frasco-de-237-ml", // 🌙 Tu Ritual Antes De Dormir (Magnesio Puro Spray)
  "120249283329120056": "magnesio-puro-spray-mineral-de-magnesio-para-alivio-muscular-sueno-y-estres-frasco-de-237-ml", // 🌙 Tu Ritual Antes De Dormir (Magnesio Puro Spray)
  "120253849488180120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120253987302850120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120253987455850120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120253987459770120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120253987463280120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120253987472460120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120253987482180120": "nails-repairing-suero-reparador-de-unas", // ⚡ Energía Sin Estimulantes (creativo del serum de hongos (Terbifin))
  "120243731623590120": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas", // 🚨 Frena la Caída Hoy (Pumpkin Seed Oil)
  "120243732511910120": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas", // 🚨 Frena la Caída Hoy (Pumpkin Seed Oil)
  "120244024658540120": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas", // 🚨 Frena la Caída Hoy (Pumpkin Seed Oil)
  "120254259840760120": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas", // 🚨 Frena la Caída Hoy (Pumpkin Seed Oil)
  "120254260439500120": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas", // 🚨 Frena la Caída Hoy (Pumpkin Seed Oil)
  "120254261056690120": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas", // 🚨 Frena la Caída Hoy (Pumpkin Seed Oil)
  "120249084384400056": "vital-moo™-calostro-bovino-en-polvo-con-30-inmunoglobulinas-igg-para-un-mejor-sistema-inmunologico-y-salud-digestiva-100-puro-y-natural-108-g-superhuman™", // 🌿 ¿Quieres fortalecer tus defensas naturalmente? (Vital Moo Calostro)
  "120249084404830056": "vital-moo™-calostro-bovino-en-polvo-con-30-inmunoglobulinas-igg-para-un-mejor-sistema-inmunologico-y-salud-digestiva-100-puro-y-natural-108-g-superhuman™", // 🌿 ¿Quieres fortalecer tus defensas naturalmente? (Vital Moo Calostro)
  // OJO: 120254274798910120 y 120254275289330120 tambien se titulan "Energia Sin
  // Estimulantes" pero su texto es de Oxido Nitrico: NO son el serum.
};

// Respaldo por TITULAR del anuncio. Meta genera variantes del mismo creativo con
// adIds nuevos, y cada variante entraba sin mapear: el cliente quedaba mal
// atendido hasta que alguien agregaba el id a mano. Estos titulares identifican
// el producto sin ambiguedad, asi que una variante nueva se resuelve sola.
//
// SOLO titulares inequivocos. Quedan FUERA a proposito:
//  - "Recupera Tu Equilibrio Diario": el mismo titular se uso para TrueFem
//    Balance y para Saffron+ Advanced. Sin el adId no se puede decidir.
//  - "Energia Sin Estimulantes": el titular no corresponde al creativo (el video
//    es el serum de hongos). Una variante futura si podria ser un energizante.
// Ante la duda, NO agregar: es preferible la alerta y que lo confirme el dueno.
const AD_HEADLINE_MAP = {
  "elimina hongos en pies": "nails-repairing-suero-reparador-de-unas",
  "adios irritacion post-afeitado": "true-beauty-aceite-post-afeitado-donut-glaseado",
  "el poder de la semilla negra": "purely-nutrient-ethiopian-black-seed-oil-aceite-de-semilla-negra-etiope-alta-potencia-60-softgels",
  "ilumina tu piel apagada": "kojic-acid-turmeric-cleansing-pads",
  "controla tus antojos naturalmente": "prozenith-pro-capsules-capsulas-metabolicas-para-control-de-antojos-y-bienestar-metabolico-60-capsulas-superhuman™",
  "12 tipos de magnesio": "magnesio-12-en-1-complex-capsulas-para-energia-relajacion-muscular-y-bienestar-integral-120-capsulas-superhuman™",
  "potencia tu enfoque diario": "superhuman-focus-nootropico-natural-para-un-maximo-rendimiento-mental-potenciador-de-memoria-y-productividad",
  "drenaje linfatico suave y natural": "suplemento-natural-para-higado-y-puede-favorecer-el-drenaje-del",
  "piernas menos pesadas al final del dia": "sovexa-cayenne-pepper-suplemento-botanico-para-circulacion-saludable-60-capsulas",
  "revive tu cabello": "keratina-romero-ortiga-biotina-champu-nutritivo-y-regenerador-para-cabello-grueso-y-voluminoso-220-ml-tgideas™",
  "cansado de la caspa": "shampoo-biru-anticaspa-ideaslabco",
  "mas densidad menos caida": "shampoo-de-cebolla-rebrota-fortalecimiento-capilar-y-control-de-caida-con-romero-y-canela",
  "recupera fuerza y densidad": "hair-™-capsulas-para-crecimiento-capilar-con-hierro-hemo-biotina-y-quercetina-para-crecimiento-densidad-y-fuerza-formula-avanzada-natural-120-capsulas-superhuman™",
  "feel virgin": "feel-virgin-gel-intimo-reafirmante-e-hidratante-con-aloe-vera-y-acido-hialuronico-30-ml",
  // "presion alta" no devuelve nada en el catalogo (el producto se llama
  // "Mejora de Circulacion Arterial"), asi que sin este respaldo el bot ofrecia
  // suplementos masculinos a quien venia por la presion.
  "si tienes la presion alta": "nattokinase-mejora-la-circulacion-arterial-90-capsulas",
  "equilibrio de azucar": "sugar-control-gotas-liquidas-de-berberina-y-curcuma-30-ml",
  // 2026-10-08 (confirmado por el dueno). "2 Unidades GRATIS" queda FUERA: es una
  // promo generica que puede reusarse con otro producto.
  "quieres fortalecer tus defensas naturalmente": "vital-moo™-calostro-bovino-en-polvo-con-30-inmunoglobulinas-igg-para-un-mejor-sistema-inmunologico-y-salud-digestiva-100-puro-y-natural-108-g-superhuman™",
  "tu ritual antes de dormir": "magnesio-puro-spray-mineral-de-magnesio-para-alivio-muscular-sueno-y-estres-frasco-de-237-ml",
  "noches mas tranquilas": "happy-kids™-roll-on-calmante-con-magnesio-natural-3-oz",
  "frena la caida hoy": "pumpkin-seed-oil-crecimiento-y-densidad-capilar-semillas-de-calabaza-120-capsulas-blandas",
};

// Normaliza un titular para comparar: sin acentos, sin emojis ni signos, en
// minusculas y con espacios colapsados.
function normalizeHeadline(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Resuelve el producto del anuncio: primero por adId (autoritativo, lo confirma
// el dueno), y si no esta, por titular. Devuelve null si ninguno resuelve.
function resolveAdProductHandle(adReferral) {
  const adId = adReferral && adReferral.adId;
  if (adId && AD_PRODUCT_MAP[adId]) return { handle: AD_PRODUCT_MAP[adId], via: "ad_id" };
  const headline = normalizeHeadline(adReferral && adReferral.headline);
  if (!headline) return null;
  for (const [key, handle] of Object.entries(AD_HEADLINE_MAP)) {
    // La clave tambien se normaliza, asi no importa como este escrita en el mapa
    // (acentos, guiones, comas). Contencion porque los titulares reales traen
    // emojis o texto extra ("❄️ ¿Cansado de la caspa que aparece todo el tiempo?").
    if (headline.includes(normalizeHeadline(key))) return { handle, via: "headline" };
  }
  return null;
}

// Busca al cliente en Shopify por telefono (o email) para reconocer clientes
// recurrentes: si existe, devuelve sus datos y su direccion guardada para que
// el bot solo CONFIRME la direccion en lugar de volver a pedir todos los datos.

const CUSTOMER_LOOKUP_QUERY = `#graphql
  query CustomersByQuery($query: String!) {
    customers(first: 10, query: $query) {
      nodes {
        id
        displayName
        firstName
        lastName
        email
        phone
        numberOfOrders
        amountSpent { amount currencyCode }
        note
        tags
        defaultAddress {
          firstName
          lastName
          phone
          address1
          address2
          city
          province
          country
          zip
        }
        lastOrder { id name processedAt }
      }
    }
  }`;

async function handler(request, env = globalThis) {
  return handleRequest(request, env);
}

if (typeof addEventListener === "function") {
  addEventListener("fetch", (event) => {
    event.respondWith(handleRequest(event.request, globalThis));
  });
}

async function handleRequest(request, env = globalThis) {
  try {
    const payload = await readJson(request);
    const input = unwrapInput(payload);
    enrichPhoneFromContext(input, payload);

    const phone = normalizePhone(input.phone || "");
    const email = normalizeEmail(input.email || "");
    const woo = getStoreBackend(env, input) === "woocommerce";
    const tienda = woo ? "la tienda" : "Shopify";
    // La variante que ya tiene la conversacion manda sobre recalcularla: el agente
    // vuelve a llamar customer_lookup a mitad de charla, a veces con un celular que
    // el cliente recien dio, y recalcular lo cambiaria de brazo en pleno experimento.
    // La prueba T11 (D/K) solo reparte leads de ANUNCIO, asi que la variante se
    // fija despues de leer el referral.
    const promo = promoDelLead(payload, phone);
    const asignar = (adReferral) => ({ ab: varianteDelLead(payload, phone, { anuncio: esLeadDeAnuncio(adReferral) }), promo });

    if (!phone && !email && !input.debugQuery) {
      // Sin telefono no podemos buscar al cliente en Shopify, PERO si el lead
      // vino de un anuncio (CTWA) igual debemos leer el adReferral: antes se
      // retornaba aqui y el anuncio se perdia, dejando al bot sin saber el
      // producto (pedia link/captura en vez de reconocerlo).
      const adReferral = await fetchAdReferral(env, payload);
      const asignada = asignar(adReferral);
      await alertUnmappedAd(env, adReferral, input.phone || "");
      return json({
        ok: true,
        found: false,
        reason: "missing_phone",
        phone: null,
        adReferral,
        vars: buildFlowVars(null, null, adReferral, "", contactIdentity(input), asignada),
        message: `No hay telefono para buscar al cliente en ${tienda}; tratalo como cliente nuevo.`
          + " ESTE LEAD NO TIENE CELULAR (entro por username de WhatsApp): no podemos contactarlo"
          + " fuera del chat ni coordinar la entrega. Pide su numero de celular JUNTO con la"
          + " direccion, en el mismo mensaje, apenas llegues a datos de envio. NO cierres el"
          + " pedido sin el."
          + (adReferral ? " Llego desde un anuncio (adReferral): deduce el producto del headline/body del anuncio y presentalo directo; NO pidas link ni captura." : ""),
      });
    }

    // Modo WooCommerce: sin token de Shopify no es un error (Shopify cierra el 27-10).
    const config = woo ? getWooLookupConfig(env) : getConfig(env);
    const conversationId = payload.whatsapp_context?.conversation?.id
      || payload.execution_context?.context?.conversation_id;
    const [search, adReferral] = await Promise.all([
      woo
        ? searchCustomersWoo(config, { phone, email, debugQuery: input.debugQuery })
        : searchCustomers(config, { phone, email, debugQuery: input.debugQuery }),
      fetchAdReferral(env, payload),
    ]);
    // El tipo de entrada sale del mismo fetch del referral, asi que el registro
    // A/B va DESPUES y no en paralelo: sin eso no se puede guardar en la clave.
    const asignada = asignar(adReferral);
    await logAbLead(env, conversationId, asignada.ab, adReferral?.entryType || "otro", asignada.promo, phone,
      esLeadDeAnuncio(adReferral) ? "anuncio" : "organico");
    await alertUnmappedAd(env, adReferral, phone);
    if (!search.candidates.length && search.allFailed) {
      // En modo WooCommerce van igual las vars (como cliente nuevo): sin ellas el bot
      // pierde el producto del anuncio y la variante, no solo la direccion.
      return json({
        ok: false, found: false, reason: "lookup_failed", error: search.lastError, adReferral,
        ...(woo ? { store: null, vars: buildFlowVars(null, null, adReferral, phone, contactIdentity(input), asignada) } : {}),
      });
    }
    const match = pickBestMatch(search.candidates, { phone, email, debug: Boolean(input.debugQuery) });

    if (!match) {
      return json({
        ok: true,
        found: false,
        phone: phone || null,
        email: email || null,
        adReferral,
        ...(woo ? { store: null } : {}),
        vars: buildFlowVars(null, null, adReferral, phone, contactIdentity(input), asignada),
        message: `Cliente nuevo: no hay registro previo en ${tienda}. Captura los datos normalmente.`
          + (adReferral ? " OJO: llego desde un anuncio (adReferral); si su mensaje no deja claro el producto, deducelo del headline/body del anuncio." : ""),
      });
    }

    const address = match.defaultAddress || null;
    const addressSummary = buildAddressSummary(address);
    const ordersCount = Number(match.numberOfOrders || 0);

    return json({
      ok: true,
      found: true,
      customer: {
        id: match.id,
        firstName: match.firstName || null,
        lastName: match.lastName || null,
        displayName: match.displayName || null,
        email: match.email || null,
        phone: match.phone || phone || null,
        ordersCount,
        totalSpent: match.amountSpent ? `${match.amountSpent.amount} ${match.amountSpent.currencyCode}` : null,
        lastOrderName: match.lastOrder?.name || null,
        lastOrderAt: match.lastOrder?.processedAt || null,
        tags: match.tags || [],
      },
      address: address
        ? {
            firstName: address.firstName || null,
            lastName: address.lastName || null,
            phone: address.phone || null,
            address1: address.address1 || null,
            address2: address.address2 || null,
            city: address.city || null,
            province: address.province || null,
            zip: address.zip || null,
          }
        : null,
      addressSummary,
      adReferral,
      // Modo WooCommerce: donde se encontro ("woocommerce" o "shopify").
      ...(woo ? { store: search.source || null } : {}),
      vars: buildFlowVars(match, addressSummary, adReferral, phone, contactIdentity(input), asignada),
      hint: (ordersCount > 0
        ? "Cliente recurrente: saludalo con cercania y, al llegar al envio, CONFIRMA la direccion guardada en vez de pedir todos los datos de nuevo."
        : "Cliente registrado sin pedidos previos: confirma sus datos guardados antes de usarlos.")
        + (adReferral ? " Llego desde un anuncio (adReferral): si su mensaje no deja claro el producto, deducelo del headline/body del anuncio." : ""),
    });
  } catch (error) {
    return json({ ok: false, found: false, reason: "lookup_error", error: safeError(error) });
  }
}

async function searchCustomers(config, { phone, email, debugQuery }, options = {}) {
  const queries = [];
  if (debugQuery) queries.push(String(debugQuery));
  const digits = phoneDigits(phone);
  const local = digits.startsWith("51") && digits.length === 11 ? digits.slice(2) : digits;
  if (email) {
    queries.push(`email:${escapeCustomerSearch(email)}`);
  }
  if (phone) queries.push(`phone:${escapeCustomerSearch(phone)}`);
  if (digits) queries.push(`phone:${digits}`);
  if (local && local !== digits) queries.push(`phone:${local}`);
  if (local) queries.push(local);

  const seen = new Set();
  const candidates = [];
  let failures = 0;
  let lastError = null;
  const deadline = options.deadline || Date.now() + SEARCH_BUDGET_MS;
  for (const query of queries) {
    // Modo WooCommerce: si Shopify ya fallo una vez (cerrado o colgado), no se insiste.
    if (options.stopOnFailure && failures > 0) {
      failures += 1;
      continue;
    }
    if (Date.now() + SHOPIFY_TIMEOUT_MS > deadline) {
      // Presupuesto agotado: las consultas que faltan cuentan como fallidas.
      failures += 1;
      lastError = lastError || "presupuesto de busqueda agotado";
      continue;
    }
    let data;
    try {
      data = await shopifyGraphql(config, CUSTOMER_LOOKUP_QUERY, { query });
    } catch (error) {
      failures += 1;
      lastError = safeError(error);
      continue;
    }
    for (const node of data.customers?.nodes || []) {
      if (!node?.id || seen.has(node.id)) continue;
      seen.add(node.id);
      candidates.push(node);
    }
    if (candidates.length >= 10) break;
  }
  return { candidates, allFailed: queries.length > 0 && failures === queries.length, lastError };
}

function pickBestMatch(candidates, { phone, email, debug }) {
  if (!candidates.length) return null;
  if (debug && !phone && !email) return candidates[0];
  const scored = candidates
    .map((customer) => {
      let score = 0;
      if (phone && (samePhoneDigits(customer.phone, phone) || samePhoneDigits(customer.defaultAddress?.phone, phone))) score += 100;
      if (email && normalizeEmail(customer.email) === email) score += 80;
      score += Math.min(Number(customer.numberOfOrders || 0), 20);
      return { customer, score };
    })
    .filter((item) => item.score >= 80)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.customer || null;
}

// La direccion guardada se le muestra tal cual al cliente en el Msg 8 ("¿Te lo
// enviamos a [direccion], como la vez pasada?"). Pegar los campos sin filtrar
// daba "-, 980187619, -, Puente Piedra" (4b0c8b7e), "CARHUAZ / Carhuaz /
// Carhuaz" (0799ade2) o "Por el mercado, Por el mercado, Chumbivilcas"
// (d1d45fc3): 9 de 76 Msg 8 revisados el 2026-11-05. Se limpia cada trozo (sin
// guiones sueltos, celulares ni repetidos) y, si de la calle/referencia no queda
// nada con letras, no hay direccion que confirmar: null, y el bot la pide normal.
function buildAddressSummary(address) {
  if (!address) return null;
  const vistos = new Set();
  const limpiar = (valor) => String(valor || "")
    .split(/\s*[,/|]\s*/)
    .map((t) => t.replace(/\s+/g, " ").trim().replace(/^[\s\-–—.#]+|[\s\-–—.]+$/g, ""))
    .filter((t) => {
      if (!t) return false;
      if (/9\d{8}/.test(t.replace(/[\s-]/g, ""))) return false; // un celular metido en la direccion
      // Sin letras solo sobrevive un numero de puerta ("2450", "123A"); "-",
      // "." o una ristra de digitos no son direccion.
      if (!/[a-záéíóúñü]/i.test(t) && !/^\d{1,5}[a-z]?$/i.test(t)) return false;
      const clave = t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      if (vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    });
  const calle = [...limpiar(address.address1), ...limpiar(address.address2)];
  if (!calle.some((t) => t.replace(/[^a-záéíóúñü]/gi, "").length >= 3)) return null;
  const zona = [...limpiar(address.city), ...limpiar(address.province)];
  return [...calle, ...zona].join(", ");
}

function getConfig(env = globalThis) {
  const shopDomain = env.SHOPIFY_SHOP_DOMAIN || env.sHOPIFYSHOPDOMAIN || globalThis.SHOPIFY_SHOP_DOMAIN || DEFAULT_SHOP_DOMAIN;
  const apiVersion = env.SHOPIFY_API_VERSION || env.sHOPIFYAPIVERSION || globalThis.SHOPIFY_API_VERSION || DEFAULT_API_VERSION;
  const token = env.SHOPIFY_ADMIN_ACCESS_TOKEN || env.sHOPIFYADMINACCESSTOKEN || globalThis.SHOPIFY_ADMIN_ACCESS_TOKEN;
  if (!token) throw new Error("Missing SHOPIFY_ADMIN_ACCESS_TOKEN");
  return { shopDomain, apiVersion, token };
}

// ---------------------------------------------------------------------------
// WooCommerce
// ---------------------------------------------------------------------------

function envValue(env, name) {
  const mangled = name.replace(/_/g, "").replace(/^./, (c) => c.toLowerCase());
  return env?.[name] || env?.[mangled] || globalThis[name] || globalThis[mangled] || "";
}

// El input (storeBackend) manda, para probar; si no, el secreto STORE_BACKEND. Sin nada: Shopify, como siempre.
function getStoreBackend(env, input = {}) {
  const override = String(input?.storeBackend || input?.store_backend || "").trim().toLowerCase();
  if (override === "woocommerce" || override === "shopify") return override;
  return String(envValue(env, "STORE_BACKEND")).trim().toLowerCase() === "woocommerce" ? "woocommerce" : "shopify";
}

function getWooLookupConfig(env = globalThis) {
  const storeUrl = String(envValue(env, "WOO_STORE_URL")).trim().replace(/\/+$/, "");
  const key = envValue(env, "WOO_CONSUMER_KEY");
  const secret = envValue(env, "WOO_CONSUMER_SECRET");
  const token = envValue(env, "SHOPIFY_ADMIN_ACCESS_TOKEN");
  return {
    woo: storeUrl && key && secret ? { storeUrl, key, secret } : null,
    // Shopify sigue sumando mientras tenga token y responda (clientes de antes de la apertura).
    shopify: token
      ? {
          shopDomain: envValue(env, "SHOPIFY_SHOP_DOMAIN") || DEFAULT_SHOP_DOMAIN,
          apiVersion: envValue(env, "SHOPIFY_API_VERSION") || DEFAULT_API_VERSION,
          token,
        }
      : null,
  };
}

// WooCommerce primero (lo mas reciente) y Shopify en paralelo, con el mismo
// presupuesto de tiempo de siempre. Si WooCommerce lo encuentra no se espera a
// Shopify. Devuelve candidatos con la forma del cliente de Shopify, para que
// pickBestMatch y la respuesta no cambien.
async function searchCustomersWoo(config, { phone, email, debugQuery }) {
  const deadline = Date.now() + SEARCH_BUDGET_MS;
  const wooTask = config.woo
    ? searchWooOrders(config.woo, { phone, email }, deadline).then((r) => ({ ok: true, ...r }), (error) => ({ ok: false, error: safeError(error) }))
    : Promise.resolve({ ok: false, error: "Missing WOO_STORE_URL, WOO_CONSUMER_KEY or WOO_CONSUMER_SECRET" });
  const shopTask = config.shopify
    ? searchCustomers(config.shopify, { phone, email, debugQuery }, { deadline, stopOnFailure: true })
      .catch((error) => ({ candidates: [], allFailed: true, lastError: safeError(error) }))
    : null;

  const wooResult = await wooTask;
  if (wooResult.ok && wooResult.candidates.length) {
    return { candidates: wooResult.candidates, allFailed: false, lastError: null, source: "woocommerce" };
  }
  const shopResult = shopTask ? await shopTask : null;
  if (shopResult?.candidates?.length) {
    return { candidates: shopResult.candidates, allFailed: false, lastError: null, source: "shopify" };
  }
  // Basta con que una tienda haya respondido para tratarlo como cliente nuevo.
  const answered = wooResult.ok || Boolean(shopResult && !shopResult.allFailed);
  return {
    candidates: [],
    allFailed: !answered,
    lastError: wooResult.ok ? null : [wooResult.error, shopResult?.lastError].filter(Boolean).join(" | "),
    source: null,
  };
}

// Pedidos del cliente en WooCommerce. La busqueda de pedidos (?search=) mira el
// indice de la direccion de facturacion, que incluye el celular; se busca por los 9
// digitos para encontrarlo con o sin +51 y despues se confirma el numero exacto.
async function searchWooOrders(woo, { phone, email }, deadline) {
  const digits = phoneDigits(phone);
  const national = digits.startsWith("51") && digits.length === 11 ? digits.slice(2) : digits;
  const terms = [];
  if (national.length >= 7) terms.push(national);
  if (email) terms.push(email);
  if (!terms.length) return { candidates: [] };

  const matched = new Map();
  let failures = 0;
  let lastError = null;
  for (const term of terms) {
    const remaining = deadline - Date.now();
    if (remaining < 1000) {
      failures += 1;
      lastError = lastError || "presupuesto de busqueda agotado";
      continue;
    }
    try {
      for (const order of await wooSearchOrders(woo, term, Math.min(WOO_TIMEOUT_MS, remaining))) {
        if (!order?.id || !isWooPurchase(order)) continue;
        const byPhone = phone && samePhoneDigits(order.billing?.phone, phone);
        const byEmail = email && normalizeEmail(order.billing?.email) === email;
        if (byPhone || byEmail) matched.set(order.id, order);
      }
    } catch (error) {
      failures += 1;
      lastError = safeError(error);
    }
    if (matched.size) break;
  }
  if (failures === terms.length) throw new Error(lastError || "WooCommerce no respondio");
  return { candidates: matched.size ? [wooCustomerFromOrders([...matched.values()])] : [] };
}

// Cuenta como compra: no los fallidos ni los borradores, ni un pago en linea (Flow)
// que nunca se pago. Los contra entrega cuentan siempre, como en Shopify.
function isWooPurchase(order) {
  if (WOO_SKIP_STATUSES.has(order.status)) return false;
  const online = order.payment_method && order.payment_method !== "cod";
  return !(online && !order.date_paid_gmt && (order.status === "pending" || order.status === "cancelled"));
}

async function wooSearchOrders(woo, term, ms) {
  const query = new URLSearchParams({
    search: term,
    per_page: String(WOO_SEARCH_LIMIT),
    status: "any",
    orderby: "date",
    order: "desc",
    _fields: "id,number,status,total,currency,date_created_gmt,date_paid_gmt,payment_method,customer_id,billing,line_items",
  });
  const response = await fetchConTiempo(`${woo.storeUrl}/wp-json/wc/v3/orders?${query}`, {
    headers: {
      Authorization: `Basic ${btoa(`${woo.key}:${woo.secret}`)}`,
      Accept: "application/json",
      "User-Agent": "Kenku-Kapso-Lookup/1.0",
    },
  }, ms);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`WooCommerce ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

// Pedidos del mismo cliente -> el "cliente" con la forma que devuelve Shopify. La
// direccion es la del pedido mas reciente: address_1 = direccion, address_2 =
// referencia, city = distrito, state = codigo del departamento (LMA, ARE...).
function wooCustomerFromOrders(orders) {
  const sorted = [...orders].sort((a, b) => String(b.date_created_gmt || "").localeCompare(String(a.date_created_gmt || "")));
  const last = sorted[0];
  // Nombre y direccion: del pedido vigente mas reciente que tenga direccion. Un
  // pedido cancelado suele ser el que tenia la direccion mal (por eso se cayo).
  const conDireccion = sorted.find((o) => !["cancelled", "refunded", "failed"].includes(o.status)
    && buildAddressSummary({ address1: o.billing?.address_1, address2: o.billing?.address_2 }));
  const billing = (conDireccion || last).billing || {};
  const firstName = String(billing.first_name || "").trim() || null;
  const lastName = String(billing.last_name || "").trim() || null;
  const spent = sorted
    .filter((order) => order.status !== "cancelled" && order.status !== "refunded")
    .reduce((sum, order) => sum + (Number(order.total) || 0), 0);
  const customerId = Number(last.customer_id || 0);
  return {
    // Los pedidos contra entrega son de invitado (sin cuenta): sin id.
    id: customerId > 0 ? `woo-customer-${customerId}` : null,
    displayName: [firstName, lastName].filter(Boolean).join(" ") || null,
    firstName,
    lastName,
    email: billing.email || null,
    phone: billing.phone || null,
    numberOfOrders: sorted.length,
    amountSpent: { amount: spent.toFixed(2), currencyCode: last.currency || "PEN" },
    note: null,
    tags: [],
    defaultAddress: {
      firstName,
      lastName,
      phone: billing.phone || null,
      address1: billing.address_1 || null,
      address2: billing.address_2 || null,
      city: billing.city || null,
      province: WOO_STATE_NAMES[billing.state] || billing.state || null,
      country: billing.country || "PE",
      zip: billing.postcode || null,
    },
    lastOrder: {
      id: String(last.id),
      name: `#${last.number || last.id}`,
      processedAt: last.date_created_gmt ? `${String(last.date_created_gmt).slice(0, 19)}Z` : null,
    },
    recentOrder: wooRecentOrder(sorted),
  };
}

// Pedido vigente mas reciente (sin cancelados ni devueltos), para el modo
// postventa: ver recentOrderVars.
function wooRecentOrder(sortedOrders) {
  const order = sortedOrders.find((o) => !["cancelled", "refunded", "failed"].includes(o.status));
  if (!order?.date_created_gmt) return null;
  return {
    name: `#${order.number || order.id}`,
    processedAt: `${String(order.date_created_gmt).slice(0, 19)}Z`,
    status: order.status || null,
    items: wooOrderItems(order.line_items),
  };
}

// "2x SUPER HUMAN Ethiopian Black Seed Oil, 1x Cayenne Pepper": lo que compro,
// para que en postventa el bot de el modo de uso sin preguntar el producto y
// no confunda "Super Human" (el que ya compro) con un pedido nuevo. Medido
// 2026-11-05: 4 de 5 clientes en postventa preguntaron como tomarlo y el bot
// les pidio el nombre; al darlo, les presento el producto como venta nueva.
function wooOrderItems(lineItems) {
  if (!Array.isArray(lineItems)) return null;
  const items = lineItems
    .map((li) => {
      const nombre = String(li?.name || "").split(/\s[–—-]\s|\s\(/)[0].trim().slice(0, 70);
      return nombre ? `${Number(li.quantity) || 1}x ${nombre}` : null;
    })
    .filter(Boolean);
  return items.length ? items.join(", ") : null;
}

async function shopifyGraphql(config, query, variables) {
  const response = await fetchConTiempo(`https://${config.shopDomain}/admin/api/${config.apiVersion}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": config.token,
    },
    body: JSON.stringify({ query, variables }),
  }, SHOPIFY_TIMEOUT_MS);
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) {
    throw new Error(JSON.stringify(payload.errors || payload));
  }
  return payload.data;
}

// Variables de flujo que Kapso aplica automaticamente desde la respuesta
// (clave "vars"): asi el resultado queda disponible via get_variable tanto si
// la funcion corre como nodo del workflow (init-customer) como si la llama el
// agente como herramienta.
function buildFlowVars(match, addressSummary, adReferral, phone, contact = {}, asignada = {}) {
  // Lead SIN telefono: llego por username de WhatsApp. No tenemos como
  // contactarlo fuera del chat ni coordinar la entrega, asi que el bot debe
  // pedir el celular COMO PARTE de los datos de envio (no al final).
  const needsPhone = !isPeruMobile(phone);
  return {
    needs_phone: needsPhone,
    contact_username: contact.username || null,
    known_customer_found: Boolean(match),
    known_customer_name: match?.firstName || match?.displayName || null,
    known_customer_id: match?.id || null,
    known_address: addressSummary || null,
    ad_referral_headline: adReferral?.headline || null,
    ad_referral_body: adReferral?.body || null,
    ad_referral_source_type: adReferral?.sourceType || null,
    ad_referral_ad_id: adReferral?.adId || null,
    ad_referral_source_url: adReferral?.sourceUrl || null,
    // Handle del producto EXACTO del anuncio: por ad_id si esta mapeado, si no
    // por titular inequivoco. Si viene, el bot debe presentar ESE producto y no
    // adivinar. ad_referral_match_via dice cual de los dos lo resolvio.
    ad_referral_product_handle: resolveAdProductHandle(adReferral)?.handle || null,
    ad_referral_match_via: resolveAdProductHandle(adReferral)?.via || null,
    ab_variant: asignada.ab || abVariant(phone),
    // Segundo eje, independiente: prueba del empuje al 3x2 (ver promoVariant).
    promo_variant: asignada.promo || promoVariant(phone),
    // "consulta" | "link" | "otro" — como llego el lead (ver classifyEntry).
    entry_type: adReferral?.entryType || "otro",
    ...recentOrderVars(match?.recentOrder),
  };
}

// Compra reciente -> modo postventa. Medido 2026-11-03: en 72 h, 37 clientes que
// acababan de comprar recibieron 129 mensajes de venta (14 con el 10% de
// descuento), 27 en las 2 h siguientes a su compra. Pasa asi: el cliente responde
// "ok" a la confirmacion, la conversacion ya estaba cerrada y se abre otra; el bot
// lo trataba como lead nuevo y arrancaba la presentacion y los seguimientos. Con
// estas variables el agente responde en modo postventa y check-coverage
// (fu-terminal) no arranca los seguimientos.
const RECENT_ORDER_HOURS = 72;

function recentOrderVars(order, now = Date.now()) {
  const at = Date.parse(order?.processedAt || "");
  const hours = (now - at) / 3600000;
  if (!order?.name || !Number.isFinite(hours) || hours < 0 || hours > RECENT_ORDER_HOURS) {
    return { recent_order_name: null, recent_order_at: null, recent_order_hours: null, recent_order_items: null };
  }
  return {
    recent_order_name: order.name,
    recent_order_items: order.items || null,
    recent_order_at: new Date(at).toISOString(),
    recent_order_hours: Math.round(hours * 10) / 10,
  };
}

// Asignacion A/B deterministica por telefono (hash FNV-1a mod 2): reparto
// ~50/50 uniforme y estable — el mismo cliente cae SIEMPRE en la misma
// variante, y create-shopify-order puede recalcularla solo con el telefono.
//
// A = control: presentacion completa y cierra pidiendo ubicacion (Lima/provincia).
// C = cierra invitando la duda del cliente en vez de pedirle logistica.
//
// La variante B (precio + cantidad en el mismo turno) se retiro el 2026-08-25:
// con 5.406 leads en dos semanas quedo en 3,14% contra 4,05% del control, un
// 22% PEOR (z~1,8, p~0,07). No concluyente al 95%, pero sin ninguna señal a
// favor, asi que no valia seguir gastandole la mitad del trafico.
function fnv1a(text) {
  let h = 2166136261;
  const s = String(text || "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// PRUEBA TERMINADA el 2026-09-15: C no movio nada y se apago. Todos van a A.
//
// Resultado sobre 28 ago - 14 sep, en el segmento que estaba preacordado para
// decidir (leads que entran con "Tengo una consulta"): A 928 leads / 45 pedidos
// / 4,85%, C 948 / 45 / 4,75%. Lift -2%, z = -0,10. Identicas.
//
// La mejor prueba de que ese -2% es ruido esta en el segmento "otro", donde C
// trata a los leads EXACTAMENTE igual que A y por lo tanto la diferencia real
// es cero por construccion: ahi salio -9% (z = -0,64). El piso de ruido de la
// medicion es mas grande que el efecto medido.
//
// Lo que NO quedo resuelto: los leads "consulta" siguen siendo el agujero del
// embudo. Invitar su duda en vez de pedirles la ubicacion no fue la solucion.
//
// PRUEBA EN CURSO desde el 2026-09-26: A = control, D = presentacion por
// send-presentation (una llamada al modelo en vez de ~18; ver COSTOS.md).
//
// Hash NUEVO con sal ("present:") y pasado por mix32, en vez de reusar el de A/C:
// asi los clientes que estuvieron en C no caen en bloque en D, y el reparto queda
// independiente del eje de promo (que usa otra sal). Sin mix32 el bit bajo de
// FNV-1a seria el mismo con cualquier sal — ver el comentario de promoVariant.
//
// "N" = lead SIN telefono (entro por username): queda FUERA del experimento y
// recibe el control. Dos motivos: el pedido se le atribuye con el celular que da
// al cerrar, no con el que se hasheo al entrar (no hay ninguno), asi que no se
// puede medir limpio; y el envio por BSUID es el camino con mas riesgo de falla
// silenciosa, que no conviene estrenar dentro de la prueba. El reporte no cuenta
// la N en ninguna de las dos columnas.
//
// create-shopify-order tiene una COPIA de esta funcion: tienen que ser
// identicas (hay un test que lo verifica).
//
// "K" = brazo de la prueba T11 (ficha compacta de 2 mensajes, ver abVariant).
// Esta en el set para que un lead que entro como K siga en K si el agente lo
// vuelve a buscar, y que siga en K aunque se apague la prueba a mitad de charla.
const VARIANTES_AB = new Set(["A", "D", "K", "N"]);
const VARIANTES_PROMO = new Set(["P1", "P2"]);
// Las que dejan telefono -> variante para cruzar las ventas de asesora (logAbLead).
const VARIANTES_CON_TELEFONO = new Set(["A", "D", "K"]);

function varianteDelLead(payload, phone, opciones = {}) {
  const v = String(payload?.execution_context?.vars?.ab_variant || payload?.vars?.ab_variant || "").trim().toUpperCase();
  return VARIANTES_AB.has(v) ? v : abVariant(phone, opciones);
}

function promoDelLead(payload, phone) {
  const v = String(payload?.execution_context?.vars?.promo_variant || payload?.vars?.promo_variant || "").trim().toUpperCase();
  return VARIANTES_PROMO.has(v) ? v : promoVariant(phone);
}

// PRUEBA T11 — D vs K ("ficha compacta de 2 mensajes", PRUEBAS_AB_MIREVA.md).
// DORMIDA mientras esto sea false: todos siguen en D. Con true, los leads de
// ANUNCIO con telefono se reparten 50/50 D/K por telefono; sin anuncio o sin
// telefono -> D (sin anuncio no hay contraste: K recibiria la misma compacta).
// create-shopify-order tiene una COPIA de este interruptor: cambiar los dos.
// Plan: inscripcion 17-nov a 14-dic (4 semanas), lectura 21-dic. Al cerrar,
// volver a false (o dejar el brazo ganador) y anotarlo en EXPERIMENTOS.md.
const PRUEBA_K_ACTIVA = false;

function abVariant(phone, { anuncio = false, activa = PRUEBA_K_ACTIVA } = {}) {
  const digits = String(phone || "").replace(/\D/g, "");
  // Prueba A/D cerrada el 2026-10-25: D gano (27-sep a 24-oct sin los dias con
  // cortes: A 12,49% vs D 13,16%, z +1,12, y D es ~25% mas barato). D al 100%,
  // incluidos los leads sin telefono (send-presentation ya envia por BSUID).
  // Reparto que se uso: if (!digits) return "N"; return mix32(fnv1a(`present:${digits}`)) % 2 === 0 ? "A" : "D";
  // Prueba A/C (terminada): return fnv1a(digits) % 2 === 0 ? "A" : "C";
  if (!activa || !anuncio || !digits) return "D";
  return brazoFicha(digits);
}

// El brazo T11 que le toca a un telefono, SOLO por el telefono (sin mirar el
// anuncio ni el interruptor): es lo que recalcula la lectura offline, y en los
// leads sin anuncio da el piso de ruido gratis (D y K reciben lo mismo).
// Sal propia "ficha:" + mix32: ortogonal a "present:" (A/D), "promo:" (P1/P2) y
// "fu4:" (seguimientos F/R de check-coverage); sin mix32 el bit bajo de FNV-1a
// seria el mismo con cualquier sal (ver promoVariant). El celular se lleva a la
// forma 51XXXXXXXXX: "+51 965 391 481", "965391481" y "51965391481" caen igual
// (create-shopify-order lo recalcula con el celular que el cliente escribe).
function brazoFicha(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 9) digits = `51${digits}`;
  if (!digits) return "D";
  return mix32(fnv1a(`ficha:${digits}`)) % 2 === 0 ? "D" : "K";
}

// Mismo criterio que send-presentation/conversacionPaga: el lead viene de un
// anuncio si llega CUALQUIERA de las ad_referral_* que esa funcion mira. Si no
// coincidieran, un K "sin anuncio" para una recibiria la ficha en la otra.
function esLeadDeAnuncio(adReferral) {
  if (!adReferral) return false;
  return [adReferral.adId, adReferral.headline, adReferral.sourceUrl, resolveAdProductHandle(adReferral)?.handle]
    .some((v) => String(v ?? "").trim());
}

// SEGUNDO EJE, independiente del A/C: prueba del empuje al 3x2.
//
// Va con sal ("promo") para que el reparto sea ortogonal al de abVariant: cada
// celda (A/P1, A/P2, C/P1, C/P2) recibe ~25% del trafico y cada experimento
// queda balanceado respecto del otro. Asi se pueden medir los dos a la vez sin
// que se contaminen, en vez de tener que parar la C —que recien lleva 4 dias—
// para arrancar este.
//
// P1 = control: upsell suave una vez, como hasta ahora.
// P2 = el 3x2 se presenta como la opcion principal, con el precio por unidad.
//
// Por que se prueba: en el peor escenario de costos (envio S/20, 60% de entrega)
// un 3x2 deja S/117.40 de contribucion contra S/55.60 de una unidad — 2,1x —
// porque el envio y el riesgo de rechazo se pagan una sola vez. Mover 50 pedidos
// al mes de 1 unidad a 3x2 son ~S/3.090, sin trafico nuevo.
// OJO con el hash: el bit bajo de FNV-1a es solo la paridad de los XOR, asi que
// `fnv1a(x + sal) % 2` queda PERFECTAMENTE correlacionado con `fnv1a(x) % 2` —
// probado: con sal salian solo las celdas A/P2 y C/P1, 50% cada una, y las otras
// dos vacias. Por eso este eje pasa el hash por un mezclador (avalancha estilo
// murmur3) antes de tomar el bit: ahi si los bits altos y bajos se independizan.
// abVariant queda intacto a proposito: cambiarlo reasignaria de variante a los
// clientes que ya estan dentro de la prueba A/C.
function mix32(value) {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return h >>> 0;
}

// PRUEBA TERMINADA el 2026-09-14: P2 perdio y se apago. Todos van a P1.
//
// Resultado sobre 31 ago - 13 sep: P2 dio S/7,04 de ingreso por lead contra
// S/9,88 de P1, un -29% en la metrica que estaba preacordada para decidir. Y
// perdio en las CUATRO columnas, incluidas las dos que la hipotesis decia que
// iba a subir: 1,76 unidades por pedido contra 1,93, y S/173,51 de ticket
// contra S/191,15. Empujar el 3x2 como opcion principal vendio menos unidades,
// no mas.
//
// Se deja el hash y el eje intactos a proposito: la infraestructura sirve para
// la proxima prueba de promos. Para reactivarla, devolver el return de abajo.
function promoVariant(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "P1";
  return "P1";
  // return mix32(fnv1a(`promo:${digits}`)) % 2 === 0 ? "P1" : "P2";
}

// De que forma entro el lead, leido del PRIMER mensaje del cliente:
//   "consulta" -> trae el texto del boton de WhatsApp de Shopify ("Tengo una
//                 consulta"): el cliente llego con una PREGUNTA concreta.
//   "link"     -> solo pego un link de producto, sin texto.
//   "otro"     -> saludo suelto, texto libre, o entro por anuncio.
// Es el 48% y el 48% del trafico respectivamente (medido el 2026-08-25 sobre
// las conversaciones recientes), y hasta ahora el bot trataba a los tres igual.
const CONSULTA_MARKERS = ["tengo una consulta", "tengo una pregunta", "quisiera consultar"];

function classifyEntry(firstInboundText) {
  const raw = String(firstInboundText || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  if (!raw.trim()) return "otro";
  for (const marker of CONSULTA_MARKERS) {
    if (raw.includes(marker)) return "consulta";
  }
  // Link de producto sin nada mas alrededor.
  const withoutLinks = raw.replace(/https?:\/\/\S+/g, "").trim();
  if (raw.includes("kenku.pe/products") && withoutLinks.length < 12) return "link";
  return "otro";
}

// Registra el lead A/B una sola vez por conversacion (clave idempotente por
// conversationId; si ya existe, no reescribe para conservar la fecha original).
// campaign-report agrega estos eventos para comparar conversion por variante.
// Dia calendario en Lima (UTC-5, sin DST) en formato YYYY-MM-DD.
function limaDayNow() {
  return new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function logAbLead(env, conversationId, variant, entryType = "otro", promo = "P1", phone = "", canal = "") {
  try {
    const kv = env.KV || globalThis.KV;
    if (!kv || !conversationId || !variant) return;
    // La fecha (dia Lima), la variante y el tipo de entrada van EN EL NOMBRE de
    // la clave: asi el reporte cuenta listando y no necesita un kv.get por clave
    // (con miles de leads eso tumbaba al worker). El valor queda para depurar.
    // El tipo de entrada va 4to a proposito: el reporte lee dia y variante por
    // posicion (partes 1 y 2) y los segmentos extra no lo afectan.
    const day = limaDayNow();
    // El eje de promo va 5to y el canal ("anuncio" | "organico", desde la prueba
    // T11) 6to: la K solo se reparte en anuncio, asi que el control de K es la D
    // DE ANUNCIO y el reporte tiene que poder separarla. El conversationId queda
    // SIEMPRE ultimo para que el reporte lo lea por posicion negativa.
    const key = `abx_lead:${day}:${variant}:${entryType}:${promo}:${canal ? `${canal}:` : ""}${conversationId}`;
    if (await kv.get(key)) return;
    await kv.put(key, JSON.stringify({ variant, entryType, promo, ...(canal ? { canal } : {}), at: new Date().toISOString() }), { expirationTtl: 90 * 24 * 3600 });
    // Telefono -> variante, para atribuir los pedidos que NO crea el bot. Cuando
    // una asesora toma la conversacion y cierra la venta desde el dashboard, el
    // pedido no pasa por create-shopify-order y el reporte no lo veia: el primer
    // pedido de la variante D (#KP136948, 26-sep) fue asi. Con esta clave el
    // reporte busca el telefono del pedido y sabe de que variante era el lead.
    // Solo A, D y K: la N no cuenta en el experimento. Ultimos 9 digitos, igual
    // que en el reporte (celular peruano sin el 51).
    const nueve = String(phone || "").replace(/\D/g, "").slice(-9);
    if (VARIANTES_CON_TELEFONO.has(variant) && nueve.length === 9) {
      // `at` = primer contacto: si la clave ya existe con hora y la misma
      // variante, se conserva (un pedido de asesora cuenta desde el PRIMER
      // contacto, no desde la ultima vez que escribio).
      const previa = JSON.parse((await kv.get(`abx_phone:${nueve}`)) || "null");
      if (!(previa?.at && previa.variant === variant)) {
        await kv.put(`abx_phone:${nueve}`, JSON.stringify({ variant, promo, day, conversationId, ...(canal ? { canal } : {}), at: new Date().toISOString() }), { expirationTtl: 90 * 24 * 3600 });
      } else if (canal === "anuncio" && previa.canal !== "anuncio") {
        // Ya era lead (organico) de la misma variante y ahora vuelve por anuncio:
        // se marca el canal sin mover el primer contacto.
        await kv.put(`abx_phone:${nueve}`, JSON.stringify({ ...previa, canal }), { expirationTtl: 90 * 24 * 3600 });
      }
      // Una marca por lead nuevo (no solo por primer contacto) con todo en el
      // NOMBRE: el reporte cuenta telefonos UNICOS por variante y canal listando,
      // sin un kv.get por telefono. Si solo se escribiera en el primer contacto,
      // un conocido que vuelve contaria en K (cambia de variante) y no en D.
      if (canal) await kv.put(`abx_tel:${day}:${variant}:${canal}:${nueve}`, "1", { expirationTtl: 90 * 24 * 3600 });
    }
  } catch {
    // best effort
  }
}

// Busca el referral CTWA (anuncio de origen) en los mensajes de la conversacion
// via el proxy Meta de Kapso. Meta solo lo adjunta al primer mensaje enviado
// directo desde el click en el anuncio; si no hay KAPSO_API_KEY o contexto de
// conversacion, devuelve null sin romper el lookup.
async function fetchAdReferral(env, payload) {
  const apiKey = env.KAPSO_API_KEY || env.kAPSOAPIKEY || globalThis.KAPSO_API_KEY || "";
  const p = payload || {};
  const conv = p.whatsapp_context?.conversation || {};
  const conversationId = conv.id || p.execution_context?.context?.conversation_id;
  // En los payloads reales el phone_number_id viene en
  // execution_context.system.whatsapp_config, no en whatsapp_context.
  const phoneNumberId =
    conv.phone_number_id ||
    p.whatsapp_context?.phone_number_id ||
    p.execution_context?.system?.whatsapp_config?.phone_number_id ||
    p.execution_context?.context?.phone_number_id;
  if (!apiKey || !conversationId || !phoneNumberId) return null;

  try {
    const url = `https://api.kapso.ai/meta/whatsapp/v24.0/${phoneNumberId}/messages`
      + `?conversation_id=${encodeURIComponent(conversationId)}&limit=100`;
    const response = await fetchConTiempo(url, { headers: { "X-API-Key": apiKey } }, REFERRAL_TIMEOUT_MS);
    if (!response.ok) return null;
    const data = await response.json();
    const messages = data?.data || [];
    // El endpoint devuelve del mas nuevo al mas viejo: el PRIMER mensaje del
    // cliente es el ultimo entrante de la lista.
    let firstInbound = null;
    for (const message of messages) {
      if (message?.kapso?.direction === "inbound") firstInbound = message;
    }
    const entryType = classifyEntry(
      firstInbound?.kapso?.content || firstInbound?.text?.body || ""
    );
    for (const message of messages) {
      const ref = message?.referral;
      if (!ref) continue;
      return {
        sourceType: ref.source_type || null,
        sourceUrl: ref.source_url || null,
        adId: ref.source_id || null,
        headline: ref.headline || null,
        body: ref.body ? String(ref.body).slice(0, 500) : null,
        mediaType: ref.media_type || null,
        entryType,
      };
    }
    // Sin referral igual devolvemos el tipo de entrada: es el dato que usa la
    // variante C para decidir como cerrar la presentacion.
    if (entryType !== "otro") return { entryType };
  } catch {
    // El referral es informativo: si falla, el lookup sigue sin el.
  }
  return null;
}

// Alerta en tiempo real: si un lead llega desde un anuncio (CTWA) cuyo ad_id NO
// esta en AD_PRODUCT_MAP, el bot no puede reconocer el producto con seguridad.
// Avisamos por Telegram (via notify-team) para mapearlo rapido. Determinístico:
// corre al inicio de cada conversacion, no depende del LLM. Dedupe por ad_id
// (1 aviso cada 6h) para no spamear si el mismo anuncio trae muchos leads.
async function alertUnmappedAd(env, adReferral, phone) {
  try {
    const adId = adReferral && adReferral.adId;
    if (!adId || AD_PRODUCT_MAP[adId]) return;
    const apiKey = env.KAPSO_API_KEY || env.kAPSOAPIKEY || globalThis.KAPSO_API_KEY || "";
    if (!apiKey) return;

    const kv = env.KV || globalThis.KV;
    const dedupeKey = `unmapped_ad_alert:${adId}`;
    if (kv) {
      if (await kv.get(dedupeKey)) return;
      await kv.put(dedupeKey, "1", { expirationTtl: 6 * 60 * 60 });
    }

    const headline = String(adReferral.headline || "(sin titular)").slice(0, 120);
    // Si el respaldo por titular ya lo resolvio, el cliente NO quedo mal
    // atendido: la alerta es solo para que se fije el adId en el mapa.
    const fallback = resolveAdProductHandle(adReferral);
    const covered = fallback && fallback.via === "headline";
    const note = covered
      ? `Anuncio "${headline}" (adId ${adId}) sin adId en el mapa, PERO el respaldo por titular lo resolvio a "${fallback.handle}": el cliente si fue atendido con el producto correcto. Agrega el adId al mapa cuando puedas (no es urgente).`
      : `Anuncio "${headline}" (adId ${adId}) SIN producto asignado y el titular tampoco lo resuelve. El bot NO puede reconocer el producto y el cliente queda mal atendido. Pasale a Claude el adId + producto.`;
    await fetchConTiempo("https://api.kapso.ai/platform/v1/functions/00dd67bd-df4b-4477-af5c-2530c44a5b60/invoke", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify({
        input: {
          reason: covered ? "ANUNCIO SIN MAPEAR (cubierto por titular)" : "ANUNCIO SIN MAPEAR",
          skipStoreWebhook: true,
          phone: String(phone || ""),
          product: headline,
          note,
        },
      }),
    }, ALERT_TIMEOUT_MS);
  } catch {
    // best-effort: nunca bloquea el lookup del cliente
  }
}

function unwrapInput(payload) {
  if (payload && typeof payload.input === "object" && payload.input !== null) return payload.input;
  return payload || {};
}

function enrichPhoneFromContext(input, payload) {
  const p = payload || {};
  // Identidad alterna del contacto: los leads que llegan por USERNAME de
  // WhatsApp (Meta 2026) no exponen telefono — solo username y
  // business_scoped_user_id. La guardamos siempre para que el flujo sepa
  // distinguir "no tengo telefono" de "no lo busque".
  const convo = p.whatsapp_context?.conversation || {};
  if (!input.username) {
    input.username = convo.username || p.execution_context?.context?.username || null;
  }
  if (!input.businessScopedUserId) {
    input.businessScopedUserId = convo.business_scoped_user_id
      || p.execution_context?.context?.business_scoped_user_id
      || null;
  }
  if (input.phone) return;
  const phone =
    convo.phone_number ||
    p.execution_context?.context?.phone_number ||
    p.execution_context?.context?.contact?.phone_number;
  if (phone) input.phone = phone;
}

async function readJson(request) {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function normalizePhone(value) {
  const digits = phoneDigits(value);
  if (!digits) return "";
  if (digits.startsWith("51") && digits.length === 11) return `+${digits}`;
  if (digits.length === 9) return `+51${digits}`;
  return `+${digits}`;
}

function phoneDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function contactIdentity(input) {
  return {
    username: input?.username || null,
    businessScopedUserId: input?.businessScopedUserId || null,
  };
}

// Celular peruano valido: 9 digitos que empiezan en 9 (con o sin prefijo 51).
// Sirve para distinguir un numero real de un vacio o de un placeholder.
function isPeruMobile(value) {
  let digits = phoneDigits(value);
  if (digits.startsWith("51") && digits.length === 11) digits = digits.slice(2);
  return digits.length === 9 && digits.startsWith("9");
}

function samePhoneDigits(a, b) {
  const da = phoneDigits(a);
  const db = phoneDigits(b);
  if (!da || !db) return false;
  if (da === db) return true;
  return da.slice(-9) === db.slice(-9);
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.includes("@") ? email : "";
}

function escapeCustomerSearch(value) {
  return String(value || "").replace(/["'\\]/g, " ").trim();
}

function safeError(error) {
  return String(error?.message || error || "unknown_error").slice(0, 500);
}

function json(body) {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

globalThis.__kenkuCustomerLookup = { resolveAdProductHandle, AD_PRODUCT_MAP, handler, handleRequest, pickBestMatch, buildAddressSummary, normalizePhone, abVariant, brazoFicha, esLeadDeAnuncio, buildFlowVars, PRUEBA_K_ACTIVA, promoVariant, varianteDelLead, logAbLead, getStoreBackend, wooCustomerFromOrders, wooRecentOrder, wooOrderItems, recentOrderVars, RECENT_ORDER_HOURS };
