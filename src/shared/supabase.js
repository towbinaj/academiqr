/**
 * Supabase Client — Single shared instance for the entire app
 */
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables. Check .env.local')
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true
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
