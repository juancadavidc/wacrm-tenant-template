# Canal Instagram en wacrm — fase 1: DMs

Fecha: 2026-12-18 · Repo: `juancadavidc/wacrm-tenant-template` (llega a los hijos con
`actualizar-desde-template`).

## Problema

wacrm solo atiende WhatsApp. Las empresas que usan el template también reciben DMs de Instagram y
hoy los contestan desde la app del teléfono, fuera de la bandeja: sin asignación, sin IA, sin
automatizaciones y sin métricas. Se evaluó que Interactia (content-creation-app) atendiera la
comunidad y se descartó: wacrm debe resolverlo solo, sin integrarse con Interactia.

## Objetivo

Que cada empresa conecte su cuenta de Instagram Business y sus DMs entren a la **misma bandeja**
que WhatsApp, atendidos por los mismos asesores con la misma asignación, visibilidad, IA,
automatizaciones y flujos.

**Se ve bien cuando:** un DM de Instagram aparece en la bandeja con un distintivo de Instagram, el
módulo de asignación lo reparte, el bot de IA lo responde si está activo, y lo que el asesor escribe
en wacrm le llega al cliente en Instagram.

## Decisiones tomadas (Juan)

1. **Sin integración con Interactia.** wacrm se conecta a Instagram por su cuenta.
2. **App de Meta propia por empresa.** Igual que WhatsApp hoy: `META_APP_SECRET` en el `.env` del
   hijo; el webhook valida contra ese secreto.
3. **Fase 1 = solo DMs.** Comentarios, menciones en posts y moderación son la fase 2.
4. **Contactos separados por canal.** La misma persona por WhatsApp y por Instagram son dos
   contactos distintos. No se intenta emparejar.
5. **Enfoque A: Instagram es un canal del núcleo** (no un módulo `mod_*`, no tablas aparte).
6. **Conexión con token de usuario del sistema + página de Facebook** (no "Instagram Login"). La
   cuenta de Instagram debe estar vinculada a una página de Facebook.
7. **Sección contratada.** El superadmin enciende Instagram por empresa; apagada por defecto (7d).

## Enfoques considerados

| Enfoque | Qué es | Por qué sí / no |
|---|---|---|
| **A. Canal en el núcleo** (elegido) | `channel` en contactos y conversaciones, `instagram_config`, webhook propio, una capa `enviarPorCanal()` | Reúsa bandeja, IA, automatizaciones, flujos y módulos sin duplicar nada. Llega a los hijos por el merge normal. Costo: revisar los usos de `phone`. |
| B. Módulo `mod_instagram` | Migraciones `mod_instagram_*` y enganche I3 | El contrato I3 solo engancha la entrada; el envío, la bandeja y `contacts` son del núcleo. Habría que tocar el núcleo igual y además ampliar el contrato. Más trabajo, mismo resultado. |
| C. Tablas aparte (`ig_conversations`…) | Bandeja como vista que une ambos | Todo lo que espera una `conversation` (IA, automatizaciones, asignación, métricas, módulos) habría que duplicarlo. |

Conexión: **token de sistema** (elegido) replica la pantalla de WhatsApp y no vence. "Instagram
Login" no exige página pero el token vence a los 60 días (cron de renovación + OAuth por hijo).

## Qué entra

### 1. Modelo de datos — migración `061_instagram_channel.sql`

Aditiva e idempotente, como el resto.

- `contacts`:
  - `channel TEXT NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp','instagram'))`.
  - `ig_user_id TEXT` (IGSID: identificador del usuario con alcance de la página), `ig_username TEXT`
    (solo para mostrar; nunca como llave, igual que `wa_username`).
  - `ig_business_account_id TEXT` (la cuenta de Instagram por la que llegó; ver 7b).
  - Índice único parcial `(account_id, ig_business_account_id, ig_user_id) WHERE ig_user_id IS NOT NULL`.
  - `phone` **sigue NOT NULL** y un contacto de Instagram guarda `''`, mismo precedente que la
    migración 040 (contactos solo-BSUID). El índice de teléfono de la 022 ya excluye `''`.
  - `CHECK`: si `channel = 'instagram'` entonces `ig_user_id IS NOT NULL`.
- `conversations`: `channel TEXT NOT NULL DEFAULT 'whatsapp'` con el mismo `CHECK`. Se copia del
  contacto al crearla (una conversación nunca mezcla canales).
- `messages`: no cambia de forma. `message_id` guarda el `mid` de Instagram. Si hace falta un
  `content_type` nuevo (p. ej. `story_reply`), se agrega al `CHECK`; si no, se mapea a los existentes.
