/**
 * IT de la migración 061 (canal Instagram) contra el Postgres del compose.
 * Apagada por defecto: solo corre con COMPOSE_IT=1.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SERVICE_NAMES } from '../../../contracts/base/compose-services';
import { crearRepoHijo, type RepoHijo } from '../../../scripts/empresa/repo-hijo';

// 8010–8014 los usan otras IT.
const PUERTO = '8015';
const SERVICIOS = SERVICE_NAMES.filter(
  (s) => s.startsWith('supabase-') && s !== 'supabase-studio'
);
const OWNER = '00000000-0000-4000-8000-0000000000f1';

describe.skipIf(process.env['COMPOSE_IT'] !== '1')(
  'migración 061 contra Postgres',
  () => {
    let hijo: RepoHijo;
    let cuenta = '';

    const compose = (...args: string[]) =>
      execFileSync('docker', ['compose', ...args], {
        cwd: hijo.dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 20 * 1024 * 1024,
      });
    const sql = (q: string) =>
      compose(
        'exec', '-T', 'supabase-db', 'psql', '-v', 'ON_ERROR_STOP=1',
        '-U', 'postgres', '-d', 'postgres', '-tAc', q
      ).trim();
    const aplicar = (patron: string) =>
      compose(
        'exec', '-T', 'supabase-db', 'sh', '-c',
        `for f in /migrations/${patron}; do psql -v ON_ERROR_STOP=1 -U postgres -d postgres -f "$f" >/dev/null || exit 1; done`
      );

    beforeAll(() => {
      hijo = crearRepoHijo({ id: 'instagram-it', nombre: 'Instagram IT' });
      appendFileSync(
        join(hijo.dir, '.env'),
        `\nKONG_HTTP_PORT=${PUERTO}\nNEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:${PUERTO}\n`
      );
      compose('up', '-d', '--wait', '--wait-timeout', '600', ...SERVICIOS);
      aplicar('0[0-5]*.sql');
      sql(`insert into auth.users (id, email) values ('${OWNER}','ig@instagram.test')`);
      cuenta = sql(`select account_id from profiles where user_id='${OWNER}'`);
      sql(
        `insert into contacts (user_id, account_id, phone) values ('${OWNER}','${cuenta}','+573000000009')`
      );
      aplicar('*.sql');
      aplicar('061_*.sql'); // segunda vez: idempotente
    }, 900_000);

    afterAll(() => {
      if (!hijo) return;
      try {
        compose('down', '-v', '--remove-orphans');
      } finally {
        hijo.limpiar();
      }
    }, 300_000);

    it('los contactos existentes quedan como whatsapp', () => {
      expect(sql(`select channel from contacts where account_id='${cuenta}'`)).toBe('whatsapp');
    });

    it('un contacto de instagram sin ig_user_id viola el CHECK', () => {
      expect(() =>
        sql(
          `insert into contacts (user_id, account_id, phone, channel) values ('${OWNER}','${cuenta}','','instagram')`
        )
      ).toThrow(/contacts_instagram_identidad/);
    });

    it('el mismo IGSID en la misma cuenta de instagram no se duplica, en otra sí', () => {
      const ins = (ig: string) =>
        sql(
          `insert into contacts (user_id, account_id, phone, channel, ig_user_id, ig_business_account_id) values ('${OWNER}','${cuenta}','','instagram','igsid-1','${ig}')`
        );
      ins('ig-a');
      expect(() => ins('ig-a')).toThrow(/idx_contacts_account_ig_user/);
      expect(() => ins('ig-b')).not.toThrow();
    });

    it('la misma cuenta de instagram no puede estar activa en dos cuentas, desconectada sí', () => {
      const otroOwner = '00000000-0000-4000-8000-0000000000f2';
      sql(`insert into auth.users (id, email) values ('${otroOwner}','ig2@instagram.test')`);
      const otra = sql(`select account_id from profiles where user_id='${otroOwner}'`);
      const conectar = (cuentaId: string, owner: string) =>
        sql(
          `insert into instagram_config (account_id, user_id, page_id, ig_business_account_id, access_token, page_access_token) values ('${cuentaId}','${owner}','p1','ig-x','a','b')`
        );
      conectar(cuenta, OWNER);
      expect(() => conectar(otra, otroOwner)).toThrow(/idx_instagram_config_ig_activa/);
      sql(`update instagram_config set activo=false where account_id='${cuenta}'`);
      expect(() => conectar(otra, otroOwner)).not.toThrow();
    });

    it('channel inválido se rechaza', () => {
      expect(() =>
        sql(
          `insert into contacts (user_id, account_id, phone, channel) values ('${OWNER}','${cuenta}','+573000000010','telegram')`
        )
      ).toThrow(/contacts_channel_valido/);
    });
  }
);
