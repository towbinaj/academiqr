/**
 * AcademiQR v1.0 — Public Collection Page
 * Renders a themed collection page for visitors (no auth required)
 * URL format: public.html?user=UUID&collection=UUID
 */
import { supabase } from '../shared/supabase.js'
import { resolveLibraryDefaults, getDisplayTitle, getDisplayImageUrl, getDisplayImagePosition, getDisplayImageScale } from '../shared/link-utils.js'
import { escapeHtml, clampNumber, sanitizeCSSColor, sanitizeCSSGradient, sanitizeCSSUrl, sanitizeUrl, sanitizeEmailHref, sanitizeLinkHref } from '../shared/security.js'

const root = document.getElementById('public-root')

// Preview mode: the editor embeds this page (public.html?preview=1) in its phone frame and
// sends the collection/links/profile to render, so the preview IS the real page. No fetching,
// no analytics, no passkey prompt; links still open (in a new tab) so they can be tested.
const IS_PREVIEW = new URLSearchParams(location.search).get('preview') === '1' && window.parent !== window

// ── Helpers ──
function formatDate(dateStr) {
  try {
    const d = new Date(dateStr + 'T00:00:00')
    return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  } catch {
    return dateStr
  }
}

function setMetaTags(collection, profile) {
  const pd = collection.presentation_data || {}
  const title = pd.title || 'AcademiQR Collection'
  const displayName = profile?.display_name || ''
  const conference = pd.conference || ''

  // Build description
  const parts = []
  if (displayName) parts.push(displayName)
  if (conference) parts.push(conference)
  const description = parts.length > 0
    ? `${title} — ${parts.join(' • ')}`
    : title

  // Profile photo for og:image
  const ogImage = profile?.profile_photo || 'https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_logo_blue.png'

  // Page title
  document.title = `${title} | AcademiQR`

  // Set or create meta tags
  const tags = {
    'og:title': title,
    'og:description': description,
    'og:image': ogImage,
    'og:type': 'website',
    'og:url': window.location.href,
    'twitter:card': 'summary',
    'twitter:title': title,
    'twitter:description': description,
    'twitter:image': ogImage,
  }

  for (const [property, content] of Object.entries(tags)) {
    const attr = property.startsWith('twitter:') ? 'name' : 'property'
    let el = document.querySelector(`meta[${attr}="${property}"]`)
    if (!el) {
      el = document.createElement('meta')
      el.setAttribute(attr, property)
      document.head.appendChild(el)
    }
    el.setAttribute('content', content)
  }

  // Also set standard description meta
  let descEl = document.querySelector('meta[name="description"]')
  if (!descEl) {
    descEl = document.createElement('meta')
    descEl.setAttribute('name', 'description')
    document.head.appendChild(descEl)
  }
  descEl.setAttribute('content', description)
}

function imageStyleAttrs(x = 50, y = 50, scale = 100) {
  x = clampNumber(x, 0, 100, 50)
  y = clampNumber(y, 0, 100, 50)
  scale = clampNumber(scale, 10, 500, 100)
  const fit = scale < 100 ? 'contain' : 'cover'
  return `object-fit: ${fit}; object-position: ${x}% ${y}%; transform: scale(${scale / 100}); transform-origin: ${x}% ${y}%;`
}