- `instagram_config` (hermana de `whatsapp_config`, una fila por cuenta, RLS igual):
  `account_id`, `user_id`, `page_id`, `activo` (false tras desconectar; ver 7b), `ig_business_account_id`, `ig_username`,
  `access_token` (cifrado AES-256-GCM con `ENCRYPTION_KEY`, como el de WhatsApp),
  `page_access_token` cifrado si se decide guardarlo (ver "Para el builder"), `verify_token`,
  `created_at`/`updated_at`. Único por `ig_business_account_id`: una cuenta de Instagram solo
  puede estar conectada a una cuenta de wacrm.

Los contactos y conversaciones existentes quedan como `whatsapp` por el default.

### 2. Conexión — Configuración → Instagram

Pantalla hermana de `src/components/settings/whatsapp-config.tsx`, en el mismo grupo del rail y con
los mismos permisos de quien puede editar la conexión de WhatsApp.

- El dueño pega **Page ID** y **token de usuario del sistema** (con acceso a esa página) y un
  **verify token** propio.
- Al guardar, el servidor:
  1. Verifica el token y lee la cuenta de Instagram vinculada a la página
     (`GET /{page-id}?fields=instagram_business_account{id,username}`). Sin cuenta vinculada → error
     claro: "Esta página no tiene una cuenta de Instagram Business vinculada".
  2. Suscribe la página a la app (`POST /{page-id}/subscribed_apps`, campos de mensajería).
  3. Guarda la fila con los tokens cifrados.
- Muestra estado (conectada, @usuario, última entrega recibida) y botón **Desconectar**.
- Permisos de Meta que el token debe tener: `instagram_basic`, `instagram_manage_messages`,
  `pages_manage_metadata`, `pages_show_list`, `business_management`. Si falta alguno, el error lo
  nombra (mismo estilo que `src/lib/whatsapp/meta-error-explain.ts`).
- `docs/instagram.md`: guía de la app de Meta por empresa (producto Instagram/Messenger, URL del
  webhook, campos a suscribir, App Review con Advanced Access para `instagram_manage_messages`,
  activar "Permitir acceso a los mensajes" en la app de Instagram).

### 3. Entrada — `POST/GET /api/instagram/webhook`

- `GET`: verificación del webhook con `verify_token` (igual que WhatsApp).
- `POST`: verificar firma HMAC contra `META_APP_SECRET` **reutilizando** la función de WhatsApp
  (acepta varios secretos), antes de leer el cuerpo. Responder 200 rápido como hoy.
