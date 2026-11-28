import { test, expect } from '@playwright/test'
import { mockSupabase, collection, CID, LINK_A, LINK_B } from './supabase-mock.mjs'

async function openEditor(page, context) {
  const mock = await mockSupabase(context, { signedIn: true, collections: [collection()], links: [LINK_A, LINK_B] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  const preview = page.frameLocator('#phone-preview iframe.phone-frame')
  await expect(preview.locator('a.public-link-btn')).toHaveCount(2)
  return { ...mock, preview }
}

test('preview is the real public page and updates live as you type', async ({ page, context }) => {
  const { preview } = await openEditor(page, context)
  await expect(preview.locator('a.public-link-btn').first()).toContainText('Link A')
  await page.fill('#info-title', 'Renamed Talk')
  await expect(preview.locator('body')).toContainText('Renamed Talk')
  await page.locator(`.link-item[data-link-id="${LINK_A.id}"]`).click()
  await page.fill('#link-title', 'Link A edited')
  await expect(preview.locator('a.public-link-btn').first()).toContainText('Link A edited', { timeout: 5000 })
})

test('preview is laid out at phone width and clicks in it do nothing', async ({ page, context }) => {
  const { writes, preview } = await openEditor(page, context)
  expect(await preview.locator('body').evaluate(() => innerWidth)).toBe(390)
  const pagesBefore = context.pages().length
  await preview.locator('a.public-link-btn').first().click()
  await page.waitForTimeout(500)
  expect(context.pages().length).toBe(pagesBefore)
  expect(writes.filter(w => ['page_views', 'link_clicks'].includes(w.table))).toEqual([])
})