// ── Theme Normalization (matches editor.js) ──
function normalizeTheme(raw) {
  const defaults = {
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
    borderEnabled: true,
    borderType: 'gradient',
    borderStyle: 'thin',
    borderColor: '#1A2F5B',
    borderGradient: 'linear-gradient(186deg, #D54070 0%, #8F4469 20%, #CA5699 40%, #59B8DA 60%, #9AD0DD 80%, #73B44A 100%)',
  }

  if (!raw) return { ...defaults }

  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { return { ...defaults } }
  }

  if (!raw || typeof raw !== 'object') return { ...defaults }

  const borderOn = raw.borderEnabled !== undefined ? !!raw.borderEnabled : raw.gradientBorderEnabled !== undefined ? !!raw.gradientBorderEnabled : true

  return {
    backgroundType: raw.backgroundType || 'solid',
    backgroundColor: raw.backgroundColor || '#ffffff',
    gradientText: raw.gradientText || '',
    backgroundImage: raw.backgroundImage || '',
    backgroundImageX: raw.backgroundImageX ?? raw.imagePositionX ?? 50,
    backgroundImageY: raw.backgroundImageY ?? raw.imagePositionY ?? 50,
    backgroundImageScale: raw.backgroundImageScale ?? raw.imageScale ?? 100,
    profileTextColor: [raw.textColor, raw.presentationTextColor, raw.profileTextColor, raw.presentationColor, raw.profileColor].find(c => typeof c === 'string' && c.length > 0) || '#1A2F5B',
    presentationTextColor: [raw.textColor, raw.presentationTextColor, raw.profileTextColor, raw.presentationColor, raw.profileColor].find(c => typeof c === 'string' && c.length > 0) || '#1A2F5B',
    buttonTextColor: raw.buttonTextColor || '#000000',
    buttonBackgroundColor: raw.buttonBackgroundColor || raw.buttonBgColor || '#1A2F5B',
    buttonStyle: raw.buttonStyle || 'soft',
    buttonBorderRadius: raw.buttonBorderRadius || raw.borderRadius || '8px',
    borderEnabled: borderOn,
    borderType: raw.borderType || 'solid',
    // 'thin' 3px / 'fill' 8px (shown as Medium) / 'thick' 12px
    borderStyle: ['thin', 'fill', 'thick'].includes(raw.borderStyle) ? raw.borderStyle : 'fill',
    borderColor: raw.borderColor || '#1A2F5B',
    borderGradient: raw.borderGradient || raw.borderGradientText || '',
  }
}

// Theme values end up inside style="…" attributes, and anyone can write any theme JSON to their
// own collection through the API — so every value is validated here, at render time.
function sanitizeTheme(t) {
  const color = (v, d) => sanitizeCSSColor(v) || d
  return {
    ...t,
    backgroundType: ['solid', 'gradient', 'image'].includes(t.backgroundType) ? t.backgroundType : 'solid',
    backgroundColor: color(t.backgroundColor, '#ffffff'),
    gradientText: sanitizeCSSGradient(t.gradientText),
    backgroundImage: sanitizeCSSUrl(t.backgroundImage),
    backgroundImageX: clampNumber(t.backgroundImageX, 0, 100, 50),
    backgroundImageY: clampNumber(t.backgroundImageY, 0, 100, 50),
    backgroundImageScale: clampNumber(t.backgroundImageScale, 10, 1000, 100),
    profileTextColor: color(t.profileTextColor, '#1A2F5B'),
    presentationTextColor: color(t.presentationTextColor, '#1A2F5B'),
    buttonTextColor: color(t.buttonTextColor, '#000000'),
    buttonBackgroundColor: color(t.buttonBackgroundColor, '#1A2F5B'),
    buttonStyle: ['soft', 'solid', 'outline'].includes(t.buttonStyle) ? t.buttonStyle : 'soft',
    borderType: t.borderType === 'gradient' ? 'gradient' : 'solid',
    borderColor: color(t.borderColor, '#1A2F5B'),
    borderGradient: sanitizeCSSGradient(t.borderGradient),
  }
}

// ── Error / Loading States ──
function showError(title, message) {
  root.innerHTML = `
    <div class="error-state">
      <i class="fas fa-exclamation-circle"></i>
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(message)}</p>
      <p><a href="https://academiqr.com/">Go to AcademiQR</a></p>
    </div>
  `
}

// ── Data Fetching ──
async function loadCollection(collectionId) {
  const { data, error } = await supabase
    .from('link_lists')
    .select('id, owner_id, slug, visibility, passkey_hash, theme, presentation_data, qr_code_data')
    .eq('id', collectionId)
    .single()

  if (error) throw error
  return data
}

// Links come from collection_links(), which checks a passkey on the server (visitors can't read a
// protected collection's links directly) and resolves library titles/images. Until that database
// function exists (migrations/server_side_passkeys.sql), fall back to reading link_items.
class PasskeyRequired extends Error {}
class PasskeyLocked extends Error {}

