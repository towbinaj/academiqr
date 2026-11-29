/**
 * Link Library Page — Master list of all user's links
 * Features: search, inline active toggle, edit modal with image controls,
 * add-to-collection flow, media library browser
 */
import { requireAuth, signOut } from '../shared/auth.js'
import { supabase } from '../shared/supabase.js'
import { navigate } from '../shared/router.js'
import { compressAndUpload, listUserImages, LINK_IMAGE_SIZE } from '../shared/image-utils.js'
import { initThemeToggle, toggleTheme, getCurrentTheme } from '../shared/theme-toggle.js'
import { showToast } from '../shared/toast.js'
import { intOr } from '../shared/utils.js'
import { uniqueSlug } from '../shared/slug-utils.js'
import { escapeHtml, sanitizeLinkHref } from '../shared/security.js'
import { findDependentLinks, detachDependentLinks, dependentsNotice } from '../shared/link-utils.js'
import { renderTagChips, normalizeTags, getAllUserTags, createTagInput, invalidateTagCache } from '../shared/tag-utils.js'

let user = null
let allLinks = []
let collections = []
let searchQuery = ''
let filterTag = ''
let allUserTags = []
let displayLimit = 25 // rows shown; search, filters, stats and duplicates use ALL links
const PAGE_SIZE = 25
let sortMode = 'created-desc'
let selectedLinkIds = new Set()
let editingLinkId = null

// ── Initialization ──
async function init() {
  user = await requireAuth()
  if (!user) return

  renderNav()
  showBackBreadcrumb()
  showLoading()

  await Promise.all([
    loadCollections(),
    loadAllLinks()
  ])

  renderLibrary()

  // Load tags in background
  getAllUserTags(supabase, user.id).then(tags => { allUserTags = tags })
  bindEvents()

}

// ── Back to Collection Breadcrumb ──
function showBackBreadcrumb() {
  const el = document.getElementById('back-to-collection')
  if (!el) return

  try {
    const raw = sessionStorage.getItem('academiqr-last-collection')
    if (!raw) return
    const { id, title } = JSON.parse(raw)
    if (!id) return

    el.innerHTML = `<a href="/src/pages/editor.html?id=${id}"><i class="fas fa-arrow-left"></i> Back to ${escapeHtml(title)}</a>`
    el.style.display = 'block'
  } catch {
    // ignore
  }
}

// ── Nav Bar ──
function renderNav() {
  const nav = document.getElementById('main-nav')
  if (!nav) return
  nav.innerHTML = `
    <div class="nav-inner">
      <a href="/src/pages/dashboard.html" class="nav-brand">
            <img src="https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_logo_blue.png" alt="AcademiQR" class="nav-logo-icon" width="40" height="40" data-light="https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_logo_blue.png" data-dark="https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_logo_white_.png">
            <img src="https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_wordmark_blue_logo_.png" alt="" class="nav-logo-wordmark" width="200" height="40" data-light="https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_wordmark_blue_logo_.png" data-dark="https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_wordmark_white_logo_.png">
          </a>
      <div class="nav-links">
        <a href="/src/pages/dashboard.html" class="nav-link"><i class="fas fa-th-large"></i> My Collections</a>
        <a href="/src/pages/library.html" class="nav-link active"><i class="fas fa-link"></i> Link Library</a>
        <a href="/src/pages/profile.html" class="nav-link"><i class="fas fa-user-circle"></i> Profile</a>
        <div class="nav-user">
          <button id="theme-toggle-btn" class="btn-ghost" title="Toggle dark mode"><i class="fas fa-circle-half-stroke"></i></button>
          <button id="sign-out-btn" class="btn-ghost"><i class="fas fa-sign-out-alt"></i> Sign Out</button>
        </div>
      </div>
    </div>
  `
  document.getElementById('sign-out-btn')?.addEventListener('click', async () => {
    await signOut()
    navigate('login')
  })
  initThemeToggle()
  const themeBtn = document.getElementById('theme-toggle-btn')
  if (themeBtn) {
    themeBtn.querySelector('i').className = getCurrentTheme() === 'dark' ? 'fas fa-circle-half-stroke' : 'fas fa-circle-half-stroke'
    themeBtn.addEventListener('click', () => {
      const next = toggleTheme()
      themeBtn.querySelector('i').className = next === 'dark' ? 'fas fa-circle-half-stroke' : 'fas fa-circle-half-stroke'
    })
  }
}

// ── Loading State ──
function showLoading() {
  const content = document.getElementById('library-content')
  if (content) {
    content.innerHTML = `
      <div class="library-loading">
        <div class="loading-spinner"></div>
        <p>Loading your links...</p>
      </div>
    `
  }
}

// ── Load All Collections ──
async function loadCollections() {
  try {
    const { data, error } = await supabase
      .from('link_lists')
      .select('id, slug, presentation_data')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: false })

    if (error) throw error
    collections = data || []
  } catch (error) {
    console.error('Failed to load collections:', error)
    collections = []
  }
}

// ── Library usage ──
/** id → number of OTHER collections whose links follow it as their library source */
function libraryUsageCounts() {
  const lists = new Map()
  for (const l of allLinks) {
    if (!l.source_link_id || !l.use_library_defaults) continue
    if (!lists.has(l.source_link_id)) lists.set(l.source_link_id, new Set())
    lists.get(l.source_link_id).add(l.link_lists?.id || l.list_id)
  }
  const counts = new Map()
  for (const [id, set] of lists) {
    const own = allLinks.find(l => l.id === id)
    set.delete(own?.link_lists?.id || own?.list_id)
    counts.set(id, set.size)
  }
  return counts
}

/** What a library row shows: a synced copy shows its original's current title and image */
function libraryDisplay(link) {
  if (link.use_library_defaults && link.source_link_id) {
    const src = allLinks.find(l => l.id === link.source_link_id)
    if (src) {
      return {
        title: src.title, image_url: src.image_url, linked: true,
        sourceCollection: src.link_lists?.presentation_data?.title || src.link_lists?.slug || 'another collection',
        source: src,
      }
    }
  }
  return { title: link.title, image_url: link.image_url, linked: false }
}

