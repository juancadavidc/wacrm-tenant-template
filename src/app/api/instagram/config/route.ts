import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { supabaseServerUrl } from '@/lib/supabase/internal-url'
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import {
  explicarPermisoFaltante,
  getPageAccessToken,
  getPageInstagramAccount,
  subscribePageToApp,
} from '@/lib/instagram/meta-api'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { encrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { hasMinRole } from '@/lib/auth/roles'

/**
 * Conexión de Instagram Business de la cuenta (canal Instagram, PR 1).
 * Spec: docs/superpowers/specs/2026-12-18-canal-instagram-dms-design.md (2, 7b).
 * La sección contratada `instagram` la protege en el middleware (prefijo
 * `/api/instagram/config` del catálogo I1).
 */

const t = getT('Api')

const CuerpoSchema = z.object({
  page_id: z.string().trim().min(1),
  access_token: z.string().trim().min(1),
  verify_token: z.string().trim().min(1),
})

// Service role: detectar una cuenta de Instagram ya conectada a OTRA cuenta
// de wacrm, que la sesión del usuario no ve por RLS.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _admin: any = null
function supabaseAdmin() {
  _admin ??= createAdminClient(supabaseServerUrl(), process.env.SUPABASE_SERVICE_ROLE_KEY!)
  return _admin
}

function errorDeAuth(error: unknown) {
  if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
    return toErrorResponse(error)
  }
  return null
}

/**
 * `alSuscribir`: el código de permiso solo se traduce a un permiso concreto
 * cuando falló la suscripción de la página; en las lecturas, un #10/#200 puede
 * ser otro permiso (p. ej. instagram_basic), así que se muestra el de Meta.
 */
function falloDeMeta(err: MetaApiError, alSuscribir: boolean) {
  if (err.type === 'sin_token_pagina') {
    return NextResponse.json({ error: t('instagramConfig.sinAccesoPagina') }, { status: 422 })
  }
  const identificado = explicarPermisoFaltante(err)
  const falta = identificado === 'token' || alSuscribir ? identificado : null
  const mensaje =
    falta === 'token'
      ? t('instagramConfig.tokenInvalido')
      : falta
        ? t('instagramConfig.permisoFaltante', { permiso: falta })
        : t('instagramConfig.errorMeta', { mensaje: err.message })
  console.error('[instagram/config] Meta falló:', err.message, {
    code: err.code,
    fbtrace_id: err.fbtraceId,
  })
  return NextResponse.json({ error: mensaje }, { status: 422 })
}

export async function GET() {
  try {
    const { supabase, accountId, role } = await requireRole('viewer')
    const { data } = await supabase
      .from('instagram_config')
      .select('page_id, ig_username, activo')
      .eq('account_id', accountId)
      .maybeSingle()
    return NextResponse.json({
      conectada: Boolean(data?.activo),
      activo: Boolean(data?.activo),
      igUsername: (data?.ig_username as string | undefined) ?? null,
      pageId: (data?.page_id as string | undefined) ?? null,
      puedeEditar: hasMinRole(role, 'admin'),
    })
  } catch (error) {
    const auth = errorDeAuth(error)
    if (auth) return auth
    console.error('[instagram/config] GET:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limite = checkRateLimit(`instagram-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limite.success) return rateLimitResponse(limite)

    const cuerpo = CuerpoSchema.safeParse(await request.json().catch(() => null))
    if (!cuerpo.success) {
      return NextResponse.json({ error: t('instagramConfig.datosRequeridos') }, { status: 400 })
    }
    const { page_id, access_token, verify_token } = cuerpo.data

    let cuenta
    let pageAccessToken: string
    try {
      cuenta = await getPageInstagramAccount({ pageId: page_id, accessToken: access_token })
      if (!cuenta) {
        return NextResponse.json(
          { error: t('instagramConfig.sinCuentaInstagram') },
          { status: 422 },
        )
      }

      const { data: ajena } = await supabaseAdmin()
        .from('instagram_config')
        .select('account_id')
        .eq('ig_business_account_id', cuenta.igBusinessAccountId)
        .eq('activo', true)
        .maybeSingle()
      if (ajena && ajena.account_id !== accountId) {
        return NextResponse.json({ error: t('instagramConfig.cuentaEnUso') }, { status: 409 })
      }

      pageAccessToken = await getPageAccessToken({ pageId: page_id, accessToken: access_token })
    } catch (err) {
      if (err instanceof MetaApiError) return falloDeMeta(err, false)
      throw err
    }
    try {
      await subscribePageToApp({ pageId: page_id, pageAccessToken })
    } catch (err) {
      if (err instanceof MetaApiError) return falloDeMeta(err, true)
      throw err
    }

    const fila = {
      page_id,
      ig_business_account_id: cuenta.igBusinessAccountId,
      ig_username: cuenta.igUsername || null,
      access_token: encrypt(access_token),
      page_access_token: encrypt(pageAccessToken),
      verify_token: encrypt(verify_token),
      activo: true,
    }

    const { data: propia } = await supabase
      .from('instagram_config')
      .select('id')
      .eq('account_id', accountId)
      .maybeSingle()
    const { error } = propia
      ? await supabase.from('instagram_config').update(fila).eq('account_id', accountId)
      : await supabase
          .from('instagram_config')
          .insert({ ...fila, account_id: accountId, user_id: userId })
    if (error?.code === '23505') {
      // Otra cuenta conectó la misma cuenta de Instagram entre el chequeo y el guardado.
      return NextResponse.json({ error: t('instagramConfig.cuentaEnUso') }, { status: 409 })
    }
    if (error) {
      console.error('[instagram/config] guardar:', error)
      return NextResponse.json({ error: t('instagramConfig.guardarFallo') }, { status: 500 })
    }

    return NextResponse.json({ conectada: true, igUsername: fila.ig_username })
  } catch (error) {
    const auth = errorDeAuth(error)
    if (auth) return auth
    console.error('[instagram/config] POST:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}

/** Desconectar: conserva la fila y el historial (spec 7b); borra los tokens. */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { error } = await supabase
      .from('instagram_config')
      .update({ activo: false, access_token: '', page_access_token: '', verify_token: null })
      .eq('account_id', accountId)
    if (error) {
      console.error('[instagram/config] desconectar:', error)
      return NextResponse.json({ error: t('instagramConfig.guardarFallo') }, { status: 500 })
    }
    return NextResponse.json({ conectada: false })
  } catch (error) {
    const auth = errorDeAuth(error)
    if (auth) return auth
    console.error('[instagram/config] DELETE:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}
