# Canal Instagram · PR 1 de 5: modelo, sección contratada y conexión — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dejar la base lista para el canal Instagram: columnas de canal en contactos y conversaciones, tabla `instagram_config`, sección contratada `instagram` (apagada por defecto) y una página donde el dueño conecta su cuenta de Instagram Business con Page ID + token de sistema.

**Architecture:** Instagram es un canal del núcleo (enfoque A del spec). Este PR no recibe ni envía mensajes: solo agrega el modelo (migración `061`), la sección en el contrato I1 (`permisos.I1.v2`) y la conexión (cliente Graph de Instagram + `/api/instagram/config` + página `/instagram`). Los PRs 2–5 (entrada, salida, UI de bandeja, automatizaciones/API) tienen su propio plan.

**Tech Stack:** Next.js 16 (App Router), Supabase/Postgres con RLS, zod, vitest, Graph API `v21.0`.

**Spec:** `docs/superpowers/specs/2026-12-18-canal-instagram-dms-design.md` (secciones 1, 2, 7b y 7d).

## Global Constraints

- Next.js 16 del repo: leer la guía relevante en `node_modules/next/dist/docs/` antes de escribir rutas o páginas (AGENTS.md).
- Migraciones del núcleo `NNN_<descripcion>.sql`, aditivas e idempotentes (`IF NOT EXISTS`, `DROP POLICY IF EXISTS`). Las de permisos usan prefijo `permisos_NNN_`.
- Tokens siempre cifrados con `encrypt` / `decrypt` de `src/lib/whatsapp/encryption.ts`; nunca en logs ni en respuestas.
- Versión de Graph API: `v21.0` (la misma de `src/lib/whatsapp/meta-api.ts:17`).
- Ningún cambio de comportamiento en WhatsApp: toda la suite existente pasa sin tocar sus pruebas, salvo las del contrato I1 enumeradas en la Task 2.
- El contrato I1 dice "No lo cambies sin actualizar antes el PRD": **antes de la Task 2, Juan actualiza el PRD `wacrm-permisos-granulares`** con la sección `instagram`.
- Textos de UI en `messages/{en,es,pt,ko}.json`; `es` y `en` con texto real; `pt` y `ko` pueden quedar con el texto en inglés.
- Commits sin trailers de atribución a Claude (CLAUDE.md global).
- Verificación de cada task: `npm run typecheck && npm test` en verde.

## Desvío del spec (decisión de Claude, avisada a Juan)

El spec ubica la conexión en "Configuración → Instagram". Pero el catálogo I1 exige que cada sección tenga **su propia ruta de página** única (`ruta: /^\/[a-z-]+$/`), y `/settings` ya es de `settings`. Por eso la conexión vive en una página propia **`/instagram`**, que aparece en el menú solo si la sección está contratada y el perfil la incluye. El resto del spec no cambia.

## Review Focus

1. **Empresa sin la sección contratada que llama a `/api/instagram/config`** → 403 del middleware (por `prefijosApi`), no un 500. Prueba en la Task 4.
2. **Page ID cuya página no tiene cuenta de Instagram Business vinculada** → 422 con el texto "Esta página no tiene una cuenta de Instagram Business vinculada". Nunca se guarda la fila. Prueba en las Tasks 3 y 4.
3. **Token sin `instagram_manage_messages` o sin `pages_manage_metadata`** (Meta responde error `#200`/`#10` al suscribir) → 422 que nombra el permiso faltante. Prueba en las Tasks 3 y 4.
4. **La misma cuenta de Instagram ya conectada a otra cuenta de wacrm** → 409, sin pisar la fila ajena. Prueba en la Task 4.
5. **Desconectar y volver a conectar la misma cuenta de Instagram** → se reusa la fila (`activo` pasa a `true`), sin duplicar. Prueba en la Task 4.

---

### Task 1: Migración `061_instagram_channel.sql` y tipos

