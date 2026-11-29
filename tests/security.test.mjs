import { test } from 'node:test'
import assert from 'node:assert/strict'
import { escapeHtml, clampNumber, sanitizeCSSColor, sanitizeCSSGradient, sanitizeCSSUrl, sanitizeUrl, sanitizeEmailHref } from '../src/shared/security.js'

test('escapeHtml escapes quotes too (attribute-safe)', () => {
  assert.equal(escapeHtml('The "Gold Standard" <Study> & Tom\'s'), 'The &quot;Gold Standard&quot; &lt;Study&gt; &amp; Tom&#39;s')
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(42), '42')
})

test('clampNumber', () => {
  assert.equal(clampNumber('0', 0, 100, 50), 0)
  assert.equal(clampNumber(150, 0, 100, 50), 100)
  assert.equal(clampNumber('abc', 0, 100, 50), 50)
  assert.equal(clampNumber('1);background:url(x', 0, 100, 50), 1)
})

test('sanitizeCSSColor', () => {
  for (const ok of ['#fff', '#1A2F5B', '#1a2f5b80', 'rgb(1, 2, 3)', 'rgba(0,0,0,.5)', 'hsl(200 50% 40% / 0.5)', 'white', 'transparent', 'rebeccapurple'])
    assert.equal(sanitizeCSSColor(ok), ok)
  for (const bad of ['red"><img src=x onerror=alert(1)>', 'rgb(" onx=1)', 'red;background:url(x)', 'expression(alert(1))', '#ggg', ''])
    assert.equal(sanitizeCSSColor(bad), '', bad)
})

test('sanitizeCSSGradient', () => {
  const real = 'linear-gradient(186deg, #D54070 0%, #8F4469 20%, #CA5699 40%, #59B8DA 60%, #9AD0DD 80%, #73B44A 100%)'
  assert.equal(sanitizeCSSGradient(real), real)
  assert.equal(sanitizeCSSGradient('radial-gradient(circle, rgba(0,0,0,0.5) 0%, white 100%)'), 'radial-gradient(circle, rgba(0,0,0,0.5) 0%, white 100%)')
  for (const bad of ['red"><img src=x onerror=alert(1)>', 'linear-gradient(red, blue)" onmouseover="x', 'linear-gradient(red, blue); background: red',
    'linear-gradient(url(https://evil), red)', "linear-gradient(red, 'x')", 'red'])
    assert.equal(sanitizeCSSGradient(bad), '', bad)
})

test('sanitizeCSSUrl', () => {
  const ok = 'https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/u/bg.webp'
  assert.equal(sanitizeCSSUrl(ok), ok)
  assert.equal(sanitizeCSSUrl('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=')
  for (const bad of [ok + "')x", ok + '"><img>', 'https://evil.example/x.png', 'javascript:alert(1)', "data:image/png;base64,abc')"])
    assert.equal(sanitizeCSSUrl(bad), '', bad)
})

test('sanitizeUrl normalizes typed addresses and rejects other schemes', () => {
  assert.equal(sanitizeUrl('example.com/paper'), 'https://example.com/paper')
  assert.equal(sanitizeUrl('  www.nejm.org  '), 'https://www.nejm.org')
  assert.equal(sanitizeUrl('https://doi.org/10.1148/radiol.2021?x=1'), 'https://doi.org/10.1148/radiol.2021?x=1')
  assert.equal(sanitizeUrl('HTTP://Example.com'), 'HTTP://Example.com')
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'foo', '/relative', '', null])
    assert.equal(sanitizeUrl(bad), '', String(bad))
})

test('sanitizeEmailHref', () => {
  assert.equal(sanitizeEmailHref('a.b@uni.edu'), 'mailto:a.b@uni.edu')
  assert.equal(sanitizeEmailHref('mailto:a@b.co'), 'mailto:a@b.co')
  assert.equal(sanitizeEmailHref('javascript:alert(1)//@x.y'), '')
  assert.equal(sanitizeEmailHref('not an email'), '')
})

test('sanitizeLinkHref allows web, mailto: and tel: links only', async () => {
  const { sanitizeLinkHref } = await import('../src/shared/security.js')
  assert.equal(sanitizeLinkHref('example.com/x'), 'https://example.com/x')
  assert.equal(sanitizeLinkHref('mailto:me@uni.edu'), 'mailto:me@uni.edu')
  assert.equal(sanitizeLinkHref("mailto:o'brien@uni.ie"), "mailto:o'brien@uni.ie")
  assert.equal(sanitizeLinkHref('tel:+1 (555) 010-2000'), 'tel:+1(555)010-2000')
  for (const bad of ['javascript:alert(1)', 'tel:javascript', 'mailto:nope', 'data:text/html,x'])
    assert.equal(sanitizeLinkHref(bad), '', bad)
})

test('gradients may use modern colour syntax with a slash', async () => {
  const { sanitizeCSSGradient } = await import('../src/shared/security.js')
  const g = 'linear-gradient(to right, rgb(0 0 0 / 50%), hsl(200 50% 40% / .5))'
  assert.equal(sanitizeCSSGradient(g), g)
  assert.equal(sanitizeCSSGradient('linear-gradient(red, blue) /* x */'), '')
})
