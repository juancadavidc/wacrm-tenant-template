import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SQL = fs.readFileSync(
  path.join(process.cwd(), 'supabase/migrations', '062_instagram_config_update_check.sql'),
  'utf8'
);

describe('062_instagram_config_update_check', () => {
  it('la política de UPDATE de instagram_config exige admin también sobre la fila nueva (WITH CHECK)', () => {
    expect(SQL).toMatch(/drop policy if exists instagram_config_update on instagram_config/i);
    expect(SQL).toMatch(
      /create policy instagram_config_update on instagram_config for update\s+using \(is_account_member\(account_id, 'admin'\)\)\s+with check \(is_account_member\(account_id, 'admin'\)\)/i
    );
  });
});