// ── Load Links ──
// Loads every link (in 1000-row chunks, the API's page limit) so search, tag filters, stats,
// duplicate detection and select-all cover the whole library, not just the first page.
// Only the number of rows SHOWN is paged (displayLimit / "Show more").
async function loadAllLinks() {
  try {
    const CHUNK = 1000
    const rows = []
    for (let from = 0; ; from += CHUNK) {
      const { data, error } = await supabase
        .from('link_items')
        .select('*, source_link_id, use_library_defaults, link_lists!inner(id, slug, presentation_data, owner_id)')
        .eq('link_lists.owner_id', user.id)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + CHUNK - 1)
      if (error) throw error
      rows.push(...(data || []))
      if (!data || data.length < CHUNK) break
    }
    allLinks = rows
  } catch (error) {
    console.error('Failed to load links:', error)
    showToast("Couldn't load your links: " + (error.message || 'please reload'), 'error')
    allLinks = []
  }
}

// ── Render Library ──
function renderLibrary() {
  const content = document.getElementById('library-content')
  if (!content) return

  const allFiltered = getFilteredLinks()
  const filtered = allFiltered.slice(0, displayLimit)
  const usageCounts = libraryUsageCounts()

  if (allLinks.length === 0) {
    content.innerHTML = `
      <div class="library-empty">
        <i class="fas fa-link"></i>
        <h3>Your link library is empty</h3>
        <p>Links you create in collections will appear here. You can also create standalone links to reuse across multiple collections.</p>
        <button class="btn-primary" id="empty-new-link-btn"><i class="fas fa-plus"></i> Create Your First Link</button>
      </div>
    `
    document.getElementById('empty-new-link-btn')?.addEventListener('click', openNewLinkModal)
    return
  }

  // Stats + duplicate detection
  const urlCounts = {}
  allLinks.forEach(l => { const u = (l.url || '').toLowerCase().replace(/\/+$/, ''); urlCounts[u] = (urlCounts[u] || 0) + 1 })
  const duplicateUrls = new Set(Object.keys(urlCounts).filter(u => urlCounts[u] > 1))
  const duplicateCount = allLinks.filter(l => duplicateUrls.has((l.url || '').toLowerCase().replace(/\/+$/, ''))).length
  const uniqueUrls = new Set(allLinks.map(l => l.url)).size
  const activeCount = allLinks.filter(l => l.is_active !== false).length

  content.innerHTML = `
    <div class="library-stats">
      <div class="library-stat"><strong>${allLinks.length}</strong> total links</div>
      <div class="library-stat"><strong>${uniqueUrls}</strong> unique URLs</div>
      <div class="library-stat"><strong>${activeCount}</strong> active</div>
      <div class="library-stat"><strong>${collections.length}</strong> collections</div>
      ${duplicateCount > 0 ? `<div class="library-stat library-stat-warn"><strong>${duplicateCount}</strong> <a href="#" id="filter-duplicates" class="${searchQuery === ':duplicates' ? 'filter-active' : ''}">duplicates${searchQuery === ':duplicates' ? ' ✕' : ''}</a></div>` : ''}
    </div>
    ${selectedLinkIds.size > 0 ? `
      <div class="bulk-action-bar">
        <span class="bulk-count">${selectedLinkIds.size} selected</span>
        <button class="btn-secondary btn-sm" id="bulk-toggle-btn"><i class="fas fa-toggle-on"></i> Toggle Active</button>
        <button class="btn-secondary btn-sm" id="bulk-move-btn"><i class="fas fa-folder-plus"></i> Add to Collection</button>
        <button class="btn-ghost btn-sm" id="bulk-clear-btn"><i class="fas fa-times"></i> Clear</button>
        <span style="flex:1;"></span>
        <button class="btn-danger btn-sm" id="bulk-delete-btn"><i class="fas fa-trash"></i> Delete</button>
      </div>
    ` : ''}
    <div class="library-table-header">
      <span><input type="checkbox" id="select-all-checkbox" aria-label="Select all links" ${filtered.length > 0 && filtered.every(l => selectedLinkIds.has(l.id)) ? 'checked' : ''}></span>
      <span></span>
      <span class="sortable-header" data-sort-asc="title-asc" data-sort-desc="title-desc">Title / URL ${sortIcon('title-asc', 'title-desc')}</span>
      <span class="sortable-header" data-sort-asc="collection-asc" data-sort-desc="collection-desc">Collection ${sortIcon('collection-asc', 'collection-desc')}</span>
      <span>Tags</span>
      <span>Actions</span>
    </div>
    ${allFiltered.length === 0 ? `
      <div class="library-empty" style="padding: 40px;">
        <i class="fas fa-search"></i>
        <h3>No matches found</h3>
        <p>No links match "${escapeHtml(searchQuery)}". Try a different search term or clear your search.</p>
      </div>
    ` : filtered.map(link => {
      const collName = link.link_lists?.presentation_data?.title || link.link_lists?.slug || '—'
      const collId = link.link_lists?.id || link.list_id
      const isActive = link.is_active !== false
      const shown = libraryDisplay(link)
      const usedIn = usageCounts.get(link.id) || 0
      return `
        <div class="library-link-row ${selectedLinkIds.has(link.id) ? 'row-selected' : ''}" data-link-id="${link.id}">
          <div class="lib-link-checkbox">
            <input type="checkbox" class="link-select-checkbox" data-link-id="${link.id}" aria-label="Select ${escapeHtml(link.title || link.url || 'link')}" ${selectedLinkIds.has(link.id) ? 'checked' : ''}>
          </div>
          <div class="lib-link-image">
            ${shown.image_url ? `
              <img src="${escapeHtml(shown.image_url)}" alt=""
                   onerror="this.parentElement.innerHTML='<i class=\\'fas fa-link lib-link-image-empty\\'></i>'">
            ` : `
              <i class="fas fa-link lib-link-image-empty"></i>
            `}
          </div>
          <div class="lib-link-info">
            <div class="lib-link-title">${escapeHtml(shown.title || 'Untitled')}</div>
            <div class="lib-link-url"><a href="${escapeHtml(link.url || '#')}" target="_blank" rel="noopener">${escapeHtml(truncateUrl(link.url || ''))}</a></div>
          </div>
          <div class="lib-link-collections">
            <span class="collection-tag" data-coll-id="${collId}" title="Click to open in editor" style="cursor:pointer;">${escapeHtml(collName)}</span>
            ${usedIn > 0 ? `<span class="usage-badge" title="Also used (and kept in sync) in ${usedIn} other collection${usedIn > 1 ? 's' : ''}"><i class="fas fa-link"></i> +${usedIn} ${usedIn > 1 ? 'collections' : 'collection'}</span>` : ''}
            ${shown.linked ? `<span class="usage-badge usage-badge-linked" title="Title and image come from the original in “${escapeHtml(shown.sourceCollection)}”">synced copy</span>` : ''}
          </div>
          <div class="lib-link-tags-col">
            <div style="display:flex; flex-wrap:wrap; gap:3px; align-items:center;">
              ${renderTagChips(link.tags || [], { clickable: true, removable: true, activeTag: filterTag })}
              <button class="tag-add-btn lib-tag-add-btn" data-link-id="${link.id}" title="Add tag"><i class="fas fa-plus"></i></button>
            </div>
          </div>
          <div class="lib-link-actions">
            <label class="toggle-switch" title="${isActive ? 'Active — click to deactivate' : 'Inactive — click to activate'}">
              <input type="checkbox" ${isActive ? 'checked' : ''} data-action="toggle-active" data-link-id="${link.id}" aria-label="Active">
              <span class="toggle-slider"></span>
            </label>
            <button class="btn-icon" title="Edit" data-action="edit" data-link-id="${link.id}"><i class="fas fa-pen"></i></button>
            <button class="btn-icon" title="Add to collection" data-action="add-to-collection" data-link-id="${link.id}"><i class="fas fa-plus-circle"></i></button>
            <button class="btn-icon" title="Open collection" data-action="open-collection" data-coll-id="${collId}"><i class="fas fa-external-link-alt"></i></button>
            <button class="btn-icon danger" title="Delete" data-action="delete" data-link-id="${link.id}"><i class="fas fa-trash"></i></button>
          </div>
        </div>
      `
    }).join('')}
    ${allFiltered.length > filtered.length ? `
      <div class="load-more-container">
        <button class="btn-secondary load-more-btn" id="load-more-btn">
          <i class="fas fa-chevron-down"></i>
          Show ${Math.min(PAGE_SIZE, allFiltered.length - filtered.length)} more · ${allFiltered.length - filtered.length} remaining
        </button>
      </div>
    ` : ''}
  `

  // Load more
  document.getElementById('load-more-btn')?.addEventListener('click', async () => {
    displayLimit += PAGE_SIZE
    renderLibrary()
  })

  // Bind row actions
  // Sortable column headers
  content.querySelectorAll('.sortable-header').forEach(header => {
    header.addEventListener('click', () => {
      const ascKey = header.dataset.sortAsc
      const descKey = header.dataset.sortDesc
      // Toggle: if already ascending, switch to descending; otherwise ascending
      if (sortMode === ascKey) {
        sortMode = descKey
      } else {
        sortMode = ascKey
      }
      // Sync the dropdown
      const select = document.getElementById('sort-select')
      if (select) select.value = sortMode
      renderLibrary()
    })
  })

  // Tag remove buttons on link rows
  content.querySelectorAll('.lib-link-tags-col .tag-remove[data-tag]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation()
      const tag = btn.dataset.tag
      const row = btn.closest('.library-link-row')
      const linkId = row?.dataset.linkId
      const link = allLinks.find(l => l.id === linkId)
      if (!link) return

      link.tags = (link.tags || []).filter(t => t !== tag)
      const { error } = await supabase
        .from('link_items')
        .update({ tags: link.tags, updated_at: new Date().toISOString() })
        .eq('id', linkId)

      if (error) {
        showToast('Failed to remove tag: ' + error.message, 'error')
        return
      }
      renderLibrary()
    })
  })

  // Tag click-to-filter
  content.querySelectorAll('.tag-chip[data-tag]').forEach(chip => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation()
      if (e.target.closest('.tag-remove')) return
      const tag = chip.dataset.tag
      filterTag = filterTag === tag ? '' : tag
      renderLibrary()
    })
  })

  // Tag quick-add on link rows
  content.querySelectorAll('.lib-tag-add-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const linkId = btn.dataset.linkId
      openLibraryTagInput(btn, linkId)
    })
  })

  content.querySelectorAll('[data-action="edit"]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      openEditLinkModal(btn.dataset.linkId)
    })
  })

  content.querySelectorAll('[data-action="delete"]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      deleteLink(btn.dataset.linkId)
    })
  })

  content.querySelectorAll('[data-action="open-collection"]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      navigate('editor', { id: btn.dataset.collId })
    })
  })

  content.querySelectorAll('.collection-tag').forEach(tag => {
    tag.addEventListener('click', (e) => {
      e.stopPropagation()
      const collId = tag.dataset.collId
      if (collId) navigate('editor', { id: collId })
    })
  })

  // Active toggle
  content.querySelectorAll('[data-action="toggle-active"]').forEach(checkbox => {
    checkbox.addEventListener('change', (e) => {
      e.stopPropagation()
      toggleLinkActive(checkbox.dataset.linkId, checkbox.checked)
    })
  })

  // Add to collection
  content.querySelectorAll('[data-action="add-to-collection"]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      openAddToCollectionModal(btn.dataset.linkId)
    })
  })

  // ── Bulk selection ──
  // Individual checkboxes
  content.querySelectorAll('.link-select-checkbox').forEach(cb => {
    cb.addEventListener('change', (e) => {
      e.stopPropagation()
      const linkId = cb.dataset.linkId
      if (cb.checked) {
        selectedLinkIds.add(linkId)
      } else {
        selectedLinkIds.delete(linkId)
      }
      renderLibrary()
    })
  })

  // Select all
  document.getElementById('select-all-checkbox')?.addEventListener('change', (e) => {
    // Selects the rows on screen (never hidden rows a bulk delete could catch by surprise)
    const shown = getFilteredLinks().slice(0, displayLimit)
    if (e.target.checked) {
      shown.forEach(l => selectedLinkIds.add(l.id))
    } else {
      selectedLinkIds.clear()
    }
    renderLibrary()
  })

  // Bulk action buttons
  document.getElementById('bulk-delete-btn')?.addEventListener('click', bulkDelete)
  document.getElementById('bulk-move-btn')?.addEventListener('click', bulkMove)
  document.getElementById('bulk-toggle-btn')?.addEventListener('click', bulkToggleActive)
  document.getElementById('bulk-clear-btn')?.addEventListener('click', () => {
    selectedLinkIds.clear()
    renderLibrary()
  })

  // Filter duplicates link — toggles on/off
  document.getElementById('filter-duplicates')?.addEventListener('click', (e) => {
    e.preventDefault()
    const searchInput = document.getElementById('link-search')
    if (searchInput) {
      if (searchQuery === ':duplicates') {
        searchQuery = ''
        searchInput.value = ''
      } else {
        searchQuery = ':duplicates'
        searchInput.value = ':duplicates'
      }
      renderLibrary()
    }
  })
}

