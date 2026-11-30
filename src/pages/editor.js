/**
 * Collection Editor Page
 * Loads a single collection and its links, renders editor UI
 */
import { requireAuth, signOut } from '../shared/auth.js'
import { supabase } from '../shared/supabase.js'
import { getParam, goToDashboard, navigate, getPublicUrl } from '../shared/router.js'
import { renderQRCodeTab as renderQRTab } from '../components/qr-code/qr-tab.js'
import { renderAnalyticsTab as renderAnalyticsModule } from '../components/analytics/analytics-tab.js'
import { resolveLibraryDefaults, hasCustomOverrides, getDisplayTitle, getDisplayImageUrl, getDisplayImagePosition, getDisplayImageScale, findDependentLinks, detachDependentLinks, dependentsNotice } from '../shared/link-utils.js'
import { initThemeToggle, toggleTheme, getCurrentTheme } from '../shared/theme-toggle.js'
import { compressAndUpload, listUserImages, LINK_IMAGE_SIZE } from '../shared/image-utils.js'
import { createAutoSaver, registerAutoSaver, flushAll } from '../shared/auto-save.js'
import { sanitizeSlugInput, slugFromField, withPreviousSlug } from '../shared/slug-utils.js'
import { showToast } from '../shared/toast.js'
import { intOr } from '../shared/utils.js'
import { escapeHtml, sanitizeLinkHref } from '../shared/security.js'
import { renderTagChips, normalizeTags, getAllUserTags, createTagInput, invalidateTagCache } from '../shared/tag-utils.js'

let user = null
let collection = null
let profile = null
let links = []
let selectedLinkId = null
let activeTab = 'details'
let allUserTags = []

// ── Auto-savers (initialized after collection loads) ──
let presentationSaver = null
let settingsSaver = null
let linkSaver = null
let themeSaver = null
let confirmedSlug = null // slug change the user confirmed in the settings dialog
let slugStartedEmpty = false // collection had no slug when the settings form was shown: save as typed

// ── Shared Constants ──
const CHEVRON_SVG = `<svg class="section-chevron" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clip-rule="evenodd" /></svg>`
const CHEVRON_SVG_COLLAPSED = `<svg class="section-chevron collapsed" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clip-rule="evenodd" /></svg>`

const DEFAULT_THEME = {
  backgroundType: 'solid',
  backgroundColor: '#ffffff',
  gradientText: '',
  backgroundImage: '',
  backgroundImageX: 50,
  backgroundImageY: 50,
  backgroundImageScale: 100,
  profileTextColor: '#1A2F5B',
  presentationTextColor: '#1A2F5B',
  buttonTextColor: '#000000',
  buttonBackgroundColor: '#1A2F5B',
  buttonStyle: 'soft',
  buttonBorderRadius: '8px',
  buttonPadding: '12px 24px',
  buttonFontSize: '16px',
  buttonFontWeight: '500',
  textFontSize: '18px',
  textFontWeight: '600',
  borderEnabled: true,
  borderType: 'gradient',
  borderStyle: 'thin',
  borderColor: '#1A2F5B',
  borderWidth: '1px',
  borderGradient: 'linear-gradient(186deg, #D54070 0%, #8F4469 20%, #CA5699 40%, #59B8DA 60%, #9AD0DD 80%, #73B44A 100%)',
}

// ── Shared Helpers ──
function showSaveSuccess(buttonId) {
  const btn = document.getElementById(buttonId)
  if (!btn) return
  const orig = btn.textContent
  btn.textContent = '✓ Saved'
  setTimeout(() => { btn.textContent = orig }, 1500)
}

function imageStyleAttrs(x = 50, y = 50, scale = 100) {
  const fit = scale < 100 ? 'contain' : 'cover'
  return `object-fit: ${fit}; object-position: ${x}% ${y}%; transform: scale(${scale / 100}); transform-origin: ${x}% ${y}%;`
}

function setupSectionToggle(container) {
  container.querySelectorAll('.section-header').forEach(header => {
    const content = document.getElementById(header.dataset.section)
    // Section headers are divs: make them reachable and operable from the keyboard too
    header.setAttribute('role', 'button')
    header.setAttribute('tabindex', '0')
    header.setAttribute('aria-controls', header.dataset.section)
    header.setAttribute('aria-expanded', String(!!content && !content.classList.contains('collapsed')))
    const toggle = () => {
      const chevron = header.querySelector('.section-chevron')
      if (content && chevron) {
        content.classList.toggle('collapsed')
        chevron.classList.toggle('collapsed')
        header.setAttribute('aria-expanded', String(!content.classList.contains('collapsed')))
      }
    }
    header.addEventListener('click', toggle)
    header.addEventListener('keydown', (e) => {
      if (e.target !== header) return
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() }
    })
  })
}

// ── Initialization ──
async function init() {
  user = await requireAuth()
  if (!user) return

  const collectionId = getParam('id')
  if (!collectionId) {
    goToDashboard()
    return
  }

  renderNav()
  await Promise.all([
    loadCollection(collectionId),
    loadProfile()
  ])

  if (!collection) {
    showToast('Collection not found', 'error')
    goToDashboard()
    return
  }

  await loadLinks()
  renderSidebar()

  // Load tags in background
  getAllUserTags(supabase, user.id).then(tags => { allUserTags = tags })
  renderTabContent()
  renderPreview()
  bindEvents()
  setupMobileUI()

  // ── Initialize auto-savers ──
  presentationSaver = createAutoSaver(async (presentationData) => {
    try {
      // previous_slugs is written by the settings saver; take its latest value at save time so a
      // presentation snapshot captured earlier can't erase old-address redirects
      const prevSlugs = collection.presentation_data?.previous_slugs
      if (prevSlugs) presentationData = { ...presentationData, previous_slugs: prevSlugs }
      const { error } = await supabase
        .from('link_lists')
        .update({ presentation_data: presentationData })
        .eq('id', collection.id)
      if (error) throw error
      renderSidebar()
      return true
    } catch (err) {
      console.error('Auto-save presentation failed:', err)
      return false
    }
  }, {
    statusSelector: '#presentation-save-status',
    // Copy form values into state now, while the form is on screen
    capture: () => {
      updatePresentationDataLive()
      return structuredClone(collection.presentation_data || {})
    },
  })

  settingsSaver = createAutoSaver(async ({ visibility, newPasskey, slug }) => {
    try {
      const updates = { visibility, slug }
      if (visibility === 'passkey' && newPasskey) {
        updates.passkey_hash = newPasskey
      } else if (visibility !== 'passkey') {
        updates.passkey_hash = null
      }
      // Remember the old slug so the old short URL (and printed QR codes) keep working
      const pdWithOld = withPreviousSlug(collection.presentation_data, collection.slug, slug)
      if (pdWithOld) updates.presentation_data = pdWithOld
      const { error } = await supabase
        .from('link_lists')
        .update(updates)
        .eq('id', collection.id)
      if (error) throw error
      if (pdWithOld) collection.presentation_data = { ...collection.presentation_data, previous_slugs: pdWithOld.previous_slugs }
      collection.visibility = visibility
      collection.slug = slug
      if (updates.passkey_hash !== undefined) collection._passkey = updates.passkey_hash
      renderSidebar()
      return true
    } catch (err) {
      console.error('Auto-save settings failed:', err)
      return false
    }
  }, {
    statusSelector: '#settings-save-status',
    capture: () => {
      const visibilityEl = document.getElementById('collection-visibility')
      if (!visibilityEl) return null // settings form not on screen: never fall back to defaults
      const newPasskey = document.getElementById('collection-passkey')?.value.trim()
      let visibility = visibilityEl.value || 'public'
      // "Passkey" with no code would save a collection that is still open to everyone: keep the
      // current visibility until a code is entered.
      const needsCode = visibility === 'passkey' && !newPasskey && !collection._passkey
      const hint = document.getElementById('passkey-hint')
      if (hint) hint.style.display = needsCode ? 'block' : 'none'
      if (needsCode) visibility = collection.visibility === 'passkey' ? 'public' : (collection.visibility || 'public')
      return {
        visibility,
        newPasskey,
        // A changed slug is only saved once confirmed (on blur), never by another setting's save
        slug: (() => {
          const typed = slugFromField(document.getElementById('collection-slug')?.value ?? '', collection.slug)
          return (slugStartedEmpty || typed === collection.slug || typed === confirmedSlug) ? typed : collection.slug
        })(),
      }
    },
  })

  linkSaver = createAutoSaver(async (snap) => {
    const { linkId, title, url, imageUrl, imgPosX, imgPosY, imgScale, hasSource, isCustomizing, usingDefaults, useLibraryDefaults, tags } = snap
    try {
      const link = links.find(l => l.id === linkId)
      if (!link) return true // deleted meanwhile; nothing to save

      const updates = {
        use_library_defaults: useLibraryDefaults,
      }
      // Normalize the address ("example.com" → "https://example.com"); while it's still being
      // typed / not a valid http(s) address, keep the last good URL rather than saving it.
      const safeUrl = sanitizeLinkHref(url)
      if (safeUrl) updates.url = safeUrl
      else if (!url) updates.url = ''
      // Always send the tag list when known, so removing the last tag is saved too
      if (Array.isArray(tags)) updates.tags = tags

      if (isCustomizing && !hasSource) {
        updates.custom_overrides = {
          title: title,
          image_url: imageUrl || null,
          image_position: { x: imgPosX, y: imgPosY },
          image_scale: imgScale,
        }
      } else if (!usingDefaults) {
        updates.title = title
        updates.image_url = imageUrl || null
        updates.image_position = { x: imgPosX, y: imgPosY }
        updates.image_scale = imgScale
        updates.custom_overrides = null
      }

      const { error } = await supabase
        .from('link_items')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('id', linkId)
      if (error) throw error
      Object.assign(link, updates)
      renderLinksList()
      renderPreview()
      return true
    } catch (err) {
      console.error('Auto-save link failed:', err)
      return false
    }
  }, {
    statusSelector: '#link-save-status',
    // Snapshot the form now, tied to the link it belongs to. If the user switches to another
    // link before the debounce fires, the pending edit is saved first instead of being lost.
    capture: () => {
      const linkId = selectedLinkId
      const urlEl = document.getElementById('link-url')
      if (!linkId || !urlEl) return null
      const link = links.find(l => l.id === linkId)
      if (!link) return null
      const hasSource = !!link.source_link_id
      const usingDefaults = hasSource && !!link.use_library_defaults
      return {
        linkId,
        title: document.getElementById('link-title')?.value.trim(),
        url: urlEl.value.trim(),
        imageUrl: document.getElementById('link-image')?.value.trim(),
        imgPosX: usingDefaults ? (link.image_position?.x ?? 50) : (intOr(document.getElementById('link-img-pos-x')?.value, 50)),
        imgPosY: usingDefaults ? (link.image_position?.y ?? 50) : (intOr(document.getElementById('link-img-pos-y')?.value, 50)),
        imgScale: usingDefaults ? (link.image_scale ?? 100) : (intOr(document.getElementById('link-img-scale')?.value, 100)),
        hasSource,
        isCustomizing: hasSource ? !link.use_library_defaults : hasCustomOverrides(link),
        usingDefaults,
        useLibraryDefaults: !!link.use_library_defaults,
        tags: link.tags ? [...link.tags] : link.tags,
      }
    },
    keyOf: (snap) => snap.linkId,
  })

  themeSaver = createAutoSaver(async (formTheme) => {
    try {
      const newTheme = { ...collection.theme, ...formTheme }
      const { error } = await supabase
        .from('link_lists')
        .update({ theme: newTheme })
        .eq('id', collection.id)
      if (error) throw error
      collection.theme = newTheme
      // the uploaded/picked background is now part of the saved theme; keeping it "pending"
      // forced the Image type back on every later render (reverting gradient/solid choices)
      if (collection._pendingBgImage && newTheme.backgroundImage === collection._pendingBgImage) collection._pendingBgImage = null
      renderPreview()
      return true
    } catch (err) {
      console.error('Auto-save theme failed:', err)
      return false
    }
  }, {
    statusSelector: '#theme-save-status',
    // Theme form not on screen: skip rather than save getThemeFromForm()'s defaults
    capture: () => (document.getElementById('theme-btn-bg') ? getThemeFromForm() : null),
  })

  registerAutoSaver(presentationSaver)
  registerAutoSaver(settingsSaver)
  registerAutoSaver(linkSaver)
  registerAutoSaver(themeSaver)

  // Flush all pending auto-saves before leaving the page
  window.addEventListener('beforeunload', () => { flushAll() })

  // Store last-edited collection for "Back to" breadcrumb on other pages
  sessionStorage.setItem('academiqr-last-collection', JSON.stringify({
    id: collection.id,
    title: collection.presentation_data?.title || 'Untitled Collection',
  }))

}

