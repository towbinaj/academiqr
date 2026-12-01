/**
 * Supabase Client — Single shared instance for the entire app
 */
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables. Check .env.local')
}

// "Remember me" decides where the session lives: unticked → sessionStorage (gone when the browser
// tab/window closes, so the next person at a shared conference computer isn't signed in);
// ticked → localStorage. The PKCE code verifier always uses localStorage, because email links
// (password reset, sign-up confirmation) open in a new tab.
export const SESSION_SCOPE_KEY = 'academiqr-session-scope' // 'session' | 'local'
const sessionScope = () => { try { return localStorage.getItem(SESSION_SCOPE_KEY) === 'session' ? 'session' : 'local' } catch { return 'local' } }
const store = (name) => { try { return name === 'session' ? window.sessionStorage : window.localStorage } catch { return null } }
const authStorage = {
  getItem(key) {
    return store('session')?.getItem(key) ?? store('local')?.getItem(key) ?? null
  },
  setItem(key, value) {
    const target = key.endsWith('-code-verifier') ? 'local' : sessionScope()
    store(target)?.setItem(key, value)
    store(target === 'session' ? 'local' : 'session')?.removeItem(key)
  },
  removeItem(key) {
    store('session')?.removeItem(key)
    store('local')?.removeItem(key)
  },
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    // PKCE: a sign-in link only works in the browser that started it. With the old implicit flow a
    // link carrying someone else's tokens (#access_token=…) silently signed you into THEIR account.
    flowType: 'pkce',
    storage: authStorage,
  }
})

/**
 * Fetch every row of a query, 1000 at a time (the API returns at most 1000 rows per request).
 * Throws on error instead of returning a silently partial result.
 * @param {() => any} buildQuery returns a fresh query builder (range is added here)
 */
export async function fetchAllRows(buildQuery) {
  const CHUNK = 1000
  const rows = []
  for (let from = 0; ; from += CHUNK) {
    const { data, error } = await buildQuery().range(from, from + CHUNK - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < CHUNK) return rows
  }
}