// ── Toggle Active/Inactive ──
async function toggleLinkActive(linkId, isActive) {
  const link = allLinks.find(l => l.id === linkId)
  if (!link) return

  try {
    const { error } = await supabase
      .from('link_items')
      .update({ is_active: isActive })
      .eq('id', linkId)

    if (error) throw error
    link.is_active = isActive
  } catch (error) {
    console.error('Failed to toggle active:', error)
    // Revert the checkbox
    const checkbox = document.querySelector(`[data-action="toggle-active"][data-link-id="${linkId}"]`)
    if (checkbox) checkbox.checked = !isActive
  }
}

// ── Filtered + Sorted Links ──
function getFilteredLinks() {
  let results = [...allLinks]
  // Search and sort on the title the row SHOWS (a synced copy shows its original's current title)
  const titles = new Map()
  const shownTitle = (link) => {
    if (!titles.has(link.id)) titles.set(link.id, libraryDisplay(link).title || '')
    return titles.get(link.id)
  }

  // Tag filter
  if (filterTag) {
    results = results.filter(link => (link.tags || []).includes(filterTag))
  }

  // Filter by search
  if (searchQuery.trim()) {
    if (searchQuery.trim() === ':duplicates') {
      const urlCounts = {}
      allLinks.forEach(l => { const u = (l.url || '').toLowerCase().replace(/\/+$/, ''); urlCounts[u] = (urlCounts[u] || 0) + 1 })
      const dupeUrls = new Set(Object.keys(urlCounts).filter(u => urlCounts[u] > 1))
      results = results.filter(link => dupeUrls.has((link.url || '').toLowerCase().replace(/\/+$/, '')))
    } else {
      const q = searchQuery.toLowerCase()
      results = results.filter(link => {
        const title = (shownTitle(link) || '').toLowerCase()
        const url = (link.url || '').toLowerCase()
        const collName = (link.link_lists?.presentation_data?.title || link.link_lists?.slug || '').toLowerCase()
        const tags = (link.tags || []).join(' ').toLowerCase()
        return title.includes(q) || url.includes(q) || collName.includes(q) || tags.includes(q)
      })
    }
  }

  // Pre-compute usage counts for "most used" sort
  let usageCounts = null
  if (sortMode === 'most-used') {
    usageCounts = new Map()
    allLinks.forEach(link => {
      const url = link.url || ''
      usageCounts.set(url, (usageCounts.get(url) || 0) + 1)
    })
  }

  // Sort
  results.sort((a, b) => {
    switch (sortMode) {
      case 'created-desc':
        return new Date(b.created_at || 0) - new Date(a.created_at || 0)
      case 'created-asc':
        return new Date(a.created_at || 0) - new Date(b.created_at || 0)
      case 'title-asc':
        return shownTitle(a).localeCompare(shownTitle(b))
      case 'title-desc':
        return shownTitle(b).localeCompare(shownTitle(a))
      case 'collection-asc': {
        const ca = a.link_lists?.presentation_data?.title || a.link_lists?.slug || ''
        const cb = b.link_lists?.presentation_data?.title || b.link_lists?.slug || ''
        return ca.localeCompare(cb)
      }
      case 'collection-desc': {
        const ca = a.link_lists?.presentation_data?.title || a.link_lists?.slug || ''
        const cb = b.link_lists?.presentation_data?.title || b.link_lists?.slug || ''
        return cb.localeCompare(ca)
      }
      case 'active-first':
        return (b.is_active !== false ? 1 : 0) - (a.is_active !== false ? 1 : 0)
      case 'inactive-first':
        return (a.is_active !== false ? 1 : 0) - (b.is_active !== false ? 1 : 0)
      case 'most-used':
        return (usageCounts.get(b.url || '') || 0) - (usageCounts.get(a.url || '') || 0)
      case 'updated-desc':
        return new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0)
      default:
        return 0
    }
  })

  return results
}

