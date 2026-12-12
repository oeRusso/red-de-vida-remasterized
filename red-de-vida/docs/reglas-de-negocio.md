# Reglas de negocio — Red de Vida

Red de Vida es una red de sedes de donación de sangre: el donante se registra, agenda una cita en una sede, dona y gana puntos y medallas. La organización y sus sedes son ficticias: es un proyecto demostrativo, no reserva turnos en centros reales y no enlaza a sitios de terceros. En el código y la base, cada sede sigue siendo una `Institution`.

Cada regla indica dónde vivía en el sistema original y dónde vive ahora. El código de referencia es `src/domain/rules.ts` (reglas puras) y `src/server/services/` (las que necesitan la base de datos). El servidor es siempre quien decide: lo que hace el cliente es solo feedback anticipado.

## Actores

| Actor | Puede |
| --- | --- |
| Visitante | Ver la landing, registrarse, iniciar sesión. |
| Donante | Gestionar su perfil, agendar y cancelar sus citas, ver su historial y medallas, eliminar su cuenta. |
| Administrador | Todo lo anterior sobre cualquier usuario, confirmar citas y gestionar instituciones. |
| Visitante de la demo | Lo mismo que un donante, con una cuenta propia y temporal. Además puede simular la asistencia a su propia cita y usar el panel de administración sobre datos ficticios. |

El esquema de `User` no tiene roles y la base de datos no se modifica, así que los administradores se listan por `_id` en `ADMIN_USER_IDS`. Se usa el `_id` y no el email porque los emails no se verifican: cualquiera podría registrar un email de la lista.

## Registro y perfil

- Son obligatorios nombre, apellido, fecha de nacimiento, género, tipo de sangre, email y contraseña. El formulario original decía que género y tipo de sangre eran opcionales, pero la API y el esquema siempre los exigieron.
- Edad entre 18 y 75 años. El original solo comprobaba el mínimo y solo en el navegador; el máximo aparecía únicamente como texto en la landing.
- Contraseña: mínimo 8 caracteres con mayúscula, minúscula y número. Se aceptan símbolos.
- Nombre y apellido empiezan con mayúscula y no llevan números. Se aceptan acentos, ñ y partículas (`De la Cruz`).
- El email es único sin distinguir mayúsculas. Los nuevos se guardan en minúsculas.
- Enfermedades del catálogo: Diabetes, Hipertensión, Asma, Artritis y Cáncer. **Tener alguna registrada impide agendar.** El dato lo declara la propia persona y puede editarlo desde su perfil.
- Género y fecha de nacimiento no se editan después del registro, porque determinan el intervalo entre donaciones y la edad.

## Agendar una cita

Una cita se acepta solo si se cumple todo lo siguiente, en este orden:

1. El usuario existe.
2. No tiene otra cita `Pending` (máximo una).
3. Tiene entre 18 y 75 años.
4. No tiene enfermedades registradas.
5. Pasó el intervalo desde su última donación: **3 meses para hombres, 4 para mujeres**.
6. La fecha cae dentro de la ventana de reserva: desde hoy (o la próxima fecha habilitada, si es posterior) y hasta 90 días después.
7. La institución existe.
8. El turno existe en su horario, no está ocupado, no pasó y no se superó la capacidad diaria.

### Horarios y turnos

- Turnos de 30 minutos. El último debe terminar antes del cierre: de 08:00 a 09:45 salen 08:00, 08:30 y 09:00.
- Horario según el día: lunes a viernes, sábado o domingo. Si un día no tiene horario, la institución está cerrada ese día.
- Una cita ocupa turno mientras no esté `Cancelled`.
- `dailyDonorCapacity` limita las citas por día, aunque queden turnos libres.

### Intervalo entre donaciones

Se calcula desde la donación más reciente de la colección `donations`, no desde la última cita. Sumar meses no desborda: 30/11 + 3 meses es 28/02.

### Turno más cercano

