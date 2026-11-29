// Remaining bugs (batch 5).
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockSupabase, collection, link, LINK_A, LINK_B, CID, UID } from './supabase-mock.mjs'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNgYPiPhkhCqXoAzFkf4WEDkYQAAAAASUVORK5CYII=', 'base64')

test('link images hosted on other sites show on the public page', async ({ page, context }) => {
  await mockSupabase(context, { links: [link('aaaaaaaa-0000-4000-8000-00000000000a', 'Paper', { image_url: 'https://images.example.org/cover.png' })] })
  await context.route('https://images.example.org/**', r => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
  await page.goto('/u/drtest/my-talk')
  const img = page.locator('.public-link-image img')
  await expect(img).toBeVisible()
  expect(await img.evaluate(el => el.naturalWidth)).toBeGreaterThan(0)
})

test('data export includes more than 1000 page views, and CSV cells cannot become formulas', async ({ page, context }) => {
  const pageViews = Array.from({ length: 1500 }, (_, i) => ({ id: i, viewed_at: '2026-11-01T12:00:00Z', owner_id: UID }))
  await mockSupabase(context, {
    signedIn: true, pageViews,
    links: [{ ...LINK_A, title: '=HYPERLINK("http://evil","click")' }, LINK_B],
  })
  await page.goto('/src/pages/profile.html')
  const [json] = await Promise.all([page.waitForEvent('download'), page.locator('#export-json-btn').click()])
  const data = JSON.parse(await readFile(await json.path(), 'utf8'))
  expect(data.page_views).toHaveLength(1500)
  const [csv] = await Promise.all([page.waitForEvent('download'), page.locator('#export-csv-btn').click()])
  const text = await readFile(await csv.path(), 'utf8')
  expect(text).toContain(`"'=HYPERLINK(""http://evil"",""click"")"`)
})

test('"Save as New Library Link" turns the link into its own library link (no duplicate)', async ({ page, context }) => {
  const custom = { ...LINK_A, custom_overrides: { title: 'My Custom Title', image_url: null } }
  const { writes } = await mockSupabase(context, { signedIn: true, links: [custom, LINK_B] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator(`.link-item[data-link-id="${LINK_A.id}"]`).click()
  await page.locator('#save-as-library-btn').click()
  await expect.poll(() => writes.find(w => w.method === 'PATCH' && w.query.includes(LINK_A.id) && 'source_link_id' in (w.body || {}))?.body)
    .toMatchObject({ title: 'My Custom Title', custom_overrides: null, source_link_id: null })
  expect(writes.filter(w => w.table === 'link_items' && w.method === 'POST')).toHaveLength(0)
  await expect(page.locator('.link-item')).toHaveCount(2)
})

test('a colour preset click updates the preview once, even after switching tabs', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  for (const tab of ['appearance', 'details', 'appearance', 'details', 'appearance']) await page.locator(`.tab[data-tab="${tab}"]`).click()
  const frame = page.frames().find(f => f.url().includes('preview=1'))
  await frame.evaluate(() => { window.__msgs = 0; addEventListener('message', e => { if (e.data?.type === 'academiqr-preview') window.__msgs++ }) })
  const preset = page.locator('.color-preset').first()
  if (!(await preset.isVisible())) await page.locator('.section-header[data-section="background-section"]').click()
  await preset.click()
  await page.waitForTimeout(300)
  expect(await frame.evaluate(() => window.__msgs)).toBe(1)
})