// ── Nav ──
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
        <a href="/src/pages/library.html" class="nav-link"><i class="fas fa-link"></i> Link Library</a>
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

// ── Load Collection ──
async function loadCollection(id) {
  try {
    const { data, error } = await supabase
      .from('link_lists')
      .select('*')
      .eq('id', id)
      .eq('owner_id', user.id)
      .single()

    if (error) throw error
    collection = data
    // The passkey lives in link_list_secrets (owner-only) once migrations/server_side_passkeys.sql
    // has run; before that it's still in passkey_hash
    try {
      const { data: secret } = await supabase.from('link_list_secrets').select('passkey').eq('list_id', id).maybeSingle()
      collection._passkey = secret?.passkey || collection.passkey_hash || null
    } catch { collection._passkey = collection.passkey_hash || null }
  } catch (error) {
    console.error('Failed to load collection:', error)
    collection = null
  }
}

// ── Load Links ──
async function loadLinks() {
  if (!collection) return

  try {
    const { data, error } = await supabase
      .from('link_items')
      .select('*, source_link_id, use_library_defaults')
      .eq('list_id', collection.id)
      .order('order_index', { ascending: true })

    if (error) throw error

    links = data || []

    // Sort by order_index, fallback to created_at
    links.sort((a, b) => {
      const orderA = a.order_index ?? Infinity
      const orderB = b.order_index ?? Infinity
      if (orderA !== orderB) return orderA - orderB
      return new Date(a.created_at || 0) - new Date(b.created_at || 0)
    })

    // Resolve library defaults for linked links
    await resolveLibraryDefaults(links)
  } catch (error) {
    console.error('Failed to load links:', error)
    links = []
  }
}

// ── Load Profile ──
async function loadProfile() {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('display_name, username, profile_photo, profile_photo_position, social_order, social_website, social_email, social_instagram, social_facebook, social_twitter, social_linkedin, social_youtube, social_tiktok, social_snapchat, social_google_scholar, social_orcid, social_researchgate')
      .eq('id', user.id)
      .single()

    if (error) throw error
    profile = data
  } catch (error) {
    console.error('Failed to load profile:', error)
    profile = {}
  }
}

// ── Render Sidebar ──
function renderSidebar() {
  const pd = collection.presentation_data || {}
  const title = pd.title || 'Untitled Collection'
  document.getElementById('collection-title').textContent = title

  const meta = document.getElementById('collection-meta')
  if (meta) {
    const conference = pd.conference || ''
    meta.innerHTML = `
      ${conference ? `<span class="meta-item"><i class="fas fa-building"></i> ${escapeHtml(conference)}</span>` : ''}
      <span class="meta-item"><i class="fas fa-list"></i> ${links.length} link${links.length !== 1 ? 's' : ''}</span>
    `
  }

  renderLinksList()
}

function renderLinksList() {
  const container = document.getElementById('links-list')
  if (!container) return

  if (links.length === 0) {
    container.innerHTML = `
      <div class="empty-links">
        <i class="fas fa-link"></i>
        <p>No links yet. Add your first link!</p>
      </div>
    `
    return
  }

  container.innerHTML = links.map((link, index) => {
    const isSelected = link.id === selectedLinkId
    const isActive = link.is_active !== false

    return `
      <div class="link-item ${isSelected ? 'selected' : ''} ${!isActive ? 'inactive' : ''}"
           data-link-id="${link.id}" data-index="${index}"
           tabindex="0" role="listitem" aria-describedby="links-keyboard-help" ${isSelected ? 'aria-current="true"' : ''}
           aria-label="${escapeHtml(`${getDisplayTitle(link) || 'Untitled Link'} — link ${index + 1} of ${links.length}${isActive ? '' : ', hidden'}`)}">
        <div class="link-drag-handle" title="Drag to reorder (or Alt+↑ / Alt+↓)" aria-hidden="true">
          <i class="fas fa-grip-vertical"></i>
        </div>
        ${getDisplayImageUrl(link) ? `
          <div class="link-thumb">
            <img src="${escapeHtml(getDisplayImageUrl(link))}" alt="" loading="lazy"
                 style="${imageStyleAttrs(getDisplayImagePosition(link).x, getDisplayImagePosition(link).y, getDisplayImageScale(link))}"
                 onerror="this.parentElement.innerHTML='<i class=\\'fas fa-image\\'></i>'">
          </div>
        ` : `
          <div class="link-thumb link-thumb-empty">
            <i class="fas fa-link"></i>
          </div>
        `}
        <div class="link-info">
          <div class="link-title">${escapeHtml(getDisplayTitle(link) || 'Untitled Link')}${link.use_library_defaults && link.source_link_id ? ' <i class="fas fa-link" style="font-size:0.6rem; opacity:0.5;" title="Using library version"></i>' : ''}</div>
          <div class="link-url">${escapeHtml(truncateUrl(link.url || ''))}</div>
        </div>
        <div class="link-actions">
          <button class="btn-icon link-toggle" data-link-id="${link.id}" title="${isActive ? 'Active' : 'Inactive'}"
                  aria-label="${escapeHtml(`Show “${getDisplayTitle(link) || 'Untitled Link'}” on the public page`)}" aria-pressed="${isActive}">
            <i class="fas ${isActive ? 'fa-toggle-on' : 'fa-toggle-off'}" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    `
  }).join('')

  container.setAttribute('role', 'list')
  container.setAttribute('aria-label', 'Links in this collection')
  ensureLinksKeyboardHelp(container)

  const selectItem = (item) => {
    linkSaver?.flush() // pending edits were captured for the previous link; save them now
    selectedLinkId = item.dataset.linkId
    renderLinksList()
    renderTabContent()
    scrollToLinkEditor()
  }

  // Bind link item clicks — select link
  container.querySelectorAll('.link-item').forEach(item => {
    item.addEventListener('click', (e) => {
      if (e.target.closest('.link-toggle') || e.target.closest('.link-drag-handle')) return
      selectItem(item)
    })
    // Keyboard: Enter/Space edit, ↑/↓ move focus, Alt+↑/↓ reorder (drag-and-drop was the only way)
    item.addEventListener('keydown', (e) => {
      if (e.target !== item) return // keys inside the toggle button
      const index = parseInt(item.dataset.index, 10)
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        selectItem(item)
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
        e.preventDefault()
        const to = index + (e.key === 'ArrowUp' ? -1 : 1)
        if (to < 0 || to >= links.length) return
        moveLink(index, to, { focus: true })
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const next = container.querySelector(`.link-item[data-index="${index + (e.key === 'ArrowUp' ? -1 : 1)}"]`)
        next?.focus()
      }
    })
  })

  // Bind toggle buttons
  container.querySelectorAll('.link-toggle').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleLinkActive(btn.dataset.linkId)
    })
  })

  // Initialize drag and drop
  initDragAndDrop()
}