El paso de reserva puede buscar el primer turno libre sin elegir institución. No agrega reglas: usa la misma ventana de reserva y el mismo cálculo de turnos, y muestra hasta `NEAREST_SLOTS_LIMIT` (3) opciones, una por institución, de la más cercana a la más lejana. Si hay empate de fecha y hora, gana el orden alfabético.

Elegir una opción solo completa el formulario. La cita se valida entera al confirmarla, porque el turno pudo ocuparse entretanto.

## Estados de una cita

```text
             cancelar (donante o admin)
Pending ──────────────────────────────────► Cancelled
   │
   │ confirmar (solo admin)
   ▼
Completed ──► crea Donation, suma puntos, otorga medallas
```

Una cita `Pending` caduca sola cuando termina el día siguiente al de la cita: pasa a `Cancelled`, libera el turno y deja de bloquear nuevas reservas. Ese día de gracia (`PENDING_GRACE_DAYS`) permite confirmar una donación ya hecha. El esquema no tiene un estado propio para esto, así que en pantalla figura como cancelada. No hay proceso programado: la caducidad se aplica cada vez que se leen o se deciden citas.

Los estados `Completed` y `Cancelled` son finales. Las transiciones son atómicas: dos confirmaciones simultáneas no pueden sumar puntos dos veces.

## Confirmar una cita

Confirmar significa que el donante asistió y donó. En ese momento:

1. La cita pasa a `Completed`.
2. Se crea una `Donation` con el tipo de sangre del usuario, la fecha de la cita y sus notas (o `Donación completada exitosamente`).
3. La donación se enlaza al usuario y a la institución.
4. El usuario suma **30 puntos**.
5. Recibe todas las medallas cuyo umbral alcanzó.

## Puntos, niveles y medallas

- Cada donación vale 30 puntos.
- Nivel = `puntos / 90`, redondeado hacia abajo. Se empieza en nivel 0: con 3 donaciones se llega al nivel 1.

| Medalla | Puntos | Donaciones |
| --- | --- | --- |
| 1 | 30 | 1 |
| 2 | 120 | 4 |
| 3 | 210 | 7 |
| 4 | 300 | 10 |
| 5 | 390 | 13 |
| 6 | 480 | 16 |

La colección `awards` puede estar vacía: no había endpoint ni seed para poblarla. Por eso la pantalla calcula las medallas desde los puntos, igual que el original, mientras que `users.awards` solo se llena si existen esos documentos (`npm run db:seed`).

El aviso de medalla nueva no vive en la base: quien confirma es un administrador, y el esquema no guarda qué medallas vio el donante. Se comparan los puntos con los de la visita anterior, guardados en `localStorage`, así que el aviso es por dispositivo: la primera visita en cada uno solo anota el valor.

## Baja de cuenta

Eliminar la cuenta borra de forma permanente al usuario, sus citas y sus donaciones, y retira las referencias en las instituciones. El original solo borraba el documento del usuario, aunque la pantalla prometía borrarlo todo.

## Instituciones

- Tipos: Hospital, Clínica o Banco de Sangre.
- Una institución con citas o donaciones no se puede eliminar (409): dejaría historial apuntando a nada.
- Las sedes de ejemplo están en `src/domain/institution-directory.ts`. El único servicio externo es el mapa integrado de Google Maps, que recibe la dirección de la sede.

## Cuenta de demostración

Quien llega desde el portfolio entra por `/demo`, sin registrarse. Solo funciona con `DEMO_MODE=true`; si no, vuelve al login con un aviso.

