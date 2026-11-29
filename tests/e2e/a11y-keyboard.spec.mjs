// Accessibility + analytics follow-ups: passkey prompt, middle-click counting, keyboard editing.
import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mockSupabase, collection, LINK_A, LINK_B, CID } from './supabase-mock.mjs'

test('passkey prompt is a labelled form that announces a wrong passkey', async ({ page, context }) => {
  await mockSupabase(context, { collections: [collection({ visibility: 'passkey', passkey_hash: 'RSNA26' })] })
  await page.goto('/u/drtest/my-talk')
  const input = page.getByLabel('Passkey')
  await expect(input).toBeFocused()
  await input.fill('wrong')
  await input.press('Enter')
  await expect(page.getByRole('alert')).toHaveText(/isn’t right/)
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  const axe = await new AxeBuilder({ page }).analyze()
  expect(axe.violations.map(v => v.id)).toEqual([])
  await input.fill('  RSNA26 ') // spaces typed on a phone are ignored
  await page.getByRole('button', { name: 'View links' }).click()
  await expect(page.locator('a.public-link-btn')).toHaveCount(2)
})

test('middle-click ("open in new tab") on a link is counted', async ({ page, context }) => {
  const { writes } = await mockSupabase(context)
  await page.goto('/u/drtest/my-talk')
  await context.route(/link-a\.test/, r => r.fulfill({ status: 200, body: 'ok' }))
  await page.locator('a.public-link-btn').first().click({ button: 'middle' })
  await expect.poll(() => writes.filter(w => w.table === 'link_clicks').length).toBe(1)
  expect(writes.find(w => w.table === 'link_clicks').body).toMatchObject({ link_id: LINK_A.id })
})

test('editor link list works from the keyboard: select, move focus, reorder', async ({ page, context }) => {
  const { writes } = await mockSupabase(context, { signedIn: true })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  const first = page.locator(`.link-item[data-link-id="${LINK_A.id}"]`)
  await first.focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator(`.link-item[data-link-id="${LINK_B.id}"]`)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#link-title')).toHaveValue('Link B')
  await page.locator(`.link-item[data-link-id="${LINK_B.id}"]`).focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(page.locator('.link-item').first()).toHaveAttribute('data-link-id', LINK_B.id)
  await expect(page.locator(`.link-item[data-link-id="${LINK_B.id}"]`)).toBeFocused()
  await expect(page.locator('#links-live')).toHaveText('Moved to position 1 of 2.')
  await expect.poll(() => writes.filter(w => w.table === 'link_items' && 'order_index' in (w.body || {})).length).toBe(2)
  // section headers toggle with the keyboard
  const header = page.locator('.section-header[data-section="settings-section"]')
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await header.focus()
  await page.keyboard.press('Enter')
  await expect(header).toHaveAttribute('aria-expanded', 'true')
})