function scrollToLinkEditor() {
  setTimeout(() => {
    const section = document.getElementById('link-editor-section')
    if (section) {
      section.style.display = 'block' // ensure it's open
      section.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, 50)
}

// ── Tab Content ──
function renderTabContent() {
  const content = document.getElementById('tab-content')
  if (!content) return

  switch (activeTab) {
    case 'details': renderDetailsTab(content); break
    case 'appearance': renderAppearanceTab(content); break
    case 'qr-code': renderQRCodeTab(content); break
    case 'analytics': renderAnalyticsTab(content); break
  }
  // Screen-reader heading for the active tab, so the tab's section <h3>s nest under h1 > h2
  const tabNames = { details: 'Collection details', appearance: 'Appearance', 'qr-code': 'QR code', analytics: 'Analytics' }
  content.insertAdjacentHTML('afterbegin', `<h2 class="sr-only">${tabNames[activeTab] || ''}</h2>`)
}

function renderDetailsTab(container) {
  const pd = collection.presentation_data || {}
  const chevronSvg = CHEVRON_SVG

  // Visibility
  const visibility = collection.visibility || 'public'
  const hasPasskey = !!collection._passkey

  // Presentation Information section (always shown)
  let html = `
    <!-- ═══ PRESENTATION INFORMATION ═══ -->
    <div class="section">
      <div class="section-header" data-section="presentation-section">
        <h3>Presentation Information <span id="presentation-save-status" class="auto-save-status"></span></h3>
        ${chevronSvg}
      </div>
      <div class="section-content" id="presentation-section">
        <div class="form-group">
          <label for="info-title">Title</label>
          <input type="text" id="info-title" value="${escapeHtml(pd.title || '')}" placeholder="Presentation title" maxlength="200">
        </div>
        <div class="form-group">
          <label for="info-conference">Conference / Event</label>
          <input type="text" id="info-conference" value="${escapeHtml(pd.conference || '')}" placeholder="Conference name" maxlength="200">
        </div>
        <div class="form-group">
          <label for="info-location">Location</label>
          <input type="text" id="info-location" value="${escapeHtml(pd.location || '')}" placeholder="City, State / Country" maxlength="200">
        </div>
        <div class="form-group">
          <label for="info-date">Date</label>
          <input type="date" id="info-date" value="${pd.date || ''}">
        </div>
        <div class="form-group" style="display:flex; gap:24px;">
          <label class="checkbox-label">
            <input type="checkbox" id="display-title" ${pd.displayTitle !== false ? 'checked' : ''}>
            <span>Show title</span>
          </label>
          <label class="checkbox-label">
            <input type="checkbox" id="display-conference" ${pd.displayConference !== false ? 'checked' : ''}>
            <span>Show conference</span>
          </label>
        </div>
      </div>
    </div>

    <!-- ═══ TAGS ═══ -->
    <div class="section">
      <div class="section-header" data-section="tags-section">
        <h3>Tags</h3>
        ${chevronSvg}
      </div>
      <div class="section-content" id="tags-section">
        <div class="form-group">
          <div class="editor-tags-container">
            ${renderTagChips(pd.tags || [], { removable: true })}
          </div>
          <div id="editor-tag-input-container"></div>
        </div>
      </div>
    </div>

    <!-- ═══ COLLECTION SETTINGS ═══ -->
    <div class="section">
      <div class="section-header" data-section="settings-section">
        <h3>Collection Settings <span id="settings-save-status" class="auto-save-status"></span></h3>
        ${CHEVRON_SVG_COLLAPSED}
      </div>
      <div class="section-content collapsed" id="settings-section">
        <div class="form-group">
          <label for="collection-slug">Collection URL Slug</label>
          <div class="slug-input-row">
            <span class="slug-prefix">${profile?.username ? `academiqr.com/u/${escapeHtml(profile.username)}/` : 'slug: '}</span>
            <input type="text" id="collection-slug" value="${escapeHtml(collection.slug || '')}" placeholder="my-collection" maxlength="60">
          </div>
          <p id="slug-status" style="font-size:0.75rem; margin-top:4px; min-height:1.2em; color:var(--text-muted);"></p>
        </div>
        <div class="form-group">
          <label>Public Link</label>
          <div style="display:flex; align-items:center; gap:8px; background:#f8fafc; padding:10px 14px; border-radius:8px; border:1px solid #e2e8f0;">
            <i class="fas fa-link" style="color:var(--text-muted); font-size:0.75rem;"></i>
            <span id="public-link-preview" style="color:#64748b; font-size:0.8rem; word-break:break-all;">${profile?.username && collection.slug ? `academiqr.com/u/${escapeHtml(profile.username)}/${escapeHtml(collection.slug)}` : `academiqr.com/public.html?collection=${collection.id.substring(0, 8)}...`}</span>
            <button type="button" class="btn-ghost btn-sm" id="copy-link-btn" title="Copy link" style="margin-left:auto;"><i class="fas fa-copy"></i></button>
          </div>
        </div>
        <div class="form-group">
          <label for="collection-visibility">Visibility</label>
          <select id="collection-visibility" class="form-select">
            <option value="public" ${visibility === 'public' ? 'selected' : ''}>Public — Anyone with the link</option>
            <option value="private" ${visibility === 'private' ? 'selected' : ''}>Private — Only you</option>
            <option value="passkey" ${hasPasskey || visibility === 'passkey' ? 'selected' : ''}>Passkey — Requires a code</option>
          </select>
        </div>
        <div class="form-group" id="passkey-group" style="display:${hasPasskey || visibility === 'passkey' ? 'block' : 'none'}">
          <label for="collection-passkey">Passkey</label>
          <input type="text" id="collection-passkey" value="${escapeHtml(collection._passkey || '')}" placeholder="Enter passkey" autocomplete="off">
          <p id="passkey-hint" class="field-hint" role="alert" style="display:${visibility === 'passkey' && !hasPasskey ? 'block' : 'none'}; color:#b45309;">
            Enter a passkey — until you do, the collection stays open to anyone with the link.
          </p>
        </div>
      </div>
    </div>
  `

  // Link editor section (shown when a link is selected)
  if (selectedLinkId) {
    const link = links.find(l => l.id === selectedLinkId)
    if (link) {
      // Determine display values based on library defaults or custom overrides
      const hasSource = !!link.source_link_id
      const hasCustom = hasCustomOverrides(link)
      // "isCustomizing" = user chose per-collection customization
      // For source links: !use_library_defaults means customizing
      // For non-source links: presence of custom_overrides means customizing
      const isCustomizing = hasSource ? !link.use_library_defaults : hasCustom
      // "usingDefaults" = syncing from a source link (read-only title/image)
      const usingDefaults = hasSource && link.use_library_defaults

      // For editing: show the link's own values when customizing, resolved when using defaults
      const editTitle = isCustomizing && hasCustom
        ? (link.custom_overrides.title ?? link.title ?? '')
        : (link.title || '')
      const editImageUrl = isCustomizing && hasCustom
        ? (link.custom_overrides.image_url ?? link.image_url ?? '')
        : (link.image_url || '')
      const displayTitle = getDisplayTitle(link) || ''
      const displayImageUrl = getDisplayImageUrl(link) || ''

      const imgPos = usingDefaults
        ? (getDisplayImagePosition(link))
        : isCustomizing && hasCustom && link.custom_overrides.image_position
          ? link.custom_overrides.image_position
          : (link.image_position || link.imagePosition || { x: 50, y: 50 })
      const imgScale = usingDefaults
        ? getDisplayImageScale(link)
        : isCustomizing && hasCustom && link.custom_overrides.image_scale != null
          ? link.custom_overrides.image_scale
          : (link.image_scale ?? link.imageScale ?? 100)

      const currentImageUrl = usingDefaults ? displayImageUrl : editImageUrl

      html += `
    <!-- ═══ EDIT LINK ═══ -->
    <div class="section">
      <div class="section-header" data-section="link-editor-section">
        <h3>Edit Link <span id="link-save-status" class="auto-save-status"></span></h3>
        ${chevronSvg}
      </div>
      <div class="section-content" id="link-editor-section">
        <div class="link-editor">
          <div class="link-editor-header" style="margin-bottom:12px;">
            <span style="font-size:0.875rem; color:#64748b;">Editing: <strong>${escapeHtml(displayTitle || 'Untitled')}</strong></span>
            <button class="btn-danger btn-sm" id="delete-link-btn" data-link-id="${link.id}">
              <i class="fas fa-trash"></i> Delete
            </button>
          </div>

          <!-- Library / Customize toggle (all links) -->
          <div class="link-source-toggle">
            <div class="source-toggle-options">
              <label class="source-toggle-option ${!isCustomizing ? 'active' : ''}">
                <input type="radio" name="link-source-mode" value="library" ${!isCustomizing ? 'checked' : ''}>
                <i class="fas fa-book"></i> Use Library Version
              </label>
              <label class="source-toggle-option ${isCustomizing ? 'active' : ''}">
                <input type="radio" name="link-source-mode" value="custom" ${isCustomizing ? 'checked' : ''}>
                <i class="fas fa-pen"></i> Customize for This Collection
              </label>
            </div>
            ${!isCustomizing ? `
              <p class="source-toggle-hint"><i class="fas fa-info-circle"></i> ${hasSource
                ? 'Title and image sync with the library version. Changes in the library will appear here automatically.'
                : 'Editing title or image here will also update in your Link Library.'}</p>
            ` : `
              <p class="source-toggle-hint"><i class="fas fa-info-circle"></i> This link has custom title/image for this collection only.</p>
            `}
          </div>

          <div class="form-group">
            <label for="link-title">Title</label>
            <input type="text" id="link-title" value="${escapeHtml(usingDefaults ? displayTitle : editTitle)}" placeholder="Link title" ${usingDefaults ? 'disabled' : ''}>
          </div>

          <div class="form-group">
            <label for="link-url">URL</label>
            <input type="url" id="link-url" value="${escapeHtml(link.url || '')}" placeholder="https://...">
          </div>

          <div class="form-group">
            <label for="link-image">Image URL</label>
            <div class="image-input-row">
              <input type="text" id="link-image" value="${escapeHtml(currentImageUrl || '')}" placeholder="Image URL or upload" ${usingDefaults ? 'disabled' : ''}>
              <button class="btn-secondary" id="upload-image-btn" ${usingDefaults ? 'disabled' : ''}><i class="fas fa-upload"></i> Upload</button>
              <button class="btn-secondary" id="browse-media-btn" ${usingDefaults ? 'disabled' : ''}><i class="fas fa-images"></i> Browse</button>
              <input type="file" id="link-image-file" accept="image/*" style="display:none;">
            </div>
            <div id="link-image-controls">${linkImageControlsHtml(link)}</div>
          </div>

          <div class="form-group">
            <label>Tags</label>
            <div id="link-tags-display" style="display:flex; flex-wrap:wrap; gap:4px; margin-bottom:6px;">
              ${renderTagChips(link.tags || [], { removable: true })}
            </div>
            <div id="link-tag-input-container"></div>
          </div>

          ${isCustomizing ? `
          <div class="form-actions">
              <button class="btn-secondary" id="save-as-library-btn" title="Create a new library link with this custom title/image">
                <i class="fas fa-plus"></i> Save as New Library Link
              </button>
          </div>
          ` : ''}
        </div>
      </div>
    </div>
      `
    }
  } else {
    html += `
    <div style="text-align:center; padding:24px; color:var(--text-muted);">
      <i class="fas fa-mouse-pointer" style="font-size:1.5rem; opacity:0.3; margin-bottom:8px; display:block;"></i>
      <p style="font-size:0.875rem;">Select a link in the sidebar to edit it</p>
    </div>
    `
  }

  container.innerHTML = html

  // ── Bind Presentation Info events ──
  // Live-update preview and trigger auto-save when presentation fields change
  ;['info-title', 'info-conference', 'info-location', 'info-date'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', () => {
      updatePresentationDataLive()
      renderPreview()
      presentationSaver.trigger()
    })
  })
  ;['display-title', 'display-conference'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
      updatePresentationDataLive()
      renderPreview()
      presentationSaver.trigger()
    })
  })

  // ── Bind Tags events ──
  const tagsContainer = container.querySelector('.editor-tags-container')
  const tagInputContainer = document.getElementById('editor-tag-input-container')
  if (tagInputContainer) {
    createTagInput(tagInputContainer, () => allUserTags, () => (collection.presentation_data || {}).tags || [], async (tag) => {
      const pd = collection.presentation_data || {}
      pd.tags = normalizeTags([...(pd.tags || []), tag])
      collection.presentation_data = pd
      if (!allUserTags.includes(tag)) { allUserTags.push(tag); allUserTags.sort(); invalidateTagCache() }
      presentationSaver.trigger()
      // Re-render tags chips
      if (tagsContainer) tagsContainer.innerHTML = renderTagChips(pd.tags, { removable: true })
      bindTagRemoveButtons(tagsContainer)
    })
  }
  bindTagRemoveButtons(tagsContainer)

  // ── Bind Collection Settings events ──
  document.getElementById('copy-link-btn')?.addEventListener('click', copyCollectionLink)

  // Slug input — live URL preview + sanitize + warning + auto-save with confirmation
  let originalSlug = collection.slug || ''
  slugStartedEmpty = !originalSlug
  document.getElementById('collection-slug')?.addEventListener('input', (e) => {
    const val = sanitizeSlugInput(e.target.value)
    if (e.target.value !== val) e.target.value = val
    const preview = document.getElementById('public-link-preview')
    const status = document.getElementById('slug-status')
    if (preview && profile?.username && val) {
      preview.textContent = `academiqr.com/u/${profile.username}/${val}`
    } else if (preview && val) {
      preview.textContent = `academiqr.com/public.html?collection=${collection.id.substring(0, 8)}...`
    }
    // Show warning if changing an existing slug
    if (status && originalSlug && val !== originalSlug) {
      status.innerHTML = '<span style="color:#b45309;"><i class="fas fa-info-circle"></i> The current address will keep working and send visitors (and printed QR codes) here. Download a fresh QR code when you can.</span>'
    } else if (status) {
      status.textContent = ''
    }
    // Auto-save slug: confirm if changing an existing slug
    if (originalSlug && val !== originalSlug) {
      // Don't auto-save slug changes until user blurs (handled below)
    } else {
      settingsSaver.trigger()
    }
  })
  // On blur, if slug changed from original, confirm before saving
  document.getElementById('collection-slug')?.addEventListener('blur', async () => {
    const val = slugFromField(document.getElementById('collection-slug')?.value ?? '', originalSlug)
    if (originalSlug && val !== originalSlug && val) {
      // Two collections at the same address would both stop opening
      const taken = await slugTakenByAnotherCollection(val)
      const confirmed = !taken && confirm(
        slugChangeMessage(originalSlug, val)
      )
      if (taken) showToast(`You already have a collection at …/${val}. Choose a different address.`, 'warning')
      if (confirmed) {
        confirmedSlug = val
        originalSlug = val
        settingsSaver.trigger()
      } else {
        document.getElementById('collection-slug').value = originalSlug
        const preview = document.getElementById('public-link-preview')
        if (preview && profile?.username && originalSlug) {
          preview.textContent = `academiqr.com/u/${profile.username}/${originalSlug}`
        }
        const status = document.getElementById('slug-status')
        if (status) status.textContent = ''
      }
    }
  })
  document.getElementById('collection-visibility')?.addEventListener('change', (e) => {
    const pg = document.getElementById('passkey-group')
    if (pg) pg.style.display = e.target.value === 'passkey' ? 'block' : 'none'
    settingsSaver.trigger()
  })
  document.getElementById('collection-passkey')?.addEventListener('input', () => {
    settingsSaver.trigger()
  })

  // ── Bind Link Editor events ──
  if (selectedLinkId) {
    const linkId = selectedLinkId
    document.getElementById('delete-link-btn')?.addEventListener('click', () => deleteLink(linkId))

    // Auto-save link fields on input/change
    // Show the normalized address once the field is left (and flag ones that can't be used)
    document.getElementById('link-url')?.addEventListener('change', (e) => {
      const raw = e.target.value.trim()
      if (!raw) return
      const safe = sanitizeLinkHref(raw)
      if (safe && safe !== raw) { e.target.value = safe; linkSaver.trigger() }
      else if (!safe) showToast("That doesn't look like a web address. Use something like https://example.com (or mailto:you@uni.edu / tel:+1…)", 'warning')
    })
    ;['link-title', 'link-url', 'link-image'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', () => {
        linkSaver.trigger()
      })
    })
    document.getElementById('link-title')?.addEventListener('input', (e) => {
      const label = document.querySelector('.link-editor-header strong')
      if (label) label.textContent = e.target.value.trim() || 'Untitled'
    })

    // Link tags
    const linkTagsDisplay = document.getElementById('link-tags-display')
    const linkTagInputContainer = document.getElementById('link-tag-input-container')
    if (linkTagInputContainer) {
      const link = links.find(l => l.id === linkId)
      if (link) {
        createTagInput(linkTagInputContainer, () => allUserTags, () => link.tags || [], async (tag) => {
          link.tags = normalizeTags([...(link.tags || []), tag])
          if (linkTagsDisplay) {
            linkTagsDisplay.innerHTML = renderTagChips(link.tags, { removable: true })
            bindLinkTagRemoveButtons(linkTagsDisplay, link)
          }
          if (!allUserTags.includes(tag)) { allUserTags.push(tag); allUserTags.sort(); invalidateTagCache() }
          linkSaver.trigger()
        })
        bindLinkTagRemoveButtons(linkTagsDisplay, link)
      }
    }

    // Library/Custom toggle for ALL links
    document.querySelectorAll('input[name="link-source-mode"]').forEach(radio => {
      radio.addEventListener('change', (e) => {
        const link = links.find(l => l.id === linkId)
        if (!link) return

        const wantLibrary = e.target.value === 'library'

        if (link.source_link_id) {
          // Source-linked: toggle use_library_defaults
          link.use_library_defaults = wantLibrary
        } else {
          // Direct link: toggle custom_overrides
          if (wantLibrary) {
            // Revert to library version — clear overrides
            link.custom_overrides = null
          } else {
            // Customize — copy current values into overrides
            link.custom_overrides = {
              title: link.title || '',
              image_url: link.image_url || null,
              image_position: link.image_position || { x: 50, y: 50 },
              image_scale: link.image_scale ?? 100,
            }
          }
        }

        renderTabContent()
        renderLinksList()
        renderPreview()
        linkSaver.trigger() // persist the mode change (previously only saved with a later edit)
      })
    })

    // Save as new library link
    document.getElementById('save-as-library-btn')?.addEventListener('click', () => saveAsNewLibraryLink(linkId))

    // Link image upload via file
    document.getElementById('upload-image-btn')?.addEventListener('click', () => {
      document.getElementById('link-image-file')?.click()
    })
    document.getElementById('link-image-file')?.addEventListener('change', handleLinkImageUpload)

    // Browse media library for link image
    document.getElementById('browse-media-btn')?.addEventListener('click', () => {
      openMediaLibrary((url) => {
        const imageInput = document.getElementById('link-image')
        if (imageInput) imageInput.value = url
        const link = links.find(l => l.id === linkId)
        if (link) {
          if (hasCustomOverrides(link)) {
            link.custom_overrides.image_url = url
          } else {
            link.image_url = url
          }
          renderPreview()
          renderLinksList()
          renderTabContent()
          linkSaver.trigger()
        }
      })
    })

    // Link image URL manual input
    document.getElementById('link-image')?.addEventListener('input', () => {
      const url = document.getElementById('link-image')?.value.trim()
      const link = links.find(l => l.id === linkId)
      if (link) {
        if (hasCustomOverrides(link)) {
          link.custom_overrides.image_url = url || null
        } else {
          link.image_url = url || null
        }
        renderPreview()
        renderLinksList()
        linkSaver.trigger()
      }
    })

    // Show/refresh the preview + sliders once a typed or pasted URL is committed
    document.getElementById('link-image')?.addEventListener('change', refreshLinkImageControls)

    // Link image position sliders
    bindLinkImageSliders()
  }

  setupSectionToggle(container)
}

