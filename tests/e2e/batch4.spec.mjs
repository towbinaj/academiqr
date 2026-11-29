// Smaller bugs from the app review (batch 4).
import { test, expect } from '@playwright/test'
import { mockSupabase, collection, link, LINK_A, LINK_B, CID, UID } from './supabase-mock.mjs'

const PNG = { name: 'bg.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNgYPiPhkhCqXoAzFkf4WEDkYQAAAAASUVORK5CYII=', 'base64') }

test('phone: the Preview button shows the real page, not a blank screen', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockSupabase(context, { signedIn: true })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.preview-fab').click()
  const overlay = page.frameLocator('.preview-overlay-frame')
  await expect(overlay.locator('a.public-link-btn')).toHaveCount(2)
  await expect(overlay.locator('body')).toContainText('My Talk')
})

test('background image upload shows its thumbnail and Remove straight away', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true, collections: [collection({ theme: { backgroundType: 'image' } })] })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="appearance"]').click()
  const section = page.locator('.section-header[data-section="background-section"]')
  if (!(await page.locator('#bg-upload-btn').isVisible())) await section.click()
  await page.setInputFiles('#bg-image-file', PNG)
  await expect(page.locator('.bg-image-preview')).toBeVisible()
  await expect(page.locator('#bg-image-remove')).toBeVisible()
})

test.describe('library', () => {
  const many = Array.from({ length: 30 }, (_, i) => link(`aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, `Paper ${i}`, {
    created_at: new Date(Date.UTC(2026, 0, 30 - i)).toISOString(), link_lists: { id: CID, slug: 'my-talk', presentation_data: { title: 'My Talk' }, owner_id: UID },
  }))

  test('search finds links beyond the first 25 shown', async ({ page, context }) => {
    await mockSupabase(context, { signedIn: true, links: many })
    await page.goto('/src/pages/library.html')
    await expect(page.locator('.library-link-row')).toHaveCount(25)
    await expect(page.locator('.library-stats')).toContainText('30 total links')
    await page.fill('#link-search', 'Paper 29')
    await expect(page.locator('.library-link-row')).toHaveCount(1)
    await expect(page.locator('.library-link-row')).toContainText('Paper 29')
  })

  test('New Link starts with centred crop and saves its own tags', async ({ page, context }) => {
    const { writes } = await mockSupabase(context, { signedIn: true, links: many.slice(0, 3) })
    await page.goto('/src/pages/library.html')
    // open an existing link and move its crop, then cancel
    await page.locator('[data-action="edit"]').first().click()
    await page.locator('#modal-img-pos-x').evaluate(el => { el.value = 10 })
    await page.keyboard.press('Escape')
    await page.evaluate(() => { document.getElementById('link-modal').style.display = 'none' })
    await page.locator('#new-link-btn').click()
    await expect(page.locator('#modal-img-pos-x')).toHaveValue('50')
    await page.fill('#modal-link-title', 'Fresh')
    await page.fill('#modal-link-url', 'fresh.example.org')
    await page.locator('#modal-tag-input-container .tag-input').fill('newtag')
    await page.locator('#modal-tag-input-container .tag-input').press('Enter')
    await page.locator('#modal-save').click()
    await expect.poll(() => writes.find(w => w.table === 'link_items' && w.method === 'POST')?.body)
      .toMatchObject({ title: 'Fresh', url: 'https://fresh.example.org', tags: ['newtag'] })
  })
})

test('analytics counts past 1000 rows, uses current link titles and local days', async ({ page, context }) => {
  const now = new Date()
  const iso = (daysAgo, h = 12) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h, 0, 0, 0); return d.toISOString() }
  const pageViews = Array.from({ length: 1200 }, (_, i) => ({ viewed_at: iso(i % 10), session_id: `s${i % 300}` }))
  const linkClicks = [
    ...Array.from({ length: 5 }, () => ({ link_id: LINK_A.id, social_platform: null, clicked_at: iso(1) })),
    { link_id: null, social_platform: 'google_scholar', clicked_at: iso(1) },
  ]
  const custom = { ...LINK_A, title: 'Old snapshot', custom_overrides: { title: 'Current Title' } }
  await mockSupabase(context, { signedIn: true, links: [custom, LINK_B], pageViews, linkClicks })
  await page.goto(`/src/pages/editor.html?id=${CID}`)
  await page.locator('.tab[data-tab="analytics"]').click()
  await expect(page.locator('#stat-total-views')).toHaveText('1200')
  await expect(page.locator('#stat-unique-visitors')).toHaveText('300')
  await expect(page.locator('#stat-link-clicks')).toHaveText('5')
  await expect(page.locator('#links-breakdown-list')).toContainText('Current Title')
  await expect(page.locator('#social-breakdown-list')).toContainText('Google Scholar')
})

test.describe('sign-in', () => {
  test('unconfirmed email explains itself and offers a resend (not "invalid password")', async ({ page, context }) => {
    await mockSupabase(context, { tokenError: { code: 'email_not_confirmed', msg: 'Email not confirmed', error_code: 'email_not_confirmed' } })
    await page.goto('/')
    await page.fill('#email', 'new@example.com')
    await page.fill('#password', 'RightPass1!')
    await page.click('#login-btn')
    await expect(page.locator('#message')).toContainText('Please confirm your email')
    await expect(page.locator('#resend-confirm-btn')).toBeVisible()
  })

  test('sign-up that needs email confirmation stays on the page and says so', async ({ page, context }) => {
    await mockSupabase(context)
    await page.goto('/')
    await page.click('#toggle-link')
    await page.fill('#email', 'new@example.com')
    await page.fill('#password', 'GoodPass1!x')
    await page.click('#login-btn')
    await expect(page.locator('#message')).toContainText('Check your email')
    await expect(page).toHaveURL(/\/(index\.html)?$/)
  })

  test("one person's failed attempts don't lock out a different email on the same computer", async ({ page, context }) => {
    await mockSupabase(context)
    await page.goto('/')
    for (let i = 0; i < 5; i++) {
      await page.fill('#email', 'a@example.com')
      await page.fill('#password', 'WrongPass1!')
      await page.click('#login-btn')
      await expect(page.locator('#login-btn')).toBeEnabled()
    }
    await expect(page.locator('#message')).toContainText('Account Locked')
    await page.fill('#email', 'b@example.com')
    await page.fill('#password', 'WrongPass1!')
    await page.click('#login-btn')
    await expect(page.locator('[class*=toast]').filter({ hasText: 'Invalid email or password' }).last()).toBeVisible()
  })
})
