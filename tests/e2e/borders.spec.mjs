import { test, expect } from '@playwright/test'
import { mockSupabase, collection, CID } from './supabase-mock.mjs'

const gradient = 'linear-gradient(186deg, #D54070 0%, #59B8DA 60%, #73B44A 100%)'
const cases = [
  ['solid fill', { borderType: 'solid', borderColor: '#be185d', borderStyle: 'fill' }, '8px'],
  ['solid thin', { borderType: 'solid', borderColor: '#be185d', borderStyle: 'thin' }, '3px'],
  ['gradient fill', { borderType: 'gradient', borderGradient: gradient, borderStyle: 'fill' }, '8px'],
  ['gradient thin', { borderType: 'gradient', borderGradient: gradient, borderStyle: 'thin' }, '3px'],
  ['solid thick', { borderType: 'solid', borderColor: '#be185d', borderStyle: 'thick' }, '12px'],
  ['gradient thick', { borderType: 'gradient', borderGradient: gradient, borderStyle: 'thick' }, '12px'],
]

for (const [name, theme, padding] of cases) {
  test(`border effect "${name}" renders a ${padding} frame in the border colour`, async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 720 })
    await mockSupabase(context, { collections: [collection({ theme: { borderEnabled: true, ...theme } })] })
    await page.goto(`/public.html?collection=${CID}`)
    const frame = page.locator('.public-wrapper:not(.skeleton) .public-frame')
    await expect(frame).toBeVisible()
    const s = await frame.evaluate(e => { const c = getComputedStyle(e); return { padding: c.padding, bg: c.backgroundColor, img: c.backgroundImage, shadow: c.boxShadow } })
    expect(s.padding).toBe(padding)
    if (theme.borderType === 'solid') expect(s.bg).toBe('rgb(190, 24, 93)')
    else expect(s.img).toContain('linear-gradient')
    expect(s.shadow).toBe('none')
  })
}

test('editor Border Width options switch the preview between 3px, 8px and 12px', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true, collections: [collection({ theme: { borderEnabled: true, borderType: 'solid', borderColor: '#be185d', borderStyle: 'fill' } })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="appearance"]').click()
  const frame = page.frameLocator('.phone-frame').locator('.public-wrapper:not(.skeleton) .public-frame')
  for (const [value, padding] of [['thin', '3px'], ['thick', '12px'], ['fill', '8px']]) {
    await page.locator(`input[name="border-style"][value="${value}"]`).check({ force: true })
    await expect.poll(() => frame.evaluate(e => getComputedStyle(e).padding)).toBe(padding)
  }
})

test('editor preview has no dark phone bezel around the page', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true, collections: [collection({ theme: { borderEnabled: true, borderType: 'solid', borderColor: '#be185d', borderStyle: 'thin' } })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await expect(page.frameLocator('.phone-frame').locator('.public-frame--thin')).toBeVisible()
  const m = await page.locator('#phone-preview').evaluate(e => { const c = getComputedStyle(e); return { bg: c.backgroundColor, pad: c.padding } })
  expect(m).toEqual({ bg: 'rgba(0, 0, 0, 0)', pad: '0px' })
  // the scaled page fills the preview exactly
  const r = await page.locator('.phone-frame').boundingBox()
  expect(Math.round(r.width)).toBe(360)
  expect(Math.round(r.height)).toBe(651)
})

for (const [scheme, bg] of [['light', 'rgb(241, 245, 249)'], ['dark', 'rgb(53, 55, 57)']]) {
  test(`public page corners use the ${scheme}-mode browser bar colour`, async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.setViewportSize({ width: 390, height: 720 })
    await mockSupabase(context, { collections: [collection({ theme: { borderEnabled: true, borderType: 'solid', borderColor: '#be185d', borderStyle: 'fill' } })] })
    await page.goto(`/public.html?collection=${CID}`)
    await expect(page.locator('.public-wrapper:not(.skeleton) .public-frame')).toBeVisible()
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(bg)
    // a pixel in the top-left corner, outside the frame's 24px rounding
    const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 2, height: 2 } })
    expect(shot.length).toBeGreaterThan(0)
    const theme = await page.evaluate((s) => [...document.querySelectorAll('meta[name="theme-color"]')].find(m => m.media.includes(s))?.content, scheme)
    expect(theme).toBe(scheme === 'dark' ? '#353739' : '#f1f5f9')
  })
}