// ── Presentation Data Helpers ──
function updatePresentationDataLive() {
  const pd = collection.presentation_data || {}
  // Only copy fields that are on screen; a missing field must not wipe the saved value
  const val = (id) => document.getElementById(id)?.value
  const chk = (id) => document.getElementById(id)?.checked
  if (val('info-title') !== undefined) pd.title = val('info-title')
  if (val('info-conference') !== undefined) pd.conference = val('info-conference')
  if (val('info-location') !== undefined) pd.location = val('info-location')
  if (val('info-date') !== undefined) pd.date = val('info-date')
  if (chk('display-title') !== undefined) pd.displayTitle = chk('display-title')
  if (chk('display-conference') !== undefined) pd.displayConference = chk('display-conference')
  collection.presentation_data = pd
}

async function savePresentationData() {
  updatePresentationDataLive()
  try {
    const { error } = await supabase
      .from('link_lists')
      .update({ presentation_data: collection.presentation_data })
      .eq('id', collection.id)

    if (error) throw error

    renderSidebar()
    renderPreview()

    showSaveSuccess('save-presentation-btn')
  } catch (error) {
    console.error('Failed to save presentation data:', error)
    showToast('Failed to save: ' + error.message, 'error')
  }
}

async function slugTakenByAnotherCollection(slug) {
  try {
    const { data } = await supabase.from('link_lists').select('id')
      .eq('owner_id', user.id).eq('slug', slug).neq('id', collection.id).limit(1)
    return !!data?.length
  } catch { return false }
}

function slugChangeMessage(oldSlug, newSlug) {
  const base = `academiqr.com/u/${profile?.username || 'you'}/`
  return 'Change this collection\'s web address?\n\n' +
    `Old: ${base}${oldSlug}\n` +
    `New: ${base}${newSlug}\n\n` +
    'The old address will keep working: visitors and printed QR codes are sent to the new one.\n' +
    'Download a fresh QR code when you can.'
}

async function saveCollectionSettings() {
  const visibility = document.getElementById('collection-visibility')?.value || 'public'
  const newPasskey = document.getElementById('collection-passkey')?.value.trim()
  const slug = slugFromField(document.getElementById('collection-slug')?.value ?? '', collection.slug)

  // Warn if slug is being changed
  if (slug !== collection.slug && slug && await slugTakenByAnotherCollection(slug)) {
    showToast(`You already have a collection at …/${slug}. Choose a different address.`, 'warning')
    return
  }
  if (slug !== collection.slug && collection.slug) {
    const confirmed = confirm(
      slugChangeMessage(collection.slug, slug)
    )
    if (!confirmed) return
  }

  if (visibility === 'passkey' && !newPasskey && !collection._passkey) {
    showToast('Enter a passkey to protect this collection.', 'warning')
    return
  }

  try {
    const updates = { visibility, slug }

    // Only update passkey if a new one was entered
    if (visibility === 'passkey' && newPasskey) {
      updates.passkey_hash = newPasskey // In production, hash this
    } else if (visibility !== 'passkey') {
      updates.passkey_hash = null
    }
    const pdWithOld = withPreviousSlug(collection.presentation_data, collection.slug, slug)
    if (pdWithOld) updates.presentation_data = pdWithOld

    const { error } = await supabase
      .from('link_lists')
      .update(updates)
      .eq('id', collection.id)

    if (error) throw error
    if (pdWithOld) collection.presentation_data = { ...collection.presentation_data, previous_slugs: pdWithOld.previous_slugs }

    collection.visibility = visibility
    collection.slug = slug
    if (updates.passkey_hash !== undefined) collection._passkey = updates.passkey_hash

    renderSidebar()

    showSaveSuccess('save-settings-btn')
  } catch (error) {
    console.error('Failed to save settings:', error)
    showToast('Failed to save: ' + error.message, 'error')
  }
}

function copyCollectionLink() {
  const link = getPublicUrl(user.id, collection.id, {
    username: profile?.username,
    slug: collection.slug,
  })
  navigator.clipboard.writeText(link).then(() => {
    const btn = document.getElementById('copy-link-btn')
    if (btn) {
      btn.innerHTML = '<i class="fas fa-check"></i>'
      setTimeout(() => { btn.innerHTML = '<i class="fas fa-copy"></i>' }, 1500)
    }
  }).catch(() => {
    // Fallback for older browsers
    prompt('Copy this link:', link)
  })
}

// ── Link Image Upload (base64, matching v0.6.7) ──
async function handleLinkImageUpload(e) {
  const file = e.target.files?.[0]
  if (!file) return

  // No size limit — image is compressed before upload

  const uploadBtn = document.getElementById('upload-image-btn')
  const originalHtml = uploadBtn?.innerHTML
  try {
    // Show loading state
    if (uploadBtn) {
      uploadBtn.disabled = true
      uploadBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Uploading...'
    }

    // Compress and upload to Supabase Storage
    const publicUrl = await compressAndUpload(file, 'links', user.id, LINK_IMAGE_SIZE)

    const imageInput = document.getElementById('link-image')
    if (imageInput) imageInput.value = publicUrl

    // Update in memory and re-render
    const link = links.find(l => l.id === selectedLinkId)
    if (link) {
      if (hasCustomOverrides(link)) {
        link.custom_overrides.image_url = publicUrl
      } else {
        link.image_url = publicUrl
      }
      renderPreview()
      renderLinksList()
      linkSaver.trigger()
      refreshLinkImageControls()
    }
  } catch (error) {
    console.error('Image upload failed:', error)
    showToast('Image upload failed: ' + error.message, 'error')
  } finally {
    if (uploadBtn) {
      uploadBtn.disabled = false
      uploadBtn.innerHTML = originalHtml
    }
  }
}

/**
 * Image preview + position/scale sliders for the selected link, from its current state.
 * Re-rendered on its own (refreshLinkImageControls) when the image changes, so a first
 * upload immediately shows the preview and sliders without rebuilding the whole form.
 */
function linkImageControlsHtml(link) {
  const hasSource = !!link.source_link_id
  const hasCustom = hasCustomOverrides(link)
  const isCustomizing = hasSource ? !link.use_library_defaults : hasCustom
  const usingDefaults = hasSource && link.use_library_defaults
  const imageUrl = usingDefaults
    ? (getDisplayImageUrl(link) || '')
    : (isCustomizing && hasCustom ? (link.custom_overrides.image_url ?? link.image_url ?? '') : (link.image_url || ''))
  if (!imageUrl) return ''
  const imgPos = usingDefaults
    ? getDisplayImagePosition(link)
    : isCustomizing && hasCustom && link.custom_overrides.image_position
      ? link.custom_overrides.image_position
      : (link.image_position || link.imagePosition || { x: 50, y: 50 })
  const imgScale = usingDefaults
    ? getDisplayImageScale(link)
    : isCustomizing && hasCustom && link.custom_overrides.image_scale != null
      ? link.custom_overrides.image_scale
      : (link.image_scale ?? link.imageScale ?? 100)
  return `
              <div class="image-preview" style="margin-top:12px;">
                <img src="${escapeHtml(imageUrl)}" alt="Preview"
                     style="${imageStyleAttrs(imgPos.x, imgPos.y, imgScale)}"
                     onerror="this.style.display='none'">
              </div>
              ${!usingDefaults ? `
              <div class="form-group" style="margin-top:8px;">
                <label for="link-img-pos-x">Image Position X</label>
                <input type="range" id="link-img-pos-x" min="0" max="100" value="${imgPos.x ?? 50}" class="range-input">
              </div>
              <div class="form-group">
                <label for="link-img-pos-y">Image Position Y</label>
                <input type="range" id="link-img-pos-y" min="0" max="100" value="${imgPos.y ?? 50}" class="range-input">
              </div>
              <div class="form-group">
                <label for="link-img-scale">Image Scale</label>
                <input type="range" id="link-img-scale" min="50" max="300" value="${imgScale}" class="range-input">
              </div>
              ` : ''}`
}

function bindLinkImageSliders() {
  ;['link-img-pos-x', 'link-img-pos-y', 'link-img-scale'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', () => {
      updateLinkImagePreview()
      linkSaver.trigger()
    })
  })
}

/** Redraw just the image preview + sliders (after upload / browse / URL change). */
function refreshLinkImageControls() {
  const wrap = document.getElementById('link-image-controls')
  const link = links.find(l => l.id === selectedLinkId)
  if (!wrap || !link) return
  wrap.innerHTML = linkImageControlsHtml(link)
  bindLinkImageSliders()
}

function updateLinkImagePreview() {
  const link = links.find(l => l.id === selectedLinkId)
  if (!link) return

  const x = intOr(document.getElementById('link-img-pos-x')?.value, 50)
  const y = intOr(document.getElementById('link-img-pos-y')?.value, 50)
  const scale = intOr(document.getElementById('link-img-scale')?.value, 100)

  // Update in memory — respect custom overrides mode
  if (hasCustomOverrides(link)) {
    link.custom_overrides.image_position = { x, y }
    link.custom_overrides.image_scale = scale
  } else {
    link.image_position = { x, y }
    link.image_scale = scale
  }

  // Update the inline preview (square crop — matches phone preview transform)
  const previewImg = document.querySelector('.image-preview img')
  if (previewImg) {
    previewImg.style.cssText = imageStyleAttrs(x, y, scale)
  }

  renderPreview()
}

// Normalize v0.6.7 theme keys to consistent naming
function normalizeTheme(raw) {
  // Handle null/undefined/empty — return brand defaults for new collections
  if (!raw || (typeof raw === 'object' && Object.keys(raw).length === 0)) return { ...DEFAULT_THEME }

  // Handle string-encoded JSON (v0.6.7 edge case)
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { return normalizeTheme(null) }
  }

  // v0.6.7 compatibility: map old key names
  // v0.6.7 uses "gradientBorderEnabled" for border toggle, "textColor" for combined text color,
  // "background" for CSS background shorthand, "presentationColor" / "profileColor" as aliases
  // v0.6.7 uses "borderGradientText" for gradient CSS (not "borderGradient")
  // Border enabled: v0.6.7 uses "gradientBorderEnabled", v1.0 uses "borderEnabled"
  // Use truthiness check (not strict ===) to handle edge cases from JSONB
  const borderOn = raw.borderEnabled !== undefined ? !!raw.borderEnabled : raw.gradientBorderEnabled !== undefined ? !!raw.gradientBorderEnabled : true

  // Resolve text color — for collections migrated from v0.6.7, textColor is the canonical field
  // v1.0 may have saved stale profileTextColor/presentationTextColor during buggy intermediate saves
  // Use textColor (v0.6.7 canonical) as highest priority if it exists
  const resolvedTextColor = [
    raw.textColor, raw.presentationTextColor, raw.profileTextColor,
    raw.presentationColor, raw.profileColor
  ].find(c => typeof c === 'string' && c.length > 0) || '#1A2F5B'

  const normalized = {
    backgroundType: raw.backgroundType || 'solid',
    backgroundColor: raw.backgroundColor || '#ffffff',
    gradientText: raw.gradientText || '',
    backgroundImage: raw.backgroundImage || '',
    backgroundImageX: raw.backgroundImageX ?? raw.imagePositionX ?? 50,
    backgroundImageY: raw.backgroundImageY ?? raw.imagePositionY ?? 50,
    backgroundImageScale: raw.backgroundImageScale ?? raw.imageScale ?? 100,
    profileTextColor: resolvedTextColor,
    presentationTextColor: resolvedTextColor,
    buttonTextColor: raw.buttonTextColor || '#000000',
    buttonBackgroundColor: raw.buttonBackgroundColor || raw.buttonBgColor || '#1A2F5B',
    buttonStyle: raw.buttonStyle || 'soft',
    buttonBorderRadius: raw.buttonBorderRadius || raw.borderRadius || '8px',
    buttonPadding: raw.buttonPadding || '12px 24px',
    buttonFontSize: raw.buttonFontSize || '16px',
    buttonFontWeight: raw.buttonFontWeight || '500',
    textFontSize: raw.textFontSize || '18px',
    textFontWeight: raw.textFontWeight || '600',
    // v0.6.7 uses "gradientBorderEnabled" for the border toggle
    borderEnabled: borderOn,
    borderType: raw.borderType || 'solid',
    // v0.6.7 may save borderStyle as CSS value ('solid') from computedStyle — normalize
    // 'thin' 3px / 'fill' 8px (shown as Medium) / 'thick' 12px
    borderStyle: ['thin', 'fill', 'thick'].includes(raw.borderStyle) ? raw.borderStyle : 'fill',
    borderColor: raw.borderColor || '#1A2F5B',
    borderWidth: raw.borderWidth || '1px',
    // v0.6.7 saves gradient as "borderGradientText", v1.0 uses "borderGradient"
    borderGradient: raw.borderGradient || raw.borderGradientText || '',
    borderGradientAngle: raw.borderGradientAngle || '',
  }


  return normalized
}

