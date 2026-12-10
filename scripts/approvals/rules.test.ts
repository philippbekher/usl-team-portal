// Unit tests for the shared field rules. No test framework needed:
//   node --test scripts/approvals/rules.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  alreadyUsedLocked,
  EMPTY_SUBMISSION,
  isHttpUrl,
  isIndexFile,
  isUnsupportedFile,
  normalizeSubmission,
  parseStagedPath,
  parseVideoLength,
  safeFileName,
  type SubmissionInput,
  toStoredFields,
  validateBatch,
  validateSubmission,
} from '../../supabase/functions/_shared/approvals/rules.ts'

const ID = '11111111-1111-4111-8111-111111111111'

const valid = (overrides: Partial<SubmissionInput> = {}): SubmissionInput => ({
  ...EMPTY_SUBMISSION,
  mediaType: 'graphic',
  productKind: 'neither',
  platformControl: ['club'],
  usageChannels: ['social_media'],
  firstUseDate: '2026-11-20',
  isTemplate: false,
  alreadyUsed: false,
  materialTypeCode: 'flyer',
  sponsorIds: [ID],
  playerIds: [ID],
  links: ['https://drive.google.com/file/d/abc'],
  ...overrides,
})

test('a complete submission has no errors', () => {
  assert.deepEqual(validateSubmission(valid()), {})
})

test('an empty form reports every top-level required field', () => {
  const errors = validateSubmission(EMPTY_SUBMISSION)
  for (const field of ['mediaType', 'productKind', 'alreadyUsed', 'materialTypeCode', 'sponsors', 'playerIds', 'files']) {
    assert.ok(errors[field as keyof typeof errors], `${field} should be required`)
  }
})

test('video needs a length and timestamps', () => {
  const errors = validateSubmission(valid({ mediaType: 'video' }))
  assert.ok(errors.videoLength)
  assert.ok(errors.playerTimestamps)
  assert.deepEqual(validateSubmission(valid({ mediaType: 'video', videoLength: '1:30', playerTimestamps: '0:12' })), {})
})

test('video length parsing', () => {
  assert.equal(parseVideoLength('1:30'), 90)
  assert.equal(parseVideoLength('01:02:30'), 3750)
  assert.equal(parseVideoLength('90:00'), 5400)
  assert.equal(parseVideoLength('0:00'), null)
  assert.equal(parseVideoLength('1:99'), null)
  assert.equal(parseVideoLength('abc'), null)
  assert.equal(parseVideoLength('90'), null)
})

test('products need their own fields and skip the usage panel', () => {
  const base = valid({ productKind: 'licensed_product', platformControl: [], usageChannels: [], firstUseDate: '' })
  const errors = validateSubmission(base)
  assert.ok(errors.productType && errors.estimatedQuantity && errors.licensee && errors.distributionDate)
  assert.equal(errors.platformControl, undefined)
  assert.equal(errors.firstUseDate, undefined)
  assert.deepEqual(
    validateSubmission({
      ...base,
      productType: 'Bobblehead',
      estimatedQuantity: '500',
      licensee: 'Acme',
      distributionDate: '2026-12-01',
    }),
    {},
  )
})

test('quantity must be a whole number above zero', () => {
  for (const estimatedQuantity of ['0', '-5', '1.5', 'many', '']) {
    const errors = validateSubmission(valid({ productKind: 'giveaway_premium', estimatedQuantity }))
    assert.ok(errors.estimatedQuantity, estimatedQuantity)
  }
})

test('third party requires at least one affiliate', () => {
  assert.ok(validateSubmission(valid({ platformControl: ['third_party'] })).affiliates)
  assert.deepEqual(validateSubmission(valid({ platformControl: ['third_party'], newAffiliateNames: ['ESPN'] })), {})
})

test('usage channels can be satisfied by the Other text alone', () => {
  assert.ok(validateSubmission(valid({ usageChannels: [] })).usageChannels)
  assert.deepEqual(validateSubmission(valid({ usageChannels: [], usageOther: 'Team bus wrap' })), {})
})

test('run-through date cannot precede first use', () => {
  assert.ok(validateSubmission(valid({ runThroughDate: '2026-11-01' })).runThroughDate)
  assert.deepEqual(validateSubmission(valid({ runThroughDate: '2026-11-20' })), {})
})

test('impossible dates are rejected', () => {
  assert.ok(validateSubmission(valid({ firstUseDate: '2026-02-30' })).firstUseDate)
})

test('a template allows exactly one sponsor, counting new ones', () => {
  assert.ok(validateSubmission(valid({ isTemplate: true, newSponsorNames: ['Second'] })).sponsors)
  assert.deepEqual(validateSubmission(valid({ isTemplate: true })), {})
})