**Files:**
- Create: `supabase/migrations/061_instagram_channel.sql`
- Create: `src/lib/instagram/migracion-061.test.ts`
- Modify: `src/types/index.ts` (interfaces `Contact` y `Conversation`; nueva `InstagramConfig`)

**Interfaces:**
- Produces:
  - `type Canal = 'whatsapp' | 'instagram'`, exportado de `src/types/index.ts`.
  - `Contact` gana `channel: Canal`, `ig_user_id: string | null`, `ig_username: string | null`, `ig_business_account_id: string | null`.
  - `Conversation` gana `channel: Canal` e `ig_business_account_id: string | null`.
  - `InstagramConfig { id, account_id, user_id, page_id, ig_business_account_id, ig_username, access_token, page_access_token, verify_token, activo: boolean, created_at, updated_at }`. Los tokens se guardan cifrados (string).

Contenido de la migración (del spec, sección 1 y 7b):
- `contacts`:
  - `channel TEXT NOT NULL DEFAULT 'whatsapp'` con `CHECK (channel IN ('whatsapp','instagram'))`;
  - `ig_user_id TEXT`, `ig_username TEXT`, `ig_business_account_id TEXT`;
  - `CHECK (channel <> 'instagram' OR (ig_user_id IS NOT NULL AND ig_business_account_id IS NOT NULL))`;
  - índice único parcial `idx_contacts_account_ig_user` sobre `(account_id, ig_business_account_id, ig_user_id) WHERE ig_user_id IS NOT NULL`.
- `conversations`:
  - `channel` con el mismo default y `CHECK`;
  - `ig_business_account_id TEXT`;
  - índice `idx_conversations_account_channel (account_id, channel)`.
- `instagram_config`:
  - columnas de la interfaz de arriba;
  - `account_id uuid NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE`;
  - `ig_business_account_id TEXT NOT NULL UNIQUE`;
  - `activo boolean NOT NULL DEFAULT true`;
  - RLS: miembros de la cuenta leen; solo el service role escribe. Copiar el patrón de políticas actual de `whatsapp_config` (post-017, por `account_id`; buscar la última migración que redefine sus políticas);
  - trigger `set_updated_at`.
- Comentarios `COMMENT ON COLUMN` para `ig_user_id` ("IGSID, alcance de página; llave de entrada") e `ig_username` ("solo para mostrar; nunca llave").

- [ ] **Step 1: Escribir la prueba estática de la migración** (mismo estilo que `contracts/emp/company-sections.publicador.test.ts`, que lee el SQL):

```ts
describe('061_instagram_channel', () => {
  it('agrega channel con default whatsapp y CHECK a contacts y conversations', () => {
    expect(SQL).toMatch(/alter table contacts[\s\S]*channel text not null default 'whatsapp'/i);
    expect(SQL).toMatch(/alter table conversations[\s\S]*channel text not null default 'whatsapp'/i);
    expect(SQL.match(/check \(channel in \('whatsapp', ?'instagram'\)\)/gi)?.length).toBeGreaterThanOrEqual(2);
  });
  it('un contacto de instagram exige ig_user_id e ig_business_account_id', () => {
    expect(SQL).toMatch(/channel <> 'instagram' or \(ig_user_id is not null and ig_business_account_id is not null\)/i);
  });
  it('unicidad por (account_id, ig_business_account_id, ig_user_id) parcial', () => {
    expect(SQL).toMatch(/create unique index if not exists idx_contacts_account_ig_user[\s\S]*\(account_id, ig_business_account_id, ig_user_id\)[\s\S]*where ig_user_id is not null/i);
  });
  it('instagram_config con RLS, unique por cuenta y por cuenta de instagram', () => {
    expect(SQL).toMatch(/create table if not exists instagram_config/i);
    expect(SQL).toMatch(/alter table instagram_config enable row level security/i);
    expect(SQL).toMatch(/ig_business_account_id text not null unique/i);
  });
  it('es aditiva: no hay DROP COLUMN, DROP TABLE ni ALTER ... TYPE', () => {
    expect(SQL).not.toMatch(/drop column|drop table|alter column \w+ type/i);
  });
  it('cumple el patrón de nombre de migraciones de wacrm', () => {
    expect(MIGRACION_WACRM.test('061_instagram_channel.sql')).toBe(true);
  });
});
```

