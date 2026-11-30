// Server-side passkeys, QR logos in Storage, "Optimize my images", loading placeholder.
import { test, expect } from '@playwright/test'
import { mockSupabase, collection, link, LINK_A, LINK_B, CID, UID } from './supabase-mock.mjs'

const protectedColl = () => collection({ visibility: 'passkey', passkey_hash: null })

test('passkey is checked by the server; protected links are never fetched directly', async ({ page, context }) => {
  await mockSupabase(context, { collections: [protectedColl()], passkeys: { [CID]: 'RSNA26' } })
  const direct = []
  page.on('request', r => { if (/\/rest\/v1\/link_items/.test(r.url())) direct.push(r.url()) })
  await page.goto('/u/drtest/my-talk')
  const input = page.getByLabel('Passkey')
  await input.fill('nope')
  await input.press('Enter')
  await expect(page.getByRole('alert')).toHaveText(/isn’t right/)
  await expect(page.locator('a.public-link-btn')).toHaveCount(0)
  await input.fill('RSNA26')
  await input.press('Enter')
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
  expect(direct).toEqual([])
  // a reload in the same tab doesn't ask again
  await page.reload()
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
  await expect(page.getByLabel('Passkey')).toHaveCount(0)
})

test('before the database update, the old in-browser passkey check still works', async ({ page, context }) => {
  await mockSupabase(context, { collections: [collection({ visibility: 'passkey', passkey_hash: 'OLD1' })], noLinksRpc: true })
  await page.goto('/u/drtest/my-talk')
  await page.getByLabel('Passkey').fill('OLD1')
  await page.getByLabel('Passkey').press('Enter')
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
})

test('public collections show links straight away (with library titles resolved by the server)', async ({ page, context }) => {
  const OTHER = '44444444-4444-4444-8444-444444444444'
  const src = link('cccccccc-0000-4000-8000-00000000000c', 'Current Library Title', { list_id: OTHER })
  const copy = link('aaaaaaaa-0000-4000-8000-00000000000a', 'Old snapshot', { source_link_id: src.id, use_library_defaults: true })
  await mockSupabase(context, { links: [copy, LINK_B, src] })
  await page.goto('/u/drtest/my-talk')
  await expect(page.locator('a.public-link-btn').first()).toContainText('Current Library Title')
})

test('the editor shows the collection\'s current passkey (from the owner-only table)', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true, collections: [protectedColl()], passkeys: { [CID]: 'RSNA26' } })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.section-header[data-section="settings-section"]').click()
  await expect(page.locator('#collection-visibility')).toHaveValue('passkey')
  await expect(page.locator('#collection-passkey')).toHaveValue('RSNA26')
})

test('QR logos are uploaded to Storage; an old inline logo is moved there', async ({ page, context }) => {
  const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNgYPiPhkhCqXoAzFkf4WEDkYQAAAAASUVORK5CYII='
  const { writes } = await mockSupabase(context, { signedIn: true, collections: [collection({ qr_code_data: { color: '#1A2F5B', logo: tiny } })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="qr-code"]').click()
  await expect.poll(() => writes.find(w => w.table === 'storage' && w.query.includes('/qr-logos/'))?.query).toBeTruthy()
  await expect.poll(() => writes.filter(w => w.table === 'link_lists' && w.body?.qr_code_data).at(-1)?.body.qr_code_data.logo, { timeout: 5000 })
    .toMatch(/^https:\/\/.*\/qr-logos\//)
})

test('"Optimize my images" shrinks an oversized profile photo and points the profile at it', async ({ page, context }) => {
  const big = `https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/link-images/${UID}/profiles/huge.png`
  const { writes } = await mockSupabase(context, { signedIn: true, links: [], profile: { id: UID, display_name: 'Dr. Test', username: 'drtest', profile_photo: big } })
  // a 2400 px photo
  await page.goto('/404.html')
  const b64 = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 2400; const x = c.getContext('2d'); for (let i = 0; i < 40; i++) { x.fillStyle = `hsl(${i * 9} 70% 50%)`; x.fillRect(i * 60, 0, 60, 2400) } return c.toDataURL('image/png').split(',')[1] })
  await context.route(big, r => r.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(b64, 'base64') }))
  await page.goto('/src/pages/profile.html')
  await page.locator('#optimize-images-btn').click()
  await expect(page.locator('#optimize-images-status')).toContainText('Optimized 1 of 1', { timeout: 15000 })
  const upload = writes.find(w => w.table === 'storage' && w.query.includes('/profiles/'))
  expect(upload).toBeTruthy()
  expect(writes.find(w => w.table === 'profiles' && w.body?.profile_photo)?.body.profile_photo).toContain('/profiles/')
})

test('public page: a page-shaped placeholder shows while loading, and the page barely shifts', async ({ page, context }) => {
  await mockSupabase(context)
  await context.route(/\/rest\/v1\/rpc\/collection_links/, async r => { await new Promise(res => setTimeout(res, 600)); return r.fallback() })
  await page.addInitScript(() => {
    window.__cls = 0
    new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value }).observe({ type: 'layout-shift', buffered: true })
  })
  await page.goto('/u/drtest/my-talk')
  await expect(page.locator('#loading.skeleton .public-frame')).toBeVisible()
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.__cls)).toBeLessThan(0.1)
})