async function loadLinks(collectionId, code = null) {
  const { data: rpcLinks, error: rpcError } = await supabase.rpc('collection_links', { p_list_id: collectionId, p_code: code })
  if (!rpcError) {
    // Wrong/missing codes come back as { error } (so the server can count them)
    if (rpcLinks?.error === 'passkey_locked') throw new PasskeyLocked()
    if (rpcLinks?.error) throw new PasskeyRequired()
    return Array.isArray(rpcLinks) ? rpcLinks.filter(l => l.is_active !== false) : []
  }
  if (rpcError.code === '28P01' || /passkey_invalid/.test(rpcError.message || '')) throw new PasskeyRequired()
  if (rpcError.code !== 'PGRST202' && rpcError.code !== '42883') throw rpcError // anything but "no such function"
  return loadLinksDirect(collectionId)
}

async function loadLinksDirect(collectionId) {
  const { data, error } = await supabase
    .from('link_items')
    .select('id, url, title, image_url, image_position, image_scale, order_index, is_active, source_link_id, use_library_defaults, custom_overrides')
    .eq('list_id', collectionId)
    .order('order_index', { ascending: true })

  if (error) throw error
  const activeLinks = (data || []).filter(l => l.is_active !== false)

  // Resolve library defaults for linked links
  await resolveLibraryDefaults(activeLinks)

  return activeLinks
}

async function loadProfile(ownerId) {
  const { data, error } = await supabase
    .from('profiles')
    .select('display_name, profile_photo, profile_photo_position, social_order, social_website, social_email, social_instagram, social_facebook, social_twitter, social_linkedin, social_youtube, social_tiktok, social_snapchat, social_google_scholar, social_orcid, social_researchgate')
    .eq('id', ownerId)
    .single()

  if (error) throw error
  return data || {}
}

// ── Analytics ──
const sessionId = crypto.randomUUID()

async function trackPageView(collection) {
  try {
    const ua = navigator.userAgent
    const isMobile = /Mobile|Android|iPhone|iPad|iPod/i.test(ua)
    const isTablet = /iPad|Android(?!.*Mobile)/i.test(ua)
    const deviceType = isTablet ? 'tablet' : isMobile ? 'mobile' : 'desktop'

    await supabase.from('page_views').insert({
      list_id: collection.id,
      owner_id: collection.owner_id,
      user_agent: ua.substring(0, 500),
      device_type: deviceType,
      referrer: document.referrer || null,
      session_id: sessionId,
    })
  } catch {
    // Fire-and-forget — don't block rendering
  }
}

function trackLinkClick(collection, linkId) {
  supabase.from('link_clicks').insert({
    link_id: linkId,
    list_id: collection.id,
    owner_id: collection.owner_id,
    user_agent: navigator.userAgent.substring(0, 500),
    session_id: sessionId,
  }).then(() => {}).catch(() => {})
}

function trackSocialClick(collection, platform) {
  supabase.from('link_clicks').insert({
    list_id: collection.id,
    owner_id: collection.owner_id,
    user_agent: navigator.userAgent.substring(0, 500),
    social_platform: platform,
    session_id: sessionId,
  }).then(() => {}).catch(() => {})
}

// ── Build Button Inline Style ──
function btnInlineStyle(theme) {
  const { buttonStyle, buttonBackgroundColor: buttonBg, buttonTextColor: buttonText } = theme

  let style = `color: ${buttonText}; border-radius: 8px; font-size: 1rem;`

  if (buttonStyle === 'solid') {
    style += `background: ${buttonBg}; border-color: ${buttonBg};`
  } else if (buttonStyle === 'outline') {
    style += `background: transparent; border: 2px solid ${buttonText}; color: ${buttonText};`
  } else {
    // soft (glass)
    style += `color: ${buttonText};`
  }

  return style
}