- [ ] **Step 2: Correr y ver que falla** — `npx vitest run src/lib/instagram/migracion-061.test.ts` → FAIL (`ENOENT` sobre el `.sql`).
- [ ] **Step 3: Escribir `061_instagram_channel.sql`** con el contenido de arriba.
- [ ] **Step 4: Correr y ver que pasa** — mismo comando → PASS.
- [ ] **Step 5: Aplicar en la base local** — `docker compose up -d --wait`, luego aplicar la migración como lo hace `make` / compose en este repo. Volver a aplicarla una segunda vez para comprobar que es idempotente: sin errores las dos veces.
- [ ] **Step 6: Agregar los tipos a `src/types/index.ts`** — `npm run typecheck` → sin errores. Los campos nuevos de `Contact` y `Conversation` van como obligatorios; si algún sitio que construye objetos a mano rompe el typecheck, completarlo con `channel: 'whatsapp'` y `null`.
- [ ] **Step 7: Commit** — `git commit -m "feat(instagram): migración 061 con canal en contactos y conversaciones e instagram_config"`

---

### Task 2: Sección contratada `instagram` (contrato I1 v2)

**Files:**
- Create: `supabase/migrations/permisos_004_seccion_instagram.sql`
- Modify: `contracts/emp/company-sections.ts` (`VERSION_CONTRATO`, `IDS_SECCION`, `CATALOGO_V1`)
- Modify: `contracts/emp/company-sections.publicador.test.ts` (la siembra se lee de **todos** los `permisos_*.sql`)
- Modify: `contracts/emp/company-sections.stub.ts`, `contracts/emp/company-sections.cdc-*.test.ts` y `contracts/usr/effective-permissions.stub.ts`, solo donde fijan la lista de ids
- Modify: `src/components/layout/sidebar.tsx:100` (ítem de menú), `src/components/layout/header.tsx:28` (título), `src/middleware.ts:140` (`protectedPaths`)
- Modify: `messages/{en,es,pt,ko}.json` (clave `instagram` del menú)

**Interfaces:**
- Produces:
  - `VERSION_CONTRATO = 'permisos.I1.v2'`.
  - `'instagram'` es un `SeccionId` válido.
  - Entrada nueva en `CATALOGO_V1`: `{ id: 'instagram', nombre: 'Instagram', ruta: '/instagram', prefijosApi: ['/api/instagram/config'] }`.
  - `/api/instagram/webhook` **no** va en `prefijosApi`: Meta lo llama sin sesión, igual que `/api/whatsapp/webhook`.

- [ ] **Step 1: Cambiar la prueba del publicador.** `siembra()` ahora concatena las filas de todos los `permisos_\d{3}_*.sql` en orden. La prueba de R20 pasa a:

```ts
it('la siembra cubre el catálogo en orden y solo instagram nace apagada', () => {
  const filas = siembra();
  expect(filas.map((f) => f.id)).toEqual([...IDS_SECCION]);
  expect(filas.map((f) => f.orden)).toEqual(IDS_SECCION.map((_, i) => i + 1));
  expect(filas.filter((f) => !f.defecto).map((f) => f.id)).toEqual(['instagram']);
});
it('permisos_004 no inserta en permisos_secciones_cuenta: instagram queda apagada para las empresas existentes (R5)', () => {
  expect(leer('permisos_004_seccion_instagram.sql')).not.toMatch(/permisos_secciones_cuenta/i);
});
```

