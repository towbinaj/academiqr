/**
 * One-click "Optimize my images": re-compresses images uploaded before compression existed
 * (e.g. a 2300 px profile photo shown at 80 px) and points everything at the smaller copies.
 * Runs in the owner's browser with their session. Only touches the owner's own uploads.
 * The original files are left in storage (nothing is deleted).
 */
import { supabase, fetchAllRows } from './supabase.js'
import { compressImage, uploadImage, generateStoragePath, LINK_IMAGE_SIZE } from './image-utils.js'

const TARGETS = {
  profiles: { maxWidth: 400, maxHeight: 400, quality: 0.85 },
  links: LINK_IMAGE_SIZE,
  backgrounds: { maxWidth: 1920, maxHeight: 1920, quality: 0.8 },
}

/**
 * @param {string} userId
 * @param {(msg: string) => void} [onProgress]
 * @returns {Promise<{ checked: number, optimized: number, savedBytes: number, failed: number }>}
 */
export async function optimizeUserImages(userId, onProgress = () => {}) {
  // The owner's uploads, plus images embedded in the database as data: URLs (older uploads were
  // saved that way — they make every page load heavier; they're moved into Storage)
  const isEmbedded = (url) => typeof url === 'string' && url.startsWith('data:image/')
  const own = (url) => (typeof url === 'string' && url.includes(`/link-images/${userId}/`)) || isEmbedded(url)

  // 1. Every place an image URL is stored
  const [{ data: profile }, collections, links] = await Promise.all([
    supabase.from('profiles').select('id, profile_photo').eq('id', userId).maybeSingle(),
    fetchAllRows(() => supabase.from('link_lists').select('id, theme').eq('owner_id', userId).order('id')),
    fetchAllRows(() => supabase.from('link_items').select('id, image_url, custom_overrides, link_lists!inner(owner_id)').eq('link_lists.owner_id', userId).order('id')),
  ])
  const wanted = new Map() // url -> category
  if (own(profile?.profile_photo)) wanted.set(profile.profile_photo, 'profiles')
  for (const l of links) {
    if (own(l.image_url)) wanted.set(l.image_url, 'links')
    if (own(l.custom_overrides?.image_url)) wanted.set(l.custom_overrides.image_url, 'links')
  }
  for (const c of collections) {
    const bg = (typeof c.theme === 'object' && c.theme) ? c.theme.backgroundImage : null
    if (own(bg)) wanted.set(bg, 'backgrounds')
  }

  // 2. Re-compress the ones that are bigger than they need to be
  const replaced = new Map()
  let savedBytes = 0, failed = 0, i = 0
  for (const [url, category] of wanted) {
    i++
    onProgress(`Checking image ${i} of ${wanted.size}…`)
    try {
      const embedded = isEmbedded(url)
      const blob = embedded ? dataUrlToBlob(url) : await (await fetch(url)).blob()
      const target = TARGETS[category]
      const { width, height } = await imageSize(blob)
      const oversized = Math.max(width / target.maxWidth, height / target.maxHeight) > 1.15
      if (!embedded && !oversized && blob.size < 300 * 1024) continue
      const out = await compressImage(blob, target)
      if (!embedded && out.blob.size > blob.size * 0.9) continue // not worth it (embedded: always move out)
      const newUrl = await uploadImage(out.blob, generateStoragePath(category, userId, out.extension), out.mimeType)
      replaced.set(url, newUrl)
      savedBytes += blob.size - out.blob.size
    } catch (err) {
      console.warn('[optimize] skipped', url, err)
      failed++
    }
  }

  // 3. Point every reference at the new copy
  onProgress('Saving…')
  const updates = []
  if (replaced.has(profile?.profile_photo)) {
    updates.push(supabase.from('profiles').update({ profile_photo: replaced.get(profile.profile_photo) }).eq('id', userId))
  }
  for (const l of links) {
    const patch = {}
    if (replaced.has(l.image_url)) patch.image_url = replaced.get(l.image_url)
    if (replaced.has(l.custom_overrides?.image_url)) patch.custom_overrides = { ...l.custom_overrides, image_url: replaced.get(l.custom_overrides.image_url) }
    if (Object.keys(patch).length) updates.push(supabase.from('link_items').update(patch).eq('id', l.id))
  }
  for (const c of collections) {
    const bg = (typeof c.theme === 'object' && c.theme) ? c.theme.backgroundImage : null
    if (replaced.has(bg)) updates.push(supabase.from('link_lists').update({ theme: { ...c.theme, backgroundImage: replaced.get(bg) } }).eq('id', c.id))
  }
  const results = await Promise.all(updates)
  const failedUpdate = results.find(r => r.error)
  if (failedUpdate) throw failedUpdate.error

  return { checked: wanted.size, optimized: replaced.size, savedBytes, failed }
}

/** Decode a data: URL by hand (the app's CSP doesn't allow fetch() of data: URLs) */
function dataUrlToBlob(dataUrl) {
  const [meta, b64] = dataUrl.split(',')
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  return new Blob([bytes], { type: meta.match(/data:([^;]+)/)?.[1] || 'image/png' })
}

async function imageSize(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob)
      const size = { width: bmp.width, height: bmp.height }
      bmp.close?.()
      return size
    } catch { /* stricter decoder than <img>: fall back below */ }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { width: img.naturalWidth, height: img.naturalHeight }
  } finally { URL.revokeObjectURL(url) }
}
