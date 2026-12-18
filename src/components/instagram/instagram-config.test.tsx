import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import es from '../../../messages/es.json';
import { InstagramConfigVista, type EstadoInstagram } from './instagram-config';

const nada = () => {};
function render(estado: EstadoInstagram | null, error: string | null = null) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es}>
      <InstagramConfigVista
        estado={estado}
        error={error}
        enviando={false}
        onConectar={nada}
        onDesconectar={nada}
      />
    </NextIntlClientProvider>
  );
}

const DESCONECTADA: EstadoInstagram = {
  conectada: false,
  activo: false,
  igUsername: null,
  pageId: null,
};

describe('InstagramConfigVista', () => {
  it('desconectada: pide Page ID, token y verify token, con botón Conectar', () => {
    const html = render(DESCONECTADA);
    expect(html).toContain('Conectar');
    expect(html).toContain('name="page_id"');
    expect(html).toMatch(/name="access_token"[^>]*type="password"|type="password"[^>]*name="access_token"/);
    expect(html).toContain('name="verify_token"');
    expect(html).not.toContain('Desconectar');
  });

  it('conectada: muestra @usuario, Page ID y Desconectar', () => {
    const html = render({
      conectada: true,
      activo: true,
      igUsername: 'baru',
      pageId: '123',
    });
    expect(html).toContain('@baru');
    expect(html).toContain('123');
    expect(html).toContain('Desconectar');
    expect(html).not.toContain('name="access_token"');
  });

  it('desconectada después de haber estado conectada: avisa que las conversaciones quedan en solo lectura', () => {
    const html = render({ ...DESCONECTADA, igUsername: 'baru', pageId: '123' });
    expect(html).toContain('solo lectura');
    expect(html).toContain('Conectar');
  });

  it('muestra el mensaje de error del servidor tal cual', () => {
    const html = render(
      DESCONECTADA,
      'Esta página no tiene una cuenta de Instagram Business vinculada'
    );
    expect(html).toContain(
      'Esta página no tiene una cuenta de Instagram Business vinculada'
    );
  });

  it('mientras carga el estado no muestra el formulario', () => {
    const html = render(null);
    expect(html).not.toContain('name="page_id"');
  });
});
