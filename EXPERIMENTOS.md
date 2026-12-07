# Experimentos vivos — kenku-sales-bot

Tres cosas se estan midiendo a la vez. Los tres son independientes entre si,
pero se leen distinto y en fechas distintas. Este archivo existe para no
confundirlos.

Como leer cualquiera de los tres:

```
POST /platform/v1/functions/e7c39748-c57c-4322-b532-a31d9ac5949b/invoke
{"input": {"only": "ab",         "key": "<INTERNAL_REPORT_KEY>", "since": "...", "until": "..."}}
{"input": {"only": "conversion", "key": "<INTERNAL_REPORT_KEY>", "since": "...", "until": "..."}}
{"input": {"only": "orders",     "key": "<INTERNAL_REPORT_KEY>", "since": "...", "until": "..."}}
```

El `/invoke` de Kapso a veces corre codigo viejo y devuelve `{"error":"Internal
server error"}` o ceros: hay que reintentar hasta que responda `ok: true`.

**Desde el 2026-09-26 la key en el BODY devuelve 403** con una pagina HTML de
bloqueo (algo delante de Kapso filtra un token con forma de secreto en el
cuerpo). Pasarla por header funciona:
`-H "x-dashboard-key: <INTERNAL_REPORT_KEY>"` y sacar `"key"` del input.

**La trampa del borde (corregida el 2026-09-06).** El reporte PEDIA los datos en
UTC (`${until}T23:59:59Z`) pero los agrupa por dia de LIMA. Como el dia de Lima X
va de X 05:00Z a X+1 04:59Z, al ultimo dia del rango se le perdian las ultimas 5
horas (19:00 a 23:59 de Lima) y al principio se colaban 5 horas del dia anterior
como un dia parcial fantasma.

Lo grave no era el faltante sino su sesgo: sobre el 4 de septiembre daba 499
conversaciones y 8 pedidos contra 607 y 13 reales — **18% menos conversaciones
pero 38% menos pedidos**, porque la noche convierte mejor que el promedio. El dia
del borde no salia incompleto, salia con la tasa hundida. Eso hizo parecer al
lunes el peor dia de la semana (1,93%) cuando en realidad es 2,38%: los cuatro
lunes de agosto caian justo en el borde de los tramos consultados.

Ya esta corregido en `resolveRange` (funcion `limaWindowIso`), asi que cualquier
rango devuelve los mismos numeros por dia. Si en el futuro un dia da distinto
segun el rango que lo pida, ese es el sintoma de que la ventana volvio a estar
mal.

**MIRAR SIEMPRE `notes.convTruncated`.** `fetchConversationStats` corta en
MAX_CONV_PAGES (50 paginas x 100 por numero), asi que un rango de ~14 dias con
este volumen trunca el conteo de CONVERSACIONES pero no el de PEDIDOS: los dias
del principio quedan con el denominador chico y la tasa sale inflada. Pasó de
verdad el 2026-08-31: un rango de 18-31 ago daba 22 ago = 140 conversaciones y
9,29%, cuando el dia real fue 658 conversaciones y 1,98%. Sobre ese numero falso
se construyo toda una hipotesis de "la calidad del trafico varia muchisimo entre
dias" que era pura ilusion.

Regla practica: **pedir la conversion en rangos de 7 dias o menos**, y si
`convTruncated` viene `true`, partir el rango y volver a preguntar. Los tres
tramos de la linea base de abajo estan verificados con `convTruncated: false`.

---

## 1. Modelo del sales-agent

**Estado: corriendo `google/gemini-3.7-flash` desde el 2026-09-05 ~22:55 (Lima).**

| | |
|---|---|
| **Modelo actual** | `google/gemini-3.7-flash`, `provider_model_id` `a88e0501-2f81-4e01-831f-0fed220cc0bc` (OpenRouter) |
| **Puesto** | 2026-09-05 ~22:55 hora Lima, por PATCH del definition (lock_version 18784 -> 18785) |
| **RESULTADO (6-12 sep)** | 4.362 convs, 108 pedidos, **2,48%** · z corregida **1,05** · **sin efecto detectable** |
| **Leido** | 2026-09-14 sobre la ventana preacordada de 7 dias |
| **Revertir** | gpt-4.1-mini: `6172658f-422b-4224-8df3-d7795fbc5cc3` / gpt-4.1: `de8992a1-6f21-4a30-9d37-f8645f66e14e` |

## VEREDICTO (leido el 2026-09-14): el modelo NO es la palanca

**Ventana preacordada 6-12 sep: 4.362 conversaciones, 108 pedidos, 2,48%**
contra la base de 2,13%. z binomial 1,58; **z corregida por sobredispersion
1,05**. El umbral de 2 sigmas estaba en 2,79%. **Sin efecto detectable.**

Y paso exactamente lo que la advertencia de los dos dias anticipaba:

| Dia | | Tasa | Sobre su dia |
|---|---|---|---|
| 6 sep | dom | 3,41% | 1,17x |
| 7 sep | lun | 3,36% | 1,41x |
| 8 sep | mar | 2,61% | 1,06x |
| 9 sep | mie | **1,38%** | **0,63x** |
| 10 sep | jue | **1,58%** | **0,78x** |
| 11 sep | vie | 2,39% | 1,21x |
| 12 sep | sab | 2,50% | 1,42x |

Arranco con dos dias muy buenos y se desinflo, igual que gpt-4.1. **Dos modelos,
dos semanas, dos veces sin señal.** Ese es el hallazgo que mas vale: dejar de
buscar conversion en el modelo y buscarla en otro lado.

**El 13 de septiembre dio 4,42%** (domingo, 1,52x su dia). Sumandolo, la ventana
da 2,75% con z corregida 2,04. **No cuenta como evidencia**: es un dia agregado
despues de ver que era bueno, que es justo como se fabrican los falsos positivos.
Queda anotado para la proxima lectura, no para esta.

**Aun asi, gemini se queda.** No porque convierta mejor —eso quedo sin probar—
sino porque:

- **Cuesta ~1/10 de gpt-4.1 y ~1/2 de mini** (41% menos tokens y mas barato por
  token). Con 2,48% no hay penalidad de conversion que compensar.