const COLOR_PRESETS = ['#ffffff', '#e5e7eb', '#9ca3af', '#1f2937', '#000000', '#1A2F5B']
const GRADIENT_PRESETS = [
  'linear-gradient(45deg, #ff6b6b, #4ecdc4)',
  'linear-gradient(135deg, #1A2F5B, #3B5B8F)',
  'linear-gradient(43deg, #D54070 0%, #8F4469 20%, #CA5699 40%, #59B8DA 60%, #9AD0DD 80%, #73B44A 100%)'
]

function colorPresetsHtml(selectedColor) {
  return `<div class="color-presets">${COLOR_PRESETS.map(c =>
    `<button type="button" class="color-preset ${c === selectedColor ? 'active' : ''}" data-color="${c}" style="background:${c};${c === '#ffffff' ? 'border:1px solid #e5e7eb;' : ''}" title="${c}"></button>`
  ).join('')}</div>`
}

function renderAppearanceTab(container) {
  // Include a just-uploaded / picked background that hasn't finished saving yet, so its
  // thumbnail and Remove button appear straight away (not only after a reload).
  const nt = normalizeTheme(collection._pendingBgImage
    ? { ...collection.theme, backgroundImage: collection._pendingBgImage, backgroundType: 'image' }
    : collection.theme)

  const bgType = nt.backgroundType
  const bgColor = nt.backgroundColor
  const gradientText = nt.gradientText || 'linear-gradient(45deg, #ff6b6b 0%, #4ecdc4 100%)'
  const profileTextColor = nt.profileTextColor
  const presentationTextColor = nt.presentationTextColor
  const buttonTextColor = nt.buttonTextColor
  const buttonBgColor = nt.buttonBackgroundColor
  const buttonStyle = nt.buttonStyle
  const borderEnabled = nt.borderEnabled
  const borderType = nt.borderType
  const borderStyle = nt.borderStyle
  const borderColor = nt.borderColor
  const borderWidth = nt.borderWidth
  const borderRadius = nt.buttonBorderRadius
  const borderGradient = nt.borderGradient

  const chevronSvg = CHEVRON_SVG

  container.innerHTML = `
    <div class="appearance-editor">
      <!-- ═══ BACKGROUND ═══ -->
      <div class="section">
        <div class="section-header" data-section="background-section">
          <h3>Background <span id="theme-save-status" class="auto-save-status"></span></h3>
          ${chevronSvg}
        </div>
        <div class="section-content" id="background-section">
          <div class="form-group">
            <div class="radio-group">
              <label class="radio-label"><input type="radio" name="bg-type" value="solid" ${bgType === 'solid' ? 'checked' : ''}> Solid Color</label>
              <label class="radio-label"><input type="radio" name="bg-type" value="gradient" ${bgType === 'gradient' ? 'checked' : ''}> Gradient</label>
              <label class="radio-label"><input type="radio" name="bg-type" value="image" ${bgType === 'image' ? 'checked' : ''}> Image</label>
            </div>
          </div>

          <!-- Solid Color -->
          <div id="bg-solid-group" style="display:${bgType === 'solid' ? 'block' : 'none'}">
            <div class="form-group">
              <div class="color-input-row">
                <input type="color" id="theme-bg-color" value="${bgColor}" aria-label="Background color">
                <input type="text" id="theme-bg-color-text" value="${bgColor}" class="color-text" aria-label="Background color (hex)">
              </div>
              ${colorPresetsHtml(bgColor)}
            </div>
          </div>

          <!-- Gradient -->
          <div id="bg-gradient-group" style="display:${bgType === 'gradient' ? 'block' : 'none'}">
            <div class="form-group">
              <label>Gradient CSS</label>
              <textarea id="theme-gradient" class="gradient-textarea" rows="2" placeholder="linear-gradient(...)">${escapeHtml(gradientText)}</textarea>
              <div class="gradient-preview" id="gradient-preview" style="background: ${gradientText};"></div>
            </div>
            <div class="form-group">
              <label>Presets</label>
              <div class="gradient-presets">
                ${GRADIENT_PRESETS.map((g, i) => `
                  <button type="button" class="gradient-preset" data-gradient="${escapeHtml(g)}" style="background: ${g};" title="Preset ${i + 1}"></button>
                `).join('')}
              </div>
            </div>
          </div>

          <!-- Image -->
          <div id="bg-image-group" style="display:${bgType === 'image' ? 'block' : 'none'}">
            <div class="form-group">
              <label>Background Image</label>
              <div class="image-upload-row">
                <button type="button" class="btn-save-compact" id="bg-upload-btn"><i class="fas fa-folder-open"></i> Choose File</button>
                <button type="button" class="btn-save-compact" id="bg-browse-media-btn"><i class="fas fa-images"></i> Browse Library</button>
                <input type="file" id="bg-image-file" accept="image/*" style="display:none">
              </div>
              ${nt.backgroundImage && nt.backgroundType === 'image' ? `
                <div class="bg-image-preview" style="background-image: url('${escapeHtml(nt.backgroundImage)}');"></div>
                <button type="button" class="btn-ghost btn-sm" id="bg-image-remove"><i class="fas fa-times"></i> Remove</button>
              ` : ''}
            </div>
            <div class="form-group">
              <label>Position X</label>
              <input type="range" id="bg-pos-x" min="0" max="100" value="${nt.backgroundImageX}" class="range-input">
            </div>
            <div class="form-group">
              <label>Position Y</label>
              <input type="range" id="bg-pos-y" min="0" max="100" value="${nt.backgroundImageY}" class="range-input">
            </div>
            <div class="form-group">
              <label>Scale</label>
              <input type="range" id="bg-pos-scale" min="50" max="200" value="${nt.backgroundImageScale}" class="range-input">
            </div>
          </div>
        </div>
      </div>

      <!-- ═══ TEXT & BUTTONS ═══ -->
      <div class="section">
        <div class="section-header" data-section="text-buttons-section">
          <h3>Text & Buttons</h3>
          ${chevronSvg}
        </div>
        <div class="section-content" id="text-buttons-section">
          <div class="form-group">
            <label>Profile and Presentation Information Text Color</label>
            <div class="color-input-row">
              <input type="color" id="theme-presentation-text" value="${presentationTextColor}" aria-label="Text color">
              <input type="text" id="theme-presentation-text-val" value="${presentationTextColor}" class="color-text" aria-label="Text color (hex)">
            </div>
            ${colorPresetsHtml(presentationTextColor)}
          </div>
          <div class="form-group">
            <label>Button Text Color</label>
            <div class="color-input-row">
              <input type="color" id="theme-btn-text" value="${buttonTextColor}" aria-label="Button text color">
              <input type="text" id="theme-btn-text-val" value="${buttonTextColor}" class="color-text" aria-label="Button text color (hex)">
            </div>
            ${colorPresetsHtml(buttonTextColor)}
          </div>
          <div class="form-group">
            <label>Button Style</label>
            <select id="theme-button-style" class="form-select" aria-label="Button style">
              <option value="soft" ${buttonStyle === 'soft' ? 'selected' : ''}>Soft Glass</option>
              <option value="solid" ${buttonStyle === 'solid' ? 'selected' : ''}>Solid</option>
              <option value="outline" ${buttonStyle === 'outline' ? 'selected' : ''}>Outline</option>
            </select>
          </div>
          <div class="form-group" id="btn-bg-group" style="display:${buttonStyle === 'solid' ? 'block' : 'none'}">
            <label>Button Background Color</label>
            <div class="color-input-row">
              <input type="color" id="theme-btn-bg" value="${buttonBgColor}">
              <input type="text" id="theme-btn-bg-val" value="${buttonBgColor}" class="color-text">
            </div>
            ${colorPresetsHtml(buttonBgColor)}
          </div>
        </div>
      </div>

      <!-- ═══ BORDER EFFECTS ═══ -->
      <div class="section">
        <div class="section-header" data-section="border-effects-section">
          <h3>Border Effects</h3>
          ${chevronSvg}
        </div>
        <div class="section-content" id="border-effects-section">
          <div class="form-group">
            <label class="checkbox-label">
              <input type="checkbox" id="theme-border-enabled" ${borderEnabled ? 'checked' : ''}>
              <span>Enable Custom Border</span>
            </label>
          </div>
          <div id="border-options" style="display:${borderEnabled ? 'block' : 'none'}">
            <div class="form-group">
              <label>Border Type</label>
              <div class="radio-group">
                <label class="radio-label"><input type="radio" name="border-type" value="solid" ${borderType === 'solid' ? 'checked' : ''}> Solid Color</label>
                <label class="radio-label"><input type="radio" name="border-type" value="gradient" ${borderType === 'gradient' ? 'checked' : ''}> Gradient</label>
              </div>
            </div>
            <div class="form-group">
              <label id="border-style-label">Border Width</label>
              <div class="radio-group" role="radiogroup" aria-labelledby="border-style-label">
                <label class="radio-label"><input type="radio" name="border-style" value="thin" ${borderStyle === 'thin' ? 'checked' : ''}> Thin</label>
                <label class="radio-label"><input type="radio" name="border-style" value="fill" ${borderStyle === 'fill' ? 'checked' : ''}> Medium</label>
                <label class="radio-label"><input type="radio" name="border-style" value="thick" ${borderStyle === 'thick' ? 'checked' : ''}> Thick</label>
              </div>
            </div>

            <!-- Solid border color -->
            <div id="border-solid-group" style="display:${borderType === 'solid' ? 'block' : 'none'}">
              <div class="form-group">
                <label>Border Color</label>
                <div class="color-input-row">
                  <input type="color" id="theme-border-color" value="${borderColor}">
                  <input type="text" id="theme-border-color-val" value="${borderColor}" class="color-text">
                </div>
                ${colorPresetsHtml(borderColor)}
              </div>
            </div>

            <!-- Gradient border -->
            <div id="border-gradient-group" style="display:${borderType === 'gradient' ? 'block' : 'none'}">
              <div class="form-group">
                <label>Border Gradient CSS</label>
                <textarea id="theme-border-gradient" class="gradient-textarea" rows="2" placeholder="linear-gradient(...)">${escapeHtml(borderGradient)}</textarea>
                <div class="gradient-preview" id="border-gradient-preview" style="background: ${borderGradient || 'linear-gradient(45deg, #1A2F5B, #3B5B8F)'};"></div>
              </div>
              <div class="form-group">
                <label>Presets</label>
                <div class="gradient-presets">
                  ${GRADIENT_PRESETS.map((g, i) => `
                    <button type="button" class="border-gradient-preset" data-gradient="${escapeHtml(g)}" style="background: ${g};" title="Preset ${i + 1}"></button>
                  `).join('')}
                </div>
              </div>
            </div>

          </div>
        </div>
      </div>

      <!-- ═══ THEME MANAGEMENT ═══ -->
      <div class="section">
        <div class="section-header" data-section="theme-management-section">
          <h3>Theme Management</h3>
          ${CHEVRON_SVG_COLLAPSED}
        </div>
        <div class="section-content collapsed" id="theme-management-section">
          <div class="form-group">
            <label>New Theme</label>
            <div style="display:flex; gap:8px;">
              <input type="text" id="theme-name" placeholder="Enter theme name" maxlength="100" style="flex:1;">
              <button type="button" class="btn-save-compact" id="save-new-theme-btn">Save Theme</button>
            </div>
          </div>
          <div class="form-group">
            <label>Saved Themes</label>
            <div id="saved-themes-list">
              <p style="color:var(--text-muted); font-size:0.875rem;">Loading...</p>
            </div>
          </div>
        </div>
      </div>

    </div>
  `

  // ── Sync color pickers with text inputs ──
  const colorPairs = [
    ['theme-bg-color', 'theme-bg-color-text'],
    ['theme-presentation-text', 'theme-presentation-text-val'],
    ['theme-btn-bg', 'theme-btn-bg-val'],
    ['theme-btn-text', 'theme-btn-text-val'],
    ['theme-border-color', 'theme-border-color-val']
  ]
  colorPairs.forEach(([picker, text]) => {
    document.getElementById(picker)?.addEventListener('input', (e) => {
      const t = document.getElementById(text)
      if (t) t.value = e.target.value
      livePreviewTheme()
    })
    document.getElementById(text)?.addEventListener('input', (e) => {
      const p = document.getElementById(picker)
      if (p && /^#[0-9a-fA-F]{6}$/.test(e.target.value)) p.value = e.target.value
      livePreviewTheme()
    })
  })

  // ── Color preset buttons ──
  // #tab-content outlives each render, so bind this delegated listener only once (it used to be
  // added on every render, and one click then ran the preview + save several times)
  if (!container.dataset.colorPresetsBound) container.addEventListener('click', (e) => {
    const preset = e.target.closest('.color-preset')
    if (!preset) return
    const color = preset.dataset.color
    const row = preset.closest('.form-group')
    const picker = row?.querySelector('input[type="color"]')
    const text = row?.querySelector('.color-text')
    if (picker) picker.value = color
    if (text) text.value = color
    // Update active state
    row?.querySelectorAll('.color-preset').forEach(p => p.classList.remove('active'))
    preset.classList.add('active')
    livePreviewTheme()
  })
  container.dataset.colorPresetsBound = '1'

  // ── Gradient preset buttons ──
  container.querySelectorAll('.gradient-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      const textarea = document.getElementById('theme-gradient')
      const preview = document.getElementById('gradient-preview')
      if (textarea) textarea.value = btn.dataset.gradient
      if (preview) preview.style.background = btn.dataset.gradient
      livePreviewTheme()
    })
  })
  container.querySelectorAll('.border-gradient-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      const textarea = document.getElementById('theme-border-gradient')
      const preview = document.getElementById('border-gradient-preview')
      if (textarea) textarea.value = btn.dataset.gradient
      if (preview) preview.style.background = btn.dataset.gradient
      livePreviewTheme()
    })
  })

  // ── Background type radio toggle ──
  container.querySelectorAll('input[name="bg-type"]').forEach(radio => {
    radio.addEventListener('change', (e) => {
      document.getElementById('bg-solid-group').style.display = e.target.value === 'solid' ? 'block' : 'none'
      document.getElementById('bg-gradient-group').style.display = e.target.value === 'gradient' ? 'block' : 'none'
      document.getElementById('bg-image-group').style.display = e.target.value === 'image' ? 'block' : 'none'
      livePreviewTheme()
    })
  })

  // ── Button style — show/hide bg color ──
  document.getElementById('theme-button-style')?.addEventListener('change', (e) => {
    const bgGroup = document.getElementById('btn-bg-group')
    if (bgGroup) bgGroup.style.display = e.target.value === 'solid' ? 'block' : 'none'
    livePreviewTheme()
  })

  // ── Border enable toggle ──
  document.getElementById('theme-border-enabled')?.addEventListener('change', (e) => {
    const opts = document.getElementById('border-options')
    if (opts) opts.style.display = e.target.checked ? 'block' : 'none'
    livePreviewTheme()
  })

  // ── Border type radio toggle ──
  container.querySelectorAll('input[name="border-type"]').forEach(radio => {
    radio.addEventListener('change', (e) => {
      document.getElementById('border-solid-group').style.display = e.target.value === 'solid' ? 'block' : 'none'
      document.getElementById('border-gradient-group').style.display = e.target.value === 'gradient' ? 'block' : 'none'
      livePreviewTheme()
    })
  })

  // ── Gradient textarea live preview ──
  document.getElementById('theme-gradient')?.addEventListener('input', (e) => {
    const preview = document.getElementById('gradient-preview')
    if (preview) preview.style.background = e.target.value
    livePreviewTheme()
  })
  document.getElementById('theme-border-gradient')?.addEventListener('input', (e) => {
    const preview = document.getElementById('border-gradient-preview')
    if (preview) preview.style.background = e.target.value
    livePreviewTheme()
  })

  // ── Image position sliders ──
  ;['bg-pos-x', 'bg-pos-y', 'bg-pos-scale'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', livePreviewTheme)
  })

  // ── Background image upload ──
  document.getElementById('bg-upload-btn')?.addEventListener('click', () => {
    document.getElementById('bg-image-file')?.click()
  })
  document.getElementById('bg-image-file')?.addEventListener('change', handleBgImageUpload)

  // Browse media library for background image
  document.getElementById('bg-browse-media-btn')?.addEventListener('click', () => {
    openMediaLibrary((url) => {
      collection._pendingBgImage = url
      livePreviewTheme()
      renderAppearanceTab(document.getElementById('tab-content'))
    })
  })

  // Remove background image
  document.getElementById('bg-image-remove')?.addEventListener('click', () => {
    collection._pendingBgImage = null
    if (collection.theme) { collection.theme.backgroundImage = ''; collection.theme.backgroundType = 'solid' }
    // Switch to solid background type
    const solidRadio = document.querySelector('input[name="bg-type"][value="solid"]')
    if (solidRadio) solidRadio.checked = true
    livePreviewTheme()
    renderAppearanceTab(document.getElementById('tab-content'))
  })

  // ── All other live-updating fields ──
  ;['theme-button-style'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', livePreviewTheme)
  })
  container.querySelectorAll('input[name="border-style"]').forEach(r => {
    r.addEventListener('change', livePreviewTheme)
  })

  setupSectionToggle(container)

  document.getElementById('save-new-theme-btn')?.addEventListener('click', saveNamedTheme)

  // Load saved themes
  loadSavedThemes()
}

