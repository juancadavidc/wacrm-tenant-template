import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MetaApiError } from '@/lib/whatsapp/meta-api';

// ---- base falsa: una tabla instagram_config en memoria ------------------
type Fila = Record<string, unknown>;
let filas: Fila[] = [];
let errorInsert: { code: string; message: string } | null = null;
const inserts: Fila[] = [];
const updates: { valores: Fila; donde: Record<string, unknown> }[] = [];

function tabla(nombre: string) {
  if (nombre !== 'instagram_config') throw new Error(`tabla inesperada ${nombre}`);
  const filtros: [string, unknown][] = [];
  let modo: 'select' | 'update' = 'select';
  let valores: Fila = {};
  const coinciden = () =>
    filas.filter((f) => filtros.every(([k, v]) => f[k] === v));
  const b = {
    select: () => b,
    eq: (k: string, v: unknown) => {
      filtros.push([k, v]);
      return b;
    },
    maybeSingle: async () => ({ data: coinciden()[0] ?? null, error: null }),
    insert: async (v: Fila) => {
      if (errorInsert) return { error: errorInsert };
      inserts.push(v);
      filas.push({ ...v });
      return { error: null };
    },
    update: (v: Fila) => {
      modo = 'update';
      valores = v;
      return b;
    },
    then: (res: (r: { error: null }) => unknown) => {
      if (modo === 'update') {
        updates.push({ valores, donde: Object.fromEntries(filtros) });
        for (const f of coinciden()) Object.assign(f, valores);
      }
      return Promise.resolve({ error: null }).then(res);
    },
  };
  return b;
}
const db = { from: tabla };

let rol = 'admin';
vi.mock('@/lib/auth/account', async (importar) => {
  const real = await importar<typeof import('@/lib/auth/account')>();
  return {
    ...real,
    requireRole: vi.fn(async (min: string) => {
      const orden = ['viewer', 'agent', 'admin', 'owner'];
      if (orden.indexOf(rol) < orden.indexOf(min)) throw new real.ForbiddenError();
      return { supabase: db, accountId: 'acct-1', userId: 'user-1', role: rol };
    }),
  };
});
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db }));

const meta = {
  cuenta: { igBusinessAccountId: 'ig-1', igUsername: 'baru' } as
    | { igBusinessAccountId: string; igUsername: string }
    | null,
  errorSuscripcion: null as MetaApiError | null,
  errorLectura: null as MetaApiError | null,
  sinTokenPagina: false,
};
vi.mock('@/lib/instagram/meta-api', async (importar) => {
  const real = await importar<typeof import('@/lib/instagram/meta-api')>();
  return {
    ...real,
    getPageInstagramAccount: vi.fn(async () => {
      if (meta.errorLectura) throw meta.errorLectura;
      return meta.cuenta;
    }),
    getPageAccessToken: vi.fn(async () => {
      if (meta.sinTokenPagina) {
        throw new MetaApiError('The token has no access to this Page', {
          httpStatus: 200,
          type: 'sin_token_pagina',
        });
      }
      return 'page-tok';
    }),
    subscribePageToApp: vi.fn(async () => {
      if (meta.errorSuscripcion) throw meta.errorSuscripcion;
    }),
  };
});

import { DELETE, GET, POST } from './route';