- En `evals/` saco 23/23 dos veces; mini saco 20/23.
- **Cero precios inventados en 140 pedidos.** El unico que la auditoria marco
  (#KP134191, S/134,10 sobre S/149) es el descuento de 10% del 6to recordatorio,
  que el prompt autoriza expresamente.
- Cancelaciones a 24 h: 8% contra 20% de gpt-4.1 (no significativo, pero no hay
  ninguna señal en contra).

**Cuidado al comparar los dos tramos de prompt.** Viejo (6-10): 2,49%. Nuevo
(11-13): 3,21%. Tentador, pero el tramo nuevo tiene solo 3 dias, incluye el
domingo de 4,42% y son 1.869 conversaciones. No alcanza para atribuirle nada al
cambio de prompt.

---

**Los dos primeros dias NO fueron evidencia, y habia una razon concreta y medida
para decirlo:** gpt-4.1 arranco con el mismo numero y termino en nada.

| Primeros 2 dias | Convs | Pedidos | Tasa | z |
|---|---|---|---|---|
| gpt-4.1 | 1.118 | 38 | 3,40% | 2,94 |
| gemini | 1.357 | 46 | 3,39% | 3,21 |
| *gpt-4.1, semana completa* | *3.006* | *71* | *2,36%* | *0,88* |

(z binomiales, sin corregir. Corregidas por sobredispersion: 1,95, 2,12 y 0,58.)

Ajustado por dia de la semana el arranque de gemini es incluso **mas flojo**:
1,17x (domingo) y 1,41x (lunes) sobre el promedio de cada dia, contra 1,40x y
1,54x de los dos primeros dias de gpt-4.1.

Dos dias es exactamente el tamaño de muestra que ya engaño una vez, en este
mismo experimento y con una semana de diferencia. Lo unico que sostienen es que
**no se rompio nada**, que era la pregunta del chequeo de salud.

El veredicto es el 13 de septiembre. Con ~4.700 conversaciones el umbral de 3
sigmas **corregido por sobredispersion** queda en **3,08%** (no en 2,76%, que es
el binomial crudo y esta mal). gemini va en 3,39%: lo pasaria, pero con mucho
menos margen del que sugiere la z sin corregir.

**Por que este y no mini.** El laboratorio de `evals/` lo midio sobre ocho
conversaciones reales: 23/23 reglas y 8/8 casos, repetido en **dos corridas
independientes** y con 41% menos tokens que gpt-4.1. Ningun otro candidato de
los nueve probados le empato; mini saco 20/23. Detalle en `evals/README.md`.

**Lo que eso NO dice.** El laboratorio mide calidad de respuesta, no ventas. Que
gemini gane ahi no garantiza que mueva la conversion: hay que medirlo en
produccion con la misma vara con la que se midio gpt-4.1, contra la misma linea
base de 2,13%.

**El cambio se hizo a las 22:55 de Lima**, asi que la ultima hora del 5 de
septiembre queda mezclada entre los dos modelos. Es despreciable, pero por eso el
primer dia limpio de gemini es el 6 y el cierre de gpt-4.1 se lee sobre 1-5 sep.

**CUIDADO al leer el 13: el prompt cambio el 11 de septiembre.** Se agrego la
regla de fotos entrantes (el agente no recibe el contenido de las imagenes, asi
que tiene prohibido afirmar que producto aparece en una foto) y se saco la
"captura" como forma de identificar productos. Toca al ~18% de las
conversaciones, que es donde el cliente manda alguna foto.

Es una variable nueva en mitad de la medicion, decidida a sabiendas: el bot
estaba mandando foto, video y precio del producto equivocado a leads pagos, y
eso costaba mas que la limpieza del experimento. Al leer el 13, la semana queda
partida: **6-10 sep con el prompt viejo, 11-13 con el nuevo**. Si el resultado
cae cerca del umbral, comparar los dos tramos antes de concluir.

### Chequeo de salud del primer dia — correr despues de CUALQUIER cambio de modelo

La conversion tarda una semana en decir algo, pero un modelo nuevo puede romper
la toma de pedidos **el primer dia y en silencio**: las conversaciones siguen
pareciendo normales y lo que falla esta al final del embudo. Esto es exactamente
lo que `evals/` NO puede medir —el laboratorio corre con resultados de
herramienta grabados, asi que nunca ve un `create_shopify_order` de verdad.

Sobre el primer dia completo, tres cosas:

**a) Cantidad de pedidos.** Rango normal diario: ~6 a 20. Cero o muy pocos con
un volumen de conversaciones normal significa que el agente dejo de llamar
`create_shopify_order`, o le manda argumentos que la funcion rechaza. Son
conversaciones que llegan hasta el final y no terminan en pedido: el peor lugar
para perderlas.

**b) Precios de los pedidos creados.** Es la falla mas cara y la razon por la que
se eligio el modelo. **Usar `only=orders`**, que lista cada pedido con su codigo,
su total, sus unidades y el precio de lista de cada linea:

```
{"input": {"only": "orders", "key": "<INTERNAL_REPORT_KEY>", "since": "...", "until": "..."}}
```

**Mirar solo `priceIssues`**, que ya viene calculado: lista los pedidos cuya
mercaderia no cuadra con precio de lista, 3x2 (1 gratis por cada 3 del mismo
producto) ni 5x3 (2 gratis por cada 5). Si viene vacio, no hubo precios
inventados. Precedente real: el pedido #KP131702, cotizado al cliente a S/80 y
creado a S/149.

**Dos trampas que ya dieron falsos positivos** (2026-09-07, auditando a mano
antes de que la funcion lo calculara sola):

- **El envio no esta en `lineItems`.** Tres pedidos sanos aparecieron cobrados
  S/10 por encima del precio de lista; ese S/10 era el delivery. Por eso la
  escalera se compara contra `subtotal` (= `originalTotal` - `shipping`), nunca
  contra el total.
- **Olvidar el 5x3.** #KP132119 llevaba 5 unidades a S/89 cobradas S/267, que es
  exactamente 3 x 89. Una regla que solo conoce el 3x2 lo marca como inventado.

Las dos juntas hicieron que gpt-4.1 pareciera tener 4 pedidos mal cotizados
contra 0 de gemini. Con la regla corregida los dos tienen **cero**. Es el tipo de
error que hay que cuidar especialmente: confirmaba la decision que ya estaba
tomada.

**No usar el AOV para esto.** Sube igual si el bot vende bundles o si infla
precios; sirve de alarma, no de veredicto.

**Los cancelados quedan en `total: 0`** pero conservan `originalTotal`. Auditar
siempre `originalTotal`: si no, un pedido cancelado parece cotizado a cero.

**c) Ejecuciones falladas.** Contar las que terminaron en error o `handoff` y
compararlas contra un dia normal. Un salto en `create-shopify-order` o
`quote-order` es el modelo mandando argumentos que antes mandaba bien.

