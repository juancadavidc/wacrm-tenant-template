// Prueba estática de la migración 061 (canal Instagram, PR 1). El comportamiento
// contra Postgres se comprueba aplicándola en la base local (dos veces: idempotente).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRACION_WACRM } from '@contracts/mod/module';

const ARCHIVO = '061_instagram_channel.sql';
const SQL = fs.readFileSync(
  path.join(process.cwd(), 'supabase/migrations', ARCHIVO),
  'utf8'
);

describe('061_instagram_channel', () => {
  it('agrega channel con default whatsapp y CHECK a contacts y conversations', () => {
    expect(SQL).toMatch(/alter table contacts[\s\S]*channel text not null default 'whatsapp'/i);
    expect(SQL).toMatch(/alter table conversations[\s\S]*channel text not null default 'whatsapp'/i);
    expect(
      SQL.match(/check \(channel in \('whatsapp', ?'instagram'\)\)/gi)?.length
    ).toBeGreaterThanOrEqual(2);
  });

  it('un contacto de instagram exige ig_user_id e ig_business_account_id', () => {
    expect(SQL).toMatch(
      /channel <> 'instagram' or \(ig_user_id is not null and ig_business_account_id is not null\)/i
    );
  });

  it('unicidad por (account_id, ig_business_account_id, ig_user_id) parcial', () => {
    expect(SQL).toMatch(
      /create unique index if not exists idx_contacts_account_ig_user[\s\S]*\(account_id, ig_business_account_id, ig_user_id\)[\s\S]*where ig_user_id is not null/i
    );
  });

  it('instagram_config con RLS, unique por cuenta y por cuenta de instagram', () => {
    expect(SQL).toMatch(/create table if not exists instagram_config/i);
    expect(SQL).toMatch(/alter table instagram_config enable row level security/i);
    expect(SQL).toMatch(/ig_business_account_id text not null,/i);
    expect(SQL).toMatch(/account_id uuid not null unique references accounts\(id\) on delete cascade/i);
    expect(SQL).toMatch(/activo boolean not null default true/i);
  });

  it('una cuenta de instagram solo puede estar ACTIVA en una cuenta de wacrm (desconectada queda libre)', () => {
    expect(SQL).not.toMatch(/ig_business_account_id text not null unique/i);
    expect(SQL).toMatch(
      /create unique index if not exists idx_instagram_config_ig_activa[\s\S]*on instagram_config \(ig_business_account_id\)[\s\S]*where activo/i
    );
  });

  it('es aditiva: no hay DROP COLUMN, DROP TABLE ni ALTER ... TYPE', () => {
    expect(SQL).not.toMatch(/drop column|drop table|alter column \w+ type/i);
  });

  it('cumple el patrón de nombre de migraciones de wacrm', () => {
    expect(MIGRACION_WACRM.test(ARCHIVO)).toBe(true);
  });
});