- [ ] **Step 2: Correr y ver que falla** — `npx vitest run contracts/emp` → FAIL (falta `instagram`).
- [ ] **Step 3: Escribir `permisos_004_seccion_instagram.sql`.** Una sola fila con el formato fijo, `('instagram', 11, false)`, y `on conflict (id) do nothing;`.
- [ ] **Step 4: Actualizar el contrato** (versión, id y entrada de catálogo de arriba), los stubs y los CDC que fijan la lista de ids.
- [ ] **Step 5: Agregar el ítem de menú.** En `sidebar.tsx`: `{ href: "/instagram", labelKey: "instagram", icon: Instagram }` de `lucide-react`, justo antes de Configuración. También `"/instagram": "instagram"` en `header.tsx` y `'/instagram'` en `protectedPaths`. `filtrarMenu` ya oculta el ítem si la sección no está en el permiso efectivo.
- [ ] **Step 6: Correr la suite** — `npm run typecheck && npm test` → PASS. Si `COMPOSE_IT=1` está disponible, correr también `npx vitest run src/lib/permisos/secciones.it.test.ts` y comprobar que una cuenta existente no tiene `instagram` en `contratadas()`.
- [ ] **Step 7: Commit** — `git commit -m "feat(permisos): sección contratada instagram, apagada por defecto (I1 v2)"`

---

### Task 3: Cliente Graph de Instagram para la conexión

**Files:**
- Create: `src/lib/instagram/meta-api.ts`
- Create: `src/lib/instagram/meta-api.test.ts`

**Interfaces:**
- Consumes: `MetaApiError` de `src/lib/whatsapp/meta-api.ts:60` (reutilizar la clase, no crear otra).
- Produces:
  - `getPageInstagramAccount({ pageId, accessToken }): Promise<{ igBusinessAccountId: string; igUsername: string } | null>`. Llama `GET /v21.0/{pageId}?fields=instagram_business_account{id,username}`; devuelve `null` si la página no tiene cuenta vinculada.
  - `getPageAccessToken({ pageId, accessToken }): Promise<string>`. Llama `GET /v21.0/{pageId}?fields=access_token`.
  - `subscribePageToApp({ pageId, pageAccessToken }): Promise<void>`. Llama `POST /v21.0/{pageId}/subscribed_apps` con `subscribed_fields=messages,messaging_postbacks,message_reactions,messaging_seen`.
  - `explicarPermisoFaltante(err: MetaApiError): string | null`. Para los códigos `10`, `200` y `190` devuelve el permiso a nombrar (`instagram_manage_messages`, `pages_manage_metadata`, "token inválido o vencido"); `null` para el resto.

- [ ] **Step 1: Escribir las pruebas** con `fetch` mockeado (`vi.stubGlobal('fetch', ...)`), mismo estilo que `src/lib/whatsapp/meta-api.test.ts`:
  - `getPageInstagramAccount` devuelve `{ igBusinessAccountId: '1784', igUsername: 'baru' }` ante `{ instagram_business_account: { id: '1784', username: 'baru' }, id: 'p1' }`, y `null` ante `{ id: 'p1' }`;
  - la URL contiene `/v21.0/p1?fields=instagram_business_account%7Bid%2Cusername%7D` y el token va en el header `Authorization: Bearer`, no en la query;
  - `subscribePageToApp` hace POST con los cuatro campos exactos;
  - una respuesta `{ error: { code: 200, message: '...' } }` lanza `MetaApiError`, y `explicarPermisoFaltante` devuelve un texto que contiene `pages_manage_metadata`.
- [ ] **Step 2: Correr y ver que falla** — `npx vitest run src/lib/instagram/meta-api.test.ts` → FAIL (módulo no existe).
- [ ] **Step 3: Implementar las cuatro funciones.** Antes, verificar contra la doc actual de Meta (Messenger Platform para Instagram) los nombres de los campos y si `subscribed_apps` exige el token de página. El spec lo deja al builder. Si algo difiere de lo de arriba, ajustar la prueba y anotarlo en el PR.
- [ ] **Step 4: Correr y ver que pasa** — mismo comando → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(instagram): cliente Graph para conectar página e Instagram Business"`

