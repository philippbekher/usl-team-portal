// Image Rights Approvals: the only way to write approvals data.
//
//   GET  /approvals/dashboard       team submission history
//   GET  /approvals/submissions/:id team submission details
//   GET  /approvals/batches/:id     team year-end batch details
//   GET  /approvals/revisions/:id   editable answers for a team resubmission
//   POST /approvals/submit        create a submission
//   POST /approvals/batch         create a year-end batch (streamlined orgs only)
//   POST /approvals/sync-players  refresh the player mirror if it's stale
//
// The browser can only read. IDs, track, reply-by and status are decided here and
// in Postgres, and the organization always comes from the verified JWT.
// Returns 404 for everything unless FEATURE_APPROVALS=true.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

import { corsHeaders, json } from '../_shared/http.ts'
import { getPortalAccess } from '../_shared/portal-access.ts'
import {
  batchEmail,
  type BatchSummary,
  staffBatchEmail,
  staffSubmissionEmail,
  submissionEmail,
  type SubmissionSummary,
} from '../_shared/approvals/email.ts'
import { indexSizeError, inspectTeamIndex } from '../_shared/approvals/team-batch-index.ts'
import { notifyStaff, sendOnce } from '../_shared/approvals/delivery.ts'
import {
  BUCKET,
  isIndexFile,
  isUnsupportedFile,
  isUuid,
  normalizeBatch,
  normalizeSubmission,
  parseStagedPath,
  SERVER_FIELD_ERRORS,
  type StagedFile,
  toStoredFields,
  validateBatch,
  validateSubmission,
} from '../_shared/approvals/rules.ts'
import { releasePlayerSyncLease, syncPlayers } from '../_shared/approvals/sync-players.ts'
import { listTeamSubmissions, teamSubmissionDetail } from '../_shared/approvals/dashboard.ts'
import { teamRevision } from '../_shared/approvals/revision.ts'

const STAGED_FILE_MAX_AGE = '7 days'
const ROSTER_MAX_AGE = '6 hours'
const ROSTER_FORCED_MAX_AGE = '5 minutes'

type Caller = { userId: string; email: string }
type Organization = { id: string; org_code: string; name: string; team_airtable_rec_id: string }

const reviewPortalUrl = () =>
  Deno.env.get('REVIEW_PORTAL_URL') ?? 'https://uslpa-review-portal-yegb4.ondigitalocean.app'

// verify_jwt also accepts the public anon key, so require a real user.
async function getCaller(req: Request): Promise<Caller | Response> {
  const authorization = req.headers.get('Authorization')
  if (!authorization) return json({ error: 'unauthorized' }, 401)
  const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  })
  const { data } = await client.auth.getUser()
  if (!data.user?.email) return json({ error: 'unauthorized' }, 401)
  return { userId: data.user.id, email: data.user.email }
}

async function getOrganization(admin: SupabaseClient, userId: string): Promise<Organization | Response> {
  const { data: orgId, error } = await admin.rpc('approvals_org_id_for_user', { p_user_id: userId })
  if (error) throw error
  if (!orgId) return json({ error: 'org_not_provisioned' }, 403)
  const { data, error: orgError } = await admin
    .from('approvals_organizations')
    .select('id, org_code, name, team_airtable_rec_id')
    .eq('id', orgId)
    .single()
  if (orgError) throw orgError
  return data as Organization
}

/** Confirms each staged object really exists, taking its size and type from Storage. */
async function inspectStagedFile(admin: SupabaseClient, file: StagedFile, orgCode: string) {
  const parsed = parseStagedPath(file.path, orgCode)
  if (!parsed) return null
  const { data, error } = await admin.storage.from(BUCKET).list(parsed.folder, { limit: 10 })
  if (error) throw error
  const object = data.find((o) => o.name === parsed.name)
  if (!object) return null
  return {
    storagePath: file.path,
    fileName: file.name || parsed.name,
    mimeType: (object.metadata?.mimetype as string | undefined) ?? null,
    sizeBytes: (object.metadata?.size as number | undefined) ?? null,
    isUnsupported: isUnsupportedFile(file.name || parsed.name),
  }
}

/**
 * Moves files from staging to their final folder. Runs after the commit, so a
 * failure is logged and the row simply keeps its staged path: the submission and
 * its files stay valid and nothing is lost. Safe to run twice.
 */
async function moveSubmissionFiles(admin: SupabaseClient, summary: SubmissionSummary) {
  const used = new Set<string>()
  for (const file of summary.files) {
    const baseName = file.storagePath.slice(file.storagePath.lastIndexOf('/') + 1)
    if (!file.storagePath.includes('/_staging/')) {
      used.add(baseName)
      continue
    }
    const dot = baseName.lastIndexOf('.')
    const stem = dot > 0 ? baseName.slice(0, dot) : baseName
    const extension = dot > 0 ? baseName.slice(dot) : ''
    let name = baseName
    for (let n = 2; used.has(name); n++) name = `${stem}-${n}${extension}`
    used.add(name)

    const target = `${summary.orgCode}/${summary.seasonYear}/${summary.submissionCode}/${name}`
    const { error } = await admin.storage.from(BUCKET).move(file.storagePath, target)
    if (error) {
      console.error('approvals file move failed', file.storagePath, error)
      continue
    }
    const { error: updateError } = await admin
      .from('approvals_submission_files')
      .update({ storage_path: target })
      .eq('id', file.id)
    if (updateError) console.error('approvals file path update failed', file.id, updateError)
  }
}

