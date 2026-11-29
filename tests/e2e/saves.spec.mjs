// Edits that used to look saved but weren't (batch 2 of the app review).
import { test, expect } from '@playwright/test'
import { mockSupabase, collection, link, LINK_B, CID, UID } from './supabase-mock.mjs'

const linkPatches = (writes) => writes.filter(w => w.table === 'link_items' && w.method === 'PATCH').map(w => w.body)

async function openEditor(page, context, data = {}) {
  const mock = await mockSupabase(context, { signedIn: true, ...data })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await expect(page.locator('.link-item').first()).toBeVisible()
  return mock
}

test('applying a saved theme is saved to the collection', async ({ page, context }) => {
  const themes = [{ id: 't1', user_id: UID, name: 'Ocean', theme_type: 'appearance', theme_data: { backgroundColor: '#0077be', borderColor: '#004466' }, created_at: '2026-01-01T00:00:00Z' }]
  const { writes } = await openEditor(page, context, { themes })
  await page.locator('.tab[data-tab="appearance"]').click()
  const apply = page.locator('.apply-theme-btn[data-theme-id="t1"]')
  if (!(await apply.isVisible())) await page.locator('.section-header[data-section="theme-management-section"]').click()
  await apply.click()
  await expect.poll(() => writes.find(w => w.table === 'link_lists' && w.body?.theme)?.body.theme, { timeout: 5000 })
    .toMatchObject({ backgroundColor: '#0077be', borderColor: '#004466' })
})

test('an image position slider at 0 saves 0 (not 50)', async ({ page, context }) => {
  const imgLink = link('aaaaaaaa-0000-4000-8000-00000000000a', 'With Image', {
    image_url: `https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/${UID}/links/x.webp`,
  })
  const { writes } = await openEditor(page, context, { links: [imgLink, LINK_B] })
  await page.locator(`.link-item[data-link-id="${imgLink.id}"]`).click()
  await page.locator('#link-img-pos-x').fill('0')
  await expect.poll(() => linkPatches(writes).at(-1)?.image_position, { timeout: 5000 }).toEqual({ x: 0, y: 50 })
})

test('removing the last tag from a link is saved', async ({ page, context }) => {
  const tagged = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Tagged', { tags: ['ai'] })
  const { writes } = await openEditor(page, context, { links: [tagged, LINK_B] })
  await page.locator(`.link-item[data-link-id="${tagged.id}"]`).click()
  await page.locator('#link-tags-display .tag-remove[data-tag="ai"]').click()
  await expect.poll(() => linkPatches(writes).at(-1)?.tags, { timeout: 5000 }).toEqual([])
  // …and can be added straight back
  await page.locator('#link-tag-input-container .tag-input').fill('ai')
  await page.locator('#link-tag-input-container .tag-input').press('Enter')
  await expect.poll(() => linkPatches(writes).at(-1)?.tags, { timeout: 5000 }).toEqual(['ai'])
})

test('reorder failures are reported instead of silently ignored', async ({ page, context }) => {
  await openEditor(page, context)
  await context.route(/\/rest\/v1\/link_items/, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: '42501', message: 'denied' }) })
    : route.fallback())
  const items = page.locator('.link-item')
  await items.nth(1).dragTo(items.nth(0))
  await expect(page.locator('.toast')).toContainText(/couldn't save the new link order/i, { timeout: 5000 })
})

test.describe('profile', () => {
  const photo = `https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/${UID}/profiles/me.webp`

  test('removing the profile photo auto-saves (no Save click needed)', async ({ page, context }) => {
    const { writes } = await mockSupabase(context, { signedIn: true, profile: { id: UID, display_name: 'Dr. Test', username: 'drtest', profile_photo: photo } })
    await page.goto('/src/pages/profile.html')
    await page.locator('#photo-remove-btn').click()
    await expect.poll(() => writes.find(w => w.table === 'profiles')?.body, { timeout: 5000 }).toMatchObject({ profile_photo: null })
  })

  test('auto-saving another field never saves a half-typed username', async ({ page, context }) => {
    const { writes } = await mockSupabase(context, { signedIn: true, profile: { id: UID, display_name: 'Dr. Test', username: null } })
    await page.goto('/src/pages/profile.html')
    await page.fill('#username', 'jo')
    await page.fill('#display-name', 'Dr. Jo')
    await expect.poll(() => writes.find(w => w.table === 'profiles')?.body, { timeout: 5000 }).toMatchObject({ display_name: 'Dr. Jo' })
    expect(writes.filter(w => w.table === 'profiles').some(w => 'username' in w.body)).toBe(false)
  })

  test('Save Profile sets a valid username after confirmation and locks the field', async ({ page, context }) => {
    const { writes } = await mockSupabase(context, { signedIn: true, profile: { id: UID, display_name: 'Dr. Test', username: null } })
    await page.goto('/src/pages/profile.html')
    await page.fill('#username', 'drjo')
    page.once('dialog', d => d.accept())
    await page.locator('#save-profile-btn').click()
    await expect.poll(() => writes.find(w => w.table === 'profiles' && w.body.username)?.body.username, { timeout: 5000 }).toBe('drjo')
    await expect(page.locator('#username')).toBeDisabled()
  })
})

test('deleting a link that another collection follows warns, and freezes its current title there', async ({ page, context }) => {
  const OTHER = '44444444-4444-4444-8444-444444444444'
  const src = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Current Title', { image_url: null })
  const follower = link('cccccccc-0000-4000-8000-00000000000c', 'Old Snapshot', { list_id: OTHER, source_link_id: src.id, use_library_defaults: true })
  const { writes } = await openEditor(page, context, { links: [src, LINK_B, follower] })
  let message = ''
  page.once('dialog', d => { message = d.message(); d.accept() })
  await page.locator(`.link-item[data-link-id="${src.id}"]`).click()
  await page.locator('#delete-link-btn').click()
  await expect.poll(() => writes.find(w => w.method === 'DELETE')?.query ?? '').toContain(src.id)
  expect(message).toMatch(/Used in 1 other collection/)
  const patch = writes.find(w => w.method === 'PATCH' && w.query.includes(follower.id))
  expect(patch.body).toMatchObject({ title: 'Current Title', source_link_id: null, use_library_defaults: false })
  expect(writes.indexOf(patch)).toBeLessThan(writes.findIndex(w => w.method === 'DELETE'))
})

test('choosing Passkey without a code keeps the collection public until a code is entered', async ({ page, context }) => {
  const { writes } = await openEditor(page, context)
  await page.locator('.section-header[data-section="settings-section"]').click()
  await page.selectOption('#collection-visibility', 'passkey')
  await expect(page.locator('#passkey-hint')).toBeVisible()
  await expect.poll(() => writes.filter(w => w.table === 'link_lists').at(-1)?.body, { timeout: 5000 }).toBeTruthy()
  expect(writes.filter(w => w.table === 'link_lists').every(w => w.body.visibility !== 'passkey')).toBe(true)
  await page.fill('#collection-passkey', 'RSNA26')
  await expect.poll(() => writes.filter(w => w.table === 'link_lists').at(-1)?.body, { timeout: 5000 })
    .toMatchObject({ visibility: 'passkey', passkey_hash: 'RSNA26' })
  await expect(page.locator('#passkey-hint')).toBeHidden()
})