- **Una cuenta por visitante.** `/demo` crea un donante ficticio con email `visitante-<hex>@demo.reddevida.test` y una contraseña aleatoria que nadie conoce, e inicia su sesión. Si ya hay una sesión demo válida, no crea otra.
- **Con historia.** Nace con 6 donaciones (la última hace unos 5 meses, así que puede agendar), 180 puntos, nivel 2, las medallas 1 y 2, y una cita pasada cancelada. Está a una donación de la medalla 3.
- **Simular la asistencia.** En la demo no hay un administrador que confirme, así que la cuenta demo puede confirmar su propia cita pendiente (`POST /api/demo/appointments/:id/complete`). Hace lo mismo que confirmar: crea la donación, suma 30 puntos y otorga medallas. La donación queda con la fecha de la cita, aunque sea futura.
- **Dura 24 h.** La antigüedad sale del `_id` (el esquema no tiene fecha de alta). Las vencidas se borran, con citas y donaciones, cada vez que alguien entra por `/demo`: no hay proceso programado, igual que con la caducidad de citas.
- **El email no se cambia** en una cuenta demo, porque es lo que permite purgarla. Y nadie puede registrarse ni pasar su email a `@demo.reddevida.test`.
- **Límites.** 5 cuentas por IP por hora y un tope de `DEMO_MAX_ACTIVE` cuentas abiertas (300 por omisión). `robots.txt` excluye `/demo`.
- **Administrador sobre datos ficticios.** La cuenta demo entra a `/admin` y puede confirmar o cancelar citas de donantes ficticios (emails en `reddevida.test`). Las citas de personas reales se ven enmascaradas (`m***@g***.com`, apellido con inicial) y con las acciones bloqueadas; la API responde 403 si se intenta igual. Las rutas de administración que devuelven datos crudos (`/api/users`, `/api/appointments`, `/api/donations`) y la gestión de sedes siguen siendo solo para administradores reales: borrar una sede rompería la demo de todos.
- **Población ficticia.** 300 donantes `donanteN@reddevida.test` con un año de citas y donaciones, y reservas para hoy y las próximas dos semanas, guardados en la base como cualquier otro dato. La simulación es determinista (`src/domain/demo-population.ts`): quien dona por primera vez, reserva con mucha anticipación o va un sábado temprano falta más. Con `DEMO_MODE`, cada lectura del panel, la agenda o la reserva sincroniza la base con la simulación, como mucho una vez por hora: las citas que ya ocurrieron se confirman con `confirmAppointment`, las que no se concretaron quedan pendientes hasta caducar y aparecen reservas nuevas. Sin cron y sin duplicados. El seed la crea de entrada.

## Fechas: "hora de pared en UTC"

**Es la regla más fácil de romper.** El sistema original guarda la hora elegida directamente en los campos UTC: las 09:00 de Buenos Aires se guardan como `09:00:00.000Z`, no como `12:00:00.000Z`. Hay datos reales en ese formato, así que se conserva.

- Leer y escribir `appointmentDate` y `donationDate` siempre con métodos UTC (`toDateKey`, `toTimeKey`, `slotToDate`).
- Mostrarlas con `src/lib/format.ts`, que formatea en UTC.
- "Hoy" y "ahora" se calculan en `America/Argentina/Buenos_Aires` (`todayKey`, `nowAsWallClock`).

## Información para el donante

`src/lib/donation-guide.ts` reúne lo que la app le cuenta al donante sobre la visita, los estudios y los cuidados. Es informativo: no cambia ninguna regla de reserva. "¿Puedo donar?" también es orientativo y no bloquea nada.

## Pre-donación con IA

"¿Puedo donar?" tiene dos formas: el cuestionario rápido de siempre y un chat, que se abre desde el botón "Chatea con nosotros" ("me hice un piercing y tomo ibuprofeno"). El objetivo es que nadie viaje a la sede para enterarse ahí de que tenía que esperar.

1. **El modelo solo extrae datos.** El Ollama del VPS (`OLLAMA_URL`, modelo `OLLAMA_MODEL`) devuelve JSON con un esquema fijo: edad, peso y factores con su tipo, si siguen ahora y cuánto hace (cantidad y unidad; la resta de fechas se hace en código).
2. **Un control corrige** la confusión típica entre medicamentos y antibióticos usando el detalle que citó el propio modelo (`reconcileFacts`).
3. **Reglas fijas deciden** (`evaluatePrescreen` en `src/domain/prescreen.ts`): `apto`, `apto_desde` con fecha, `consultar` o `no_apto`, con sus motivos. Gana el más grave, y la fecha es la más lejana.
4. **El chat pregunta lo que falta** (`nextQuestion` en `src/domain/prescreen-chat.ts`), en este orden: cuándo fue cada factor con plazo, la edad (sin sesión), el peso y una vez "¿algo más?". Cada pregunta se hace una sola vez, y "no sé" también cuenta como respuesta: el factor queda sin fecha y pide consultar en la sede. Si algo ya impide donar, deja de preguntar.
5. **La persona corrige.** "Esto entendí" muestra los datos extraídos, que se pueden editar, quitar o agregar; el veredicto se recalcula en el navegador con las mismas reglas.
6. **Con sesión**, el perfil manda sobre el texto: edad, última donación del historial (con el intervalo de su género) y enfermedades registradas.