// ── Modal: New Link ──
function openNewLinkModal() {
  editingLinkId = null
  showLinkUsageNote(null)
  const modal = document.getElementById('link-modal')
  document.getElementById('modal-title').textContent = 'New Link'
  document.getElementById('modal-link-title').value = ''
  document.getElementById('modal-link-url').value = ''
  document.getElementById('modal-link-image').value = ''
  document.getElementById('modal-image-preview').innerHTML = ''
  document.getElementById('modal-image-controls').style.display = 'none'
  // Reset the crop sliders (they used to keep the previously edited link's values)
  document.getElementById('modal-img-pos-x').value = 50
  document.getElementById('modal-img-pos-y').value = 50
  document.getElementById('modal-img-scale').value = 100
  // Fresh tag state for the new link (tags added here used to go to the last edited link)
  newLinkDraft = { tags: [], _pendingTags: [] }
  setupModalTags(newLinkDraft)

  populateCollectionDropdown(null)

  modal.style.display = 'flex'
  document.getElementById('modal-link-title').focus()
}

// ── Modal: Edit Link ──
function openEditLinkModal(linkId) {
  const link = allLinks.find(l => l.id === linkId)
  if (!link) return

  editingLinkId = linkId
  const modal = document.getElementById('link-modal')
  document.getElementById('modal-title').textContent = 'Edit Link'
  showLinkUsageNote(link)
  document.getElementById('modal-link-title').value = link.title || ''
  document.getElementById('modal-link-url').value = link.url || ''
  document.getElementById('modal-link-image').value = link.image_url || ''

  populateCollectionDropdown(link.link_lists?.id || link.list_id)

  // Image preview
  const previewEl = document.getElementById('modal-image-preview')
  const controlsEl = document.getElementById('modal-image-controls')
  if (link.image_url) {
    previewEl.innerHTML = `<img src="${escapeHtml(link.image_url)}" alt="Preview" style="width:80px; height:80px; object-fit:cover; border-radius:8px; margin-top:8px;">`
    controlsEl.style.display = 'block'
    document.getElementById('modal-img-pos-x').value = link.image_position?.x ?? 50
    document.getElementById('modal-img-pos-y').value = link.image_position?.y ?? 50
    document.getElementById('modal-img-scale').value = link.image_scale ?? 100
  } else {
    previewEl.innerHTML = ''
    controlsEl.style.display = 'none'
  }

  setupModalTags(link)

  modal.style.display = 'flex'
  document.getElementById('modal-link-title').focus()
}