test('graphic templates can be approved before any players are known', () => {
  assert.deepEqual(validateSubmission(valid({ isTemplate: true, playerIds: [] })), {})
  assert.deepEqual(validateSubmission(valid({ isTemplate: true, playerIds: [], revisionOf: 'CLUB-2026-001' })), {})
  assert.equal(validateSubmission(valid({ isTemplate: true, playerIds: ['invalid'] })).playerIds, undefined)
  assert.ok(validateSubmission(valid({ isTemplate: true, playerIds: [], sponsorIds: [] })).sponsors)
  assert.ok(validateSubmission(valid({ isTemplate: true, playerIds: [], newSponsorNames: ['Second'] })).sponsors)
})

test('template requests discard hidden player selections during normalization and storage', () => {
  const template = valid({ isTemplate: true, playerIds: [ID, 'stale-hidden-player'] })
  assert.deepEqual(normalizeSubmission(template).playerIds, [])
  assert.deepEqual(toStoredFields(template).playerIds, [])
  for (const mediaType of ['graphic', 'video', 'product_mockup'] as const) {
    const ordinary = valid({ mediaType, isTemplate: false })
    assert.deepEqual(normalizeSubmission(ordinary).playerIds, [ID])
    assert.deepEqual(toStoredFields(ordinary).playerIds, [ID])
  }
})

test('ordinary graphics, videos and product mockups still require players, including forged template flags', () => {
  for (const mediaType of ['graphic', 'video', 'product_mockup'] as const) {
    assert.equal(validateSubmission(valid({ mediaType, isTemplate: false, playerIds: [] })).playerIds, 'Add at least one player.')
    if (mediaType !== 'graphic') assert.equal(validateSubmission(valid({ mediaType, isTemplate: true, playerIds: [] })).playerIds, 'Add at least one player.')
  }
})

test('already-used is locked for product mockups, products and templates', () => {
  assert.equal(alreadyUsedLocked(valid({ productKind: 'neither', isTemplate: false })), false)
  assert.equal(alreadyUsedLocked(valid({ productKind: 'licensed_product', isTemplate: false })), true)
  assert.equal(alreadyUsedLocked(valid({ productKind: 'giveaway_premium', isTemplate: false })), true)
  assert.equal(alreadyUsedLocked(valid({ productKind: 'neither', isTemplate: true })), true)
  assert.equal(alreadyUsedLocked(valid({ mediaType: 'product_mockup', productKind: 'neither', isTemplate: false })), true)
  // Locked, so no answer is required.
  assert.equal(validateSubmission(valid({ isTemplate: true, alreadyUsed: null })).alreadyUsed, undefined)
})

test('revision id format', () => {
  assert.equal(validateSubmission(valid({ revisionOf: 'lou-2026-033' })).revisionOf, undefined)
  assert.equal(validateSubmission(valid({ revisionOf: 'LOU-2026-1000' })).revisionOf, undefined)
  assert.ok(validateSubmission(valid({ revisionOf: 'nope' })).revisionOf)
})

test('needs at least one file or link, and links must be URLs', () => {
  assert.ok(validateSubmission(valid({ links: [] })).files)
  assert.ok(validateSubmission(valid({ links: ['not a url'] })).files)
  assert.deepEqual(validateSubmission(valid({ links: [], stagedFiles: [{ path: 'a', name: 'a.png' }] })), {})
})

test('hidden fields are never stored', () => {
  const stored = toStoredFields(
    valid({
      productKind: 'licensed_product',
      productType: 'Poster',
      estimatedQuantity: '10',
      licensee: 'Acme',
      distributionDate: '2026-12-01',
      alreadyUsed: true,
      platformControl: ['third_party'],
      newAffiliateNames: ['Left over'],
      usageChannels: ['social_media'],
      usageOther: 'Left over',
      videoLength: '1:00',
      playerTimestamps: 'Left over',
    }),
  )
  assert.equal(stored.alreadyUsed, false)
  assert.deepEqual(stored.platformControl, [])
  assert.deepEqual(stored.newAffiliateNames, [])
  assert.deepEqual(stored.usageChannels, [])
  assert.equal(stored.usageOther, null)
  assert.equal(stored.firstUseDate, null)
  assert.equal(stored.videoLengthSeconds, null)
  assert.equal(stored.playerTimestamps, null)

  const neither = toStoredFields(valid({ productType: 'Left over', licensee: 'Left over' }))
  assert.equal(neither.productType, null)
  assert.equal(neither.licensee, null)
})

test('affiliates are dropped when third party is not selected', () => {
  const stored = toStoredFields(valid({ platformControl: ['club'], newAffiliateNames: ['Left over'] }))
  assert.deepEqual(stored.newAffiliateNames, [])
})

