import { test, expect } from '@playwright/test'
import { mockSupabase, collection, link, CID } from './supabase-mock.mjs'

test('duplicating a collection gives a readable slug', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, {
    signedIn: true,
    collections: [collection({ presentation_data: { title: 'Pediatric Liver Tumors – CHOP' } })],
    links: [],
  })
  page.on('dialog', d => d.accept())
  await page.goto('/src/pages/dashboard.html')
  await page.locator(`[data-action="duplicate"][data-id="${CID}"]`).click()
  await expect.poll(() => writes.find(w => w.table === 'link_lists' && w.method === 'POST')?.body?.slug)
    .toMatch(/^pediatric-liver-tumors-chop-copy-[a-z0-9]{4}$/)
})

test('New Collection asks for the title first and builds the web address from it', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [], links: [] })
  await page.goto('/src/pages/dashboard.html')
  await page.locator('#new-collection-btn').click()
  await expect(page.locator('#new-collection-modal')).toBeVisible()
  await page.fill('#new-collection-title', 'AI in Imaging – RSNA 2026')
  await expect(page.locator('#new-collection-url')).toHaveText(/academiqr\.com\/u\/drtest\/ai-in-imaging-rsna-2026-[a-z0-9]{4}$/)
  const shown = (await page.locator('#new-collection-url').textContent()).split('/').pop()
  await page.locator('#new-collection-create').click()
  await expect.poll(() => writes.find(w => w.table === 'link_lists' && w.method === 'POST')?.body)
    .toMatchObject({ slug: shown, presentation_data: { title: 'AI in Imaging – RSNA 2026' } })
})

test('New Collection needs a title (Create does nothing while empty)', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [], links: [] })
  await page.goto('/src/pages/dashboard.html')
  await page.locator('#new-collection-btn').click()
  await page.locator('#new-collection-create').click()
  await page.waitForTimeout(300)
  expect(writes.filter(w => w.table === 'link_lists')).toHaveLength(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('#new-collection-modal')).toBeHidden()
})

test('duplicate keeps the passkey, library connections, overrides, framing and tags', async ({ page, context }) => {
  const root = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Root', { image_position: { x: 10, y: 80 }, image_scale: 140, tags: ['ai'], custom_overrides: { title: 'Custom here' } })
  const linked = link('bbbbbbbb-0000-4000-8000-00000000000b', 'Linked', { source_link_id: 'ffffffff-0000-4000-8000-00000000000f', use_library_defaults: true, order_index: 200 })
  const { writes } = await mockSupabase(context, {
    signedIn: true,
    collections: [collection({ visibility: 'passkey', passkey_hash: 'RSNA26', qr_code_data: { color: '#123456' } })],
    links: [root, linked],
  })
  page.on('dialog', d => d.accept())
  await page.goto('/src/pages/dashboard.html')
  await page.locator(`[data-action="duplicate"][data-id="${CID}"]`).click()
  await expect.poll(() => writes.find(w => w.table === 'link_items' && w.method === 'POST')?.body).toBeTruthy()
  expect(writes.find(w => w.table === 'link_lists' && w.method === 'POST').body)
    .toMatchObject({ visibility: 'passkey', passkey_hash: 'RSNA26', qr_code_data: { color: '#123456' } })
  const [a, b] = writes.find(w => w.table === 'link_items' && w.method === 'POST').body
  expect(a).toMatchObject({ image_position: { x: 10, y: 80 }, image_scale: 140, tags: ['ai'], custom_overrides: { title: 'Custom here' }, source_link_id: root.id, use_library_defaults: true })
  expect(b).toMatchObject({ source_link_id: linked.source_link_id, use_library_defaults: true })
})

test('double-clicking New Collection creates only one collection', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [], links: [] })
  await context.route(/\/rest\/v1\/link_lists/, async (route) => {
    if (route.request().method() === 'POST') await new Promise(r => setTimeout(r, 400)) // slow network
    return route.fallback()
  })
  await page.goto('/src/pages/dashboard.html')
  await page.locator('#new-collection-btn').click()
  await page.fill('#new-collection-title', 'Talk')
  await page.locator('#new-collection-create').dblclick()
  await page.waitForTimeout(1200)
  expect(writes.filter(w => w.table === 'link_lists' && w.method === 'POST')).toHaveLength(1)
})
