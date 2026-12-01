// In-browser stand-in for Supabase: intercepts every request to the project URL,
// serves fixture data, and records writes. Optionally fakes a signed-in session.
export const REF = 'natzpfyxpuycsuuzbqrd'
export const UID = '11111111-1111-4111-8111-111111111111'
export const CID = '22222222-2222-4222-8222-222222222222'
export const user = { id: UID, aud: 'authenticated', role: 'authenticated', email: 'test@example.com', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }

export const link = (id, title, extra = {}) => ({
  id, list_id: CID, title, url: `https://${title.toLowerCase().replace(/\W+/g, '-')}.test`, image_url: null,
  image_position: { x: 50, y: 50 }, image_scale: 100, order_index: 100, is_active: true,
  source_link_id: null, use_library_defaults: false, custom_overrides: null, tags: [], ...extra,
})

export const LINK_A = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Link A', { order_index: 100 })
export const LINK_B = link('bbbbbbbb-0000-4000-8000-00000000000b', 'Link B', { order_index: 200 })

export const collection = (extra = {}) => ({
  id: CID, owner_id: UID, slug: 'my-talk', visibility: 'public', passkey_hash: null, theme: {},
  presentation_data: { title: 'My Talk', conference: 'RSNA' }, qr_code_data: {}, order_index: 0,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...extra,
})

/**
 * @param {import('@playwright/test').BrowserContext} context
 * @param {{ signedIn?: boolean, collections?: object[], links?: object[], profile?: object, themes?: object[], pageViews?: object[], linkClicks?: object[], tokenError?: object, passkeys?: Record<string,string>, noLinksRpc?: boolean, passkeyLocked?: boolean, tokenSession?: boolean }} data
 * @returns {{ writes: Array<{method: string, table: string, query: string, body: any}> }}
 */
