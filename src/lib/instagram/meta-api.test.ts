import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MetaApiError } from '@/lib/whatsapp/meta-api';
import {
  CAMPOS_SUSCRIPCION,
  explicarPermisoFaltante,
  getPageAccessToken,
  getPageInstagramAccount,
  subscribePageToApp,
} from './meta-api';

const llamadas: { url: string; init?: RequestInit }[] = [];
let respuesta: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  llamadas.length = 0;
  respuesta = { status: 200, body: {} };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      llamadas.push({ url, init });
      return new Response(JSON.stringify(respuesta.body), {
        status: respuesta.status,
      });
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('getPageInstagramAccount', () => {
  it('devuelve la cuenta de Instagram vinculada a la página', async () => {
    respuesta.body = {
      id: 'p1',
      instagram_business_account: { id: '1784', username: 'baru' },
    };
    await expect(
      getPageInstagramAccount({ pageId: 'p1', accessToken: 'tok' })
    ).resolves.toEqual({ igBusinessAccountId: '1784', igUsername: 'baru' });
  });

  it('devuelve null si la página no tiene cuenta vinculada', async () => {
    respuesta.body = { id: 'p1' };
    await expect(
      getPageInstagramAccount({ pageId: 'p1', accessToken: 'tok' })
    ).resolves.toBeNull();
  });

  it('pide el campo anidado con v21.0 y manda el token en el header, no en la query', async () => {
    respuesta.body = { id: 'p1' };
    await getPageInstagramAccount({ pageId: 'p1', accessToken: 'tok' });
    const { url, init } = llamadas[0]!;
    expect(url).toContain(
      '/v21.0/p1?fields=instagram_business_account%7Bid%2Cusername%7D'
    );
    expect(url).not.toContain('tok');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
  });
});

describe('getPageAccessToken', () => {
  it('devuelve el token de la página', async () => {
    respuesta.body = { id: 'p1', access_token: 'page-tok' };
    await expect(
      getPageAccessToken({ pageId: 'p1', accessToken: 'tok' })
    ).resolves.toBe('page-tok');
    expect(llamadas[0]!.url).toContain('/v21.0/p1?fields=access_token');
  });

  it('falla si Meta no devuelve token de página, con type sin_token_pagina y texto en inglés', async () => {
    respuesta.body = { id: 'p1' };
    const err = await getPageAccessToken({ pageId: 'p1', accessToken: 'tok' }).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(MetaApiError);
    expect((err as MetaApiError).type).toBe('sin_token_pagina');
    expect((err as MetaApiError).message).toBe('The token has no access to this Page');
  });
});

describe('subscribePageToApp', () => {
  it('hace POST a subscribed_apps con los cuatro campos de mensajería y el token de página', async () => {
    respuesta.body = { success: true };
    await subscribePageToApp({ pageId: 'p1', pageAccessToken: 'page-tok' });
    const { url, init } = llamadas[0]!;
    expect(init?.method).toBe('POST');
    expect(url).toContain('/v21.0/p1/subscribed_apps');
    expect(new URL(url).searchParams.get('subscribed_fields')).toBe(
      'messages,messaging_postbacks,message_reactions,messaging_seen'
    );
    expect(CAMPOS_SUSCRIPCION).toEqual([
      'messages',
      'messaging_postbacks',
      'message_reactions',
      'messaging_seen',
    ]);
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer page-tok'
    );
  });

  it('un error de Meta se lanza como MetaApiError con su código', async () => {
    respuesta = {
      status: 403,
      body: { error: { code: 200, message: 'Permissions error' } },
    };
    const err = await subscribePageToApp({
      pageId: 'p1',
      pageAccessToken: 'page-tok',
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MetaApiError);
    expect((err as MetaApiError).code).toBe(200);
    expect(explicarPermisoFaltante(err as MetaApiError)).toContain(
      'pages_manage_metadata'
    );
  });
});

describe('explicarPermisoFaltante', () => {
  const error = (code: number) => new MetaApiError('x', { code, httpStatus: 400 });
  it('código 10 nombra instagram_manage_messages', () => {
    expect(explicarPermisoFaltante(error(10))).toContain('instagram_manage_messages');
  });
  it('código 190 habla de token inválido o vencido', () => {
    expect(explicarPermisoFaltante(error(190))).toMatch(/token/i);
  });
  it('otros códigos devuelven null', () => {
    expect(explicarPermisoFaltante(error(4))).toBeNull();
  });
});