**Si a, b o c salen mal, revertir sin esperar confirmacion.** Un pedido mal
cotizado cuesta plata de verdad y esperar no lo mejora. Si el dato es dudoso,
preguntar primero.

**Resultado del chequeo sobre gemini** (6 sep, primeras ~9 horas, parcial):

- **a) Cantidad: bien.** 333 conversaciones y 11 pedidos a las 9 horas; el dia
  completo cerro en 696 y 24. Por encima del ritmo normal, no por debajo.
- **b) Precios: bien, y auditado uno por uno.** El AOV del dia daba S/234,18, un
  52% arriba del rango historico (S/118-153), que es justo como se veria un
  precio inventado. No lo era. Con `only=orders`: 11 pedidos, S/2.576, 26
  unidades, **S/99,08 por unidad**. Los once cuadran, cada descuento es
  exactamente un 3x2 y **ningun `perUnit` supera el precio de lista**.
  El unico que a simple vista no cuadraba era #KP132767 (S/725 sobre S/864 de
  lista): el 3x2 se aplico a los 3 Focus Plus, que son el mismo producto, y no a
  los 3 cafes, que son dos productos distintos (2 Mushroom + 1 Iced). Correcto
  para un 3x2 por producto.
- **c) Ejecuciones falladas: cero** desde el cambio.

**La leccion de (b), que es la que hay que recordar: un AOV alto no decide
nada.** Sube igual si el bot vende bundles (lo que queremos) o si inventa
precios (lo que mas nos cuesta). Sirve de alarma; el veredicto sale de
`only=orders`, mirando total contra unidades pedido por pedido.

---

### 1.b Lo que dejo el experimento de gpt-4.1 (cerrado el 2026-09-05)

| | |
|---|---|
| **Corrio** | 2026-08-31 ~13:55 a 2026-09-05 ~22:55 (hora Lima) |
| **Que cambio** | `sales-agent`: gpt-4.1-mini -> gpt-4.1 (`de8992a1-6f21-4a30-9d37-f8645f66e14e`) |
| **Como se midio** | `only=conversion`, antes/contra-despues. NO es A/B: el modelo se configura por nodo, no por conversacion. |

**Linea base (gpt-4.1-mini, 10-31 ago): 12.203 conversaciones, 260 pedidos, 2,13%.**

**Marcha del experimento** (dias completos, ya con la ventana corregida):

| Dia | Convs | Pedidos | Tasa |
|---|---|---|---|
| 1 sep | 579 | 20 | 3,45% |
| 2 sep | 539 | 18 | 3,34% |
| 3 sep | 648 | 6 | 0,93% |
| 4 sep | 607 | 13 | 2,14% |
| 5 sep | 633 | 14 | 2,21% |

**CIERRE: 3.006 conversaciones, 71 pedidos, 2,36%** contra 2,13% de base.
z = 0,88, con umbrales en 2,66% (2 sigmas) y 2,92% (3 sigmas): **sin señal**.
gpt-4.1 no movio la conversion de forma detectable y costaba S/7.555/mes de mas;
para pagarse necesitaba ~3,4%. Verificado con `convTruncated: false`.

La fila del 5 se habia leido antes a las 22:55 de Lima, con el dia sin terminar:
daba 572 conversaciones y 10 pedidos (1,75%). Completa da 633 y 14 (2,21%). Ese
es el tamaño del error de leer un dia en curso, y es del mismo signo que la
trampa del borde: la noche convierte mejor, asi que el dia parcial siempre sale
con la tasa hundida.

El 0,93% del 3 de septiembre asusta pero no es anomalo: es el segundo dia mas
bajo de 32, y el peor fue el 14 de agosto con 0,79%, con mini. Dias cerca del 1%
pasaron cuatro veces en agosto. Verificado que el bot no fallo ese dia: 70,5% de
las conversaciones vio precio (rango normal 63-78%), cero mensajes de ambiguedad
al cliente y una sola ejecucion fallida.

**Conversion por dia de la semana** (agosto-septiembre, ventana corregida), util
para leer cualquier dia suelto antes de alarmarse:

| | dom | mar | lun | mie | jue | vie | sab |
|---|---|---|---|---|---|---|---|
| tasa | 2,91% | 2,46% | 2,38% | 2,17% | 2,02% | 1,97% | 1,76% |

Los domingos convierten 65% mejor que los sabados.

| Semana | Convs | Pedidos | Tasa | AOV |
|---|---|---|---|---|
| 10-16 ago | 3.608 | 72 | 2,00% | S/125,43 |
| 17-23 ago | 4.231 | 93 | 2,20% | S/129,87 |
| 24-31 ago | 4.364 | 95 | 2,18% | S/152,62 |

**Umbral de lectura.** Con ~3.780 conversaciones en la semana, el error estandar
es 0,235 puntos:

**Estos umbrales estaban mal: eran demasiado BAJOS.** Ver abajo.

- ~~> 2,84% (3 sigmas)~~ -> el umbral real es **> 3,19%**
- ~~2,60% - 2,84% (2 sigmas)~~ -> el rango real es **2,84% - 3,19%**
- ~~< 2,60%~~ -> sin efecto detectable es **< 2,84%**

## La sobredispersion: por que las z de este proyecto vienen infladas

La z se calcula suponiendo que cada conversacion es una moneda con la misma
probabilidad y que lo unico que varia es la suerte. **En Kenku eso es falso.**

Medido sobre los 7 dias completos de septiembre (chi2 de Pearson contra el
modelo binomial): chi2 = 13,7 con 6 grados de libertad, cuando el azar puro
daria ~6. **Sobredispersion 2,28x**, o sea el ruido real entre dias es
**1,5 veces mas ancho** que el binomial.

Tiene una explicacion concreta y no es un defecto de la medicion: la tasa real
*si* cambia dia a dia segun que anuncios corrieron, que dia de la semana es y
que productos entraron. No es suerte, es estructura — pero al comparar dos
ventanas cualesquiera se comporta como ruido extra.

**Regla: dividir toda z binomial por ~1,5, y multiplicar todo umbral por 1,51.**

| | binomial | corregido |
|---|---|---|
| Umbral 2 sigmas, semana de ~4.700 convs | 2,55% | **2,77%** |
| Umbral 3 sigmas, semana de ~4.700 convs | 2,76% | **3,08%** |
| gemini a 2 dias (3,39%) | z = 3,21 | **z = 2,12** |
| gpt-4.1 a 2 dias (3,40%) | z = 2,94 | **z = 1,95** |
| gpt-4.1, semana completa (2,36%) | z = 0,88 | **z = 0,58** |