async function handleBgImageUpload(e) {
  const file = e.target.files?.[0]
  if (!file) return

  const uploadBtn = document.getElementById('bg-upload-btn')
  const originalHtml = uploadBtn?.innerHTML
  try {
    if (uploadBtn) {
      uploadBtn.disabled = true
      uploadBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Uploading...'
    }

    const publicUrl = await compressAndUpload(file, 'backgrounds', user.id, { maxWidth: 1920, maxHeight: 1920 })

    collection._pendingBgImage = publicUrl
    livePreviewTheme()
    renderAppearanceTab(document.getElementById('tab-content'))
  } catch (error) {
    console.error('Background image upload failed:', error)
    showToast('Background image upload failed: ' + error.message, 'error')
  } finally {
    if (uploadBtn) {
      uploadBtn.disabled = false
      uploadBtn.innerHTML = originalHtml
    }
  }
}

function livePreviewTheme() {
  const formTheme = getThemeFromForm()
  const mergedTheme = { ...collection.theme, ...formTheme }
  if (collection._pendingBgImage) {
    mergedTheme.backgroundImage = collection._pendingBgImage
  }
  renderPreview(mergedTheme)
  if (themeSaver) themeSaver.trigger()
}

function renderQRCodeTab(container) {
  renderQRTab(container, collection, user, { username: profile?.username })
}

function renderAnalyticsTab(container) {
  renderAnalyticsModule(container, collection, user)
}

// ── Live Preview ──
// The phone frame shows the real public page (public.html?preview=1) in an iframe, laid out at
// a real phone width and scaled to fit, so the preview matches what visitors see exactly.
// Each call sends the current, unsaved state (optionally with a theme being previewed).
let previewFrame = null
let previewReady = false
let previewPending = null

function renderPreview(themeOverride) {
  const host = document.getElementById('phone-preview')
  if (!host) return
  if (!previewFrame || !host.contains(previewFrame)) {
    host.innerHTML = '<div class="phone-screen"><iframe class="phone-frame" src="/public.html?preview=1" title="Live preview of your public page"></iframe></div>'
    previewFrame = host.querySelector('iframe')
    previewReady = false
  }
  previewPending = {
    type: 'academiqr-preview',
    collection: { ...collection, theme: themeOverride || collection.theme },
    links: links.filter(l => l.is_active !== false),
    profile: profile || {},
  }
  if (previewReady) previewFrame.contentWindow.postMessage(previewPending, location.origin)
  // Full-screen phone preview (mobile "eye" button), if open
  if (mobilePreviewFrame?.isConnected && mobilePreviewReady) mobilePreviewFrame.contentWindow.postMessage(previewPending, location.origin)
}

let mobilePreviewFrame = null
let mobilePreviewReady = false

window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.data?.type !== 'academiqr-preview-ready') return
  if (previewFrame && e.source === previewFrame.contentWindow) {
    previewReady = true
    if (previewPending) previewFrame.contentWindow.postMessage(previewPending, location.origin)
  } else if (mobilePreviewFrame && e.source === mobilePreviewFrame.contentWindow) {
    mobilePreviewReady = true
    if (!previewPending) renderPreview()
    mobilePreviewFrame.contentWindow.postMessage(previewPending, location.origin)
  }
})

function formatDate(dateStr) {
  try {
    const d = new Date(dateStr + 'T00:00:00')
    return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  } catch {
    return dateStr
  }
}

// ── Data Actions ──

async function saveLink(linkId) {
  const link = links.find(l => l.id === linkId)
  if (!link) return

  const title = document.getElementById('link-title')?.value.trim()
  const rawUrl = document.getElementById('link-url')?.value.trim()
  const url = sanitizeLinkHref(rawUrl)
  if (rawUrl && !url) { showToast("That doesn't look like a web address. Use something like https://example.com (or mailto:you@uni.edu / tel:+1…)", 'warning'); return }
  const imageUrl = document.getElementById('link-image')?.value.trim()

  // Determine which mode this link is in
  const hasSource = !!link.source_link_id
  const hasCustom = hasCustomOverrides(link)
  const isCustomizing = hasSource ? !link.use_library_defaults : hasCustom
  const usingDefaults = hasSource && link.use_library_defaults

  const imgPosX = usingDefaults ? (link.image_position?.x ?? 50) : (intOr(document.getElementById('link-img-pos-x')?.value, 50))
  const imgPosY = usingDefaults ? (link.image_position?.y ?? 50) : (intOr(document.getElementById('link-img-pos-y')?.value, 50))
  const imgScale = usingDefaults ? (link.image_scale ?? 100) : (intOr(document.getElementById('link-img-scale')?.value, 100))

  try {
    const updates = {
      url,
      use_library_defaults: !!link.use_library_defaults,
    }

    if (isCustomizing && !hasSource) {
      // Non-source link with per-collection overrides → save to custom_overrides JSONB
      updates.custom_overrides = {
        title: title,
        image_url: imageUrl || null,
        image_position: { x: imgPosX, y: imgPosY },
        image_scale: imgScale,
      }
      // Don't touch the top-level title/image_url (that's the library version)
    } else if (!usingDefaults) {
      // Source link in custom mode, OR non-source link in library mode → save to top-level columns
      updates.title = title
      updates.image_url = imageUrl || null
      updates.image_position = { x: imgPosX, y: imgPosY }
      updates.image_scale = imgScale
      updates.custom_overrides = null // clear any prior overrides
    }
    // If usingDefaults (source link in sync mode), don't update title/image at all

    const { error } = await supabase
      .from('link_items')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', linkId)

    if (error) throw error

    Object.assign(link, updates)

    renderLinksList()
    renderPreview()

    showSaveSuccess('save-link-btn')
  } catch (error) {
    console.error('Failed to save link:', error)
    showToast('Failed to save: ' + error.message, 'error')
  }
}