/** Best effort, in the background: removes uploads abandoned in closed forms. */
function sweepStagedFiles(admin: SupabaseClient, orgCode: string) {
  const sweep = async () => {
    const { data, error } = await admin.rpc('approvals_stale_staged_paths', {
      p_org_code: orgCode,
      p_older_than: STAGED_FILE_MAX_AGE,
    })
    if (error) throw error
    if (data?.length) await admin.storage.from(BUCKET).remove(data as string[])
  }
  const work = sweep().catch((error) => console.error('approvals staged sweep failed', error))
  // deno-lint-ignore no-explicit-any
  ;(globalThis as any).EdgeRuntime?.waitUntil?.(work)
}

function fieldErrorResponse(code: string) {
  const known = SERVER_FIELD_ERRORS[code]
  if (known) return json({ error: 'validation', fields: { [known.field]: known.message } }, 422)
  return null
}

async function handleSubmit(req: Request, admin: SupabaseClient, caller: Caller) {
  const body = await req.json().catch(() => null)
  const idempotencyKey = body?.idempotencyKey
  if (!isUuid(idempotencyKey)) return json({ error: 'bad_request' }, 400)

  const org = await getOrganization(admin, caller.userId)
  if (org instanceof Response) return org

  // A retry of something already committed: its files have moved, so skip
  // validation and go straight to finishing any step that didn't complete.
  const { data: existing, error: existingError } = await admin
    .from('approvals_submissions')
    .select('id')
    .eq('organization_id', org.id)
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle()
  if (existingError) throw existingError

  let summary: SubmissionSummary
  if (existing) {
    const { data, error } = await admin.rpc('approvals_submission_summary', { p_submission_id: existing.id })
    if (error) throw error
    summary = data
  } else {
    const input = normalizeSubmission(body?.input)
    const errors = validateSubmission(input)
    if (Object.keys(errors).length > 0) return json({ error: 'validation', fields: errors }, 422)

    const files = []
    for (const file of input.stagedFiles) {
      const inspected = await inspectStagedFile(admin, file, org.org_code)
      if (!inspected) return fieldErrorResponse('file_missing')!
      files.push(inspected)
    }

    const { data, error } = await admin.rpc('approvals_create_submission', {
      p_user_id: caller.userId,
      p_user_email: caller.email,
      p_payload: { ...toStoredFields(input), idempotencyKey, files },
    })
    if (error) {
      const mapped = fieldErrorResponse(error.message)
      if (mapped) return mapped
      if (error.message === 'org_not_provisioned') return json({ error: error.message }, 403)
      throw error
    }
    summary = data
  }

  await moveSubmissionFiles(admin, summary)
  const emailSent = await sendOnce(
    admin,
    'approvals_submissions',
    summary.id,
    summary.submittedByEmail,
    submissionEmail(summary),
  )
  const staffNotificationSent = await notifyStaff(
    admin,
    'approvals_submissions',
    summary.id,
    staffSubmissionEmail(summary, reviewPortalUrl()),
  )
  sweepStagedFiles(admin, org.org_code)

  return json({
    id: summary.id,
    submissionCode: summary.submissionCode,
    receivedAt: summary.receivedAt,
    replyBy: summary.replyBy,
    track: summary.track,
    version: summary.version,
    emailSent,
    staffNotificationSent,
    unsupportedFiles: summary.files.filter((f) => f.isUnsupported).map((f) => f.fileName),
  })
}