La ultima fila explica algo que parecia mala suerte: cuando gpt-4.1 mostro
z = 2,94 a dos dias, **su z corregida era 1,95 — nunca fue señal**. Que despues
se desinflara no fue casualidad; no habia evidencia, habia un numero mal
calibrado.

La estimacion de 2,28x sale de solo 7 dias (p ~ 0,03), asi que es aproximada.
Recalcularla cuando haya mas dias, pero **nunca volver a leer una z binomial
cruda en este proyecto**.

**Por que solo una semana.** Cuesta ~S/1.900 y alcanza para responder la pregunta
que importa. Un efecto chico (2,2% -> 2,6%) no se paga solo de todas formas: el
sobrecosto de gpt-4.1 es S/7.555/mes y en el peor escenario de costos (envio
S/20, 60% de entrega, contribucion S/38,39 por pedido) recien se paga a 3,41%.

**Que NO prueba.** La caida de julio esta confundida con el crecimiento del
trafico: de 7,61% a 3,65% paso *antes* del cambio de modelo, con gpt-4.1 puesto,
mientras el trafico se triplicaba. Este test mide el efecto del modelo HOY, no
reconstruye que paso en julio.

---

## 2. Variante C — invitar la duda del cliente  ·  **APAGADA el 2026-09-15**

**C no movio nada y se apago.** `abVariant` en `customer-lookup` devuelve `"A"`
para todos (verificado sobre 40.000 telefonos y contra el codigo vivo,
lock_version 142).

**Resultado sobre 28 ago - 14 sep, en el segmento preacordado** (leads que
entran con "Tengo una consulta"):

| | Leads | Pedidos | Tasa |
|---|---|---|---|
| A (control) | 928 | 45 | 4,85% |
| C | 948 | 45 | 4,75% |

**Lift -2%, z = -0,10.** Identicas.

**La mejor leccion de este experimento es como se demuestra que ese -2% es
ruido.** El segmento "otro" recibe en C *exactamente el mismo trato* que en A,
asi que su diferencia real es cero por construccion. Ahi salio **-9%**
(z = -0,64): el piso de ruido de la medicion es **mas grande** que el efecto
medido en el segmento tratado. Cuando el control que no deberia moverse se mueve
mas que el tratamiento, no hay nada que leer.

Vale guardarlo como metodo: **en toda prueba A/B, mirar primero cuanto se mueve
el segmento que NO recibe tratamiento.** Eso da el piso de ruido gratis, sin
estadistica.

**Lo que NO quedo resuelto.** Los leads "consulta" siguen siendo el agujero del
embudo. Invitar su duda en vez de pedirles la ubicacion no fue la solucion, y la
pregunta sigue abierta.

| | |
|---|---|
| **Arranco** | 2026-08-28 |
| **Leer** | 2026-09-15 (~3 semanas) |
| **Eje** | `ab_variant` (A control / C tratamiento), hash FNV-1a del telefono mod 2 |

**Que cambia:** a los leads cuyo primer mensaje trae "Tengo una consulta" (el
boton de WhatsApp de la web, ~48% del trafico), la presentacion cierra invitando
su duda en vez de pedirles "¿Lima o provincia?". Al resto los trata igual que A.

**Que mirar: `liftCvsA_soloConsulta`, NO el global.** C solo cambia el
comportamiento de un tercio de los leads, asi que el numero global viene diluido
por los que reciben exactamente lo mismo que el control.

**Por que:** de 28 conversaciones a las que se les pregunto la ubicacion solo 5
contestaron, y ahi se concentra el 50% de toda la ruptura del embudo. En el
control, los leads "consulta" convierten al 1,52% contra 5,77% del resto.

---

## 3. Prueba P1/P2 — empuje al 3x2  ·  **APAGADA el 2026-09-15**

**P2 perdio y se apago.** `promoVariant` en `customer-lookup` devuelve `"P1"`
para todos (verificado sobre 40.000 telefonos y contra el codigo vivo,
lock_version 141). El hash y el eje quedan intactos a proposito: la
infraestructura sirve para la proxima prueba de promos, y para reactivarla basta
descomentar el `return` de abajo en `promoVariant`.

El prompt conserva la rama de P2, pero ya nunca se activa porque ninguna
conversacion recibe `promo_variant: "P2"`.

| | |
|---|---|
| **Arranco** | 2026-08-31 |
| **Leer** | 2026-09-10 (~10 dias; mueve el ticket, que tiene menos varianza que la conversion) |
| **Eje** | `promo_variant` (P1 control / P2 tratamiento), **ortogonal** al de la variante C |

**Que cambia:** en P2 el 3x2 es la opcion principal y no la alternativa, con el
precio por unidad calculado, y una sola insistencia si el cliente elige 1 unidad.

**Que mirar: `revenuePerLead`, NO `rate`.** P2 puede convertir menos y aun asi
ganar, porque cada pedido deja mas. En el peor escenario de costos un 3x2 deja
S/117,40 de contribucion contra S/55,60 de una unidad (2,1x): el envio y el
riesgo de rechazo se pagan una sola vez por pedido.

### RESULTADO (leido el 2026-09-14, 31 ago - 13 sep): P2 PIERDE

| | Leads | Pedidos | Tasa | AOV | Unid/pedido | Ingreso/lead |
|---|---|---|---|---|---|---|
| P1 (control) | 2.322 | 120 | **5,17%** | **S/191,15** | **1,93** | **S/9,88** |
| P2 (empuje 3x2) | 2.391 | 97 | 4,06% | S/173,51 | 1,76 | S/7,04 |

**Ingreso por lead: -29%.** Y pierde en las CUATRO columnas a la vez, incluidas
las dos que la hipotesis decia que iba a subir: el empuje al 3x2 termino con
**menos** unidades por pedido (1,76 vs 1,93) y **menos** ticket (S/173 vs S/191).

La z de la tasa es -1,82 binomial (-1,21 corregida), o sea no concluyente por si
sola; pero las cuatro metricas apuntan al mismo lado y la que decide estaba
preacordada. **Recomendacion: apagar P2 y dejar a todos en P1.**

Nota sobre muestras chicas: el 6 de septiembre, con 11 pedidos, P2 iba 11,4%
contra 4,1% de P1 — parecia un exito rotundo. Con el periodo completo es al
reves. Es el mismo error que casi cometemos con el modelo.