---

### Task 4: Ruta `/api/instagram/config` (GET, POST, DELETE)

**Files:**
- Create: `src/app/api/instagram/config/route.ts`
- Create: `src/app/api/instagram/config/route.test.ts`
- Modify: `messages/{en,es,pt,ko}.json` (bloque `instagramConfig.*` con los errores)

**Interfaces:**
- Consumes: Task 3; `requireRole` de `src/lib/auth/account.ts`; `encrypt` / `decrypt`; la tabla de la Task 1.
- Produces (la página de la Task 5 depende de estas formas):
  - `GET` → `200 { conectada: boolean, activo: boolean, igUsername: string | null, pageId: string | null }`. Nunca devuelve tokens.
  - `POST` con cuerpo `{ page_id: string, access_token: string, verify_token: string }` (zod, todos `min(1)`) → `200 { conectada: true, igUsername }`.
  - `DELETE` → `200 { conectada: false }`. Hace `activo = false` y borra `access_token` y `page_access_token` (guarda `''` si son NOT NULL). La fila y el historial se conservan (spec 7b).

Flujo del `POST`, en este orden:
1. `requireRole('admin')`.
2. Validar el cuerpo.
3. `getPageInstagramAccount`; si devuelve `null` → 422 `instagramConfig.sinCuentaInstagram`.
4. Si existe una fila con ese `ig_business_account_id` y otro `account_id` → 409 `instagramConfig.cuentaEnUso`.
5. `getPageAccessToken`.
6. `subscribePageToApp`.
7. Upsert por `account_id` con tokens cifrados y `activo = true`.

Cualquier `MetaApiError` → 422 con `explicarPermisoFaltante(err) ?? err.message`.

- [ ] **Step 1: Escribir las pruebas** copiando el arnés de mocks de `src/app/api/whatsapp/config/route.test.ts` (supabase falso, `vi.mock` del cliente Graph):
  - `POST` feliz: se guarda la fila con `access_token !== 'tok'` (cifrado), `activo: true` e `ig_username: 'baru'`; la respuesta no contiene `tok`;
  - página sin Instagram → 422 con el texto es `"Esta página no tiene una cuenta de Instagram Business vinculada"` y cero inserts;
  - error de Meta código 200 al suscribir → 422 cuyo mensaje contiene `pages_manage_metadata`, y cero inserts;
  - `ig_business_account_id` ya usado por `acct-2` → 409 y cero updates sobre esa fila;
  - reconectar tras `DELETE` → update de la misma fila (`activo: true`), no insert;
  - rol `agent` → 403;
  - `GET` nunca incluye `access_token`, `page_access_token` ni `verify_token`;
  - `DELETE` deja `activo: false` y los tokens vacíos, sin borrar la fila.
- [ ] **Step 2: Correr y ver que falla** — `npx vitest run src/app/api/instagram/config` → FAIL.
- [ ] **Step 3: Implementar la ruta** siguiendo la estructura de `src/app/api/whatsapp/config/route.ts` (manejo de errores, `t()` para los mensajes).
- [ ] **Step 4: Correr y ver que pasa** — mismo comando → PASS.
- [ ] **Step 5: Probar el bloqueo por sección.** Con la sección apagada, una petición a `/api/instagram/config` debe recibir 403 del middleware. Agregar el caso a la prueba existente que cubre `seccionDeApi` / middleware (buscar dónde se prueba `/api/whatsapp/broadcast` → `broadcasts`) con `'/api/instagram/config' → 'instagram'` y `'/api/instagram/webhook' → null`.
- [ ] **Step 6: Commit** — `git commit -m "feat(instagram): API de conexión con verificación, suscripción y tokens cifrados"`

---