let newLinkDraft = null

/** In the edit modal: say where else this link appears, or that it is a synced copy */
function showLinkUsageNote(link) {
  const note = document.getElementById('modal-link-note')
  if (!note) return
  const shown = link ? libraryDisplay(link) : null
  const usedIn = link ? (libraryUsageCounts().get(link.id) || 0) : 0
  if (shown?.linked) {
    note.innerHTML = `<i class="fas fa-link"></i> This is a synced copy: its title and image come from the original in
      <strong>${escapeHtml(shown.sourceCollection)}</strong>. <button type="button" id="edit-original-btn" style="background:none; border:none; padding:0; color:inherit; font:inherit; text-decoration:underline; cursor:pointer;">Edit the original</button> to change them everywhere.`
    note.style.display = 'block'
    document.getElementById('edit-original-btn')?.addEventListener('click', () => openEditLinkModal(shown.source.id))
  } else if (usedIn > 0) {
    note.innerHTML = `<i class="fas fa-link"></i> Used in <strong>${usedIn} other collection${usedIn > 1 ? 's' : ''}</strong>: title and image changes appear there too.`
    note.style.display = 'block'
  } else {
    note.innerHTML = ''
    note.style.display = 'none'
  }
}

/** Tag chips + input in the link modal, editing `link._pendingTags` (saved with the link). */
function setupModalTags(link) {
  const tagsEl = document.getElementById('modal-link-tags')
  const tagInputEl = document.getElementById('modal-tag-input-container')
  const linkTags = link.tags || []
  link._pendingTags = [...linkTags]
  if (tagsEl) tagsEl.innerHTML = renderTagChips(linkTags, { removable: true })
  if (tagInputEl) {
    tagInputEl.innerHTML = ''
    createTagInput(tagInputEl, () => allUserTags, () => link._pendingTags || [], (tag) => {
      link._pendingTags = normalizeTags([...link._pendingTags, tag])
      if (tagsEl) tagsEl.innerHTML = renderTagChips(link._pendingTags, { removable: true })
      bindModalTagRemove(link, tagsEl)
      if (!allUserTags.includes(tag)) { allUserTags.push(tag); allUserTags.sort(); invalidateTagCache() }
    })
  }
  bindModalTagRemove(link, tagsEl)
}

function bindModalTagRemove(link, tagsEl) {
  if (!tagsEl) return
  tagsEl.querySelectorAll('.tag-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.tag
      link._pendingTags = (link._pendingTags || []).filter(t => t !== tag)
      tagsEl.innerHTML = renderTagChips(link._pendingTags, { removable: true })
      bindModalTagRemove(link, tagsEl)
    })
  })
}

function populateCollectionDropdown(selectedId) {
  const select = document.getElementById('modal-link-collection')
  if (collections.length === 0) {
    select.innerHTML = '<option value="" disabled>No collections — create one first</option>'
    return
  }
  select.innerHTML = collections.map(c => {
    const name = c.presentation_data?.title || c.slug
    const selected = c.id === selectedId ? 'selected' : ''
    return `<option value="${c.id}" ${selected}>${escapeHtml(name)}</option>`
  }).join('')
}

function closeModal() {
  document.getElementById('link-modal').style.display = 'none'
  editingLinkId = null
}