La conversación se guarda como datos en el navegador, nunca como texto. Cada mensaje viaja solo, con la pregunta que responde (`pregunta`) como contexto para el modelo, y el servidor no recibe el historial. Las respuestas cortas ("3 meses", "sigue", "70", "nada más", hasta 32 caracteres) se entienden en el navegador sin llamar al modelo (`quickAnswer`). Si una respuesta larga no completa lo preguntado, la misma lectura corta se aplica sobre ella como segunda pasada.

Si el modelo no está configurado, no responde a tiempo (`OLLAMA_TIMEOUT_MS`, 25 s), está ocupado (1 pedido en curso y 3 en cola) o devuelve algo fuera del esquema, se usa un extractor por palabras clave (`extractHeuristic`) y la pantalla lo indica. El texto es información de salud: no se guarda ni se escribe en logs, y la caché en memoria usa su hash. Límite: 10 mensajes al servidor por minuto por IP (las respuestas cortas no cuentan, porque no llegan) y 600 caracteres por mensaje.

| Factor | Regla orientativa |
| --- | --- |
| Tatuaje, piercing o maquillaje permanente | 12 meses |
| Embarazo en curso | No dona |
| Parto, cesárea o pérdida de embarazo | 12 meses |
| Fiebre, gripe o infección | 14 días desde la recuperación |
| Antibióticos | 7 días desde la última dosis |
| Extracción o tratamiento dental | 7 días |
| Cirugía | 6 meses |
| Endoscopía o colonoscopía | 12 meses |
| Transfusión recibida | 12 meses |
| Vacuna | 28 días (la espera más larga) |
| Viaje a zona con paludismo o dengue, otro medicamento, enfermedad crónica | Consultar en la sede |
| Hepatitis B o C, VIH o Chagas | No dona |
| Donación de sangre | 3 meses (hombres) o 4 (mujeres) |
| Peso menor a 50 kg, edad fuera de 18 a 75 | No dona |

Los plazos son redondos y conservadores para una demo ficticia: no son una norma sanitaria.

Fuentes, revisadas en noviembre de 2026:

