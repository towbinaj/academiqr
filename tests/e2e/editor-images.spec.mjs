import { test, expect } from '@playwright/test'
import { mockSupabase, collection, CID, LINK_A, LINK_B } from './supabase-mock.mjs'

// 8x8 blue PNG
const PNG = { name: 'icon.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNgYPiPhkhCqXoAzFkf4WEDkYQAAAAASUVORK5CYII=', 'base64') }
const linkSaves = (writes) => writes.filter(w => w.table === 'link_items' && w.method === 'PATCH').map(w => w.body)

async function openLinkA(page, context) {
  const mock = await mockSupabase(context, { signedIn: true, collections: [collection()], links: [LINK_A, LINK_B] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator(`.link-item[data-link-id="${LINK_A.id}"]`).click()
  await expect(page.locator('#link-url')).toBeVisible()
  return mock
}

test('first image upload shows the preview and sliders immediately, and sliders save', async ({ page, context }) => {
  const { writes } = await openLinkA(page, context)
  await expect(page.locator('#link-img-scale')).toHaveCount(0) // no image yet
  await page.setInputFiles('#link-image-file', PNG)
  await expect(page.locator('#link-image-controls .image-preview img')).toBeVisible()
  await expect(page.locator('#link-img-scale')).toBeVisible()
  await expect.poll(() => linkSaves(writes).at(-1)?.image_url ?? '').toMatch(/\/links\/.+\.(webp|jpg)$/)

  writes.length = 0
  await page.locator('#link-img-scale').fill('180')
  await expect.poll(() => linkSaves(writes).at(-1)?.image_scale).toBe(180)
})

test('uploading straight into "Customize for this collection" saves the override and shows sliders', async ({ page, context }) => {
  const { writes } = await openLinkA(page, context)
  await page.locator('label.source-toggle-option:has(input[value="custom"])').click()
  await expect.poll(() => linkSaves(writes).length).toBeGreaterThan(0)
  writes.length = 0
  await page.setInputFiles('#link-image-file', PNG)
  await expect(page.locator('#link-img-scale')).toBeVisible()
  await expect.poll(() => linkSaves(writes).at(-1)?.custom_overrides?.image_url ?? '').toMatch(/\/links\/.+\.(webp|jpg)$/)
})

test('pasting an image URL shows the preview once committed', async ({ page, context }) => {
  await openLinkA(page, context)
  await page.fill('#link-image', 'https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/link-images/x.png')
  await page.locator('#link-image').press('Tab')
  await expect(page.locator('#link-image-controls .image-preview img')).toHaveCount(1)
  await expect(page.locator('#link-img-scale')).toBeVisible()
})

test('"Editing:" label follows the title as you type', async ({ page, context }) => {
  await openLinkA(page, context)
  await page.fill('#link-title', 'Renamed A')
  await expect(page.locator('.link-editor-header strong')).toHaveText('Renamed A')
})