// ── Render Page ──
function renderPage(collection, links, profile) {
  const nt = sanitizeTheme(normalizeTheme(collection.theme))
  const pd = collection.presentation_data || {}
  const p = profile || {}

  // Set page title
  document.title = pd.title
    ? `${pd.title} — AcademiQR`
    : 'AcademiQR'

  // Background style
  let bgStyle = ''
  if (nt.backgroundType === 'gradient' && nt.gradientText) {
    bgStyle = `background: ${nt.gradientText};`
  } else if (nt.backgroundType === 'image' && nt.backgroundImage) {
    bgStyle = `background: url('${nt.backgroundImage}') ${nt.backgroundImageX}% ${nt.backgroundImageY}% / ${nt.backgroundImageScale}% no-repeat;`
  } else {
    bgStyle = `background: ${nt.backgroundColor};`
  }

  // Border frame in the border colour/gradient; width by style: thin 3px, medium ('fill') 8px,
  // thick 12px. (Thin used to paint an 8px inset shadow over the 8px frame, so it looked identical
  // to fill, and it was ignored for gradients.)
  let frameStyle = 'background: #1e293b;'
  let frameClass = ''
  if (nt.borderEnabled) {
    frameStyle = (nt.borderType === 'gradient' && nt.borderGradient)
      ? `background: ${nt.borderGradient};`
      : `background: ${nt.borderColor};`
    if (nt.borderStyle === 'thin') frameClass = ' public-frame--thin'
    else if (nt.borderStyle === 'thick') frameClass = ' public-frame--thick'
  }

  // Profile photo
  const photoSrc = p.profile_photo || ''
  let photoPosition = { scale: 100, x: 50, y: 50 }
  if (p.profile_photo_position) {
    try {
      photoPosition = typeof p.profile_photo_position === 'string'
        ? JSON.parse(p.profile_photo_position)
        : p.profile_photo_position
    } catch { /* defaults */ }
  }
  const scaleVal = clampNumber(photoPosition?.scale || 100, 10, 1000, 100) / 100
  const panX = (clampNumber(photoPosition?.x, 0, 100, 50) - 50) * -1
  const panY = (clampNumber(photoPosition?.y, 0, 100, 50) - 50) * -1

  // Social links
  const allSocials = [
    { key: 'social_email', icon: 'fa-envelope', prefix: 'mailto:', fab: false },
    { key: 'social_website', icon: 'fa-globe', prefix: '', fab: false },
    { key: 'social_instagram', icon: 'fa-instagram', prefix: '', fab: true },
    { key: 'social_facebook', icon: 'fa-facebook', prefix: '', fab: true },
    { key: 'social_twitter', icon: 'fa-x-twitter', prefix: '', fab: true },
    { key: 'social_linkedin', icon: 'fa-linkedin', prefix: '', fab: true },
    { key: 'social_youtube', icon: 'fa-youtube', prefix: '', fab: true },
    { key: 'social_tiktok', icon: 'fa-tiktok', prefix: '', fab: true },
    { key: 'social_snapchat', icon: 'fa-snapchat', prefix: '', fab: true },
    { key: 'social_google_scholar', icon: 'fa-graduation-cap', prefix: '', fab: false },
    { key: 'social_orcid', icon: 'fa-orcid', prefix: '', fab: true },
    { key: 'social_researchgate', icon: 'fa-researchgate', prefix: '', fab: true },
  ]

  // Apply user's custom order if saved
  const savedOrder = p.social_order
  let socials
  if (savedOrder && Array.isArray(savedOrder)) {
    const ordered = []
    for (const key of savedOrder) {
      const s = allSocials.find(s => s.key === `social_${key}`)
      if (s) ordered.push(s)
    }
    // Append any not in saved order
    for (const s of allSocials) {
      if (!ordered.includes(s)) ordered.push(s)
    }
    socials = ordered
  } else {
    socials = allSocials
  }
  // Only show socials whose value is a usable link (email → mailto:, everything else http(s)).
  socials = socials
    .map(s => ({ ...s, href: s.key === 'social_email' ? sanitizeEmailHref(p[s.key]) : sanitizeUrl(p[s.key]) }))
    .filter(s => s.href)

  // Presentation data
  const title = pd.title || ''
  const showTitle = pd.displayTitle !== false
  const showConference = pd.displayConference !== false
  const conference = pd.conference || ''
  const location = pd.location || ''
  const date = pd.date ? formatDate(pd.date) : ''
  const hasPresentation = (showTitle && title) || (showConference && conference) || location || date

  const profileTextColor = nt.profileTextColor
  const presentationTextColor = nt.presentationTextColor

  root.innerHTML = `
    <div class="public-wrapper">
      <div class="public-frame${frameClass}" style="${escapeHtml(frameStyle)}">
        <div class="public-screen" style="${escapeHtml(bgStyle)}">

          <!-- Header -->
          <div class="public-header">
            <div class="public-profile">
              ${photoSrc ? `
                <div class="public-avatar">
                  <img src="${escapeHtml(photoSrc)}" alt="Profile" fetchpriority="high" decoding="async"
                       style="transform: translate(${panX}%, ${panY}%) scale(${scaleVal}); transform-origin: center center;"
                       data-hide-parent-on-error>
                </div>
              ` : ''}
              <div class="public-name-section">
                ${p.display_name ? `<h1 class="public-display-name" style="color: ${profileTextColor};">${escapeHtml(p.display_name)}</h1>` : ''}
                ${socials.length > 0 ? `
                  <div class="public-socials">
                    ${socials.map(s => {
                      return `<a href="${escapeHtml(s.href)}" target="_blank" rel="noopener noreferrer"
                                 class="public-social-icon ${s.key}" title="${s.key.replace('social_', '')}">
                                <i class="${s.fab ? 'fab' : 'fas'} ${s.icon}"></i>
                              </a>`
                    }).join('')}
                  </div>
                ` : ''}
              </div>
            </div>

            ${hasPresentation ? `
              <div class="public-presentation" style="color: ${presentationTextColor};">
                ${showTitle && title ? `<div class="public-info-field"><span class="public-info-value">${escapeHtml(title)}</span></div>` : ''}
                ${showConference && conference ? `<div class="public-info-field"><span class="public-info-value">${escapeHtml(conference)}</span></div>` : ''}
                ${location ? `<div class="public-info-field"><span class="public-info-value" style="font-size:0.9rem;">${escapeHtml(location)}</span></div>` : ''}
                ${date ? `<div class="public-info-field"><span class="public-info-value" style="font-size:0.9rem;">${escapeHtml(date)}</span></div>` : ''}
              </div>
            ` : ''}
          </div>

          <!-- Links -->
          <div class="public-links">
            ${links.length === 0 ? `
              <p style="text-align:center; color:${presentationTextColor}; opacity:0.6; padding:24px;">No links available</p>
            ` : links.map(link => {
              const pos = getDisplayImagePosition(link)
              const sc = getDisplayImageScale(link)
              const imgStyle = imageStyleAttrs(pos.x, pos.y, sc)
              const linkImgUrl = getDisplayImageUrl(link)
              const linkHref = sanitizeLinkHref(link.url) || '#'
              const linkTitle = getDisplayTitle(link) || 'Untitled'

              return `
                <a href="${escapeHtml(linkHref)}" target="_blank" rel="noopener noreferrer"
                   class="public-link-btn ${nt.buttonStyle}" style="${escapeHtml(btnInlineStyle(nt))}" data-link-id="${escapeHtml(link.id)}">
                  ${linkImgUrl ? `
                    <div class="public-link-image-wrapper">
                      <div class="public-link-image">
                        <img src="${escapeHtml(linkImgUrl)}" alt="" loading="lazy" decoding="async"
                             style="${escapeHtml(imgStyle)}" data-link-icon-on-error>
                      </div>
                    </div>
                  ` : ''}
                  <div class="public-link-text">${escapeHtml(linkTitle)}</div>
                </a>
              `
            }).join('')}
          </div>

          <!-- Footer -->
          <div class="public-footer" style="color: ${profileTextColor};">
            <p class="public-footer-text">Powered by <a href="https://academiqr.com" style="color: ${profileTextColor};">AcademiQR.com</a></p>
          </div>
        </div>
      </div>
    </div>
  `

  // Image fallbacks (no inline onerror= handlers: the page's CSP doesn't allow inline script)
  const onImgError = (img, fn) => {
    if (img.complete && img.naturalWidth === 0 && img.src) fn()
    else img.addEventListener('error', fn, { once: true })
  }
  root.querySelectorAll('img[data-hide-parent-on-error]').forEach(img =>
    onImgError(img, () => { img.parentElement.style.display = 'none' }))
  root.querySelectorAll('img[data-link-icon-on-error]').forEach(img =>
    onImgError(img, () => { img.parentElement.innerHTML = '<i class="fas fa-link" style="color:#6b7280"></i>' }))

  // ── Track link clicks ──
  // 'click' doesn't fire for a middle-click ("open in new tab"), so count those via auxclick
  const onOpen = (el, fn) => {
    el.addEventListener('click', fn)
    el.addEventListener('auxclick', (e) => { if (e.button === 1) fn() })
  }
  root.querySelectorAll('.public-link-btn').forEach(btn => {
    onOpen(btn, () => {
      const linkId = btn.dataset.linkId
      if (linkId) trackLinkClick(collection, linkId)
    })
  })

  // ── Track social clicks ──
  root.querySelectorAll('.public-social-icon').forEach(icon => {
    onOpen(icon, () => {
      // Extract platform from class (e.g. "social_youtube" → "youtube")
      const classes = icon.className.split(' ')
      const platformClass = classes.find(c => c.startsWith('social_'))
      const platform = platformClass ? platformClass.replace('social_', '') : 'unknown'
      trackSocialClick(collection, platform)
    })
  })
}

