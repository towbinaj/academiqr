/**
 * Shared Link Utilities
 * Handles library link resolution and per-collection overrides
 *
 * Display priority for each field:
 *   1. custom_overrides (per-collection customization for any link)
 *   2. _resolved_* (synced from source via source_link_id + use_library_defaults)
 *   3. Direct columns (title, image_url, etc. — the "library" version)
 */
import { supabase } from './supabase.js'

/**
 * For links that have source_link_id and use_library_defaults=true,
 * fetch the source link's title/image and merge resolved values.
 * Sets _resolved_title, _resolved_image_url, _resolved_image_position, _resolved_image_scale
 * on each link object.
 *
 * @param {Array} links - Array of link objects from link_items
 */
export async function resolveLibraryDefaults(links) {
  const linked = links.filter(l => l.source_link_id && l.use_library_defaults)
  if (linked.length === 0) return

  const sourceIds = [...new Set(linked.map(l => l.source_link_id))]

  try {
    const { data, error } = await supabase
      .from('link_items')
      .select('id, title, image_url, image_position, image_scale')
      .in('id', sourceIds)

    if (error) throw error

    const sourceMap = new Map((data || []).map(s => [s.id, s]))

    for (const link of linked) {
      const src = sourceMap.get(link.source_link_id)
      if (src) {
        link._resolved_title = src.title
        link._resolved_image_url = src.image_url
        link._resolved_image_position = src.image_position
        link._resolved_image_scale = src.image_scale
      }
    }
  } catch (err) {
    console.error('[link-utils] Failed to resolve library defaults:', err)
    // Non-fatal — links will use their own cached values
  }
}

/**
 * Check if a link has per-collection custom overrides active
 * @param {object} link
 * @returns {boolean}
 */
export function hasCustomOverrides(link) {
  return link.custom_overrides != null && typeof link.custom_overrides === 'object'
}

/**
 * Get the display title for a link, respecting overrides and library defaults
 * @param {object} link
 * @returns {string}
 */
export function getDisplayTitle(link) {
  // 1. Per-collection custom override
  if (hasCustomOverrides(link) && 'title' in link.custom_overrides) {
    return link.custom_overrides.title || ''
  }
  // 2. Synced from source link (library defaults)
  if (link.use_library_defaults && link.source_link_id && link._resolved_title != null) {
    return link._resolved_title
  }
  // 3. Direct column (library version)
  return link.title || ''
}

/**
 * Get the display image URL for a link, respecting overrides and library defaults
 * @param {object} link
 * @returns {string|null}
 */
export function getDisplayImageUrl(link) {
  // 1. Per-collection custom override (use 'in' to support override-to-null)
  if (hasCustomOverrides(link) && 'image_url' in link.custom_overrides) {
    return link.custom_overrides.image_url || null
  }
  // 2. Synced from source link
  if (link.use_library_defaults && link.source_link_id && link._resolved_image_url !== undefined) {
    return link._resolved_image_url
  }
  // 3. Direct column
  return link.image_url || null
}

/**
 * Get the display image position for a link, respecting overrides and library defaults
 * @param {object} link
 * @returns {{ x: number, y: number }}
 */
export function getDisplayImagePosition(link) {
  if (hasCustomOverrides(link) && link.custom_overrides.image_position) {
    return link.custom_overrides.image_position
  }
  if (link.use_library_defaults && link.source_link_id && link._resolved_image_position) {
    return link._resolved_image_position
  }
  return link.image_position || link.imagePosition || { x: 50, y: 50 }
}

/**
 * Get the display image scale for a link, respecting overrides and library defaults
 * @param {object} link
 * @returns {number}
 */
export function getDisplayImageScale(link) {
  if (hasCustomOverrides(link) && link.custom_overrides.image_scale != null) {
    return link.custom_overrides.image_scale
  }
  if (link.use_library_defaults && link.source_link_id && link._resolved_image_scale != null) {
    return link._resolved_image_scale
  }
  return link.image_scale ?? link.imageScale ?? 100
}

/**
 * Links in OTHER collections that follow one of these links as their library source.
 * @param {string[]} sourceIds
 * @returns {Promise<Array<{id: string, list_id: string, source_link_id: string, use_library_defaults: boolean}>>}
 */
export async function findDependentLinks(sourceIds) {
  if (!sourceIds?.length) return []
  const rows = await inBatches(sourceIds, ids => supabase
    .from('link_items')
    .select('id, list_id, source_link_id, use_library_defaults')
    .in('source_link_id', ids))
  const deleting = new Set(sourceIds)
  return rows.filter(d => !deleting.has(d.id))
}

/** Run an .in() query over many ids in batches of 100 (hundreds of UUIDs overflow the URL). */
async function inBatches(ids, query) {
  const out = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await query(ids.slice(i, i + 100))
    if (error) throw error
    out.push(...(data || []))
  }
  return out
}

/**
 * Before deleting library links, copy each one's current title and image into the links that
 * follow it. Otherwise, once the source is gone (source_link_id → NULL), those links fall back
 * to the snapshot taken when they were added and silently show an old title/image.
 * @param {string[]} sourceIds links about to be deleted
 * @param {Array} [dependents] result of findDependentLinks (fetched if omitted)
 */
export async function detachDependentLinks(sourceIds, dependents) {
  dependents = (dependents ?? await findDependentLinks(sourceIds)).filter(d => d.use_library_defaults)
  if (dependents.length === 0) return
  const sources = await inBatches([...new Set(dependents.map(d => d.source_link_id))], ids => supabase
    .from('link_items')
    .select('id, title, url, image_url, image_position, image_scale')
    .in('id', ids))
  const byId = new Map(sources.map(s => [s.id, s]))
  const results = await Promise.all(dependents.map(d => {
    const s = byId.get(d.source_link_id)
    if (!s) return { error: null }
    return supabase.from('link_items').update({
      title: s.title,
      image_url: s.image_url,
      image_position: s.image_position,
      image_scale: s.image_scale,
      source_link_id: null,
      use_library_defaults: false,
      updated_at: new Date().toISOString(),
    }).eq('id', d.id)
  }))
  const failed = results.find(r => r.error)
  if (failed) throw failed.error
}

/** " It's also used in 2 other collections, which will keep their current copy." (or '') */
export function dependentsNotice(dependents) {
  const lists = new Set((dependents || []).map(d => d.list_id))
  if (lists.size === 0) return ''
  return `\n\nUsed in ${lists.size} other collection${lists.size > 1 ? 's' : ''} — ${lists.size > 1 ? 'they' : 'it'} will keep a copy of the link as it is now.`
}
