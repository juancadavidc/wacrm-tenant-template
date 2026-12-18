import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { supabaseAuthCookieName, supabaseServerUrl } from '@/lib/supabase/internal-url'
import { CATALOGO_V1 } from '@contracts/emp/company-sections'
import { clasificarRuta, decidirAcceso, decidirAccesoUsuario } from '@/lib/secciones/acceso'
import { esSuperadmin } from '@/lib/permisos/marca-superadmin'

// SHA-256 hex con Web Crypto (el middleware corre en Edge, sin node:crypto).
// Debe coincidir con hashInviteToken de src/lib/auth/invitations.ts.
async function isPendingInvitation(
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown }> },
  token: string,
): Promise<boolean> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const hash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  try {
    const { data } = await supabase.rpc('peek_invitation', { p_token_hash: hash })
    return (data as { ok?: boolean } | null)?.ok === true
  } catch {
    return false
  }
}

// Cuenta del usuario con sesión; null si no tiene perfil o la consulta falla.
type ClienteCuenta = {
    from: (t: string) => {
      select: (c: string) => {
        eq: (k: string, v: string) => {
          maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }>
        }
      }
    }
}

async function cuentaDe(
  supabase: ClienteCuenta,
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('account_id')
      .eq('user_id', userId)
      .maybeSingle()
    if (error) return null
    return (data as { account_id?: string | null } | null)?.account_id ?? null
  } catch {
    return null
  }
}

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    supabaseServerUrl(),
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: { name: supabaseAuthCookieName() },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  // Registro cerrado: /signup solo está disponible con una invitación
  // pendiente real (existe, no usada, no vencida). Sin ella redirigimos a
  // /login. El cierre de fondo está en Auth (GOTRUE_DISABLE_SIGNUP=true) y en
  // POST /api/invitations/[token]/signup; esto solo evita mostrar la página.
  if (!user && request.nextUrl.pathname === '/signup') {
    const invite = request.nextUrl.searchParams.get('invite')
    if (!invite || !(await isPendingInvitation(supabase, invite))) {
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      url.search = ''
      return withRefreshedCookies(NextResponse.redirect(url))
    }
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (user && (
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/signup' ||
    request.nextUrl.pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (request.nextUrl.pathname === '/login' ||
        request.nextUrl.pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = '/dashboard'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated
  // Every top-level route under src/app/(dashboard)/ belongs here —
  // middleware.test.ts reads that directory and fails on a missing one.
  const protectedPaths = ['/dashboard', '/inbox', '/contacts', '/pipelines', '/broadcasts', '/automations', '/flows', '/agents', '/instagram', '/notifications', '/settings', '/sin-acceso', '/superadmin', '/cuenta']
  if (!user && protectedPaths.some(path => request.nextUrl.pathname.startsWith(path))) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks)
  if (!user && request.nextUrl.pathname.startsWith('/api/whatsapp/') &&
      !request.nextUrl.pathname.includes('/webhook')) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  // Secciones contratadas (SRV.1): /api de una sección apagada y /api sin
  // sección del catálogo (salvo cuenta y sesión) responden 403. Sin sesión, una
  // ruta de sección pasa: el handler responde 401 o requireApiKey decide.
  const pathname = request.nextUrl.pathname
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    const clase = clasificarRuta(pathname, request.method)
    if (clase.tipo !== 'seccion' || user) {
      const cuentaId =
        clase.tipo === 'seccion' && user ? await cuentaDe(supabase as unknown as ClienteCuenta, user.id) : null
      // Con sesión decide el permiso efectivo del usuario (I2); sin sesión
      // (llave de API) sigue la regla de SRV.1: solo lo contratado.
      const decision = user
        ? await decidirAccesoUsuario(pathname, {
            cuentaId,
            usuarioId: user.id,
            superadmin: esSuperadmin(user),
          }, { metodo: request.method })
        : await decidirAcceso(pathname, cuentaId, undefined, request.method)
      if (decision.tipo !== 'pasa') {
        return withRefreshedCookies(
          NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        )
      }
    }
  }

  // Página de una sección apagada (o sin cuenta resoluble): se reescribe a
  // "sin acceso" sin cambiar la URL. Sin sesión ya redirigió a /login arriba.
  if (user && !pathname.startsWith('/api')) {
    const clase = clasificarRuta(pathname, request.method)
    if (clase.tipo === 'seccion' && !clase.esApi) {
      const cuentaId = await cuentaDe(supabase as unknown as ClienteCuenta, user.id)
      const decision = await decidirAccesoUsuario(
        pathname,
        { cuentaId, usuarioId: user.id, superadmin: esSuperadmin(user) },
        { metodo: request.method }
      )
      if (decision.tipo !== 'pasa') {
        const url = request.nextUrl.clone()
        // Aterrizaje: en /dashboard, quien no puede entrar (sin permiso o con
        // la sección apagada) va a la primera sección que sí puede usar
        // (orden del catálogo) o, si no tiene ninguna, a /cuenta. Ambos
        // destinos pasan la decisión, así que no hay bucle.
        if (pathname === '/dashboard') {
          const quien = {
            cuentaId,
            usuarioId: user.id,
            superadmin: esSuperadmin(user),
          }
          let destino = '/cuenta'
          for (const s of CATALOGO_V1) {
            if (s.ruta === '/dashboard') continue
            const d = await decidirAccesoUsuario(s.ruta, quien, { metodo: 'GET' })
            if (d.tipo === 'pasa') {
              destino = s.ruta
              break
            }
          }
          url.pathname = destino
          url.search = ''
          return withRefreshedCookies(NextResponse.redirect(url))
        }
        const motivo =
          decision.tipo === 'sin-permiso'
            ? decision.permitidas.length > 0
              ? 'perfil'
              : 'sin-perfil'
            : 'apagada'
        url.pathname = '/sin-acceso'
        url.search = `?seccion=${clase.seccion}&motivo=${motivo}`
        return withRefreshedCookies(NextResponse.rewrite(url))
      }
    }
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