// ── Passkey Gate ──
function showPasskeyPrompt(checkCode) {
  // A real form with a visible label, so screen readers announce what the field is, and an
  // alert region (present from the start) so a wrong passkey is announced, not only shown.
  root.innerHTML = `
    <form class="passkey-modal" id="passkey-form" novalidate>
      <i class="fas fa-lock" aria-hidden="true" style="font-size:2rem; color:#1A2F5B; margin-bottom:12px;"></i>
      <h1 class="passkey-heading">This collection is protected</h1>
      <p id="passkey-help">Enter the passkey shown by the presenter to view the links.</p>
      <label for="passkey-input" class="passkey-label">Passkey</label>
      <input type="text" id="passkey-input" name="passkey" aria-describedby="passkey-help passkey-error"
             autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required>
      <button type="submit" id="passkey-submit">View links</button>
      <p id="passkey-error" class="passkey-error" role="alert" aria-live="assertive"></p>
    </form>
  `
  const input = document.getElementById('passkey-input')
  const error = document.getElementById('passkey-error')
  input?.focus()

  const button = document.getElementById('passkey-submit')
  document.getElementById('passkey-form')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    // Surrounding spaces (easy to type on a phone) are ignored
    const val = (input?.value || '').trim()
    if (val) {
      button.disabled = true
      let ok = false
      try { ok = await checkCode(val) } catch (err) {
        console.error('[Public] Passkey check failed:', err)
        error.textContent = 'Couldn’t check the passkey right now. Please try again.'
        button.disabled = false
        return
      }
      button.disabled = false
      if (ok === true) return
      if (ok === 'locked') {
        error.textContent = 'Too many wrong attempts. Please wait 10 minutes and try again.'
        input.setAttribute('aria-invalid', 'true')
        return
      }
    }
    error.textContent = val ? 'That passkey isn’t right. Check it and try again.' : 'Enter the passkey to continue.'
    input.setAttribute('aria-invalid', 'true')
    input.select()
    input.focus()
  })
}