- Enrutar por `entry[].id` (id de la cuenta de Instagram) → fila de `instagram_config` → cuenta.
- Por cada `messaging[]`:
  - **Mensaje entrante** (`message`, sin `is_echo`): buscar o crear contacto por `ig_user_id`
    (`channel='instagram'`), buscar o crear conversación, guardar el mensaje y seguir **el mismo
    camino que WhatsApp después de guardar**: `despacharEntradaAModulos` (I3), flujos,
    automatizaciones, IA, eventos `conversation.created` / `message.received` a los webhooks
    salientes y notificaciones. El objetivo es que ese tramo sea una función compartida, no copiada.
  - **Perfil**: al crear el contacto, pedir `name`, `username` y `profile_pic`
    (`GET /{igsid}?fields=...`) y llenar `name`, `ig_username`, `avatar_url`. Si falla, el contacto
    se crea igual con el IGSID y se reintenta en el siguiente mensaje.
  - **Eco** (`is_echo: true`, el negocio escribió desde la app de Instagram): guardarlo como mensaje
    del agente sin `sender_id` y **sin** disparar automatizaciones ni IA. Si el `mid` ya existe (lo
    mandó wacrm), ignorarlo.
  - **Adjuntos**: imagen, video y audio → mismo espejo de medios que WhatsApp (migración 039).
    `story_mention` y respuesta a historia → mensaje de texto con un rótulo ("Te mencionó en su
    historia" / "Respondió a tu historia") y el enlace del adjunto.
  - **Quick reply / postback** (respuesta a botón) → mismo camino que `interactive_reply` para que
    los flujos y la automatización `interactive_reply` funcionen.
  - **Reacciones** → tabla `message_reactions`, como WhatsApp.
  - **Leído** (`read`) → marcar estado `read` en los mensajes salientes previos.
  - Idempotencia por `mid`: Meta reintenta entregas.

### 4. Salida — `enviarPorCanal()`

Una capa en `src/lib/canales/` que, dada la conversación, elige el adaptador:

- WhatsApp: lo de hoy (`src/lib/whatsapp/meta-api.ts`), sin cambios de comportamiento.
- Instagram: `src/lib/instagram/meta-api.ts` con `POST /{page-id}/messages`,
  `recipient: { id: igsid }`:
  - texto;
  - imagen, video y audio como `attachment` con URL (documentos no se soportan en Instagram: la
    bandeja deshabilita adjuntar documentos en conversaciones de Instagram);
  - botones / lista de los flujos → `quick_replies` (máx. 13, título ≤ 20 caracteres; recortar y
    avisar en el editor si una lista no cabe).

Quién la usa: `sendMessageToConversation` (`src/lib/whatsapp/send-message.ts`), los `meta-send.ts`
de automatizaciones y flujos, y `src/lib/ai/auto-reply.ts`. Cada uno deja de llamar directo a la API
de WhatsApp y pasa por `enviarPorCanal()`.

**Ventana de 24 h:** Instagram solo permite responder dentro de 24 h desde el último mensaje del
cliente. Fuera de la ventana, el envío falla con un error claro y la bandeja muestra el mismo aviso
de ventana cerrada que WhatsApp, pero sin ofrecer plantillas (Instagram no tiene). La etiqueta
`HUMAN_AGENT` (7 días) queda fuera de la fase 1: exige aprobación aparte de Meta.

### 5. Bandeja y resto de la UI

- Ícono de canal (WhatsApp / Instagram) en la lista de conversaciones, el encabezado del hilo y la
  ficha del contacto.
- Filtro por canal en la lista de conversaciones.
- Donde hoy se muestra el teléfono: si el contacto es de Instagram, mostrar `@ig_username`
  (extender `contactHandle` de `src/lib/whatsapp/wa-identity.ts` o moverlo a un helper por canal).
- Compositor en conversación de Instagram: sin plantillas, sin documentos, sin "responder citando"
  si la API no lo permite [el builder lo confirma].
- Contactos: filtro por canal; la importación CSV y la deduplicación por teléfono siguen siendo solo
  de WhatsApp.
- Dashboard: las métricas existentes cuentan ambos canales; un desglose por canal es opcional.

### 6. Automatizaciones y flujos

- Los triggers existentes (mensaje nuevo, palabra clave, tag, primer mensaje, respuesta interactiva)
  se disparan igual para Instagram.
- Nueva **condición "canal es WhatsApp / Instagram"** en el constructor de automatizaciones, para
  que una empresa pueda separar comportamientos.
- Pasos que no aplican a Instagram (`send_template`): al ejecutarse en una conversación de Instagram
  se registran como fallidos en `automation_logs` con motivo claro; no rompen el resto.

### 7. API pública y MCP

- `/api/v1/contacts` y el MCP exponen `channel`, `ig_user_id` e `ig_username` (lectura).
- `channel` se agrega a los payloads de conversación y a los eventos salientes
  `conversation.created` / `message.received`. Es un campo nuevo, no se quita ni cambia nada: no
  hace falta nueva versión de la API. Se documenta en `docs/public-api.md` y `docs/mcp.md`.
  [decisión de Claude]
- `POST /api/v1/conversations/{id}/messages` y las herramientas de escritura del MCP que envían a
  una conversación pasan por `enviarPorCanal()`, así que funcionan con Instagram.
  `/api/v1/messages` (envío por teléfono) sigue siendo solo WhatsApp. [decisión de Claude]
- `/api/v1/broadcasts` rechaza contactos de Instagram (las difusiones siguen siendo solo WhatsApp), y
  la selección de destinatarios de difusiones en la UI los excluye. [decisión de Claude]

### 7b. Desconectar o cambiar de cuenta [decisión de Claude]

El IGSID solo vale para una página. Por eso:

- `contacts` y `conversations` de Instagram guardan `ig_business_account_id`, y la unicidad del
  contacto pasa a ser `(account_id, ig_business_account_id, ig_user_id)`.
- **Desconectar** conserva todo el historial. Las conversaciones de una cuenta de Instagram que ya
  no está conectada quedan en **solo lectura**: se ven en la bandeja con el aviso "Instagram
  desconectado" y el compositor no deja enviar.
- **Reconectar la misma cuenta** reactiva sus conversaciones.
- **Conectar otra cuenta** se permite; las conversaciones viejas siguen en solo lectura y la misma
  persona aparece como contacto nuevo bajo la cuenta nueva.
- Nada se borra solo. Borrar sigue siendo la acción manual que ya existe.

### 7c. Fuera de la fase 1 por defecto [decisión de Claude]

Reacciones y confirmaciones de lectura **salientes** hacia Instagram (wacrm solo las recibe).

### 7d. Sección contratada `instagram` (Juan)

Instagram es una sección contratada más, que el superadmin enciende por empresa como las de EMP.1.

- Nueva fila en `permisos_secciones`: `('instagram', 11, false)`. **Apagada por defecto**: es un
  extra que se vende aparte. Va en una migración nueva `permisos_004_seccion_instagram.sql`, no
  editando la 001; se respeta el formato fijo de la siembra que lee la prueba del publicador.
- Contrato `contracts/emp/company-sections.ts`: agregar `instagram` a la lista de secciones y subir
  la versión del contrato. Hay que actualizar sus pruebas de consumidor (`cdc-srv`, `cdc-usr`,
  `cdc-usr2`) y el stub de `contracts/usr/effective-permissions`.
- **Con la sección apagada:**
  - no aparece Configuración → Instagram;
  - el webhook responde 200 a Meta pero **no guarda nada** (se registra `[instagram] sección apagada`);
  - las conversaciones de Instagram que ya existían quedan en solo lectura, igual que al
    desconectar (7b);
  - el filtro de canal de la bandeja se oculta.
- La sección controla el **canal**, no la bandeja. Quién ve y atiende conversaciones de Instagram
  sigue dependiendo de `inbox` y de los perfiles (USR), como con WhatsApp.
- El superadmin la ve y la conmuta en `/superadmin` como las demás. No hace falta pantalla nueva
  si la vista ya lista las secciones desde la tabla [el builder lo confirma].

### 8. Módulos

Sin cambios en el contrato I3: el evento ya es independiente del canal. Asignación y visibilidad
funcionan con conversaciones de Instagram tal cual. Se agrega una prueba que lo demuestre.

## Qué no entra (fase 1)

- Comentarios, menciones en posts y moderación (fase 2).
- Emparejar o fusionar contactos de distintos canales.
- Difusiones, plantillas y la etiqueta `HUMAN_AGENT` en Instagram.
- "Instagram Login" y cuentas de Instagram sin página de Facebook.
- Messenger de Facebook (aunque usa la misma API; podría ser un tercer canal después).
- Integración con Interactia.

## Anti-objetivos

- Que un cambio de Instagram altere el comportamiento de WhatsApp. Todas las pruebas de WhatsApp
  deben seguir pasando sin tocarlas.
- Copiar y pegar el tramo "después de guardar" del webhook de WhatsApp: tiene que ser una función
  compartida o divergirán.
- Usar `ig_username` como llave.

## Restricciones

- Next.js 16 del repo: leer `node_modules/next/dist/docs/` antes de escribir rutas (AGENTS.md).
- Migraciones del núcleo numeradas `NNN_*.sql`, aditivas e idempotentes.
- Tokens siempre cifrados con `ENCRYPTION_KEY`; nunca en logs.
- RLS en `instagram_config` como en `whatsapp_config`.
- La revisión de Meta (App Review / Advanced Access) es por empresa y puede tardar; mientras tanto
  el canal funciona solo con cuentas que tengan rol en la app (modo desarrollo). `docs/instagram.md`
  lo explica.

## Para el builder

- Versión de la Graph API: usar la misma que `meta-api.ts` de WhatsApp.
- Confirmar con la documentación actual de Meta los nombres exactos de campos del webhook
  (`messages`, `messaging_postbacks`, `message_reactions`, `messaging_seen`), el formato de
  `story_mention` / `reply_to.story` y si `POST /{page-id}/messages` acepta el token de sistema o
  exige el token de página. Si exige el de página, obtenerlo al guardar
  (`GET /{page-id}?fields=access_token`) y guardarlo cifrado.
- Cómo partir el webhook de WhatsApp para compartir el tramo "después de guardar".
- Cómo partir el trabajo en PRs (sugerido: modelo + conexión → entrada → salida → UI → automatizaciones/API).
- Textos de la UI en los archivos de `messages/` (i18n) existentes.

## Pendientes que hereda el PR 2 (de la revisión del PR 1)

- **Cuentas inactivas:** desconectar o cambiar de cuenta **no** desuscribe la página en Meta, que sigue
  mandando eventos. El webhook descarta todo evento cuyo `entry[].id` no tenga una fila de
  `instagram_config` con `activo = true`.
- **Tokens vacíos:** tras desconectar, `access_token` y `page_access_token` quedan en `''` y
  `verify_token` en `null`. Todo lector comprueba `activo` antes de `decrypt`.
- **Verify token cifrado con IV aleatorio:** el `GET` de verificación no puede buscar por igualdad.
  Recorre las filas activas, descifra cada una y compara (son pocas por instalación).
