// Features: print-quality QR downloads, renamed-collection redirects, library usage badges.
import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { mockSupabase, collection, link, CID, UID } from './supabase-mock.mjs'

const jsQRPath = createRequire(import.meta.url).resolve('jsqr/dist/jsQR.js')

async function openQR(page, context) {
  await mockSupabase(context, { signedIn: true })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="qr-code"]').click()
  await expect(page.locator('#qr-code-container img[data-composite="true"]')).toBeVisible({ timeout: 10000 })
  await page.addScriptTag({ path: jsQRPath })
}

/** Decode an image (data/object URL or SVG text) in the page */
const decodeIn = (page, src) => page.evaluate(async (src) => {
  const img = new Image()
  img.src = src
  await img.decode()
  const w = Math.min(img.naturalWidth || 1000, 1200)
  const c = document.createElement('canvas'); c.width = w; c.height = w
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, w)
  ctx.drawImage(img, 0, 0, w, w)
  const d = ctx.getImageData(0, 0, w, w)
  return { size: img.naturalWidth, text: window.jsQR(d.data, w, w)?.data ?? null }
}, src)

test('PNG download is print size (2000 px by default) and scans', async ({ page, context }) => {
  await openQR(page, context)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#qr-actions [data-format="png"]').click()])
  expect(dl.suggestedFilename()).toBe('my-talk-qrcode-2000px.png')
  const b64 = (await readFile(await dl.path())).toString('base64')
  const { size, text } = await decodeIn(page, `data:image/png;base64,${b64}`)
  expect(size).toBe(2000)
  expect(text).toBe('https://academiqr.com/u/drtest/my-talk')
})

test('SVG download is real vector (no embedded PNG of the code) and scans', async ({ page, context }) => {
  await openQR(page, context)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#qr-actions [data-format="svg"]').click()])
  const svg = await readFile(await dl.path(), 'utf8')
  expect(svg).toMatch(/^<svg xmlns/)
  expect(svg).toContain('<path')
  expect(svg).not.toMatch(/<image href="data:image\/png[^"]{20000,}/) // only the small logo may be an image
  const { text } = await decodeIn(page, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg))
  expect(text).toBe('https://academiqr.com/u/drtest/my-talk')
})

test('an old address of a renamed collection still opens it, showing the new address', async ({ page, context }) => {
  await mockSupabase(context, { collections: [collection({ slug: 'my-talk', presentation_data: { title: 'My Talk', previous_slugs: ['untitled-ab12'] } })] })
  await page.goto('/u/drtest/untitled-ab12')
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
  await expect(page).toHaveURL(/\/u\/drtest\/my-talk$/)
})

test('changing the slug asks first and remembers the old one', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [collection({ slug: 'untitled-ab12' })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.section-header[data-section="settings-section"]').click()
  let message = ''
  page.once('dialog', d => { message = d.message(); d.accept() })
  await page.fill('#collection-slug', 'my-talk')
  await page.locator('#collection-slug').blur()
  await expect.poll(() => writes.find(w => w.table === 'link_lists' && w.body?.slug === 'my-talk')?.body, { timeout: 5000 })
    .toMatchObject({ slug: 'my-talk', presentation_data: { previous_slugs: ['untitled-ab12'] } })
  expect(message).toMatch(/old address will keep working/i)
})

test('library shows where a link is used, and synced copies show the original', async ({ page, context }) => {
  const OTHER = '44444444-4444-4444-8444-444444444444'
  const ll = (id, title) => ({ id, slug: title.toLowerCase(), presentation_data: { title }, owner_id: UID })
  const src = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Original Title', { link_lists: ll(CID, 'Talk A') })
  const copy = link('cccccccc-0000-4000-8000-00000000000c', 'Stale Snapshot', { list_id: OTHER, source_link_id: src.id, use_library_defaults: true, link_lists: ll(OTHER, 'Talk B') })
  await mockSupabase(context, { signedIn: true, links: [src, copy] })
  await page.goto('/src/pages/library.html')
  const srcRow = page.locator(`.library-link-row[data-link-id="${src.id}"]`)
  const copyRow = page.locator(`.library-link-row[data-link-id="${copy.id}"]`)
  await expect(srcRow.locator('.usage-badge')).toHaveText(/\+1 collection/)
  await expect(copyRow.locator('.lib-link-title')).toHaveText('Original Title')
  await expect(copyRow.locator('.usage-badge-linked')).toBeVisible()
  await copyRow.locator('[data-action="edit"]').click()
  await expect(page.locator('#modal-link-note')).toContainText('synced copy')
  await page.locator('#edit-original-btn').click()
  await expect(page.locator('#modal-link-title')).toHaveValue('Original Title')
  await expect(page.locator('#modal-link-note')).toContainText('Used in 1 other collection')
})