// ── Main Init ──
// ── Resolve collection from URL ──
// Supports both formats:
//   /public.html?user=abc&collection=uuid  (legacy)
//   /u/username/collection-slug            (short URL)
async function resolveFromUrl() {
  const params = new URLSearchParams(window.location.search)
  const collectionId = params.get('collection')

  // Legacy query param format
  if (collectionId) return collectionId

  // Path-based short URL: /u/username/slug
  const path = window.location.pathname
  const match = path.match(/^\/u\/([^/]+)\/([^/]+)\/?$/)
  if (match) {
    // pathname is percent-encoded (e.g. slugs with spaces -> %20); decode before lookup
    const [username, slug] = match.slice(1).map(s => { try { return decodeURIComponent(s) } catch { return s } })
    // Look up user by username
    const { data: profileData } = await supabase
      .from('profiles')
      .select('id')
      .eq('username', username)
      .maybeSingle()

    if (!profileData) return null

    // Look up collection by slug + owner
    const { data: collData } = await supabase
      .from('link_lists')
      .select('id')
      .eq('owner_id', profileData.id)
      .eq('slug', slug)
      .maybeSingle()
    if (collData?.id) return collData.id

    // Renamed collection? Old slugs are kept in presentation_data.previous_slugs so links and
    // printed QR codes keep working: show it, and put the current address in the address bar.
    const { data: renamed } = await supabase
      .from('link_lists')
      .select('id, slug')
      .eq('owner_id', profileData.id)
      .contains('presentation_data->previous_slugs', JSON.stringify([slug]))
      .order('created_at', { ascending: true })
      .limit(1)
    if (renamed?.[0]) {
      if (!IS_PREVIEW) history.replaceState(null, '', `/u/${encodeURIComponent(username)}/${encodeURIComponent(renamed[0].slug)}`)
      return renamed[0].id
    }
    return null
  }

  return null
}