async function handleBatch(req: Request, admin: SupabaseClient, caller: Caller) {
  const body = await req.json().catch(() => null)
  const idempotencyKey = body?.idempotencyKey
  if (!isUuid(idempotencyKey)) return json({ error: 'bad_request' }, 400)

  const org = await getOrganization(admin, caller.userId)
  if (org instanceof Response) return org

  const { data: existing, error: existingError } = await admin
    .from('approvals_year_end_batches')
    .select('id')
    .eq('organization_id', org.id)
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle()
  if (existingError) throw existingError

  const input = normalizeBatch(body?.input)
  if (!existing) {
    const errors = validateBatch(input)
    if (Object.keys(errors).length > 0) return json({ error: 'validation', fields: errors }, 422)
    const inspected = await inspectStagedFile(admin, input.indexFile!, org.org_code)
    if (!inspected || !isIndexFile(inspected.fileName)) {
      return json({ error: 'validation', fields: { indexFile: "The upload didn't finish. Upload it again." } }, 422)
    }
    const sizeError = indexSizeError(inspected.sizeBytes)
    if (sizeError) return json({ error: 'validation', fields: { indexFile: sizeError } }, 422)
    const { data: index, error: readError } = await admin.storage.from(BUCKET).download(inspected.storagePath)
    if (readError || !index) {
      return json({ error: 'validation', fields: { indexFile: 'The index could not be read. Upload it again.' } }, 422)
    }
    const problems = await inspectTeamIndex(index, admin, org)
    if (problems.length) {
      return json({ error: 'validation', fields: { indexFile: 'Correct the spreadsheet and upload it again.' },
        indexIssues: problems.slice(0, 50), indexIssueCount: problems.length }, 422)
    }
  }

  const { data, error } = await admin.rpc('approvals_create_year_end_batch', {
    p_user_id: caller.userId,
    p_user_email: caller.email,
    p_payload: {
      idempotencyKey,
      folderUrl: input.folderUrl,
      indexFilePath: input.indexFile?.path,
      indexFileName: input.indexFile?.name,
    },
  })
  if (error) {
    if (error.message === 'not_streamlined' || error.message === 'org_not_provisioned') {
      return json({ error: error.message }, 403)
    }
    throw error
  }
  const summary = data as BatchSummary

  if (summary.indexFilePath.includes('/_staging/')) {
    const name = summary.indexFilePath.slice(summary.indexFilePath.lastIndexOf('/') + 1)
    const target = `${summary.orgCode}/${summary.seasonYear}/year-end/${summary.id}/${name}`
    const { error: moveError } = await admin.storage.from(BUCKET).move(summary.indexFilePath, target)
    if (moveError) {
      console.error('approvals batch file move failed', moveError)
    } else {
      await admin.from('approvals_year_end_batches').update({ index_file_path: target }).eq('id', summary.id)
    }
  }

  const emailSent = await sendOnce(
    admin,
    'approvals_year_end_batches',
    summary.id,
    summary.submittedByEmail,
    batchEmail(summary),
  )
  const staffNotificationSent = await notifyStaff(
    admin,
    'approvals_year_end_batches',
    summary.id,
    staffBatchEmail(summary, reviewPortalUrl()),
  )

  return json({ id: summary.id, seasonYear: summary.seasonYear, submittedAt: summary.submittedAt, emailSent, staffNotificationSent })
}

async function handleSyncPlayers(req: Request, admin: SupabaseClient, caller: Caller) {
  const org = await getOrganization(admin, caller.userId)
  if (org instanceof Response) return org

  const body = await req.json().catch(() => null)
  const { data: acquired, error } = await admin.rpc('approvals_acquire_player_sync', {
    p_max_age: body?.force === true ? ROSTER_FORCED_MAX_AGE : ROSTER_MAX_AGE,
  })
  if (error) throw error
  if (!acquired) return json({ synced: false })

  try {
    return json({ synced: true, ...(await syncPlayers(admin)) })
  } catch (syncError) {
    await releasePlayerSyncLease(admin)
    throw syncError
  }
}

const routes: Record<string, typeof handleSubmit> = {
  submit: handleSubmit,
  batch: handleBatch,
  'sync-players': handleSyncPlayers,
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (Deno.env.get('FEATURE_APPROVALS') !== 'true') return json({ error: 'not_found' }, 404)

  const url = new URL(req.url)
  const segments = url.pathname.split('/').filter(Boolean)
  const path = segments.slice(segments.indexOf('approvals') + 1)
  const read = req.method === 'GET' && ((path.length === 1 && path[0] === 'dashboard') || (path.length === 2 && ['submissions', 'batches', 'revisions'].includes(path[0])))
  const handler = routes[segments.at(-1) ?? '']
  if (!read && (!handler || req.method !== 'POST')) return json({ error: 'not_found' }, 404)

  const caller = await getCaller(req)
  if (caller instanceof Response) return caller

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })

  try {
    const access = await getPortalAccess(admin, caller.userId)
    if (!access.image_rights_approvals) return json({ error: 'access_denied' }, 403)
    if (read) {
      if (url.search || (path.length === 2 && !isUuid(path[1]))) return json({ error: 'bad_request' }, 400)
      const org = await getOrganization(admin, caller.userId)
      if (org instanceof Response) return org
      if (path[0] === 'dashboard') return json({ submissions: await listTeamSubmissions(admin, org.id) })
      if (path[0] === 'revisions') {
        const revision = await teamRevision(admin, org.id, org.team_airtable_rec_id, path[1])
        return revision ? json({ revision }) : json({ error: 'not_found' }, 404)
      }
      const submission = await teamSubmissionDetail(admin, org.id, path[1], path[0] === 'batches' ? 'year_end' : 'submission')
      return submission ? json({ submission }) : json({ error: 'not_found' }, 404)
    }
    return await handler(req, admin, caller)
  } catch (error) {
    console.error('approvals request failed', error)
    return json({ error: 'server_error' }, 500)
  }
})
