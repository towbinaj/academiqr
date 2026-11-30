import { test, expect } from '@playwright/test'
import { mockSupabase, collection, link, CID, UID } from './supabase-mock.mjs'

const links = [
  link('aaaaaaaa-0000-4000-8000-00000000000a', 'First Paper', { order_index: 100 }),
  link('bbbbbbbb-0000-4000-8000-00000000000b', 'Hidden Link', { order_index: 150, is_active: false }),
  link('cccccccc-0000-4000-8000-00000000000c', 'Slides', { order_index: 200 }),
]

test('short URL with spaces in the slug renders the collection', async ({ page, context }) => {
  await mockSupabase(context, {
    collections: [collection({ slug: 'Interruption Management - RSNA 2025', presentation_data: { title: 'Interruption Management' } })],
    links,
  })
  await page.goto('/u/drtest/Interruption%20Management%20-%20RSNA%202025')
  await expect(page.locator('a.public-link-btn')).toHaveText([/First Paper/, /Slides/]) // inactive link hidden, order kept
  await expect(page).toHaveTitle(/Interruption Management/)
  await expect(page.getByText(/Collection not found|Missing Collection/)).toHaveCount(0)
})

test('legacy QR-code URL (?user=&collection=) renders the collection', async ({ page, context }) => {
  await mockSupabase(context, { links })
  await page.goto(`/public.html?user=${UID.replace(/-/g, '').slice(0, 12)}&collection=${CID}`)
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
  await expect(page.locator('a.public-link-btn').first()).toHaveAttribute('href', 'https://first-paper.test')
})

test('unknown slug shows an error instead of a blank page', async ({ page, context }) => {
  await mockSupabase(context, { collections: [] })
  await page.goto('/u/drtest/does-not-exist')
  await expect(page.getByText('Collection not found')).toBeVisible()
})

test('malicious theme values and link URLs cannot inject script or markup', async ({ page, context }) => {
  const payload = 'red"><img src=x onerror="window.__pwned=1">'
  await mockSupabase(context, {
    collections: [collection({
      theme: {
        backgroundType: 'gradient', gradientText: payload, borderType: 'solid', borderColor: payload,
        profileTextColor: payload, buttonTextColor: payload, buttonStyle: 'soft" onmouseover="window.__pwned=1',
      },
    })],
    links: [
      link('aaaaaaaa-0000-4000-8000-00000000000a', 'No Scheme', { url: 'example.com/paper', image_position: { x: '1);background:url(x' } }),
      link('bbbbbbbb-0000-4000-8000-00000000000b', 'Script Link', { url: 'javascript:window.__pwned=1', order_index: 200 }),
    ],
    profile: { id: UID, display_name: 'Dr. Test', username: 'drtest', social_website: 'javascript:window.__pwned=1', social_email: 'me@uni.edu' },
  })
  await page.goto('/u/drtest/my-talk')
  const btns = page.locator('a.public-link-btn')
  await expect(btns).toHaveCount(2)
  await expect(btns.nth(0)).toHaveAttribute('href', 'https://example.com/paper') // typed without https://
  await expect(btns.nth(1)).toHaveAttribute('href', '#')                         // javascript: dropped
  await btns.nth(1).click()
  await expect(page.locator('img[src="x"]')).toHaveCount(0)
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined()
  // unusable social link hidden; email kept as mailto:
  await expect(page.locator('.public-social-icon')).toHaveCount(1)
  await expect(page.locator('.public-social-icon')).toHaveAttribute('href', 'mailto:me@uni.edu')
  // invalid colours fall back to defaults instead of breaking the page
  await expect(page.locator('.public-wrapper:not(.skeleton) .public-frame')).toHaveCSS('background-color', 'rgb(26, 47, 91)')
})

test('a link image that fails to load falls back to the link icon (no inline handlers)', async ({ page, context }) => {
  await mockSupabase(context, {
    links: [link('aaaaaaaa-0000-4000-8000-00000000000a', 'Broken Image', { image_url: 'https://elsewhere.example/missing.png' })],
  })
  await context.route('https://elsewhere.example/**', r => r.fulfill({ status: 404, body: '' }))
  await page.goto('/u/drtest/my-talk')
  await expect(page.locator('.public-link-image i.fa-link')).toBeVisible()
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  expect(csp).toContain("script-src 'self';")
})
