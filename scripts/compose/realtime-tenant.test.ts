import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { readComposeDocument } from './topology.js';

// Realtime resuelve el tenant con la primera etiqueta del Host que le manda Kong, y en la
// instalación propia solo existe `realtime-dev`. Si la URL de Kong o el alias de red se
// desalinean, el healthcheck sigue en verde (no pasa por Kong) pero todo websocket del
// navegador es 403 TenantNotFound. Este test es la única alarma de esa falla.
const TENANT = 'realtime-dev';

type KongService = { name: string; url: string };
type ComposeDoc = {
  services: Record<string, { networks?: { default?: { aliases?: string[] } } }>;
};

describe('Realtime detrás de Kong llega al tenant de la instalación', () => {
  const kong = yaml.load(
    readFileSync(resolve(process.cwd(), 'docker/supabase/kong/kong.yml'), 'utf8')
  ) as { services: KongService[] };
  const servicio = kong.services.find((s) => s.name === 'realtime-v1');
  const host = servicio ? new URL(servicio.url).hostname : '';

  it('la ruta realtime-v1 apunta a un host cuyo primer label es el tenant', () => {
    expect(host.split('.')[0]).toBe(TENANT);
  });

  it('ese host es un alias de red del servicio supabase-realtime', () => {
    const compose = readComposeDocument() as ComposeDoc;
    const aliases = compose.services['supabase-realtime']?.networks?.default?.aliases ?? [];
    expect(aliases).toContain(host);
  });
});