// ── Save as New Library Link ──
// Creates a new link_items row with the customized title/image as canonical values
async function saveAsNewLibraryLink(linkId) {
  const link = links.find(l => l.id === linkId)
  if (!link) return

  // Get current form values (the customized version)
  const title = document.getElementById('link-title')?.value.trim()
  const rawUrl = document.getElementById('link-url')?.value.trim()
  const url = sanitizeLinkHref(rawUrl)
  if (rawUrl && !url) { showToast("That doesn't look like a web address. Use something like https://example.com (or mailto:you@uni.edu / tel:+1…)", 'warning'); return }
  const imageUrl = document.getElementById('link-image')?.value.trim()
  const imgPosX = intOr(document.getElementById('link-img-pos-x')?.value, 50)
  const imgPosY = intOr(document.getElementById('link-img-pos-y')?.value, 50)
  const imgScale = intOr(document.getElementById('link-img-scale')?.value, 100)

  if (!title) { showToast('Please enter a title.', 'warning'); return }
  if (!url) { showToast('Please enter a URL.', 'warning'); return }

  try {
    // Turn THIS link into its own library link with the customized title/image (it used to insert
    // a second row, so the collection showed the link twice). Other collections can then add it
    // from the library; the original library link is left untouched.
    linkSaver?.cancel() // a pending auto-save would write the old customization back
    // If this is itself a library link others follow, freeze their current look first so
    // rewriting its title/image here doesn't change those collections.
    if (!link.source_link_id) await detachDependentLinks([link.id])
    const updates = {
      title,
      url,
      image_url: imageUrl || null,
      image_position: { x: imgPosX, y: imgPosY },
      image_scale: imgScale,
      source_link_id: null,
      use_library_defaults: false,
      custom_overrides: null,
      updated_at: new Date().toISOString(),
    }
    const { error } = await supabase.from('link_items').update(updates).eq('id', link.id)
    if (error) throw error

    Object.assign(link, updates)
    delete link._resolved_title
    delete link._resolved_image_url
    delete link._resolved_image_position
    delete link._resolved_image_scale
    renderLinksList()
    renderTabContent()
    renderPreview()
    renderSidebar()
    showToast('Saved as a new library link.', 'success')
  } catch (error) {
    console.error('Failed to create library link:', error)
    showToast('Failed to create link: ' + error.message, 'error')
  }
}

async function deleteLink(linkId) {
  const link = links.find(l => l.id === linkId)
  if (!link) return
  let dependents = []
  try { dependents = await findDependentLinks([linkId]) } catch (err) { console.warn('Dependent lookup failed:', err); showToast("Couldn't check which other collections use these links, so nothing was deleted. Please try again.", 'error'); return }
  if (!confirm(`Delete "${getDisplayTitle(link) || 'this link'}"?` + dependentsNotice(dependents))) return

  try {
    // Freeze the current title/image into collections that follow this link
    await detachDependentLinks([linkId], dependents)
    const { error } = await supabase.from('link_items').delete().eq('id', linkId).eq('list_id', collection.id)
    if (error) throw error

    if (selectedLinkId === linkId) linkSaver?.cancel()
    links = links.filter(l => l.id !== linkId)
    selectedLinkId = null
    renderLinksList()
    renderTabContent()
    renderPreview()
    renderSidebar()
  } catch (error) {
    console.error('Failed to delete link:', error)
    showToast('Failed to delete: ' + error.message, 'error')
  }
}

async function toggleLinkActive(linkId) {
  const link = links.find(l => l.id === linkId)
  if (!link) return

  const newActive = link.is_active === false

  try {
    const { error } = await supabase
      .from('link_items')
      .update({ is_active: newActive })
      .eq('id', linkId)

    if (error) throw error
    link.is_active = newActive
    renderLinksList()
    renderPreview()
  } catch (error) {
    console.error('Failed to toggle link:', error)
    showToast("Couldn't change the link's visibility: " + (error.message || 'please try again'), 'error')
  }
}

// ── Add New Link (Modal) ──
function openNewLinkModal() {
  const modal = document.getElementById('new-link-modal')
  if (!modal) return
  document.getElementById('new-link-title').value = ''
  document.getElementById('new-link-url').value = ''
  document.getElementById('new-link-image').value = ''
  modal.style.display = 'flex'
  document.getElementById('new-link-title').focus()
}

function closeNewLinkModal() {
  const modal = document.getElementById('new-link-modal')
  if (modal) modal.style.display = 'none'
}

async function saveNewLink() {
  const title = document.getElementById('new-link-title')?.value.trim()
  const rawUrl = document.getElementById('new-link-url')?.value.trim()
  const url = sanitizeLinkHref(rawUrl)
  const imageUrl = document.getElementById('new-link-image')?.value.trim()

  if (!title) { showToast('Please enter a title.', 'warning'); return }
  if (!rawUrl) { showToast('Please enter a URL.', 'warning'); return }
  if (!url) { showToast("That doesn't look like a web address. Use something like https://example.com (or mailto:you@uni.edu / tel:+1…)", 'warning'); return }

  try {
    const maxOrder = links.reduce((max, l) => Math.max(max, l.order_index || 0), 0)

    const { data, error } = await supabase
      .from('link_items')
      .insert({
        list_id: collection.id,
        title, url,
        image_url: imageUrl || null,
        order_index: maxOrder + 100,
        is_active: true
      })
      .select()
      .single()

    if (error) throw error

    links.push(data)
    linkSaver?.flush()
    selectedLinkId = data.id
    closeNewLinkModal()
    renderLinksList()
    renderTabContent()
    renderPreview()
    renderSidebar()
  } catch (error) {
    console.error('Failed to add link:', error)
    showToast('Failed to add link: ' + error.message, 'error')
  }
}

// ── Add Existing Link (from other collections) ──
let allUserLinks = []

async function openExistingLinkModal() {
  const modal = document.getElementById('existing-link-modal')
  if (!modal) return
  modal.style.display = 'flex'

  const list = document.getElementById('existing-links-list')
  if (list) list.innerHTML = '<p class="existing-link-empty">Loading...</p>'

  try {
    const { data, error } = await supabase
      .from('link_items')
      .select('*, link_lists!inner(id, slug, presentation_data, owner_id)')
      .eq('link_lists.owner_id', user.id)
      .neq('list_id', collection.id)
      .order('created_at', { ascending: false })

    if (error) throw error
    allUserLinks = data || []
    renderExistingLinks('')
  } catch (error) {
    console.error('Failed to load links:', error)
    if (list) list.innerHTML = '<p class="existing-link-empty">Failed to load links.</p>'
  }
}

function renderExistingLinks(query) {
  const list = document.getElementById('existing-links-list')
  if (!list) return

  const q = query.toLowerCase()
  const filtered = q
    ? allUserLinks.filter(l =>
        (l.title || '').toLowerCase().includes(q) ||
        (l.url || '').toLowerCase().includes(q))
    : allUserLinks

  if (filtered.length === 0) {
    list.innerHTML = `<p class="existing-link-empty">${q ? 'No matches found.' : 'No links in other collections.'}</p>`
    return
  }

  list.innerHTML = filtered.map(link => {
    const collName = link.link_lists?.presentation_data?.title || link.link_lists?.slug || ''
    return `
      <div class="existing-link-item" data-link-id="${link.id}">
        <div class="link-thumb">
          ${link.image_url
            ? `<img src="${escapeHtml(link.image_url)}" alt="" onerror="this.parentElement.innerHTML='<i class=\\'fas fa-link\\' style=\\'color:var(--text-muted)\\'></i>'">`
            : '<i class="fas fa-link" style="color:var(--text-muted)"></i>'}
        </div>
        <div class="link-info">
          <div class="link-title">${escapeHtml(link.title || 'Untitled')}</div>
          <div class="link-url">${escapeHtml(truncateUrl(link.url || ''))}</div>
        </div>
        <span class="link-collection-name">${escapeHtml(collName)}</span>
      </div>
    `
  }).join('')

  list.querySelectorAll('.existing-link-item').forEach(item => {
    item.addEventListener('click', () => addExistingLink(item.dataset.linkId))
  })
}

async function addExistingLink(sourceLinkId) {
  const sourceLink = allUserLinks.find(l => l.id === sourceLinkId)
  if (!sourceLink) return

  try {
    const maxOrder = links.reduce((max, l) => Math.max(max, l.order_index || 0), 0)

    const { data, error } = await supabase
      .from('link_items')
      .insert({
        list_id: collection.id,
        title: sourceLink.title,
        url: sourceLink.url,
        image_url: sourceLink.image_url,
        image_position: sourceLink.image_position || null,
        image_scale: sourceLink.image_scale || null,
        order_index: maxOrder + 100,
        is_active: true,
        // follow the original library link (resolution only looks one hop up)
        source_link_id: (sourceLink.use_library_defaults && sourceLink.source_link_id) || sourceLinkId,
        use_library_defaults: true
      })
      .select()
      .single()

    if (error) throw error

    // Copy resolved values so preview works immediately
    data._resolved_title = sourceLink.title
    data._resolved_image_url = sourceLink.image_url
    data._resolved_image_position = sourceLink.image_position
    data._resolved_image_scale = sourceLink.image_scale
    links.push(data)
    linkSaver?.flush()
    selectedLinkId = data.id
    closeExistingLinkModal()
    renderLinksList()
    renderTabContent()
    renderPreview()
    renderSidebar()
  } catch (error) {
    console.error('Failed to add existing link:', error)
    showToast('Failed to add link: ' + error.message, 'error')
  }
}

function closeExistingLinkModal() {
  const modal = document.getElementById('existing-link-modal')
  if (modal) modal.style.display = 'none'
  allUserLinks = []
}

// ── Media Library Modal ──
let mediaLibraryCallback = null

async function openMediaLibrary(callback) {
  mediaLibraryCallback = callback
  const modal = document.getElementById('media-library-modal')
  const content = document.getElementById('media-library-content')
  if (!modal || !content) return

  modal.style.display = 'flex'

  // Show loading
  content.innerHTML = `
    <div style="text-align:center; padding:32px; color:var(--text-muted);">
      <i class="fas fa-spinner fa-spin" style="font-size:1.5rem;"></i>
      <p style="margin-top:12px;">Loading your images...</p>
    </div>
  `

  try {
    const images = await listUserImages(user.id)

    if (images.length === 0) {
      content.innerHTML = `
        <div style="text-align:center; padding:32px; color:var(--text-muted);">
          <i class="fas fa-images" style="font-size:2rem; opacity:0.3; margin-bottom:12px; display:block;"></i>
          <p>No uploaded images yet.</p>
          <p style="font-size:0.8rem;">Upload an image first, then it will appear here for reuse.</p>
        </div>
      `
      return
    }

    content.innerHTML = `
      <div class="media-grid">
        ${images.map(img => `
          <div class="media-item" data-url="${escapeHtml(img.url)}" title="${escapeHtml(img.name)}">
            <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.name)}" loading="lazy">
            <span class="media-item-label">${escapeHtml(img.category)}</span>
          </div>
        `).join('')}
      </div>
    `

    // Bind click on each image
    content.querySelectorAll('.media-item').forEach(item => {
      item.addEventListener('click', () => {
        const url = item.dataset.url
        if (mediaLibraryCallback) mediaLibraryCallback(url)
        closeMediaLibrary()
      })
    })
  } catch (error) {
    console.error('Failed to load media library:', error)
    content.innerHTML = `
      <div style="text-align:center; padding:32px; color:#ef4444;">
        <p>Failed to load images: ${escapeHtml(error.message)}</p>
      </div>
    `
  }
}

function closeMediaLibrary() {
  const modal = document.getElementById('media-library-modal')
  if (modal) modal.style.display = 'none'
  mediaLibraryCallback = null
}

// ── Drag and Drop Reorder ──
let draggedIndex = null

function initDragAndDrop() {
  const container = document.getElementById('links-list')
  if (!container) return

  container.querySelectorAll('.link-item').forEach(item => {
    item.setAttribute('draggable', 'true')

    item.addEventListener('dragstart', (e) => {
      draggedIndex = parseInt(item.dataset.index)
      item.classList.add('dragging')
      e.dataTransfer.effectAllowed = 'move'
    })

    item.addEventListener('dragend', () => {
      item.classList.remove('dragging')
      container.querySelectorAll('.link-item').forEach(i => i.classList.remove('drag-over'))
      draggedIndex = null
    })

    item.addEventListener('dragover', (e) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      container.querySelectorAll('.link-item').forEach(i => i.classList.remove('drag-over'))
      item.classList.add('drag-over')
    })

    item.addEventListener('dragleave', () => {
      item.classList.remove('drag-over')
    })

    item.addEventListener('drop', async (e) => {
      e.preventDefault()
      const targetIndex = parseInt(item.dataset.index)
      if (draggedIndex === null || draggedIndex === targetIndex) return
      moveLink(draggedIndex, targetIndex)
    })
  })
}

/** Small screen-reader help + live region for the link list (created once) */
function ensureLinksKeyboardHelp(container) {
  if (document.getElementById('links-keyboard-help')) return
  const help = document.createElement('p')
  help.id = 'links-keyboard-help'
  help.className = 'sr-only'
  help.textContent = 'Press Enter to edit. Use the up and down arrows to move between links, and Alt with the up or down arrow to change the order.'
  const live = document.createElement('p')
  live.id = 'links-live'
  live.className = 'sr-only'
  live.setAttribute('aria-live', 'polite')
  container.after(help, live)
}

