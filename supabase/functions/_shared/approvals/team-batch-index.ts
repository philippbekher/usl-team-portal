import type { SupabaseClient } from '@supabase/supabase-js'
import { MAX_BATCH_INDEX_BYTES, parseBatchIndex, validateBatchRows, type BatchIndexError } from '../batch-index.ts'
import { APPROVALS_TIME_ZONE } from './rules.ts'

type TeamScope = { id: string; team_airtable_rec_id: string | null }

export function indexSizeError(size: unknown): string | null {
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return 'The index is empty or unreadable.'
  return size > MAX_BATCH_INDEX_BYTES ? 'The index exceeds the 2 MiB limit.' : null
}

// Both the club browser (RLS) and the submitting Edge Function (service role)
// explicitly scope and page lookups so duplicate names remain visible.
async function collectPages<T>(load: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = []
  const pageSize = 500
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await load(from, from + pageSize - 1)
    if (error) throw error
    rows.push(...(data ?? []))
    if (!data || data.length < pageSize) return rows
  }
}

export async function inspectTeamIndex(file: Blob, db: SupabaseClient, org: TeamScope, now = new Date()): Promise<BatchIndexError[]> {
  const sizeError = indexSizeError(file.size)
  if (sizeError) return [{ row: null, column: null, message: sizeError }]
  const parsed = await parseBatchIndex(new Uint8Array(await file.arrayBuffer()))
  if (!parsed.rows.length) return parsed.errors
  const [sponsors, players] = await Promise.all([
    collectPages<{ id: string; name: string }>((from, to) => db.from('approvals_sponsors')
      .select('id,name').eq('organization_id', org.id).order('id').range(from, to)),
    org.team_airtable_rec_id ? collectPages<{ id: string; full_name: string }>((from, to) => db.from('approvals_players')
      .select('id,full_name').eq('is_active', true).contains('team_airtable_rec_ids', [org.team_airtable_rec_id])
      .order('id').range(from, to)) : [],
  ])
  const submittedOn = new Intl.DateTimeFormat('sv-SE', {
    timeZone: APPROVALS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now)
  const { errors } = validateBatchRows(parsed.rows, { sponsors, players, submittedOn, seasonYear: Number(submittedOn.slice(0, 4)) })
  return [...parsed.errors, ...errors]
}