// ── Save Link (Create or Update) ──
async function saveLink() {
  const title = document.getElementById('modal-link-title').value.trim()
  const rawUrl = document.getElementById('modal-link-url').value.trim()
  const url = sanitizeLinkHref(rawUrl)
  const imageUrl = document.getElementById('modal-link-image').value.trim()
  const collectionId = document.getElementById('modal-link-collection').value
  const imgPosX = intOr(document.getElementById('modal-img-pos-x')?.value, 50)
  const imgPosY = intOr(document.getElementById('modal-img-pos-y')?.value, 50)
  const imgScale = intOr(document.getElementById('modal-img-scale')?.value, 100)

  if (!title) { showToast('Please enter a title.', 'warning'); return }
  if (!rawUrl) { showToast('Please enter a URL.', 'warning'); return }
  if (!url) { showToast("That doesn't look like a web address. Use something like https://example.com (or mailto:you@uni.edu / tel:+1…)", 'warning'); return }
  if (!collectionId) { showToast('Please select a collection.', 'warning'); return }

  // Get tags from pending state
  const editingLink = editingLinkId ? allLinks.find(l => l.id === editingLinkId) : null
  const tags = (editingLink ? editingLink._pendingTags : newLinkDraft?._pendingTags) || []

  try {
    if (editingLinkId) {
      const { error } = await supabase
        .from('link_items')
        .update({
          title,
          url,
          image_url: imageUrl || null,
          image_position: { x: imgPosX, y: imgPosY },
          image_scale: imgScale,
          list_id: collectionId,
          // send the list whenever the modal managed it, so removing every tag is saved too
          ...(Array.isArray(editingLink?._pendingTags) ? { tags } : {}),
          updated_at: new Date().toISOString()
        })
        .eq('id', editingLinkId)

      if (error) throw error
    } else {
      const { data: existingLinks } = await supabase
        .from('link_items')
        .select('order_index')
        .eq('list_id', collectionId)
        .order('order_index', { ascending: false })
        .limit(1)

      const maxOrder = existingLinks?.[0]?.order_index || 0

      const { error } = await supabase
        .from('link_items')
        .insert({
          list_id: collectionId,
          title,
          url,
          image_url: imageUrl || null,
          image_position: { x: imgPosX, y: imgPosY },
          image_scale: imgScale,
          order_index: maxOrder + 100,
          is_active: true,
          tags,
        })

      if (error) throw error
    }

    closeModal()
    await loadAllLinks()
    renderLibrary()

  } catch (error) {
    console.error('Failed to save link:', error)
    showToast('Failed to save: ' + error.message, 'error')
  }
}