const post = (body: unknown) =>
  POST(
    new Request('http://x/api/instagram/config', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  );
const CUERPO = { page_id: '123', access_token: 'tok', verify_token: 'vt' };

beforeEach(() => {
  filas = [];
  inserts.length = 0;
  updates.length = 0;
  rol = 'admin';
  meta.cuenta = { igBusinessAccountId: 'ig-1', igUsername: 'baru' };
  meta.errorSuscripcion = null;
  meta.errorLectura = null;
  meta.sinTokenPagina = false;
  errorInsert = null;
});

describe('POST /api/instagram/config', () => {
  it('conecta: guarda la fila con tokens cifrados y activo, y no devuelve tokens', async () => {
    const r = await post(CUERPO);
    expect(r.status).toBe(200);
    const texto = await r.text();
    expect(JSON.parse(texto)).toEqual({ conectada: true, igUsername: 'baru' });
    expect(texto).not.toContain('tok"');
    expect(inserts).toHaveLength(1);
    const f = inserts[0]!;
    expect(f).toMatchObject({
      account_id: 'acct-1',
      user_id: 'user-1',
      page_id: '123',
      ig_business_account_id: 'ig-1',
      ig_username: 'baru',
      activo: true,
    });
    expect(f['access_token']).not.toBe('tok');
    expect(f['page_access_token']).not.toBe('page-tok');
    expect(f['verify_token']).not.toBe('vt');
  });

  it('página sin Instagram vinculado → 422 y no guarda nada', async () => {
    meta.cuenta = null;
    const r = await post(CUERPO);
    expect(r.status).toBe(422);
    expect((await r.json()).error).toBe(
      'This Page has no linked Instagram Business account'
    );
    expect(inserts).toHaveLength(0);
    expect(updates).toHaveLength(0);
  });

  it('error de permisos de Meta al suscribir → 422 que nombra el permiso, sin guardar', async () => {
    meta.errorSuscripcion = new MetaApiError('Permissions error', {
      code: 200,
      httpStatus: 403,
    });
    const r = await post(CUERPO);
    expect(r.status).toBe(422);
    expect((await r.json()).error).toContain('pages_manage_metadata');
    expect(inserts).toHaveLength(0);
  });

  it('la cuenta de Instagram ya está conectada a otra cuenta de wacrm → 409 sin tocar la fila ajena', async () => {
    filas.push({ account_id: 'acct-2', ig_business_account_id: 'ig-1', activo: true });
    const r = await post(CUERPO);
    expect(r.status).toBe(409);
    expect(inserts).toHaveLength(0);
    expect(updates).toHaveLength(0);
    expect(filas[0]).toMatchObject({ account_id: 'acct-2', activo: true });
  });

  it('una cuenta de instagram DESCONECTADA en otra cuenta de wacrm se puede conectar aquí', async () => {
    filas.push({ account_id: 'acct-2', ig_business_account_id: 'ig-1', activo: false });
    const r = await post(CUERPO);
    expect(r.status).toBe(200);
    expect(inserts).toHaveLength(1);
    expect(filas[0]).toMatchObject({ account_id: 'acct-2', activo: false });
  });

  it('un error de permisos al LEER la página no se atribuye a pages_manage_metadata: muestra el mensaje de Meta', async () => {
    meta.errorLectura = new MetaApiError('(#200) Requires instagram_basic', {
      code: 200,
      httpStatus: 403,
    });
    const r = await post(CUERPO);
    expect(r.status).toBe(422);
    const { error } = await r.json();
    expect(error).not.toContain('pages_manage_metadata');
    expect(error).toContain('Requires instagram_basic');
    expect(inserts).toHaveLength(0);
  });

  it('carrera: la base rechaza por unicidad (23505) → 409, no 500', async () => {
    errorInsert = { code: '23505', message: 'duplicate key value violates unique constraint "idx_instagram_config_ig_activa"' };
    const r = await post(CUERPO);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe(
      'This Instagram account is already connected to another account'
    );
  });

  it('el token no tiene acceso a la página → 422 con mensaje traducido', async () => {
    meta.sinTokenPagina = true;
    const r = await post(CUERPO);
    expect(r.status).toBe(422);
    expect((await r.json()).error).toBe(
      'The system user token has no access to this Facebook Page'
    );
    expect(inserts).toHaveLength(0);
  });

  it('una cuenta sin nombre de usuario se guarda con ig_username null, no vacío', async () => {
    meta.cuenta = { igBusinessAccountId: 'ig-1', igUsername: '' };
    const r = await post(CUERPO);
    expect(await r.json()).toEqual({ conectada: true, igUsername: null });
    expect(inserts[0]!['ig_username']).toBeNull();
  });

  it('reconectar tras desconectar reusa la fila (update, no insert)', async () => {
    await post(CUERPO);
    await DELETE();
    inserts.length = 0;
    const r = await post(CUERPO);
    expect(r.status).toBe(200);
    expect(inserts).toHaveLength(0);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ activo: true, ig_business_account_id: 'ig-1' });
  });

  it('cuerpo incompleto → 400', async () => {
    const r = await post({ page_id: '123' });
    expect(r.status).toBe(400);
    expect(inserts).toHaveLength(0);
  });

  it('un agente no puede conectar → 403', async () => {
    rol = 'agent';
    const r = await post(CUERPO);
    expect(r.status).toBe(403);
  });
});

describe('GET /api/instagram/config', () => {
  it('sin conexión → conectada false', async () => {
    const r = await GET();
    expect(await r.json()).toEqual({
      conectada: false,
      activo: false,
      igUsername: null,
      pageId: null,
      puedeEditar: true,
    });
  });

  it('con conexión → estado sin ningún token', async () => {
    await post(CUERPO);
    rol = 'viewer';
    const r = await GET();
    const texto = await r.text();
    expect(JSON.parse(texto)).toEqual({
      conectada: true,
      activo: true,
      igUsername: 'baru',
      pageId: '123',
      puedeEditar: false,
    });
    expect(texto).not.toMatch(/token/i);
  });
});

describe('DELETE /api/instagram/config', () => {
  it('desconecta: activo false, tokens vacíos, la fila se conserva', async () => {
    await post(CUERPO);
    const r = await DELETE();
    expect(await r.json()).toEqual({ conectada: false });
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({
      activo: false,
      access_token: '',
      page_access_token: '',
      verify_token: null,
    });
    const g = await (await GET()).json();
    expect(g).toMatchObject({ conectada: false, activo: false, igUsername: 'baru' });
  });

  it('un agente no puede desconectar → 403', async () => {
    rol = 'agent';
    expect((await DELETE()).status).toBe(403);
  });
});