- [Cómo donar sangre](https://www.argentina.gob.ar/salud/donarsangre/como) y [Quiénes pueden donar](https://www.argentina.gob.ar/salud/donarsangre/quienes), del Ministerio de Salud: preparación, pasos, estudios obligatorios, cuidados y exclusiones.
- [Centro Regional de Hemodonación de Murcia](https://www.murciasalud.es/web/centro-regional-de-hemodonacion/que-es-la-sangre) y [HHS](https://www.hhs.gov/givingequalsliving/sites/default/files/2022-09/HHS-OIDP-Tipos_de_donacio%CC%81n_sangre.pdf): conservación de componentes. No hay fuente argentina; el plazo exacto depende de cada centro.
- La duración total de "hasta 1 hora" viene del [Manual MSD](https://www.msdmanuals.com/es/hogar/trastornos-de-la-sangre/transfusión-de-sangre/proceso-de-donación-de-sangre): la guía del Ministerio solo da la duración de la extracción.

## Analizadores del panel

El panel de administración tiene tres vistas: Citas, Reservas y Riesgo de ausencia. Todo se calcula dentro de la app con los datos de la base, sin servicios externos; solo el resumen escrito usa la IA local.

### Riesgo de ausencia

- **Qué predice:** que una cita pendiente no termine en donación. La base no distingue una ausencia de una cancelación (las dos quedan `Cancelled`), así que se predicen juntas.
- **Modelo:** regresión logística propia (`domain/ml/logistic.ts`), entrenada con las citas ya resueltas y pasadas. Se reentrena como mucho una vez por hora.
- **Variables**, todas calculadas con lo que se sabía antes de la cita:
  - tasa de citas concretadas del donante, suavizada (2 de 3 de partida);
  - si sería su primera donación;
  - días entre la reserva y la cita, que salen del timestamp del `_id` de la cita (no hay campo de fecha de reserva);
  - si es sábado;
  - si el turno es antes de las 9.
- **Validación:** el 20 % de las citas, elegido por el id, queda fuera del entrenamiento y mide el AUC que muestra el panel. Para predecir se reentrena con todo.
- **Pocos datos:** con menos de 50 citas resueltas se usan pesos iniciales fijos y el panel lo dice.
- **Niveles:** bajo (menos de 20 %), medio (20–34 %) y alto (35 % o más). Cada cita muestra hasta dos razones, solo si empujan hacia la ausencia.

### Reservas por grupo

La base no guarda inventario ni consumo, así que se simula por grupo:

- entra cada donación registrada (una unidad de glóbulos rojos);
- cada día se usa la demanda del grupo, empezando por lo más viejo;
- lo que cumple 42 días vence.

La **demanda** es el ritmo de donación de la red en los últimos 90 días, al 95 %, repartido según una proporción de referencia por grupo (O+ 45 %, A+ 30 %, B+ 9 %, O− 6 %, A− 4 %, AB+ 3 %, B− 2 %, AB− 1 %). La **proyección a 14 días** sigue la misma simulación sumando lo que se espera de las citas pendientes: cada una aporta su probabilidad de concretarse según el modelo de riesgo. El estado se decide con la cobertura proyectada: **crítico** con menos de 3 días, **bajo** con menos de 7. La tendencia sale de un suavizado de Holt sobre las donaciones semanales del grupo.

**A quién convocar**, para cada grupo crítico o bajo: donantes que ya pueden volver a donar según el intervalo, sin cita pendiente ni enfermedades registradas. Primero los del mismo grupo y después los que pueden donarle glóbulos rojos, cada tanda ordenada por su tasa de citas concretadas. Hasta cinco por grupo. En la cuenta demo solo aparecen donantes ficticios.

**Resumen e invitación:** a pedido, la IA local redacta un resumen para el equipo y un borrador de invitación con el marcador `{nombre}`. Recibe solo los números por grupo, nunca nombres ni emails. Si no responde, o la invitación no trae el marcador, se usa una plantilla con los mismos datos. No se envía nada: el borrador se copia.

Los valores de demanda y los umbrales son de referencia para una demo ficticia, no una norma de hemoterapia.

## Dudas abiertas

Reglas que el sistema original no define. Hoy se comportan como se indica, pero son decisiones del negocio.

| Tema | Comportamiento actual | Por qué importa |
| --- | --- | --- |
| Requisitos médicos sin dato | Peso (50 kg) y epilepsia, tuberculosis o cardiopatías son solo texto en la landing: no están en el catálogo de enfermedades. | Quien las padezca no puede declararlas, así que no se le bloquea la cita. |
| Edad para donar | La app exige de 18 a 75 años. El Ministerio de Salud admite desde los 16 con autorización y, desde los 65, pide certificado médico. | La regla viene del sistema original. Cambiarla necesita decisión del negocio. |
| Tatuajes y embarazo | Solo se preguntan en "¿Puedo donar?". | No hay dato en el esquema, así que no bloquean la reserva: el centro lo evalúa en la entrevista. |
| Confirmar antes de la fecha | Se permite, como en el original. | Un administrador podría registrar una donación futura por error. |
| Personal de las instituciones | Un solo rol de administrador global. | Si cada institución debe confirmar sus citas, hará falta un rol nuevo, y eso sí exige cambiar el esquema. |