// ── Modal: Image Upload ──
async function handleModalImageUpload(e) {
  const file = e.target.files?.[0]
  if (!file) return
  // No size limit — image is compressed before upload

  const uploadBtn = document.getElementById('modal-upload-btn')
  const originalHtml = uploadBtn?.innerHTML
  try {
    if (uploadBtn) { uploadBtn.disabled = true; uploadBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>' }
    const publicUrl = await compressAndUpload(file, 'links', user.id, LINK_IMAGE_SIZE)
    document.getElementById('modal-link-image').value = publicUrl
    updateModalImagePreview(publicUrl)
  } catch (error) {
    console.error('Upload failed:', error)
    showToast('Upload failed: ' + error.message, 'error')
  } finally {
    if (uploadBtn) { uploadBtn.disabled = false; uploadBtn.innerHTML = originalHtml }
  }
}

function updateModalImagePreview(url) {
  const previewEl = document.getElementById('modal-image-preview')
  const controlsEl = document.getElementById('modal-image-controls')
  if (url) {
    previewEl.innerHTML = `<img src="${escapeHtml(url)}" alt="Preview" style="width:80px; height:80px; object-fit:cover; border-radius:8px; margin-top:8px;">`
    controlsEl.style.display = 'block'
  } else {
    previewEl.innerHTML = ''
    controlsEl.style.display = 'none'
  }
}

// ── Media Library (Browse) ──
let mediaLibraryCallback = null

async function openMediaLibrary(callback) {
  mediaLibraryCallback = callback
  const modal = document.getElementById('media-library-modal')
  const content = document.getElementById('media-library-content')
  if (!modal || !content) return

  modal.style.display = 'flex'
  content.innerHTML = '<div style="text-align:center; padding:32px; color:var(--text-muted);"><i class="fas fa-spinner fa-spin" style="font-size:1.5rem;"></i><p style="margin-top:12px;">Loading images...</p></div>'

  try {
    const images = await listUserImages(user.id)
    if (images.length === 0) {
      content.innerHTML = '<div style="text-align:center; padding:32px; color:var(--text-muted);"><i class="fas fa-images" style="font-size:2rem; opacity:0.3; display:block; margin-bottom:12px;"></i><p>No uploaded images yet.</p></div>'
      return
    }
    content.innerHTML = `<div class="media-grid">${images.map(img => `
      <div class="media-item" data-url="${escapeHtml(img.url)}" title="${escapeHtml(img.name)}">
        <img src="${escapeHtml(img.url)}" alt="" loading="lazy">
      </div>
    `).join('')}</div>`

    content.querySelectorAll('.media-item').forEach(item => {
      item.addEventListener('click', () => {
        if (mediaLibraryCallback) mediaLibraryCallback(item.dataset.url)
        closeMediaLibrary()
      })
    })
  } catch (error) {
    content.innerHTML = `<div style="text-align:center; padding:32px; color:#ef4444;"><p>Failed to load: ${escapeHtml(error.message)}</p></div>`
  }
}

function closeMediaLibrary() {
  const modal = document.getElementById('media-library-modal')
  if (modal) modal.style.display = 'none'
  mediaLibraryCallback = null
}

// ── Add to Collection Modal ──
let addToCollectionLinkId = null

function openAddToCollectionModal(linkId) {
  const link = allLinks.find(l => l.id === linkId)
  if (!link) return

  addToCollectionLinkId = linkId
  const modal = document.getElementById('add-to-collection-modal')
  document.getElementById('atc-link-name').textContent = `Add "${link.title || 'Untitled'}" to another collection:`

  const currentCollId = link.link_lists?.id || link.list_id
  const list = document.getElementById('atc-collections-list')
  list.innerHTML = collections
    .filter(c => c.id !== currentCollId)
    .map(c => {
      const name = c.presentation_data?.title || c.slug
      const conf = c.presentation_data?.conference || ''
      return `<div class="atc-collection-item" data-coll-id="${c.id}"><i class="fas fa-layer-group"></i> ${escapeHtml(name)}${conf ? `<span class="atc-collection-conf"> — ${escapeHtml(conf)}</span>` : ''}</div>`
    }).join('')

  if (list.innerHTML === '') {
    list.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:16px;">No other collections available.</p>'
  }

  // Bind clicks
  list.querySelectorAll('.atc-collection-item').forEach(item => {
    item.addEventListener('click', () => addLinkToCollection(linkId, item.dataset.collId))
  })

  modal.style.display = 'flex'
}

function closeAddToCollectionModal() {
  document.getElementById('add-to-collection-modal').style.display = 'none'
  addToCollectionLinkId = null
}

async function addLinkToCollection(linkId, collectionId) {
  const link = allLinks.find(l => l.id === linkId)
  if (!link) return

  try {
    // Get max order for target collection
    const { data: existing } = await supabase
      .from('link_items')
      .select('order_index')
      .eq('list_id', collectionId)
      .order('order_index', { ascending: false })
      .limit(1)

    const maxOrder = existing?.[0]?.order_index || 0

    const { error } = await supabase
      .from('link_items')
      .insert({
        list_id: collectionId,
        title: link.title,
        url: link.url,
        image_url: link.image_url,
        image_position: link.image_position,
        image_scale: link.image_scale,
        order_index: maxOrder + 100,
        is_active: true,
        source_link_id: (link.use_library_defaults && link.source_link_id) || link.id, // follow the original library link
        use_library_defaults: true,
      })

    if (error) throw error

    closeAddToCollectionModal()
    await loadAllLinks()
    renderLibrary()
  } catch (error) {
    console.error('Failed to add to collection:', error)
    showToast('Failed to add: ' + error.message, 'error')
  }
}

// ── Bulk Operations ──
async function bulkDelete() {
  const count = selectedLinkIds.size
  if (count === 0) return
  const ids = Array.from(selectedLinkIds)
  // Scope deletes to only links belonging to user's collections
  const userCollIds = new Set(collections.map(c => c.id))
  const validIds = ids.filter(id => {
    const link = allLinks.find(l => l.id === id)
    return link && userCollIds.has(link.link_lists?.id || link.list_id)
  })
  let dependents = []
  try { dependents = await findDependentLinks(validIds) } catch (err) { console.warn('Dependent lookup failed:', err); showToast("Couldn't check which other collections use these links, so nothing was deleted. Please try again.", 'error'); return }
  if (!confirm(`Delete ${count} selected link${count > 1 ? 's' : ''}? This cannot be undone.` + dependentsNotice(dependents))) return

  try {
    await detachDependentLinks(validIds, dependents)
    // Supabase resolves with { error } instead of throwing: only drop rows that really deleted
    const results = await Promise.all(validIds.map(id => {
      const link = allLinks.find(l => l.id === id)
      const listId = link.link_lists?.id || link.list_id
      return supabase.from('link_items').delete().eq('id', id).eq('list_id', listId)
    }))
    const deleted = new Set(validIds.filter((id, i) => !results[i].error))
    allLinks = allLinks.filter(l => !deleted.has(l.id))
    selectedLinkIds.clear()
    renderLibrary()
    const failed = results.find(r => r.error)
    if (failed) throw new Error(`${results.filter(r => r.error).length} of ${results.length} links couldn't be deleted (${failed.error.message})`)
  } catch (error) {
    console.error('Bulk delete failed:', error)
    showToast('Failed to delete: ' + error.message, 'error')
  }
}

async function bulkToggleActive() {
  const count = selectedLinkIds.size
  if (count === 0) return

  // Determine: if any selected are active, deactivate all; otherwise activate all
  const selectedLinks = allLinks.filter(l => selectedLinkIds.has(l.id))
  const anyActive = selectedLinks.some(l => l.is_active !== false)
  const newState = !anyActive

  try {
    const ids = Array.from(selectedLinkIds)
    const results = await Promise.all(ids.map(id =>
      supabase.from('link_items').update({ is_active: newState }).eq('id', id)
    ))
    ids.forEach((id, i) => {
      const l = allLinks.find(x => x.id === id)
      if (l && !results[i].error) l.is_active = newState
    })
    renderLibrary()
    const failed = results.find(r => r.error)
    if (failed) throw new Error(`${results.filter(r => r.error).length} of ${results.length} links couldn't be updated (${failed.error.message})`)
  } catch (error) {
    console.error('Bulk toggle failed:', error)
    showToast('Failed to toggle: ' + error.message, 'error')
  }
}

function bulkMove() {
  if (selectedLinkIds.size === 0) return

  // Reuse the add-to-collection modal pattern
  const modal = document.getElementById('add-to-collection-modal')
  document.getElementById('atc-link-name').textContent = `Add ${selectedLinkIds.size} selected link${selectedLinkIds.size > 1 ? 's' : ''} to:`

  const list = document.getElementById('atc-collections-list')
  list.innerHTML = `
    <div class="atc-collection-item atc-new-collection" data-coll-id="__new__"><i class="fas fa-plus-circle"></i> New Collection...</div>
    ${collections.map(c => {
      const name = c.presentation_data?.title || c.slug
      const conf = c.presentation_data?.conference || ''
      return `<div class="atc-collection-item" data-coll-id="${c.id}"><i class="fas fa-layer-group"></i> ${escapeHtml(name)}${conf ? `<span class="atc-collection-conf"> — ${escapeHtml(conf)}</span>` : ''}</div>`
    }).join('')}
  `

  // Bind clicks for bulk move
  list.querySelectorAll('.atc-collection-item').forEach(item => {
    item.addEventListener('click', async () => {
      let collId = item.dataset.collId

      // Create new collection if requested
      if (collId === '__new__') {
        const title = prompt('Enter a title for the new collection:')
        if (!title) return
        try {
          const slug = uniqueSlug(title) // the old inline regex turned "My Talk 2026" into "mytalk2026-xxxx"
          const { data, error } = await supabase
            .from('link_lists')
            .insert({ owner_id: user.id, slug, visibility: 'public', theme: {}, presentation_data: { title } })
            .select()
            .single()
          if (error) throw error
          collId = data.id
          collections.push(data)
        } catch (err) {
          showToast('Failed to create collection: ' + err.message, 'error')
          return
        }
      }

      try {
        // Copy links to the target collection (not move)
        const selectedLinks = allLinks.filter(l => selectedLinkIds.has(l.id))
        const newLinks = selectedLinks.map(link => ({
          list_id: collId,
          title: link.title,
          url: link.url,
          image_url: link.image_url,
          image_position: link.image_position,
          image_scale: link.image_scale,
          is_active: true,
          order_index: link.order_index,
          source_link_id: (link.use_library_defaults && link.source_link_id) || link.id, // follow the original library link
          use_library_defaults: true,
        }))
        const { error: insertError } = await supabase.from('link_items').insert(newLinks)
        if (insertError) throw insertError
        closeAddToCollectionModal()
        selectedLinkIds.clear()
        await loadAllLinks()
        renderLibrary()
      } catch (error) {
        console.error('Bulk move failed:', error)
        showToast('Failed to move: ' + error.message, 'error')
      }
    })
  })

  modal.style.display = 'flex'
}

// ── Delete Link ──
async function deleteLink(linkId) {
  const link = allLinks.find(l => l.id === linkId)
  if (!link) return
  let dependents = []
  try { dependents = await findDependentLinks([linkId]) } catch (err) { console.warn('Dependent lookup failed:', err); showToast("Couldn't check which other collections use these links, so nothing was deleted. Please try again.", 'error'); return }
  if (!confirm(`Delete "${libraryDisplay(link).title || 'this link'}"? This cannot be undone.` + dependentsNotice(dependents))) return

  try {
    // Freeze the current title/image into collections that follow this link
    await detachDependentLinks([linkId], dependents)
    const listId = link?.link_lists?.id || link?.list_id
    const { error } = await supabase
      .from('link_items')
      .delete()
      .eq('id', linkId)
      .eq('list_id', listId)

    if (error) throw error

    allLinks = allLinks.filter(l => l.id !== linkId)
    renderLibrary()
  } catch (error) {
    console.error('Failed to delete link:', error)
    showToast('Failed to delete: ' + error.message, 'error')
  }
}

// ── Event Binding ──
function bindEvents() {
  // Search
  document.getElementById('link-search')?.addEventListener('input', (e) => {
    searchQuery = e.target.value
    displayLimit = PAGE_SIZE
    renderLibrary()
  })

  // Sort
  document.getElementById('sort-select')?.addEventListener('change', (e) => {
    sortMode = e.target.value
    renderLibrary()
  })

  // New link button
  document.getElementById('new-link-btn')?.addEventListener('click', openNewLinkModal)

  // Edit Modal
  document.getElementById('modal-close')?.addEventListener('click', closeModal)
  document.getElementById('modal-cancel')?.addEventListener('click', closeModal)
  document.getElementById('modal-save')?.addEventListener('click', saveLink)
  document.getElementById('link-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'link-modal') closeModal()
  })

  // Modal image upload
  document.getElementById('modal-upload-btn')?.addEventListener('click', () => {
    document.getElementById('modal-image-file')?.click()
  })
  document.getElementById('modal-image-file')?.addEventListener('change', handleModalImageUpload)

  // Modal browse media
  document.getElementById('modal-browse-btn')?.addEventListener('click', () => {
    openMediaLibrary((url) => {
      document.getElementById('modal-link-image').value = url
      updateModalImagePreview(url)
    })
  })

  // Add to Collection modal
  document.getElementById('atc-modal-close')?.addEventListener('click', closeAddToCollectionModal)
  document.getElementById('add-to-collection-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'add-to-collection-modal') closeAddToCollectionModal()
  })

  // Media Library modal
  document.getElementById('media-library-close')?.addEventListener('click', closeMediaLibrary)
  document.getElementById('media-library-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'media-library-modal') closeMediaLibrary()
  })

  // Close all modals on Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal()
      closeAddToCollectionModal()
      closeMediaLibrary()
    }
  })
}