### Task 5: Página `/instagram` y guía `docs/instagram.md`

**Files:**
- Create: `src/app/(dashboard)/instagram/page.tsx`
- Create: `src/components/instagram/instagram-config.tsx`
- Create: `src/components/instagram/instagram-config.test.tsx`
- Create: `docs/instagram.md`
- Modify: `messages/{en,es,pt,ko}.json` (textos de la pantalla)
- Modify: `README.md` (una línea en la lista de docs que enlace `docs/instagram.md`)

**Interfaces:**
- Consumes: las formas de `GET`, `POST` y `DELETE` de la Task 4.

Comportamiento de la pantalla (copiar layout y estilo de `src/components/settings/whatsapp-config.tsx`):
- **Desconectada:** campos Page ID, Token de usuario del sistema (tipo password) y Verify token, y botón **Conectar**.
- **Conectada:** muestra `@igUsername` y el Page ID, y el botón **Desconectar** con confirmación. El texto de la confirmación dice que las conversaciones quedan en solo lectura.
- **Error:** el mensaje del servidor tal cual, bajo el formulario.

- [ ] **Step 1: Escribir la prueba del componente** (Testing Library, `fetch` mockeado):
  - con `GET → { conectada: false }` se ve el botón "Conectar";
  - con `{ conectada: true, igUsername: 'baru' }` se ve `@baru` y "Desconectar";
  - un `POST` que responde 422 muestra el mensaje del servidor.
- [ ] **Step 2: Correr y ver que falla** — `npx vitest run src/components/instagram` → FAIL.
- [ ] **Step 3: Implementar el componente y la página.** La página es un server component que renderiza el componente; el acceso ya lo controla el middleware por la sección.
- [ ] **Step 4: Correr y ver que pasa** — mismo comando → PASS.
- [ ] **Step 5: Escribir `docs/instagram.md`** con lo que pide el spec, sección 2:
  - crear la app de Meta de la empresa, o usar la de WhatsApp, y agregarle Messenger/Instagram;
  - URL del webhook `https://<host>/api/instagram/webhook` (se activa en el PR 2) y los cuatro campos a suscribir;
  - token de usuario del sistema con los cinco permisos y acceso a la página;
  - App Review con Advanced Access para `instagram_manage_messages`; mientras tanto, solo funcionan las cuentas con rol en la app;
  - activar "Permitir acceso a los mensajes" en la app de Instagram;
  - el superadmin enciende la sección en `/superadmin`.
- [ ] **Step 6: Prueba manual.** `npm run dev`, encender la sección para la cuenta local desde `/superadmin`, abrir `/instagram`, conectar con una página de prueba real si la hay (si no, comprobar el error de token inválido), desconectar y volver a conectar.
- [ ] **Step 7: Verificación final** — `npm run lint && npm run typecheck && npm test` → todo en verde.
- [ ] **Step 8: Commit** — `git commit -m "feat(instagram): página de conexión y guía de configuración"`

---

## Los PRs que siguen (cada uno con su propio plan, escrito al arrancarlo)

| PR | Contenido (spec) | Depende de |
|---|---|---|
| 2 · Entrada | `/api/instagram/webhook`, tramo compartido "después de guardar", eco, adjuntos, historias, quick replies, reacciones, leído, sección apagada = no guarda (3, 7d) | PR 1 |
| 3 · Salida | `enviarPorCanal()`, adaptador de envío, ventana de 24 h, quick replies desde flujos, solo lectura si está desconectada (4, 7b) | PR 2 |
| 4 · Bandeja | Ícono y filtro de canal, `@usuario`, compositor sin plantillas ni documentos, aviso "Instagram desconectado" (5) | PR 3 |
| 5 · Automatizaciones y API | Condición "canal es", `send_template` falla con motivo, `channel` en API, eventos y MCP, envíos por conversación, exclusión de difusiones, prueba de módulos (6, 7, 8) | PR 3 |
