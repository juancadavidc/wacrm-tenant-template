# Canal Instagram

Los DMs de Instagram entran a la misma bandeja que WhatsApp. Diseño completo en
[`docs/superpowers/specs/2026-12-18-canal-instagram-dms-design.md`](superpowers/specs/2026-12-18-canal-instagram-dms-design.md).

> **Estado:** el PR 1 deja lista la conexión. La recepción de mensajes
> (`/api/instagram/webhook`) llega con el PR 2 y el envío con el PR 3. Hasta
> entonces puedes conectar la cuenta, pero todavía no entran DMs.

## Requisitos

- Una cuenta de Instagram **profesional (Business)** vinculada a una **página de
  Facebook**. Las cuentas sin página no están soportadas.
- En la app de Instagram: **Configuración → Privacidad → Mensajes → Herramientas
  conectadas → Permitir acceso a los mensajes**.
- La sección **Instagram** encendida para la empresa. Viene apagada por defecto:
  se enciende en `/superadmin`. Después, los perfiles que deban configurarla
  necesitan la sección marcada.

## 1. App de Meta de la empresa

Cada empresa usa su propia app de Meta, la misma de WhatsApp si quieres. El
webhook valida la firma con `META_APP_SECRET` del `.env` del hijo.

1. En la app, agrega el producto **Messenger** (configuración de Instagram).
2. En **Webhooks → Instagram**:
   - URL de callback: `https://<tu-dominio>/api/instagram/webhook`;
   - verify token: el mismo que pondrás en la pantalla de wacrm;
   - suscribe los campos `messages`, `messaging_postbacks`, `message_reactions`
     y `messaging_seen`.

## 2. Token de usuario del sistema

En **Configuración del negocio → Usuarios del sistema**:

1. Crea un usuario del sistema y asígnale la **página de Facebook** como activo,
   con control total.
2. Genera un token para la app, sin vencimiento, con estos permisos:
   - requeridos: `instagram_basic`, `instagram_manage_messages` y
     `pages_manage_metadata`;
   - recomendados: `pages_show_list` y `business_management`.

## 3. Conectar en wacrm

En el menú, **Instagram**, pega el **Page ID** de la página, el **token** y el
**verify token**, y pulsa **Conectar**. wacrm:

1. lee la cuenta de Instagram vinculada a la página;
2. obtiene el token de la página;
3. suscribe la página a la app;
4. guarda los tokens cifrados con `ENCRYPTION_KEY`.

| Error | Qué hacer |
|---|---|
| "Esta página no tiene una cuenta de Instagram Business vinculada" | Vincula la cuenta a la página en Meta Business Suite. |
| "Al token le falta el permiso …" | Regenera el token con ese permiso. |
| "El token es inválido o venció" | Genera uno nuevo. |
| "Esta cuenta de Instagram ya está conectada a otra cuenta" | Una cuenta de Instagram solo puede estar en una cuenta de wacrm. |

**Desconectar** conserva las conversaciones, que quedan en solo lectura. Si
reconectas la misma cuenta de Instagram, vuelven a estar activas.

## 4. App Review

Mientras la app esté en modo desarrollo o con **Standard Access**, solo funcionan
las personas con un rol en la app. Para atender a cualquier cliente hace falta
**Advanced Access** para `instagram_manage_messages`, que se pide en App Review.
Además, la app tiene que estar publicada para recibir webhooks.
