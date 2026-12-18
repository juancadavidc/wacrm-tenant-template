# Marca de la empresa desde la UI

Fecha: 2026-11-23 · Repo: `juancadavidc/wacrm-tenant-template` (llega a los hijos con
`actualizar-desde-template`).

## Problema

Hoy la marca (logo, color) solo sale de `config/marca.yaml` + `config/marca/<logo>` en el servidor
(`src/lib/marca/marca.ts`). `config/` está montado `:ro` en el contenedor, no hay pantalla para
cambiarla y el error típico es silencioso: sin `marca.yaml`, con un `.jpg` o con más de 1 MB, la app
cae a la marca de Stackless sin avisar. Caso real: Barú subió su logo como foto de perfil ("Cambiar
foto") creyendo que era el de la empresa, y la pestaña y el sidebar siguieron con Stackless.

## Objetivo

Que el dueño de la empresa cambie logo, ícono y color desde **Configuración → Marca**, sin SSH ni
reinicio, y que vea al instante cómo queda.

## Qué entra

1. **Sección "Marca"** en el rail de Configuración, grupo `workspace`, id `brand`
   (`?tab=brand`), icono `Palette`/`Image`. Visible solo para quien pueda editarla (ver Permisos).
2. **Tres campos:**
   - **Logo completo** (con nombre): login, pantallas de auth. PNG, SVG o WebP, máx. 1 MB.
   - **Ícono** (cuadrado): favicon y esquina del sidebar. PNG, SVG o WebP, máx. 512 KB,
     recomendado ≥ 256×256. Si falta, se usa el logo completo (comportamiento actual).
   - **Color** `#rrggbb` con selector y vista previa de primario/hover en claro y oscuro (reusar
     `tokensDeColor` de `src/lib/marca/color.ts`).
   - Botón **"Restaurar"** por campo: borra el valor de la base y vuelve a `config/` → Stackless.
3. **Vista previa en vivo** antes de guardar: miniatura del sidebar (ícono + nombre), pestaña
   (favicon 16/32 px) y login (logo completo).
4. **Validación con mensaje claro** en cliente y servidor: tipo, peso, ícono no cuadrado (aviso, no
   bloqueo). Nunca más una falla silenciosa.
5. **Nombre de la empresa** editable aquí también [supuesto: hoy sale de `config/empresa.yaml`;
   confirmar si se quiere editable o se deja solo en config].

## Qué no entra

- Quitar o cambiar la firma "Powered by Stackless" (sigue fija, decisión vigente).
- Temas completos, tipografías, dominios.
- Marca distinta por cuenta dentro del mismo despliegue (un despliegue = una empresa).

## Diseño

### Datos

Migración nueva `NNN_marca_empresa.sql` (idempotente, como `008_profile_avatars_storage.sql`):

- Tabla singleton `marca_empresa` (`id boolean primary key default true check (id)`, `nombre text`,
  `color text check (color ~ '^#[0-9a-fA-F]{6}$')`, `logo_path text`, `icono_path text`,
  `updated_at timestamptz`, `updated_by uuid`). Una fila por despliegue.
- RLS: `select` para cualquiera (el login la necesita sin sesión) [supuesto: o servirla solo por
  rutas del servidor con la llave de servicio y dejar la tabla sin `select` público]; escritura solo
  vía la API con service role.
- Bucket `marca` público, `file_size_limit` 1 MB, `allowed_mime_types`
  `image/png, image/svg+xml, image/webp`. Rutas `marca/logo-<ts>.<ext>` y `marca/icono-<ts>.<ext>`
  (timestamp en el nombre = cache-busting gratis).

### Precedencia (`leerMarca`)

`base (marca_empresa)` → `config/` (lo de hoy) → Stackless. Campo por campo: se puede tener el color
en la base y el logo en config.

- `leerMarca()` pasa a ser `async` y cachea en memoria por proceso con TTL corto (30–60 s) +
  invalidación al guardar (`revalidateTag('marca')` o un `version` en la fila).
- `Marca` gana `iconoUrl` (favicon + sidebar); `marcaUrl` queda como alias de `iconoUrl` para no
  romper `MarcaLogo`.
- `/marca/logo` y una nueva `/marca/icono` sirven lo de la base si existe (proxy al bucket o
  redirect 302 a la URL pública), si no lo de config, si no 404. Conservan los headers actuales
  (CSP `sandbox` para SVG, `nosniff`).
- `generateMetadata` en `src/app/layout.tsx` usa `iconoUrl` para `icons.icon` (y `apple-icon`).
- `config/` sigue funcionando igual: los repos hijos y `nueva-empresa --logo/--color` no se rompen.

### API

`/api/marca`:

- `GET` → la marca efectiva + de dónde sale cada campo (`base | config | defecto`), para que la UI
  muestre "Usando el logo de config/" o "Usando el de Stackless".
- `PUT` (multipart) → valida, sube al bucket, borra el archivo anterior, actualiza la fila.
- `DELETE ?campo=logo|icono|color|nombre` → restaura ese campo.
- Rate limit como las otras rutas de admin (`src/app/api/account/route.ts`).
- SVG: sanitizar en el servidor (quitar `<script>`, `on*=`, `href` externos) además de la CSP.

### Permisos

[supuesto] Edita `owner` de la cuenta principal y el superadmin (R19, `esSuperadmin`); `admin` solo
lee. Integrarlo con permisos granulares (`src/lib/permisos/`) como una sección más si el PRD de
permisos lo pide. Confirmar con Juan.

### UI

- Componente `src/components/settings/brand-panel.tsx`, mismo patrón que `deals-settings.tsx`
  (`canEditSettings`, hint para quien no puede editar).
- Textos en `messages/*` (next-intl), español e inglés.
- En **Tu perfil**, bajo "Cambiar foto", una línea: "Esta es tu foto personal. El logo de la empresa
  se cambia en Configuración → Marca" (enlace). Evita la confusión que originó esto.
- Tras guardar: `router.refresh()` para que sidebar y favicon cambien sin recargar a mano.

## Pruebas

- Unidad: precedencia campo por campo (base / config / defecto), validación de tipo/peso/color,
  sanitizado de SVG.
- Integración (`*.it.test.ts` contra Postgres): RLS de la tabla y del bucket; `PUT` sin permiso → 403.
- Ruta: `/marca/icono` y `/marca/logo` con base, con config y sin nada (200/200/404, headers).
- E2E corto: subir ícono → el `<link rel="icon">` y el `<img>` del sidebar apuntan al nuevo.

## Documentación

- `docs/repo-hijo.md` → sección "Marca de la empresa": la UI es la vía normal; `config/marca.yaml`
  queda como valor por defecto del despliegue.
- Nota en `docs/actualizar-desde-template.md`: la migración es nueva, se aplica sola al actualizar.

## Hecho cuando

1. Un owner cambia logo, ícono y color desde Configuración → Marca y, al guardar, la pestaña, el
   sidebar y el login muestran la marca nueva sin reiniciar el contenedor.
2. "Restaurar" vuelve al valor de `config/` o, si no hay, al de Stackless.
3. Un archivo inválido muestra el motivo; no hay caídas silenciosas a Stackless.
4. Un usuario sin permiso no ve la sección y la API le responde 403.
5. Stackless y Barú siguen viéndose igual tras actualizar desde el template (sin tocar su `config/`).

## Decisiones abiertas

1. ¿Quién edita: solo owner, owner + admin, o también superadmin?
2. ¿El nombre de la empresa se edita desde la UI o se queda en `config/empresa.yaml`?
3. ¿Tabla legible sin sesión (RLS `select` público) o solo vía rutas del servidor?
