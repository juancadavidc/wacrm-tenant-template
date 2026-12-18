/**
 * Graph API de Instagram (Messenger Platform, cuenta vinculada a una página
 * de Facebook) para conectar la cuenta. Spec:
 * docs/superpowers/specs/2026-12-18-canal-instagram-dms-design.md (sección 2).
 *
 * Mismo estilo que `src/lib/whatsapp/meta-api.ts`: un objeto de opciones por
 * función, token en el header y errores como `MetaApiError`.
 */
import { META_API_VERSION, MetaApiError, readMetaError } from '@/lib/whatsapp/meta-api';

const BASE = `https://graph.facebook.com/${META_API_VERSION}`;

/** Campos de mensajería a los que se suscribe la página. */
export const CAMPOS_SUSCRIPCION = [
  'messages',
  'messaging_postbacks',
  'message_reactions',
  'messaging_seen',
] as const;

async function getJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw await readMetaError(response, `Meta API error: ${response.status}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

export interface PageArgs {
  pageId: string;
  /** Token de usuario del sistema con acceso a la página. */
  accessToken: string;
}

export interface CuentaInstagram {
  igBusinessAccountId: string;
  igUsername: string;
}

/** Cuenta de Instagram Business vinculada a la página, o null si no hay. */
export async function getPageInstagramAccount(
  args: PageArgs
): Promise<CuentaInstagram | null> {
  const campos = encodeURIComponent('instagram_business_account{id,username}');
  const data = await getJson(
    `${BASE}/${encodeURIComponent(args.pageId)}?fields=${campos}`,
    args.accessToken
  );
  const ig = data['instagram_business_account'] as
    | { id?: string; username?: string }
    | undefined;
  if (!ig?.id) return null;
  return { igBusinessAccountId: ig.id, igUsername: ig.username ?? '' };
}

/** Token de la página (lo exigen la suscripción y el envío de mensajes). */
export async function getPageAccessToken(args: PageArgs): Promise<string> {
  const data = await getJson(
    `${BASE}/${encodeURIComponent(args.pageId)}?fields=access_token`,
    args.accessToken
  );
  const token = data['access_token'];
  if (typeof token !== 'string' || token === '') {
    // `type` propio para que la ruta muestre un texto traducido.
    throw new MetaApiError('The token has no access to this Page', {
      httpStatus: 200,
      type: 'sin_token_pagina',
    });
  }
  return token;
}

/** Suscribe la página a los webhooks de mensajería de la app. Idempotente. */
export async function subscribePageToApp(args: {
  pageId: string;
  pageAccessToken: string;
}): Promise<void> {
  const url = new URL(`${BASE}/${encodeURIComponent(args.pageId)}/subscribed_apps`);
  url.searchParams.set('subscribed_fields', CAMPOS_SUSCRIPCION.join(','));
  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${args.pageAccessToken}` },
  });
  if (!response.ok) {
    throw await readMetaError(response, `Meta API error: ${response.status}`);
  }
}

/**
 * Qué falta según el código de error de Meta: el nombre del permiso
 * (`instagram_manage_messages`, `pages_manage_metadata`) o `token` si es
 * inválido o venció. null para cualquier otro error.
 */
export function explicarPermisoFaltante(
  err: MetaApiError
): 'instagram_manage_messages' | 'pages_manage_metadata' | 'token' | null {
  switch (err.code) {
    case 10:
      return 'instagram_manage_messages';
    case 200:
      return 'pages_manage_metadata';
    case 190:
      return 'token';
    default:
      return null;
  }
}