// ── Helpers ──
function sortIcon(ascKey, descKey) {
  if (sortMode === ascKey) return '<i class="fas fa-sort-up sort-indicator"></i>'
  if (sortMode === descKey) return '<i class="fas fa-sort-down sort-indicator"></i>'
  return '<i class="fas fa-sort sort-indicator-inactive"></i>'
}

// ── Library Inline Tag Input ──
function openLibraryTagInput(btn, linkId) {
  document.querySelectorAll('.tag-input-wrapper').forEach(w => w.remove())

  const link = allLinks.find(l => l.id === linkId)
  if (!link) return

  const currentTags = link.tags || []
  const container = btn.closest('.lib-link-tags-col')

  createTagInput(container, allUserTags, currentTags, async (tag) => {
    link.tags = normalizeTags([...currentTags, tag])
    const { error } = await supabase
      .from('link_items')
      .update({ tags: link.tags, updated_at: new Date().toISOString() })
      .eq('id', linkId)

    if (error) {
      showToast('Failed to add tag: ' + error.message, 'error')
      return
    }
    if (!allUserTags.includes(tag)) { allUserTags.push(tag); allUserTags.sort(); invalidateTagCache() }
    renderLibrary()
  })

  container.querySelector('.tag-input')?.focus()
}


function truncateUrl(url) {
  try {
    const u = new URL(url)
    const path = u.pathname.length > 40 ? u.pathname.substring(0, 40) + '...' : u.pathname
    return u.hostname + path
  } catch {
    return url.length > 60 ? url.substring(0, 60) + '...' : url
  }
}

// ── Start ──
init()
