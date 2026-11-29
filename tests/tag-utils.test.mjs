import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeTag, normalizeTags } from '../src/shared/tag-utils.js'

test('normalizeTag keeps accented and non-Latin words, joins with single hyphens', () => {
  assert.equal(normalizeTag('Résumé'), 'resume')
  assert.equal(normalizeTag('東京'), '東京')
  assert.equal(normalizeTag('AI & ML'), 'ai-ml')
  assert.equal(normalizeTag('  Pediatric   Imaging '), 'pediatric-imaging')
  assert.equal(normalizeTag('already-fine'), 'already-fine')
  assert.equal(normalizeTag('---'), '')
  assert.equal(normalizeTag('x'.repeat(40)).length, 30)
})

test('normalizeTags dedupes after normalizing', () => {
  assert.deepEqual(normalizeTags(['AI', 'ai', ' A.I. ', 'Résumé', 'resume']), ['ai', 'a-i', 'resume'])
})