test('file classification', () => {
  for (const name of ['a.png', 'a.JPG', 'a.jpeg', 'a.pdf', 'a.mp4', 'a.gif']) assert.equal(isUnsupportedFile(name), false, name)
  for (const name of ['a.psd', 'a.ai', 'a.indd', 'a.mov', 'noextension']) assert.equal(isUnsupportedFile(name), true, name)
  assert.equal(isIndexFile('index.xlsx'), true)
  assert.equal(isIndexFile('index.CSV'), true)
  assert.equal(isIndexFile('index.pdf'), false)
})

test('file names are made safe for storage paths', () => {
  assert.equal(safeFileName('Café Night Final (v2).PNG'), 'Cafe-Night-Final-v2.PNG')
  assert.equal(safeFileName('../../etc/passwd'), 'etc-passwd')
  assert.equal(safeFileName('.hidden.png'), 'hidden.png')
  assert.equal(safeFileName('???'), 'file')
  assert.ok(safeFileName(`${'x'.repeat(300)}.png`).length <= 120)
  assert.ok(safeFileName(`${'x'.repeat(300)}.png`).endsWith('.png'))
})

test('staged paths must be inside the caller’s own staging folder', () => {
  const uuid = '11111111-1111-4111-8111-111111111111'
  const good = `LOU/2026/_staging/${uuid}/a.png`
  assert.deepEqual(parseStagedPath(good, 'LOU'), { folder: `LOU/2026/_staging/${uuid}`, name: 'a.png' })
  assert.equal(parseStagedPath(good, 'LDN'), null)
  assert.equal(parseStagedPath(`LOU/2026/LOU-2026-001/a.png`, 'LOU'), null)
  assert.equal(parseStagedPath(`LOU/2026/_staging/${uuid}/../../x.png`, 'LOU'), null)
})

test('url checks', () => {
  assert.equal(isHttpUrl('https://vimeo.com/123'), true)
  assert.equal(isHttpUrl('javascript:alert(1)'), false)
  assert.equal(isHttpUrl('ftp://example.com/a'), false)
  assert.equal(isHttpUrl('https://localhost'), false)
})

test('untrusted bodies are coerced safely', () => {
  const input = normalizeSubmission({ mediaType: 5, isTemplate: 'yes', playerIds: ['a', 7, null], stagedFiles: [{ path: 3 }, null] })
  assert.equal(input.mediaType, '')
  assert.equal(input.isTemplate, false)
  assert.deepEqual(input.playerIds, ['a'])
  assert.deepEqual(input.stagedFiles, [])
  assert.doesNotThrow(() => normalizeSubmission(null))
  assert.ok(validateSubmission(normalizeSubmission(null)).mediaType)
})

test('year-end batch rules', () => {
  assert.ok(validateBatch({ folderUrl: 'nope', indexFile: null }).folderUrl)
  assert.ok(validateBatch({ folderUrl: 'nope', indexFile: null }).indexFile)
  assert.ok(validateBatch({ folderUrl: 'https://drive.google.com/x', indexFile: { path: 'p', name: 'a.pdf' } }).indexFile)
  assert.deepEqual(validateBatch({ folderUrl: 'https://drive.google.com/x', indexFile: { path: 'p', name: 'a.csv' } }), {})
})

test('only graphic submissions require a template answer', () => {
  assert.ok(validateSubmission(valid({ isTemplate: null })).isTemplate)
  for (const mediaType of ['video', 'product_mockup'] as const) {
    const input = valid({ mediaType, isTemplate: null, videoLength: '1:30', playerTimestamps: '0:12' })
    assert.deepEqual(validateSubmission(input), {})
    assert.equal(normalizeSubmission(input).isTemplate, false)
  }
})

test('a stale or forged template flag cannot restrict a video or change its usage answer', () => {
  const video = valid({
    mediaType: 'video', isTemplate: true, videoLength: '1:30', playerTimestamps: '0:12',
    alreadyUsed: true, newSponsorNames: ['Another sponsor'],
  })
  assert.deepEqual(validateSubmission(video), {})
  assert.equal(alreadyUsedLocked(video), false)
  assert.equal(normalizeSubmission(video).isTemplate, false)
  const stored = toStoredFields(video)
  assert.equal(stored.isTemplate, false)
  assert.equal(stored.alreadyUsed, true)
  assert.deepEqual(stored.newSponsorNames, ['Another sponsor'])
  assert.equal(validateSubmission({ ...video, alreadyUsed: null }).alreadyUsed, 'Choose one.')
})

test('a product mockup cannot retain an already-used answer, even when Neither is selected', () => {
  for (const alreadyUsed of [true, false, null]) {
    const input = valid({ mediaType: 'product_mockup', productKind: 'neither', isTemplate: false, alreadyUsed })
    assert.deepEqual(validateSubmission(input), {})
    assert.equal(alreadyUsedLocked(input), true)
    assert.equal(toStoredFields(input).alreadyUsed, false)
  }
})
