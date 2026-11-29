// Fixes from the second review (of the day's changes).
import { test, expect } from '@playwright/test'
import { mockSupabase, collection, link, LINK_A, LINK_B, CID, UID } from './supabase-mock.mjs'

test('mailto: and tel: links work on the public page', async ({ page, context }) => {
  await mockSupabase(context, { links: [
    link('aaaaaaaa-0000-4000-8000-00000000000a', 'Email me', { url: 'mailto:me@uni.edu' }),
    link('bbbbbbbb-0000-4000-8000-00000000000b', 'Call', { url: 'tel:+1 555 0100', order_index: 200 }),
  ] })
  await page.goto('/u/drtest/my-talk')
  await expect(page.locator('a.public-link-btn').nth(0)).toHaveAttribute('href', 'mailto:me@uni.edu')
  await expect(page.locator('a.public-link-btn').nth(1)).toHaveAttribute('href', 'tel:+15550100')
})

test('after uploading a background, switching to a gradient is not reverted to Image later', async ({ page, context }) => {
  const PNG = { name: 'bg.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNgYPiPhkhCqXoAzFkf4WEDkYQAAAAASUVORK5CYII=', 'base64') }
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [collection({ theme: { backgroundType: 'image' } })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="appearance"]').click()
  if (!(await page.locator('#bg-upload-btn').isVisible())) await page.locator('.section-header[data-section="background-section"]').click()
  await page.setInputFiles('#bg-image-file', PNG)
  await expect(page.locator('.bg-image-preview')).toBeVisible()
  await expect.poll(() => writes.filter(w => w.body?.theme?.backgroundImage).length, { timeout: 5000 }).toBeGreaterThan(0)
  await page.locator('input[name="bg-type"][value="gradient"]').check()
  await expect.poll(() => writes.filter(w => w.body?.theme).at(-1)?.body.theme.backgroundType, { timeout: 5000 }).toBe('gradient')
  await page.locator('.tab[data-tab="details"]').click()
  await page.locator('.tab[data-tab="appearance"]').click()
  await expect(page.locator('input[name="bg-type"][value="gradient"]')).toBeChecked()
})

test('a collection without a slug saves the whole typed slug, not the part typed before a pause', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [collection({ slug: null })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.section-header[data-section="settings-section"]').click()
  await page.locator('#collection-slug').pressSequentially('my-t')
  await expect.poll(() => writes.filter(w => w.body?.slug).at(-1)?.body.slug, { timeout: 5000 }).toBe('my-t')
  await page.locator('#collection-slug').pressSequentially('alk')
  await expect.poll(() => writes.filter(w => w.body?.slug).at(-1)?.body.slug, { timeout: 5000 }).toBe('my-talk')
})

test('renaming to an address another collection already uses is refused', async ({ page, context }) => {
  const other = collection({ id: '55555555-5555-4555-8555-555555555555', slug: 'taken-slug' })
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [collection(), other] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.section-header[data-section="settings-section"]').click()
  let dialogs = 0
  page.on('dialog', d => { dialogs++; d.accept() })
  await page.fill('#collection-slug', 'taken-slug')
  await page.locator('#collection-slug').blur()
  await expect(page.locator('.toast')).toContainText('already have a collection')
  await page.waitForTimeout(1500)
  expect(dialogs).toBe(0)
  expect(writes.some(w => w.body?.slug === 'taken-slug')).toBe(false)
})

test('a duplicate does not take over the original\'s old addresses', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true, links: [],
    collections: [collection({ presentation_data: { title: 'Talk', previous_slugs: ['old-talk'] } })] })
  page.on('dialog', d => d.accept())
  await page.goto('/src/pages/dashboard.html')
  await page.locator(`[data-action="duplicate"][data-id="${CID}"]`).click()
  await expect.poll(() => writes.find(w => w.table === 'link_lists' && w.method === 'POST')?.body).toBeTruthy()
  expect(writes.find(w => w.table === 'link_lists' && w.method === 'POST').body.presentation_data.previous_slugs).toBeUndefined()
})

test('after a sign-up that needs confirmation the button says Sign In', async ({ page, context }) => {
  await mockSupabase(context)
  await page.goto('/')
  await page.click('#toggle-link')
  await page.fill('#email', 'new@example.com')
  await page.fill('#password', 'GoodPass1!x')
  await page.click('#login-btn')
  await expect(page.locator('#message')).toContainText('Check your email')
  await expect(page.locator('#login-btn')).toHaveText('Sign In')
})

test('library search finds a synced copy by the title it shows', async ({ page, context }) => {
  const OTHER = '44444444-4444-4444-8444-444444444444'
  const ll = (id, title) => ({ id, slug: title.toLowerCase(), presentation_data: { title }, owner_id: UID })
  const src = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Final slides', { url: 'https://deck.example.org/x', link_lists: ll(CID, 'Talk A') })
  const copy = link('cccccccc-0000-4000-8000-00000000000c', 'Slides v1', { url: 'https://deck.example.org/x', list_id: OTHER, source_link_id: src.id, use_library_defaults: true, link_lists: ll(OTHER, 'Talk B') })
  await mockSupabase(context, { signedIn: true, links: [src, copy] })
  await page.goto('/src/pages/library.html')
  await page.fill('#link-search', 'final')
  await expect(page.locator('.library-link-row')).toHaveCount(2)
  await page.fill('#link-search', 'v1')
  await expect(page.locator('.library-link-row')).toHaveCount(0)
})
