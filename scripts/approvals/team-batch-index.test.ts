import test from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { BATCH_INDEX_COLUMNS, MAX_BATCH_INDEX_BYTES } from '../../supabase/functions/_shared/batch-index.ts'
import { YEAR_END_INDEX_COLUMNS, MAX_FILE_BYTES } from '../../supabase/functions/_shared/approvals/rules.ts'
import { indexSizeError, inspectTeamIndex } from '../../supabase/functions/_shared/approvals/team-batch-index.ts'

const scope = { id: 'club', team_airtable_rec_id: 'team' }
const header = BATCH_INDEX_COLUMNS.join(',')
const validRow = 'poster.png,Graphic,Brand,Alex Smith,Social media,2026-12-31'
const csv = (s: string) => new Blob([`${header}\n${s}`])
const now = new Date('2027-01-01T03:00:00Z') // Still Dec 31 for this receipt.

function catalog(duplicateOnSecondPage = false) {
  const calls: string[] = []
  const sponsorRows = [{ id: 's1', name: 'Brand' }]
  if (duplicateOnSecondPage) {
    for (let i = 1; i < 500; ++i) sponsorRows.push({ id: String(i), name: `Sponsor ${i}` })
    sponsorRows.push({ id: 's2', name: 'BRAND' })
  }
  const db = { from(table: string) {
    const selectors: unknown[] = []
    const query = {
      select() { return query },
      eq(column: string, value: string | boolean) { selectors.push([column, value]); return query },
      contains(column: string, value: string[]) { selectors.push([column, value]); return query },
      order(column: string) { assert.equal(column, 'id'); return query },
      range(from: number, to: number) {
        calls.push(table)
        if (table === 'approvals_sponsors') {
          assert.deepEqual(selectors, [['organization_id', 'club']])
          return Promise.resolve({ data: sponsorRows.slice(from, to + 1), error: null })
        }
        assert.equal(table, 'approvals_players')
        assert.deepEqual(selectors, [['is_active', true], ['team_airtable_rec_ids', ['team']]])
        return Promise.resolve({ data: [{ id: 'p1', full_name: 'Alex Smith' }], error: null })
      },
    }
    return query
  } } as unknown as SupabaseClient
  return { db, calls }
}

test('the club template and importer agree; the smaller cap applies only to indexes', () => {
  assert.deepEqual(YEAR_END_INDEX_COLUMNS, BATCH_INDEX_COLUMNS)
  assert.equal(MAX_FILE_BYTES, 50 * 1024 * 1024)
  assert.equal(indexSizeError(MAX_BATCH_INDEX_BYTES), null)
  for (const size of [undefined, null, 0, -1, MAX_BATCH_INDEX_BYTES + 1]) assert.ok(indexSizeError(size))
})

test('valid club row uses its organization, active roster and Eastern receipt date', async () => {
  const { db } = catalog()
  assert.deepEqual(await inspectTeamIndex(csv(validRow), db, scope, now), [])
})

test('ambiguity on a later sponsor page and absent club rosters block the correct cells', async () => {
  const { db, calls } = catalog(true)
  const errors = await inspectTeamIndex(csv(validRow), db, { ...scope, team_airtable_rec_id: null }, now)
  assert.equal(calls.filter(s => s === 'approvals_sponsors').length, 2)
  assert.ok(!calls.includes('approvals_players'))
  assert.deepEqual(errors.map(e => [e.row, e.column]), [[2, 'Sponsor'], [2, 'Players depicted']])
})

test('oversize or unreadable indexes fail before any catalog query', async () => {
  const { db, calls } = catalog()
  for (const blob of [new Blob([new Uint8Array(MAX_BATCH_INDEX_BYTES + 1)]), new Blob(['not a spreadsheet'])])
    assert.ok((await inspectTeamIndex(blob, db, scope)).length)
  assert.deepEqual(calls, [])
})