async function init() {
  const collectionId = await resolveFromUrl()

  if (!collectionId) {
    showError('Collection not found', "This collection isn't available. It may have been renamed or removed — check the link or QR code with whoever shared it.")
    return
  }

  try {
    // Load collection first
    const collection = await loadCollection(collectionId)

    if (!collection) {
      showError('Collection not found', "This collection isn't available. It may have been renamed or removed — check the link or QR code with whoever shared it.")
      return
    }

    // Check visibility
    if (collection.visibility === 'private') {
      showError('Private Collection', 'This collection is private and cannot be viewed.')
      return
    }

    // A code entered earlier in this tab (so a reload doesn't ask again)
    const savedCode = (() => { try { return sessionStorage.getItem(`academiqr-pk-${collectionId}`) } catch { return null } })()

    // Load links and profile in parallel; the server decides whether a passkey is needed
    const [linksResult, profile] = await Promise.all([
      loadLinks(collectionId, savedCode).catch(err => (err instanceof PasskeyRequired || err instanceof PasskeyLocked ? null : Promise.reject(err))),
      loadProfile(collection.owner_id)
    ])

    // Set page title and Open Graph meta tags
    setMetaTags(collection, profile)

    const show = (links) => { renderPage(collection, links, profile); trackPageView(collection) }
    if (linksResult === null) {
      // Protected: links are only sent once the server accepts the code
      showPasskeyPrompt(async (code) => {
        try {
          const links = await loadLinks(collectionId, code)
          try { sessionStorage.setItem(`academiqr-pk-${collectionId}`, code) } catch { /* private mode */ }
          show(links)
          return true
        } catch (err) {
          if (err instanceof PasskeyRequired) return false
          if (err instanceof PasskeyLocked) return 'locked'
          throw err
        }
      })
    } else if (collection.passkey_hash && !savedCode) {
      // Before the database update: the old in-browser check
      showPasskeyPrompt(async (code) => {
        if (code !== String(collection.passkey_hash).trim()) return false
        show(linksResult)
        return true
      })
    } else {
      show(linksResult)
    }
  } catch (error) {
    console.error('[Public] Failed to load:', error)
    if (error?.code === 'PGRST116') { // no such collection (e.g. an old ?collection= link)
      showError('Collection not found', "This collection isn't available. It may have been renamed or removed — check the link or QR code with whoever shared it.")
      return
    }
    showError('Something went wrong', 'Unable to load this collection. Please try again later.')
  }
}

function initPreview() {
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== window.parent) return
    const d = e.data
    if (d?.type === 'academiqr-preview') renderPage(d.collection, d.links || [], d.profile || {})
  })
  // Name this page's <main> so it's distinguishable from the editor's own <main>
  root.setAttribute('aria-label', 'Preview of your public page')
  // Links work (handy for checking them) but always open in a new tab, never inside the frame;
  // stopping propagation in the capture phase skips the click-tracking handlers (no analytics)
  root.addEventListener('click', (e) => {
    const a = e.target.closest('a')
    if (!a) return
    e.stopPropagation()
    if (!a.href.startsWith('mailto:')) { a.target = '_blank'; a.rel = 'noopener noreferrer' }
  }, true)
  root.addEventListener('auxclick', (e) => { if (e.target.closest('a')) e.stopPropagation() }, true)
  window.parent.postMessage({ type: 'academiqr-preview-ready' }, location.origin)
}

if (IS_PREVIEW) initPreview()
else init()
