/**
 * Security utilities for input sanitization.
 *
 * Everything a user saves (theme, links, profile) can be written straight to the database
 * through the API, so values must be validated where they are RENDERED, not only in the forms.
 */

/** Escape text for HTML element content AND quoted attribute values (", ' included). */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Coerce to a finite number clamped to [min, max]; `fallback` when not a number. */
export function clampNumber(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : parseFloat(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** Validate a CSS color value (hex, rgb[a], hsl[a] with numeric args, or a named color) */
export function sanitizeCSSColor(value) {
  if (!value || typeof value !== 'string') return ''
  const v = value.trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(v)) return v
  // Numeric arguments only — no quotes, parentheses or other characters that could break out
  if (/^(rgb|rgba|hsl|hsla)\(\s*[\d\s.,%/+-]+\)$/i.test(v)) return v
  // Named colors (letters only, e.g. "white", "transparent", "rebeccapurple")
  if (/^[a-zA-Z]{3,20}$/.test(v)) return v
  return ''
}

/** Validate a CSS gradient value */
export function sanitizeCSSGradient(value) {
  if (!value || typeof value !== 'string') return ''
  const v = value.trim()
  // Whitelisted characters only: function names, numbers, units, hex colours, commas, parens.
  // Rejects quotes, semicolons, braces, angle brackets, backslashes and url().
  if (!/^(repeating-)?(linear|radial|conic)-gradient\([\w\s#.,%()+/-]*\)$/.test(v)) return ''
  if (/url\s*\(|expression|\/\*/i.test(v)) return ''
  return v
}

/** Validate a CSS image URL (https Supabase storage or a base64 data: image) */
export function sanitizeCSSUrl(value) {
  if (!value || typeof value !== 'string') return ''
  const v = value.trim()
  if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v)) return v
  // No characters that could close url('…') or the style attribute
  if (/['"()\\\s<>]/.test(v)) return ''
  try {
    const url = new URL(v)
    if (url.protocol === 'https:' && url.hostname.endsWith('.supabase.co')) return v
  } catch { /* invalid URL */ }
  return ''
}

/**
 * Normalize a user-entered link to a safe absolute http(s) URL.
 * "example.com/paper" → "https://example.com/paper"; javascript:, data: etc. → ''.
 */
export function sanitizeUrl(value) {
  if (!value || typeof value !== 'string') return ''
  const v = value.trim()
  if (!v) return ''
  // Has a scheme? Only http(s) allowed. (Checked before prefixing so "javascript:x" isn't
  // turned into "https://javascript:x".)
  const scheme = v.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
  if (scheme && !/^https?$/i.test(scheme[1]) && !/^[^/]*:\d/.test(v)) return ''
  const candidate = /^https?:\/\//i.test(v) ? v : 'https://' + v.replace(/^\/+/, '')
  try {
    const url = new URL(candidate)
    // Return the address as typed (not url.toString(), which would add a trailing slash etc.)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')) return candidate
  } catch { /* invalid */ }
  return ''
}

/** A mailto: link for a plain email address, or '' when it doesn't look like one. */
export function sanitizeEmailHref(value) {
  if (!value || typeof value !== 'string') return ''
  const v = value.trim().replace(/^mailto:/i, '')
  if (!/^[^\s@<>"()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/.test(v)) return ''
  return 'mailto:' + v
}

/**
 * A collection link's href: a web address (normalized as in sanitizeUrl), an email link
 * (mailto:) or a phone link (tel:). Anything else — javascript:, data: … — gives ''.
 */
export function sanitizeLinkHref(value) {
  if (!value || typeof value !== 'string') return ''
  const v = value.trim()
  if (/^mailto:/i.test(v)) return sanitizeEmailHref(v)
  if (/^tel:/i.test(v)) return /^tel:\+?[\d\s().-]{3,30}$/i.test(v) ? v.replace(/\s+/g, '') : ''
  return sanitizeUrl(v)
}
