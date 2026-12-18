'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** Lo que devuelve GET /api/instagram/config. */
export interface EstadoInstagram {
  conectada: boolean;
  activo: boolean;
  igUsername: string | null;
  pageId: string | null;
  /** Solo admin/owner conectan y desconectan. */
  puedeEditar: boolean;
}

export interface DatosConexion {
  page_id: string;
  access_token: string;
  verify_token: string;
}

/** Vista pura (se prueba sin DOM); el contenedor de abajo hace las llamadas. */
export function InstagramConfigVista({
  estado,
  error,
  enviando,
  onConectar,
  onDesconectar,
}: {
  estado: EstadoInstagram | null;
  error: string | null;
  enviando: boolean;
  onConectar: (datos: DatosConexion) => void;
  onDesconectar: () => void;
}) {
  const t = useTranslations('Instagram');

  const enviar = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    onConectar({
      page_id: String(f.get('page_id') ?? ''),
      access_token: String(f.get('access_token') ?? ''),
      verify_token: String(f.get('verify_token') ?? ''),
    });
  };

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>{t('titulo')}</CardTitle>
        <CardDescription>{t('descripcion')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {estado === null ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : estado.conectada ? (
          <div className="space-y-4">
            <p className="text-sm">
              {t('conectadaComo')}{' '}
              <strong>{estado.igUsername ? `@${estado.igUsername}` : t('sinUsuario')}</strong>
            </p>
            <p className="text-sm text-muted-foreground">
              {t('pagina')}: {estado.pageId}
            </p>
            {estado.puedeEditar && (
              <Button variant="destructive" disabled={enviando} onClick={onDesconectar}>
                {t('desconectar')}
              </Button>
            )}
          </div>
        ) : !estado.puedeEditar ? (
          <p className="text-sm text-muted-foreground">{t('soloAdmin')}</p>
        ) : (
          <form className="space-y-4" onSubmit={enviar}>
            {estado.igUsername && (
              <Alert>
                <AlertDescription>
                  {t('desconectadaAviso', { usuario: estado.igUsername })}
                </AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="ig-page-id">{t('pageId')}</Label>
              <Input
                id="ig-page-id"
                name="page_id"
                required
                defaultValue={estado.pageId ?? ''}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ig-token">{t('token')}</Label>
              <Input id="ig-token" name="access_token" type="password" required autoComplete="off" />
              <p className="text-xs text-muted-foreground">{t('tokenAyuda')}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ig-verify">{t('verifyToken')}</Label>
              <Input id="ig-verify" name="verify_token" required autoComplete="off" />
            </div>
            <Button type="submit" disabled={enviando}>
              {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('conectar')}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

export function InstagramConfig() {
  const t = useTranslations('Instagram');
  const [estado, setEstado] = useState<EstadoInstagram | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async () => {
    const r = await fetch('/api/instagram/config', { cache: 'no-store' });
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      setError(body?.error ?? t('errorCarga'));
      return;
    }
    setEstado(body as EstadoInstagram);
  }, [t]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const llamar = async (init: RequestInit) => {
    setEnviando(true);
    setError(null);
    try {
      const r = await fetch('/api/instagram/config', init);
      const body = await r.json().catch(() => null);
      if (!r.ok) setError(body?.error ?? t('errorCarga'));
      await cargar();
    } finally {
      setEnviando(false);
    }
  };

  return (
    <InstagramConfigVista
      estado={estado}
      error={error}
      enviando={enviando}
      onConectar={(datos) =>
        void llamar({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(datos),
        })
      }
      onDesconectar={() => {
        if (window.confirm(t('confirmarDesconectar'))) void llamar({ method: 'DELETE' });
      }}
    />
  );
}
