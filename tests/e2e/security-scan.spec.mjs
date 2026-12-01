// Fixes from the 2026-12 security scan.
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockSupabase, collection, LINK_A, LINK_B, CID, REF } from './supabase-mock.mjs'

test('a link carrying someone else\'s tokens (#access_token=…) does not sign you in', async ({ page, context }) => {
  await mockSupabase(context)
  const tokenUses = []
  page.on('request', r => { if (/\/auth\/v1\/user/.test(r.url()) && /attacker/.test(r.headers()['authorization'] || '')) tokenUses.push(r.url()) })
  await page.goto('/#access_token=attacker.token.x&refresh_token=attacker&expires_in=3600&token_type=bearer&type=recovery')
  await expect(page.locator('#login-form')).toBeVisible()
  await expect(page.getByText('Set New Password')).toHaveCount(0)
  expect(tokenUses).toEqual([])
  expect(await page.evaluate(() => location.hash)).toBe('')
  expect(await page.evaluate((ref) => localStorage.getItem(`sb-${ref}-auth-token`), REF)).toBeNull()
})

test('the password reset link (?reset=1) shows the Set New Password form', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true })
  await page.goto('/index.html?reset=1')
  await expect(page.getByText('Set New Password')).toBeVisible()
  expect(await page.evaluate(() => location.search)).toBe('')
})

test('without "Remember me" the session lives only in this browser tab', async ({ page, context }) => {
  await mockSupabase(context, { tokenSession: true })
  await page.goto('/')
  await page.locator('#remember-me').uncheck()
  await page.fill('#email', 'me@example.com')
  await page.fill('#password', 'GoodPass1!x')
  await page.click('#login-btn')
  await page.waitForURL(/dashboard/)
  const where = await page.evaluate((ref) => ({
    session: !!sessionStorage.getItem(`sb-${ref}-auth-token`),
    local: !!localStorage.getItem(`sb-${ref}-auth-token`),
  }), REF)
  expect(where).toEqual({ session: true, local: false })
})

test('signing out forgets the session and the remembered email on this device', async ({ page, context }) => {
  await mockSupabase(context, { tokenSession: true })
  await page.goto('/')
  await page.fill('#email', 'me@example.com')
  await page.fill('#password', 'GoodPass1!x')
  await page.click('#login-btn') // "Remember me" ticked: session + email kept in localStorage
  await page.waitForURL(/dashboard/)
  expect(await page.evaluate(() => Object.keys(localStorage).some(k => /auth-token/.test(k)))).toBe(true)
  await page.locator('#sign-out-btn').evaluate(b => b.click())
  await page.waitForURL(u => !/dashboard/.test(u.pathname))
  const left = await page.evaluate(() => Object.keys(localStorage).filter(k => /^(academiq|sb-.*-auth-token)/.test(k)))
  expect(left).toEqual([])
})

test('after too many wrong passkeys the visitor is told to wait', async ({ page, context }) => {
  await mockSupabase(context, { collections: [collection({ visibility: 'passkey' })], passkeys: { [CID]: 'RSNA26' }, passkeyLocked: true })
  await page.goto('/u/drtest/my-talk')
  await page.getByLabel('Passkey').fill('RSNA26')
  await page.getByLabel('Passkey').press('Enter')
  await expect(page.getByRole('alert')).toHaveText(/Too many wrong attempts/)
  await expect(page.locator('a.public-link-btn')).toHaveCount(0)
})

test('CSV export neutralises "-1+cmd|…" formulas but keeps negative numbers', async ({ page, context }) => {
  await mockSupabase(context, { signedIn: true, links: [{ ...LINK_A, title: "-1+cmd|'/C calc'!A0" }, { ...LINK_B, title: '-42' }] })
  await page.goto('/src/pages/profile.html')
  const [csv] = await Promise.all([page.waitForEvent('download'), page.locator('#export-csv-btn').click()])
  const text = await readFile(await csv.path(), 'utf8')
  expect(text).toContain(`'-1+cmd|'/C calc'!A0`)
  expect(text).toMatch(/(^|,)-42(,|\r)/m)
})
