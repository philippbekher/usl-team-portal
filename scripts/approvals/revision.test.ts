import assert from 'node:assert/strict'
import { test } from 'node:test'
import { revisionInput } from '../../supabase/functions/_shared/approvals/revision-model.ts'
import { validateSubmission } from '../../supabase/functions/_shared/approvals/rules.ts'

const row = { submission_code: 'CLUB-2026-001', media_type: 'graphic', product_kind: 'neither', platform_control: ['club'], usage_channels: ['social_media'], usage_other: 'Billboard', first_use_date: '2026-12-01', run_through_date: '2026-12-31', is_template: true, already_used: false, material_type_code: 'other', status: 'approved', received_at: '2026-01-01', reply_by: '2026-01-06', template_code: 'CLUB-T-2026-001', submitted_by: 'old-user', stagedFiles: [{ path: 'old-upload', name: 'old.png' }], links: ['https://example.test/old.png'] }
const refs = { players: ['11111111-1111-4111-8111-111111111111'], sponsors: ['22222222-2222-4222-8222-222222222222'], affiliates: ['33333333-3333-4333-8333-333333333333'], materialActive: true }
test('resubmission copies editable usage, template and reference answers and links the chosen version', () => {
  const input = revisionInput(row, refs)
  assert.equal(input.revisionOf, row.submission_code)
  assert.deepEqual(input.playerIds, [], 'Template revisions must not carry hidden player selections')
  assert.deepEqual(input.sponsorIds, refs.sponsors)
  assert.deepEqual(input.affiliateIds, refs.affiliates)
  assert.equal(input.isTemplate, true)
  assert.equal(input.firstUseDate, '2026-12-01')
  assert.equal(input.runThroughDate, '2026-12-31')
  assert.deepEqual(input.platformControl, ['club'])
  assert.equal(input.materialTypeCode, 'other')
})
test('previous decisions, identity, upload paths and old share links do not become a new submission', () => {
  const input = revisionInput(row, refs)
  assert.deepEqual(input.stagedFiles, [])
  assert.deepEqual(input.links, [])
  assert.deepEqual(input.newSponsorNames, [])
  assert.equal('status' in input, false)
  assert.equal('reply_by' in input, false)
  assert.equal('template_code' in input, false)
  assert.equal('submitted_by' in input, false)
  assert.equal(validateSubmission(input).files, 'Upload at least one file or paste a share link.')
})
test('video and product details preserve their editable display formats', () => {
  const input = revisionInput({ ...row, media_type: 'video', video_length_seconds: 125, player_timestamps: '0:15, 1:35', product_kind: 'giveaway_premium', product_type: 'Poster', estimated_quantity: 250, licensee: 'Example', distribution_date: '2026-12-10', distribution_event: 'Match day' }, refs)
  assert.equal(input.videoLength, '2:05')
  assert.equal(input.playerTimestamps, '0:15, 1:35')
  assert.equal(input.isTemplate, false)
  assert.deepEqual(input.playerIds, refs.players, 'Ordinary revisions retain their player selections')
  assert.equal(input.estimatedQuantity, '250')
  assert.equal(input.distributionDate, '2026-12-10')
  assert.equal(input.productType, 'Poster')
})
test('unavailable material requires a new choice; template revisions allow unknown players', () => {
  const input = revisionInput(row, { ...refs, materialActive: false, players: [] })
  assert.equal(input.materialTypeCode, '')
  assert.equal(validateSubmission(input).playerIds, undefined)
  assert.equal(validateSubmission({ ...input, isTemplate: false }).playerIds, 'Add at least one player.')
})