export async function mockSupabase(context, data = {}) {
  const writes = []
  const collections = data.collections ?? [collection()]
  const links = data.links ?? [LINK_A, LINK_B]
  const profile = data.profile ?? { id: UID, display_name: 'Dr. Test', username: 'drtest' }
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

  await context.route(`https://${REF}.supabase.co/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    const table = url.pathname.split('/').pop()
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) })
    if (method === 'OPTIONS') return route.fulfill({ status: 200, headers: cors })

    if (url.pathname === '/auth/v1/user') return (data.signedIn || data.tokenSession) ? json(user) : json({ message: 'no session' }, 401)
    if (url.pathname === '/auth/v1/token' && data.tokenSession) {
      const now = Math.floor(Date.now() / 1000)
      return json({ access_token: 'x.' + Buffer.from(JSON.stringify({ sub: user.id, exp: now + 3600 })).toString('base64') + '.y', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'r', user })
    }
    if (url.pathname === '/auth/v1/token') return json(data.tokenError ?? { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials' }, 400)
    if (url.pathname.startsWith('/auth/')) return json({})
    if (url.pathname.startsWith('/storage/v1/object/public/') && method === 'GET') {
      // Any public storage file: serve an 8x8 PNG so <img> previews render
      return route.fulfill({ status: 200, contentType: 'image/png', headers: cors, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNgYPiPhkhCqXoAzFkf4WEDkYQAAAAASUVORK5CYII=', 'base64') })
    }
    if (url.pathname.startsWith('/storage/v1/object/') && method === 'POST') {
      const key = url.pathname.replace('/storage/v1/object/', '')
      writes.push({ method: 'UPLOAD', table: 'storage', query: key, body: null })
      return json({ Key: key, Id: 'mock-upload' })
    }
    if (url.pathname === '/rest/v1/rpc/collection_links') {
      // Server-side passkey check (migrations/server_side_passkeys.sql); data.noLinksRpc simulates
      // the database before that migration. A collection's passkey = data.passkeys[id] ?? passkey_hash.
      if (data.noLinksRpc) return json({ code: 'PGRST202', message: 'Could not find the function' }, 404)
      const { p_list_id, p_code } = JSON.parse(req.postData() || '{}')
      const coll = collections.find(c => c.id === p_list_id)
      if (!coll || coll.visibility === 'private') return json({ code: 'P0002', message: 'not_found' }, 400)
      const secret = data.passkeys?.[p_list_id] ?? coll.passkey_hash
      if (secret && data.passkeyLocked) return json({ error: 'passkey_locked' })
      if (secret && (p_code ?? '').trim() !== String(secret).trim()) return json({ error: 'passkey_invalid' }) // as migrations/security_fixes.sql
      const out = links.filter(l => l.list_id === p_list_id && l.is_active !== false)
        .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
        .map(l => {
          const src = l.use_library_defaults && links.find(x => x.id === l.source_link_id)
          return src ? { ...l, _resolved_title: src.title, _resolved_image_url: src.image_url, _resolved_image_position: src.image_position, _resolved_image_scale: src.image_scale } : l
        })
      return json(out)
    }
    if (url.pathname === '/rest/v1/rpc/username_available') {
      const { name } = JSON.parse(req.postData() || '{}')
      return json(name !== profile.username)
    }
    if (url.pathname === '/functions/v1/rate-limit-check') return json({ allowed: true, isLocked: false, remainingTime: 0 })

    if (method !== 'GET' && method !== 'HEAD') {
      const body = JSON.parse(req.postData() || 'null')
      writes.push({ method, table, query: url.search, body })
      if (method === 'POST' && body && !Array.isArray(body)) return json({ ...body, id: '33333333-3333-4333-8333-333333333333' }, 201)
      return json([])
    }

    const single = (req.headers()['accept'] || '').includes('vnd.pgrst.object')
    // eq.<value> filters only (neq./in./… on these columns are ignored or handled below)
    const eq = (col) => { const v = url.searchParams.get(col); return v?.startsWith('eq.') ? v.slice(3) : undefined }
    let rows = []
    if (table === 'link_lists') {
      rows = collections.filter(c => (!eq('id') || c.id === eq('id')) && (!eq('slug') || c.slug === eq('slug')))
      const neqId = url.searchParams.get('id')
      if (neqId?.startsWith('neq.')) rows = rows.filter(c => c.id !== neqId.slice(4))
      const prev = url.searchParams.get('presentation_data->previous_slugs') // cs.["old-slug"]
      if (prev?.startsWith('cs.')) {
        const wanted = JSON.parse(prev.slice(3))
        rows = rows.filter(c => wanted.every(w => (c.presentation_data?.previous_slugs || []).includes(w)))
      }
    }
    else if (table === 'link_items') {
      // eq.<v> and in.(a,b) filters on list_id / id / source_link_id
      const match = (row, col) => {
        const f = url.searchParams.get(col)
        if (!f) return true
        if (f.startsWith('in.(')) return f.slice(4, -1).split(',').map(v => v.replace(/^"|"$/g, '')).includes(row[col])
        return row[col] === f.replace(/^eq\./, '')
      }
      rows = links.filter(l => ['list_id', 'id', 'source_link_id'].every(c => match(l, c)))
    }
    else if (table === 'user_themes') rows = data.themes ?? []
    else if (table === 'link_list_secrets') rows = Object.entries(data.passkeys ?? {}).filter(([id]) => !eq('list_id') || id === eq('list_id')).map(([list_id, passkey]) => ({ list_id, passkey }))
    else if (table === 'page_views') rows = data.pageViews ?? []
    else if (table === 'link_clicks') rows = data.linkClicks ?? []
    else if (table === 'profiles') rows = (!eq('username') || profile.username === eq('username')) ? [profile] : []
    if (single) return rows.length ? json(rows[0]) : json({ code: 'PGRST116', message: 'no rows' }, 406)
    // .range(from, to) → offset / limit
    const offset = Number(url.searchParams.get('offset') || 0)
    const limit = url.searchParams.get('limit')
    if (offset || limit) rows = rows.slice(offset, limit ? offset + Number(limit) : undefined)
    return json(rows)
  })

  if (data.signedIn) {
    await context.addInitScript(([ref, user]) => {
      const now = Math.floor(Date.now() / 1000)
      const jwt = 'x.' + btoa(JSON.stringify({ sub: user.id, exp: now + 3600 })) + '.y'
      localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({ access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'r', user }))
    }, [REF, user])
  }
  return { writes }
}