/** Move a link in the list (drag-and-drop or Alt+arrow) and save the new order */
async function moveLink(from, to, { focus = false } = {}) {
  const [moved] = links.splice(from, 1)
  links.splice(to, 0, moved)

  links.forEach((link, i) => {
    link.order_index = (i + 1) * 100
  })

  renderLinksList()
  renderPreview()
  if (focus) document.querySelector(`#links-list .link-item[data-index="${to}"]`)?.focus()
  const live = document.getElementById('links-live')
  if (live) live.textContent = `Moved to position ${to + 1} of ${links.length}.`

  try {
    // Supabase resolves with { error } instead of throwing, so check every result
    const results = await Promise.all(links.map(link =>
      supabase
        .from('link_items')
        .update({ order_index: link.order_index })
        .eq('id', link.id)
    ))
    const failed = results.find(r => r.error)
    if (failed) throw failed.error
  } catch (error) {
    console.error('Failed to save order:', error)
    showToast("Couldn't save the new link order — reload the page and try again.", 'error')
  }
}

function getThemeFromForm() {
  const bgType = document.querySelector('input[name="bg-type"]:checked')?.value || 'solid'
  const borderType = document.querySelector('input[name="border-type"]:checked')?.value || 'solid'
  const borderStyleVal = document.querySelector('input[name="border-style"]:checked')?.value || 'fill'
  const borderEnabled = document.getElementById('theme-border-enabled')?.checked || false

  // Cache repeated DOM reads
  const textColor = document.getElementById('theme-presentation-text')?.value || '#1A2F5B'
  const btnBg = document.getElementById('theme-btn-bg')?.value || '#1A2F5B'
  const borderGradientVal = document.getElementById('theme-border-gradient')?.value || ''

  return {
    backgroundType: bgType,
    backgroundColor: document.getElementById('theme-bg-color')?.value || '#ffffff',
    gradientText: document.getElementById('theme-gradient')?.value || '',
    backgroundImage: bgType === 'image' ? (collection._pendingBgImage || (collection.theme || {}).backgroundImage || '') : '',
    backgroundImageX: intOr(document.getElementById('bg-pos-x')?.value, 50),
    backgroundImageY: intOr(document.getElementById('bg-pos-y')?.value, 50),
    backgroundImageScale: intOr(document.getElementById('bg-pos-scale')?.value, 100),
    profileTextColor: textColor,
    presentationTextColor: textColor,
    textColor: textColor,             // v0.6.7 backward compat — must overwrite stale values
    presentationColor: textColor,     // v0.6.7 backward compat
    profileColor: textColor,          // v0.6.7 backward compat
    buttonBackgroundColor: btnBg,
    buttonBgColor: btnBg,             // v0.6.7 backward compat
    buttonTextColor: document.getElementById('theme-btn-text')?.value || '#000000',
    buttonStyle: document.getElementById('theme-button-style')?.value || 'soft',
    buttonBorderRadius: '8px',
    borderEnabled,
    gradientBorderEnabled: borderEnabled, // v0.6.7 backward compat
    borderType,
    borderStyle: borderStyleVal,
    borderColor: document.getElementById('theme-border-color')?.value || '#1A2F5B',
    borderGradient: borderGradientVal,
    borderGradientText: borderGradientVal, // v0.6.7 backward compat
  }
}

async function saveTheme() {
  try {
    const formTheme = getThemeFromForm()
    const newTheme = { ...collection.theme, ...formTheme }

    const { error } = await supabase
      .from('link_lists')
      .update({ theme: newTheme })
      .eq('id', collection.id)

    if (error) throw error

    collection.theme = newTheme
    renderPreview()

    showSaveSuccess('save-theme-btn')
  } catch (error) {
    console.error('Failed to save theme:', error)
    showToast('Failed to save: ' + error.message, 'error')
  }
}

// ── Theme Management ──
async function loadSavedThemes() {
  const container = document.getElementById('saved-themes-list')
  if (!container) return

  try {
    const { data, error } = await supabase
      .from('user_themes')
      .select('*')
      .eq('user_id', user.id)
      .eq('theme_type', 'appearance')
      .order('created_at', { ascending: false })

    if (error) throw error

    if (!data || data.length === 0) {
      container.innerHTML = '<p style="color:var(--text-muted); font-size:0.875rem;">No saved themes yet.</p>'
      return
    }

    container.innerHTML = data.map(t => `
      <div class="saved-theme-item" style="display:flex; justify-content:space-between; align-items:center; padding:8px 12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:8px;">
        <span style="font-size:0.875rem; font-weight:500; color:#1e293b;">${escapeHtml(t.name || t.theme_name || 'Unnamed')}</span>
        <div style="display:flex; gap:4px;">
          <button type="button" class="apply-theme-btn" data-theme-id="${t.id}" style="background:#1A2F5B; color:white; border:none; padding:4px 10px; border-radius:4px; font-size:0.75rem; cursor:pointer;">Apply</button>
          <button type="button" class="delete-theme-btn" data-theme-id="${t.id}" style="background:none; color:#ef4444; border:1px solid #ef4444; padding:4px 8px; border-radius:4px; font-size:0.75rem; cursor:pointer;"><i class="fas fa-trash"></i></button>
        </div>
      </div>
    `).join('')

    // Bind apply buttons
    container.querySelectorAll('.apply-theme-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const theme = data.find(t => t.id === btn.dataset.themeId)
        if (theme && theme.theme_data) {
          collection.theme = { ...collection.theme, ...theme.theme_data }
          if (theme.theme_data.backgroundType && theme.theme_data.backgroundType !== 'image') collection._pendingBgImage = null
          renderPreview()
          renderAppearanceTab(document.getElementById('tab-content'))
          themeSaver?.trigger() // the form now shows the applied theme; save it
          showToast(`Applied "${theme.name || 'theme'}"`, 'success')
        }
      })
    })

    // Bind delete buttons
    container.querySelectorAll('.delete-theme-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const theme = data.find(t => t.id === btn.dataset.themeId)
        if (!theme || !confirm(`Delete theme "${theme.name || theme.theme_name}"?`)) return
        try {
          const { error } = await supabase.from('user_themes').delete().eq('id', theme.id).eq('user_id', user.id)
          if (error) throw error
          loadSavedThemes()
        } catch (err) {
          console.error('Failed to delete theme:', err)
          showToast('Failed to delete: ' + err.message, 'error')
        }
      })
    })
  } catch (error) {
    console.error('Failed to load themes:', error)
    container.innerHTML = '<p style="color:#ef4444; font-size:0.875rem;">Failed to load themes.</p>'
  }
}

async function saveNamedTheme() {
  const nameInput = document.getElementById('theme-name')
  const name = nameInput?.value.trim()
  if (!name) {
    showToast('Please enter a theme name.', 'warning')
    return
  }

  try {
    const themeData = getThemeFromForm()

    const { error } = await supabase
      .from('user_themes')
      .insert({
        user_id: user.id,
        name: name,
        theme_type: 'appearance',
        theme_data: themeData,
      })

    if (error) throw error

    if (nameInput) nameInput.value = ''
    loadSavedThemes()

    showSaveSuccess('save-new-theme-btn')
  } catch (error) {
    console.error('Failed to save theme:', error)
    showToast('Failed to save theme: ' + error.message, 'error')
  }
}

// ── Event Binding ──
function bindEvents() {
  // Tab switching — flush pending saves first so values are captured from the
  // still-attached form before renderTabContent() tears down the DOM.
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', async () => {
      await flushAll()
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'))
      tab.classList.add('active')
      activeTab = tab.dataset.tab
      renderTabContent()
    })
  })

  // Sidebar buttons
  document.getElementById('add-link-btn')?.addEventListener('click', openNewLinkModal)
  document.getElementById('add-existing-btn')?.addEventListener('click', openExistingLinkModal)

  // New Link Modal
  document.getElementById('new-link-modal-close')?.addEventListener('click', closeNewLinkModal)
  document.getElementById('new-link-cancel')?.addEventListener('click', closeNewLinkModal)
  document.getElementById('new-link-save')?.addEventListener('click', saveNewLink)
  document.getElementById('new-link-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'new-link-modal') closeNewLinkModal()
  })

  // New Link modal image upload
  document.getElementById('new-link-upload-btn')?.addEventListener('click', () => {
    document.getElementById('new-link-image-file')?.click()
  })
  document.getElementById('new-link-image-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    // No size limit — image is compressed before upload
    const btn = document.getElementById('new-link-upload-btn')
    const originalHtml = btn?.innerHTML
    try {
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>' }
      const publicUrl = await compressAndUpload(file, 'links', user.id, LINK_IMAGE_SIZE)
      document.getElementById('new-link-image').value = publicUrl
    } catch (err) {
      console.error('Upload failed:', err)
      showToast('Upload failed: ' + err.message, 'error')
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = originalHtml }
    }
  })
  document.getElementById('new-link-browse-btn')?.addEventListener('click', () => {
    openMediaLibrary((url) => {
      document.getElementById('new-link-image').value = url
    })
  })

  // Existing Link Modal
  document.getElementById('existing-link-modal-close')?.addEventListener('click', closeExistingLinkModal)
  document.getElementById('existing-link-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'existing-link-modal') closeExistingLinkModal()
  })
  document.getElementById('existing-link-search')?.addEventListener('input', (e) => {
    renderExistingLinks(e.target.value)
  })

  // Media Library Modal
  document.getElementById('media-library-close')?.addEventListener('click', closeMediaLibrary)
  document.getElementById('media-library-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'media-library-modal') closeMediaLibrary()
  })

  // Close any modal on Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeNewLinkModal()
      closeExistingLinkModal()
      closeMediaLibrary()
    }
  })
}

// ── Helpers ──

function truncateUrl(url) {
  try {
    const u = new URL(url)
    const path = u.pathname.length > 30 ? u.pathname.substring(0, 30) + '...' : u.pathname
    return u.hostname + path
  } catch {
    return url.length > 50 ? url.substring(0, 50) + '...' : url
  }
}

// ── Link Tag Remove Buttons ──
function bindLinkTagRemoveButtons(container, link) {
  if (!container || !link) return
  container.querySelectorAll('.tag-remove').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const tag = btn.dataset.tag
      link.tags = (link.tags || []).filter(t => t !== tag)
      container.innerHTML = renderTagChips(link.tags, { removable: true })
      bindLinkTagRemoveButtons(container, link)
      linkSaver.trigger()
    })
  })
}

// ── Collection Tag Remove Buttons ──
function bindTagRemoveButtons(container) {
  if (!container) return
  container.querySelectorAll('.tag-remove').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const tag = btn.dataset.tag
      const pd = collection.presentation_data || {}
      pd.tags = (pd.tags || []).filter(t => t !== tag)
      collection.presentation_data = pd
      presentationSaver.trigger()
      container.innerHTML = renderTagChips(pd.tags, { removable: true })
      bindTagRemoveButtons(container)
    })
  })
}

// ── Mobile UI ──
function setupMobileUI() {
  if (window.innerWidth > 768) return

  // Add mobile bottom tab bar
  const tabBar = document.createElement('div')
  tabBar.className = 'mobile-tab-bar'
  tabBar.innerHTML = `
    <button class="mobile-tab-btn ${activeTab === 'details' ? 'active' : ''}" data-tab="details">
      <i class="fas fa-file-alt"></i><span>Details</span>
    </button>
    <button class="mobile-tab-btn ${activeTab === 'appearance' ? 'active' : ''}" data-tab="appearance">
      <i class="fas fa-palette"></i><span>Theme</span>
    </button>
    <button class="mobile-tab-btn" data-tab="qr-code">
      <i class="fas fa-qrcode"></i><span>QR</span>
    </button>
    <button class="mobile-tab-btn" data-tab="analytics">
      <i class="fas fa-chart-bar"></i><span>Analytics</span>
    </button>
  `

  document.body.appendChild(tabBar)

  tabBar.querySelectorAll('.mobile-tab-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await flushAll()
      tabBar.querySelectorAll('.mobile-tab-btn').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      activeTab = btn.dataset.tab
      renderTabContent()
    })
  })

  // Add preview FAB
  const fab = document.createElement('button')
  fab.className = 'preview-fab'
  fab.innerHTML = '<i class="fas fa-eye"></i>'
  fab.title = 'Preview'
  document.body.appendChild(fab)

  fab.addEventListener('click', () => {
    const overlay = document.createElement('div')
    overlay.className = 'preview-overlay'
    // The real public page, full screen at the phone's own width (it used to copy the desktop
    // preview's HTML, which produced an iframe nobody sent the collection to — a blank screen)
    overlay.innerHTML = `
      <button class="preview-overlay-close" aria-label="Close preview"><i class="fas fa-times"></i></button>
      <iframe class="preview-overlay-frame" src="/public.html?preview=1" title="Preview of your public page"></iframe>
    `
    document.body.appendChild(overlay)
    mobilePreviewFrame = overlay.querySelector('iframe')
    mobilePreviewReady = false

    overlay.querySelector('.preview-overlay-close').addEventListener('click', () => overlay.remove())
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  })
}

// ── Start ──
init()
