import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { mockSupabase, collection, CID } from './supabase-mock.mjs'

const jsQRPath = createRequire(import.meta.url).resolve('jsqr/dist/jsQR.js')

async function decodeQR(page, context, coll) {
  await mockSupabase(context, { signedIn: true, collections: [coll] })
  const cdn = []
  page.on('request', r => { if (/cdnjs\.cloudflare\.com/.test(r.url())) cdn.push(r.url()) })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="qr-code"]').click()
  const img = page.locator('#qr-code-container img[data-composite="true"]')
  await expect(img).toBeVisible({ timeout: 10000 })

  // Decode the generated image in the page with jsQR
  await page.addScriptTag({ path: jsQRPath })
  const decoded = await img.evaluate(async (el) => {
    await el.decode()
    const c = document.createElement('canvas')
    c.width = el.naturalWidth; c.height = el.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(el, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height)
    return window.jsQR(data, width, height)?.data ?? null
  })
  expect(cdn, 'QR library is bundled, not loaded from cdnjs').toEqual([])
  return decoded
}

test('QR tab encodes the short collection URL', async ({ page, context }) => {
  // mock profile username "drtest", collection slug "my-talk"
  expect(await decodeQR(page, context, collection())).toBe('https://academiqr.com/u/drtest/my-talk')
  await expect(page.locator('#qr-url')).toHaveValue('https://academiqr.com/u/drtest/my-talk')
})

test('QR short URL encodes older slugs that contain spaces', async ({ page, context }) => {
  expect(await decodeQR(page, context, collection({ slug: 'Interruption Management - RSNA 2025' })))
    .toBe('https://academiqr.com/u/drtest/Interruption%20Management%20-%20RSNA%202025')
})