**Ortogonalidad.** Las cuatro celdas (A/P1, A/P2, C/P1, C/P2) reciben ~25% del
trafico cada una, asi que los experimentos 2 y 3 no se contaminan. Verificado
sobre 40.000 telefonos: 24,68 / 25,15 / 25,36 / 24,82%, con P2 al ~50% dentro de
A y dentro de C.

**Cuidado con el hash.** El bit bajo de FNV-1a es solo la paridad de los XOR:
`fnv1a(x + sal) % 2` queda PERFECTAMENTE correlacionado con `fnv1a(x) % 2` — el
primer intento dejaba dos celdas vacias sin dar ningun error. Por eso el eje de
promo pasa el hash por un mezclador de avalancha antes de tomar el bit.

---

## 4. Prueba A/D — la presentacion por `send-presentation`  ·  **CERRADA 2026-10-25: D al 100%**

### VEREDICTO (leido el 2026-10-25): D gana, al 100%

Conteo por telefono (lead = primer contacto; pedido = confirmacion #KP o "pedido
generado/confirmado" del bot o asesora dentro de 7 dias), variante recalculada
con el mismo `abVariant` del bot. Script `ad_final.py` (scratchpad).

| Ventana | A | D | D - A | z |
|---|---|---|---|---|
| 27-sep a 24-oct, sin 18, 22 y 23-oct (cortes) | 12,49% (n=6.143) | 13,16% (n=6.048) | +0,68 pp (+5,4%) | +1,12 (por dias +1,17) |
| Todos los dias | 11,39% (n=7.409) | 12,00% (n=7.258) | +0,61 pp | +1,15 |
| Solo desde el 11-oct | 9,81% | 10,92% | +1,11 pp | +1,38 |

Sin señal de daño en 4 semanas (la regla pedia 21 dias) y D es ~25% mas barato
por conversacion: **D al 100% desde el 2026-10-25 04:47 (-03)**, incluidos los
leads sin telefono (N). Las conversaciones que ya estaban en A siguen en A
(`varianteDelLead`). Pendiente: sacar la presentacion manual del prompt y
arrancar el A/B de la pregunta de cierre.


**Que se prueba.** La presentacion de producto es la misma secuencia para todos
(saludo, fotos, video, beneficio, precio, testimonio, botones) y el agente la
mandaba mensaje por mensaje con un `pause` entre cada uno: ~17 llamadas al
modelo por presentacion, cada una con el prompt entero adentro. En D la manda
la funcion `send-presentation` en UNA llamada; el modelo solo escribe el saludo
y el beneficio. Ver `COSTOS.md`.

**Por que es un A/B y no un cambio directo:** el costo baja seguro, pero cambia
el RITMO. Hoy los mensajes salen cada ~12 s (el tiempo de pensar del modelo);
en D salen cada ~2 s. Parece menos humano, y eso podria convertir peor.

**Reparto.** `abVariant` en customer-lookup: hash nuevo con sal (`present:`) y
`mix32`, 50/50, independiente de los ejes A/C y P1/P2 anteriores (verificado en
`functions/send-presentation/test/ab.test.cjs`). Los leads sin telefono van a
**N**: reciben el control y quedan FUERA de la cuenta, porque su pedido se
atribuiria con el celular que dan al cerrar, no con uno hasheado al entrar.

**La separacion se aplica en codigo, no por instruccion.** Si un lead A llama
`send_presentation`, la funcion se niega (lee `ab_variant` de las vars del
flujo) y el agente presenta a mano.

**Como se lee.** `only=ab` → `pruebaD`. **Decidir con `total.zCorregida` y
`liftDvsA_total`**, que cuentan bot + asesora. `liftDvsA`/`zCorregida` a secas son
solo pedidos del bot (comparables con el historial, pero incompletos).
`presentacionesPorFuncion` dice cuantas presentaciones D salieron de verdad por
la funcion: si son pocas, D no se esta probando.

**Ventas que cierra una asesora (desde el 2026-09-26).** Cuando la conversacion
pasa a handoff y la asesora cierra desde el dashboard, el pedido no pasa por el
bot y el reporte no lo veia: el primer pedido de D (#KP136948, 3x2 de
Urocontrol) fue asi. Ahora customer-lookup guarda `abx_phone:<9 digitos>` →
variante al registrar cada lead A/D, y el reporte cruza los pedidos de Shopify
que NO son del bot contra esos telefonos (`ordersAsesora`, `ordersTotal`,
`rateTotal`, `pedidosAsesora` con el detalle). Reglas: solo telefonos de leads
del experimento (un pedido web de alguien que nunca hablo con el bot no
entra) y el pedido tiene que ser del dia del lead o posterior. Un cliente que
paga con otro celular que el de WhatsApp no se cruza: afecta a los dos brazos
por igual. Los leads anteriores al despliegue no tienen clave, otra razon para
contar desde el 27.

### Lo que esta prueba PUEDE y NO PUEDE decir

Base real (12-25 sep): 348 leads/dia con telefono, **3,96%** de conversion. Al
50% son 174 por brazo por dia. Caida minima detectable con 80% de potencia y la
SE inflada 1,51 por sobredispersion:

| dias | leads/brazo | bilateral 95% | guardarrail unilateral 95% |
|---|---|---|---|
| 7 | 1.218 | 3,34 pp (84%) | 2,97 pp (75%) |
| 14 | 2.436 | 2,36 pp (60%) | 2,10 pp (53%) |
| 21 | 3.653 | 1,93 pp (49%) | 1,71 pp (43%) |
| 28 | 4.871 | 1,67 pp (42%) | 1,48 pp (37%) |

**No puede confirmar que D "convierte igual".** En tres semanas solo ve una
caida de ~45% o mas. Es un **guardarrail contra un desastre**, no una medicion
fina. Un empate a los 21 dias significa "no se hundio", no "es igual".

**Regla propuesta** (a confirmar antes de mirar resultados):
1. Dia 1-2, operativo: `presentacionesPorFuncion` tiene que acompañar a los
   leads D; `parcial`, `fallo_inicial` y `sin_tiempo` tienen que ser raros.
2. Cada 7 dias: si `zCorregida <= -1,96`, **se apaga D**.
3. A los 21 dias sin señal de daño: D al 100%. El ahorro es seguro; el riesgo
   que queda acotado es el de una caida menor a ~45%.

**Contar desde el 2026-09-27** (primer dia completo), no desde el dia del
cambio: las conversaciones que cruzan el cambio pueden re-registrarse.

### Bug de atribucion que aparecio al prepararla (corregido)

Desde el 15-sep, customer-lookup mandaba a todos a A, pero create-shopify-order
seguia repartiendo los PEDIDOS entre A y C por su cuenta (y P1/P2 igual). El
12-25 sep eso dio **A: 4.342 leads / 94 pedidos = 2,16%** y **C: 529 leads / 99
pedidos = 18,71%** — C ya no tenia leads nuevos pero seguia cobrando la mitad de
los pedidos. **La conversion real del bot era 3,96%, no 2,16%.** Cualquier
lectura de A posterior al 15-sep hecha con el reporte esta partida a la mitad.

Ahora el pedido se atribuye a la variante que el lead RECIBIO (vars del flujo),
y las dos copias de `abVariant` tienen un test que exige que coincidan.

---

## Interaccion entre los tres

El cambio de modelo (1) afecta por igual a todos los brazos de (2) y (3), asi que
sus comparaciones internas siguen siendo validas. Lo que si se mueve es su linea
base a mitad de camino: **leer (2) y (3) sobre el periodo con un solo modelo**,
no a caballo de dos.

Ya van **dos** cortes de modelo: mini -> gpt-4.1 el 31 de agosto ~13:55, y
gpt-4.1 -> gemini-3.7-flash el 5 de septiembre ~22:55 (ambos hora Lima). El 3x2
(P1/P2) arranco el 31 de agosto y se lee el 10 de septiembre, asi que su ventana
cae a caballo de los dos cortes; la variante C arranco el 28 de agosto y cruza
los tres modelos. En los dos casos la comparacion **entre brazos** sigue siendo
limpia —los brazos comparten modelo en todo momento—, pero la tasa absoluta de
cualquiera de los brazos no se puede comparar contra la de agosto.

## Lo que falta y ordena todo lo demas

**La tasa de entrega real en contraentrega.** Shopify registra el pedido creado,
no si el motorizado cobro. Todo el analisis economico usa un supuesto (60%
pesimista) y la contribucion por pedido va de S/38,39 a S/96,87 segun ese numero.
Si la entrega real esta sobre ~70%, gpt-4.1 pasa a convenir comodo y la
conclusion del experimento 1 cambia de signo.

## 5. Prueba F/R — seguimientos: el brazo R se salta el s4  ·  **CERRADA 2026-11-15: s4 eliminado para todos**

**Que se prueba.** Los 7 seguimientos (s1 +20 min ... s7). R no recibe el s4
("Si algo te frenó...", el de la mañana siguiente), que en 1-17 oct fue el de
menor rendimiento: 0,50 compras cada 100 enviados (s1 2,27; s2 1,21; s3 0,83;
s5 0,50; s6 0,68). Asociacion, no causalidad: por eso A/B.

**Reparto.** `brazoSeguimiento` en check-coverage, 50/50 por telefono con sal
`fu4:`, independiente del A/D. Sin telefono -> F (fuera de la cuenta). Solo el
gate `fu-g4` tiene la salida `saltar` (-> `fu-w5`, workflow lock 46975); los
demas gates no cambian. En R el s5 llega antes (su espera arranca donde iba el s4).

**Como se lee.** Conversion a 7 dias por telefono (bot + asesora), mismo metodo
que `ad_final.py`, recalculando el brazo con `brazoSeguimiento`. Lectura el
**2026-11-15** (3 semanas). Regla: si R no esta peor (z > -1), el s4 se elimina
para todos; si cae, se vuelve a F. Guardarrail: solo ve caidas de ~2,4 pp o mas.

**RESULTADO (lectura 2026-11-15).** Leads nuevos con telefono cuyo primer
mensaje cayo entre el 26-oct y el 7-nov (Lima), sin contacto previo desde el
12-oct; pedido = confirmacion "#KP..."/"pedido confirmado" (bot o asesora)
dentro de 7 dias. 302.733 mensajes de 981 y 451.

| brazo | leads | pedidos | conversion (IC95) | seguimientos/lead | s4/lead |
|---|---|---|---|---|---|
| F | 3.577 | 378 | 10,57% (9,60-11,62) | 6,66 | 0,95 |
| R | 3.733 | 372 | 9,97% (9,05-10,97) | 5,64 | 0,00 |

R-F = -0,60 pp (-5,7% relativo). z binomial **-0,85** (corregida /1,5: -0,57);
z por dias -1,13 (13 dias, R pierde 7). Por la regla (z > -1) **el s4 se
elimina para todos**: desplegado 2026-11-15 ~16:23 (Lima) en check-coverage,
`fu-g4` devuelve siempre `saltar` (reason `s4_eliminado`), tambien sin
telefono. Lo que la prueba NO descarta: una caida menor a ~2,4 pp.

**OJO al desplegar el workflow desde otra rama:** la salida `saltar` de `fu-g4`
se agrego por API; un `kapso push` con un definition viejo la borraria.

**Cambios que caen dentro de la ventana de F/R (anotados para la lectura).**
Aplican a los dos brazos por igual, asi que la comparacion F vs R sigue valida;
lo que se mueve es la base absoluta de las dos.
- 2026-11-06 ~21:20 (Lima), funciones: direccion guardada limpia en el Msg 8
  (customer-lookup), el s2 ya no dice "pagas al recibir" a quien espera el
  voucher (send-followup-envio), tres toques al boton del anuncio no se
  silencian como loop (loop-guard), send-payment con candado de reenvio y total
  opcional, check-coverage con `comprar_despues` terminal y la salida
  `saltar_voucher` (sin efecto hasta que el flujo tenga esa salida).
- 2026-11-06 ~21:25 (Lima), workflow lock 56689: prompt de higiene (postventa
  con producto comprado, aplazo con fecha -> `comprar_despues` + aviso a
  asesora, precio en el saludo, re-clic del anuncio sin repetir la
  presentacion, agencia con total antes del pago y un solo send_payment, datos
  de envio en una vuelta, plazos sin horas, fuera P1/P2), salida
  `saltar_voucher` en fu-g3/fu-g6 y save-order-state (direcciones vagas
  rechazadas, referencia obligatoria sin numero).
- 2026-11-07 ~10:56 (Lima): la herramienta send_payment del agente acepta
  total, resumen y reenviar (antes solo courier: 0 de 16 pagos con total).
  check-coverage: comprar_despues solo corta los seguimientos con una
  comprar_despues_fecha valida (4 de 11 se habian marcado sin fecha).
- 2026-11-08 ~01:23 (Lima), workflow lock 57732: herramienta agendar_retoma
  (apunta a notify-team; valida la fecha, avisa por Telegram y guarda
  comprar_despues_fecha) y prompt con la lista de lo que NO es aplazo
  ("mañana", "te confirmo", "te escribo"...) y "le aviso al repartidor" cuando
  el cliente da su horario. El envio a Kapta sigue apagado (RETOMA_A_KAPTA).
- 2026-11-08 ~13:15 (Lima), workflow lock 58063: tras crear un pedido a
  domicilio, la confirmacion sale por pedir_ubicacion (funcion nueva
  2a376432-fbab-4387-9e96-0bca81182d56): un solo mensaje con el codigo y el
  boton nativo de WhatsApp para compartir la ubicacion. Si el cliente la manda,
  guardar_ubicacion (rama de create-shopify-order) la escribe en _cod_ubicacion
  del pedido de WooCommerce, que Kapta ya lee como punto de entrega. Se cargo a
  mano la ubicacion que ya habian mandado #KP203987 y #KP203794.

## 6. Pruebas T11 (brazo K) y T7 (s1 con botones) · **PREPARADAS, DORMIDAS, SIN DESPLEGAR** (2026-11-07)

Ficha completa de cada una: `PRUEBAS_AB_MIREVA.md`. El codigo esta en la rama
`claude/bot-kenku-woocommerce-completo` (commits 2ad5d56, 34a385e y b880102) y
**no esta en Kapso**: customer-lookup, send-presentation, create-shopify-order y
campaign-report de esa rama ya NO son iguales a los desplegados. Con los
interruptores apagados no cambian nada para el cliente (D se verifico byte a
byte en 29 escenarios), pero agregan escrituras en KV (`abx_tel`, canal en
`abx_lead`).

**T11 — brazo K.** Leads de anuncio con telefono, 50/50 D/K con sal `ficha:`
(ortogonal a `present:` y `fu4:`, celdas ~25% verificadas). Primaria: conversion
a 7 dias por telefono, bot + asesora, K contra la D de anuncio. Lectura a 4
semanas desde el primer dia completo; ganador solo con z corregida >= 1,96 y
lift >= 2,3 pp; z <= -1,96 en cualquier semana apaga K.

**T7 — s1 con botones.** Funcion nueva `send-followup-s1`, sorteo T/S con sal
`fu1:`, casos ubicacion/cantidad, texto de siempre en todo lo demas. Lectura a
6 semanas; z > -1 -> botones al 100% como pieza fija; z <= -1 -> texto.

**Activacion (despues de leer F/R el 15-nov), en este orden:**
1. GET del workflow y de las funciones vivas; confirmar que nada cambio fuera
   de lo de esta rama.
2. T11: desplegar customer-lookup, send-presentation, create-shopify-order y
   campaign-report con `PRUEBA_K_ACTIVA = false`; aplicar el fragmento de prompt
   "PRESENTACION POR HERRAMIENTA" (K se trata igual que D); probar K en el
   sandbox 597907523413541 en Android e iPhone; recien ahi `PRUEBA_K_ACTIVA =
   true` en customer-lookup Y en create-shopify-order.
3. T7: crear la funcion en Kapso, secreto `KAPSO_API_KEY`, probar en el
   sandbox, `scripts/patch_fu_s1.py --function-id <id>` con el lock vigente,
   PATCH, GET para verificar function_id; recien ahi `PRUEBA_T_ACTIVA = true`.
4. Anotar aca fecha y hora de cada activacion y el lock del workflow.
5. Semana 1: contar el volumen real por brazo y recalcular la duracion.

## 7. Costo del modelo (Gemini 3.7 Flash via OpenRouter)  ·  medido con `agent_token_usage`

La API de Kapso no expone facturas: el gasto se suma de
`agent_token_usage.payload.raw_usage_json.cost` de cada ejecucion. Base 23-26
nov: US$ 49/dia (~US$ 1.480/mes), ~26.000 tokens de entrada por llamada, 31%
de las llamadas sin cache (son 4x mas caras y se llevan 2/3 del gasto).

- **A — guardar_estado (2026-11-28 09:15 Lima, lock 70643).** Funcion
  `guardar-estado` (40fe5cc4-a1ce-4655-87fb-5970146009c6): stage, followup_hint
  y last_product_* en UNA llamada (devuelve `vars`, Kapso las aplica). 24 h
  antes vs 24 h despues: US$ 0,117 -> 0,093 por turno (-20%), US$ 0,126 ->
  0,098 por conversacion, 0 errores, seguimientos iguales (692 -> 726).
- **B — cache de 1 h: NO se puede.** Kapso rechaza `prompt_cache_ttl` con
  Gemini ("is only supported by Anthropic models"). Queda en 5m.
- **C — recorte del prompt (2026-12-02 14:36 Lima, lock 72487).** 67.671 ->
  64.730 caracteres: fuera la seccion de la prueba A/C (terminada en
  septiembre), la presentacion a mano condensada (D esta al 100% y
  send_presentation no fallo ni una vez en 1.569 llamadas) y los "leelas con
  get_variable" (las variables ya vienen en el contexto). Se quito la
  herramienta por defecto get_execution_metadata; Kapso vuelve a agregar solas
  send_notification_to_user y enter_waiting (no se pueden desactivar).
- **D — send_presentation guarda el estado (2026-12-03 08:13 Lima la funcion,
  08:17 el prompt, lock 72846).** Tras una presentacion completa la herramienta
  devuelve `vars` (stage producto_mostrado, followup_hint "quedaste viendo el
  *X*", last_product_title y last_product_handle) y el agente ya no llama
  guardar_estado: una llamada menos al modelo en cada primer turno estandar. En
  295 de 295 presentaciones medidas el agente guardaba exactamente eso. Con
  envio parcial no devuelve vars (el agente termina a mano y guarda el).
- **Primer turno sin modelo — codigo desplegado, APAGADO (2026-12-03).**
  send-presentation llamada como NODO del flujo (sin `input`) revisa si el
  primer mensaje es el caso tipico (anuncio enlazado con saludo generico, o el
  boton de la web con link) y manda la misma presentacion sin el agente;
  check-coverage decide `presentado`/`agente` (auto-route). Interruptor KV
  `pt1_pct` ("off" o 0-100, por telefono), via `autoAdmin`. Saludo fijo; la
  linea de beneficio sale SOLO de `pt1_beneficio:<handle>` cargada REVISADA (la
  del agente queda como `pt1_candidato:`). Simulacion 29-nov a 2-dic: anuncio
  enlazado 23% de los primeros turnos (mismo producto 428/428), boton web 20%
  (352/360). Falta: modo sombra sobre chats reales, cargar beneficios revisados
  y los 3 nodos del flujo (mostrar al usuario antes).
  - Sombra sobre 400 conversaciones reales (03-dic): el codigo habria
    atendido 135 (81 anuncio, 54 boton web), mismo producto que el agente en
    135/135 y misma zona en 54/54.
  - Beneficios aprobados por el dueno cargados el 03-dic (26 productos, 97% de
    las presentaciones): docs/primer-turno-beneficios.json. Biotin y drenaje
    con linea nueva; el resto, la linea que mas usaba el agente.
  - Flujo (03-dic 09:23 Lima, lock 72876): loop-guard -[atender]->
    auto-present (send-presentation, save_response_to auto_present) ->
    auto-route (check-coverage) -[agente]-> sales-agent / -[presentado]->
    fu-terminal. Prompt: seccion PRESENTACION AUTOMATICA y al final
    {{vars.presentacion_auto}}. Interruptor todavia en off.
  - Revertir: `pct: "off"` por autoAdmin (inmediato). Para quitar los nodos,
    volver la arista atender de loop-guard a sales-agent.
  - **Encendido al 20% (03-dic) — primeras 12 h:** 52 conversaciones por
    codigo a US$ 0,049 contra 192 del control a US$ 0,091 (-47% por
    conversacion); respondieron 52% vs 49%; pedidos 0 vs 3 (muy pocos para
    leer nada); 0 ejecuciones fallidas; presentacion en 6-19 s. Esa lectura NO
    es simetrica: el control incluia chats que el codigo nunca habria tomado
    (sin beneficio, agotados, mensajes con contenido propio).
  - **50% y medicion de PEDIDOS (04-dic 00:12 Lima, deploy 02:18).** Ahora los
    dos grupos pasan los MISMOS filtros (producto, precio unico, verificacion,
    beneficio revisado) ANTES del sorteo; recien ahi se sortea y se registra el
    lead por telefono, una vez (`pt1p:<9>` con la hora y `pt1t:<dia>:<grupo>:
    <caso>:<9>`, TTL 90 dias). Lectura: `campaign-report` `only=pt1` cruza por
    celular TODOS los pedidos de Woo (bot, asesora, web), no cancelados,
    posteriores al lead y dentro de 7 dias; separa `maduros` (leads con sus 7
    dias cumplidos, es lo que decide, con zCorregida) y `porCaso`
    (anuncio/web/organico). La medicion cuenta desde el 04-dic; la primera
    lectura madura es el 12-dic. Como el codigo ademas cuesta ~47% menos,
    empatar en pedidos ya alcanza para dejarlo al 100%.
  - **Chequeo 04-dic 09:23 Lima (9 h al 50%):** leads 44 codigo / 56 control
    (anuncio 9/17, web 35/39; los organicos no entran: no pasan los filtros).
    Pedidos 5 vs 5 (11% vs 9%, zCorregida 0,27: nada todavia). Costo por
    conversacion US$ 0,080 codigo vs 0,102 control (-22%, no -47%): el 25% de
    los del codigo manda otro mensaje en menos de 1 min y ese turno lo atiende
    el agente (~US$ 0,10). Respondieron despues 55% vs 35%. 1 falla ajena
    (timeout de init-customer).
  - **"precio?" durante la presentacion (04-dic ~11:00 Lima, lock 73699).**
    De los 12 clientes del codigo que escribieron <1 min despues, 9 avanzaban
    (tocaron "Lima" / "1 unidad", dieron su distrito): ese turno es venta
    normal y sigue con el agente. 3 eran "Precio" / "Cuanto cuesta" escritos
    mientras se enviaba el precio: el agente gastaba ~US$ 0,045 y le repetia los
    mismos botones. Ahora send-presentation guarda `presentacion_auto_ts` y
    loop-guard, si todo lo nuevo es solo una pregunta de precio y llego hasta
    90 s despues del mensaje con el precio, sale por `ya_respondido` (-> espera
    fu-w1, con sus seguimientos) y deja `precio_ya_enviado:<conv>:<msg>` para
    que check-coverage no lo devuelva al agente al vencer la espera. Revertir:
    borrar la arista ya_respondido de loop-guard (sin ella loop-guard atiende
    como antes).
  - **Medicion de D (vars de send_presentation):** 549 presentaciones del
    agente desde el 03-dic 13:17Z; Kapso aplico las vars en 546, el agente
    llamo guardar_estado despues en 0 y fue directo a complete_task en 530.
    Primer turno atendido por el agente: US$ 0,049 / 4,3 llamadas -> 0,042 /
    3,8 (-15%; conservador, porque el codigo se queda con los turnos faciles).
  - **Segundo turno sin modelo, fase 1 (07-dic 15:37 Lima):** el boton
    "Lima"/"Provincia" de la pregunta final lo contesta send-presentation (nodo
    auto-present) con texto fijo; guarda lo mismo que el agente (save-order-state
    region/provincia Lima, stage datos_envio, followup_hint) y sigue a la espera
    (auto-route -> presentado). Vale para las presentaciones del codigo y del
    agente. Medido 2-4 dic: 71 toques/dia a US$ 0,033 c/u (~US$ 70/mes) y ~14 s
    de demora del agente. Interruptor KV pt2_zona por autoAdmin (`zona: off`
    para apagar). Fase 2 (botones de promo) pendiente.
  - campaign-report tambien acepta la API key de Kapso del proyecto como
    `key` (la del secreto, no la de `kapso_key`); el secreto KAPSO_API_KEY de
    campaign-report quedo igual al de send-presentation.
- **Biotin 10X (2026-12-03 08:57 Lima, lock 72867).** La ficha no tiene
  descripcion ni tags y el agente la presento para el cuero cabelludo; es una
  crema para la PIEL (rostro, brazos, piel no tapada por la ropa). Dato fijo en
  el prompt (DOSIS Y MODO DE USO). Pendiente del dueno: cargar la descripcion.
- **Donde se va el gasto (24 h tras A, 414 conversaciones):** el PRIMER turno es
  el 75% (US$ 0,074 c/u, 6,4 llamadas) y el 79% de las conversaciones no pasa
  de ese turno. El 51% de los primeros turnos es exactamente buscar producto ->
  send_presentation -> guardar -> complete_task. Siguiente palanca: que ese
  turno lo atienda codigo (ver la guia de Aurela, "primer turno sin modelo").
