import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FunctionsHttpError } from '@supabase/supabase-js'

import type { BatchIndexError } from '../../../supabase/functions/_shared/batch-index.ts'
import { db } from '@/approvals/lib/db'
import type { BatchFieldErrors, FieldErrors, SubmissionInput, BatchInput, Track } from '@/approvals/lib/rules'
import { useAuth } from '@/lib/auth'
import { supabase } from '@/lib/supabase'
import { usePortalAccess } from '@/lib/portal-access'
import type { TeamSubmissionDetail, TeamSubmissionItem } from '@/approvals/lib/submissions'
import type { TeamRevision } from '../../../supabase/functions/_shared/approvals/revision-model.ts'

// Form lookups use Postgres RLS. Dashboard reads and all writes go through the
// "approvals" Edge Function, which resolves the caller's assigned organization.

function useUserId() {
  const { session } = useAuth()
  const access = usePortalAccess()
  return access.isSuccess && access.data.image_rights_approvals ? session?.user.id : undefined
}

export function useOrganization() {
  const userId = useUserId()
  const access = usePortalAccess()
  return useQuery({
    queryKey: ['approvals', 'organization', userId, access.data?.team_id],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await db
        .from('approvals_organizations')
        .select('id, name, org_code, team_airtable_rec_id, track, league:approvals_leagues(name)')
        .maybeSingle()
      if (error) throw error
      return data
    },
  })
}

export type Organization = NonNullable<ReturnType<typeof useOrganization>['data']>

export function useMaterialTypes() {
  const userId = useUserId()
  return useQuery({
    queryKey: ['approvals', 'material-types', userId],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await db
        .from('approvals_material_types')
        .select('code, label')
        .eq('is_active', true)
        .order('sort_order')
      if (error) throw error
      return data
    },
  })
}

export function useSponsors(organizationId: string | undefined) {
  return useQuery({
    queryKey: ['approvals', 'sponsors', organizationId],
    enabled: !!organizationId,
    queryFn: async () => {
      const { data, error } = await db.from('approvals_sponsors').select('id, name, status').order('name')
      if (error) throw error
      return data
    },
  })
}

export function useAffiliates(organizationId: string | undefined) {
  return useQuery({
    queryKey: ['approvals', 'affiliates', organizationId],
    enabled: !!organizationId,
    queryFn: async () => {
      const { data, error } = await db.from('approvals_affiliates').select('id, name, status').order('name')
      if (error) throw error
      return data
    },
  })
}

/** The club's own active players; RLS hides every other club's. */
export function useRoster(organizationId: string | undefined) {
  return useQuery({
    queryKey: ['approvals', 'roster', organizationId],
    enabled: !!organizationId,
    queryFn: async () => {
      const { data, error } = await db
        .from('approvals_players')
        .select('id, full_name')
        .eq('is_active', true)
        .order('full_name')
      if (error) throw error
      return data
    },
  })
}

export class ApprovalsError extends Error {
  readonly code: string
  readonly fields: FieldErrors & BatchFieldErrors

  readonly indexIssues: BatchIndexError[]
  readonly indexIssueCount: number

  constructor(code: string, fields: FieldErrors & BatchFieldErrors = {}, indexIssues: BatchIndexError[] = [], indexIssueCount = 0) {
    super(code)
    this.code = code
    this.fields = fields
    this.indexIssues = indexIssues
    this.indexIssueCount = indexIssueCount
  }
}

async function callApprovals<T>(route: string, body: unknown): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(`approvals/${route}`, { body: body as Record<string, unknown> })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const payload = await error.context.json().catch(() => null)
      throw new ApprovalsError(payload?.error ?? 'unknown', payload?.fields, payload?.indexIssues, payload?.indexIssueCount)
    }
    throw new ApprovalsError('network')
  }
  return data!
}

export type SubmissionResult = {
  id?: string
  submissionCode: string
  receivedAt: string
  replyBy: string | null
  track: Track
  version: number
  emailSent: boolean
  unsupportedFiles: string[]
}

export const submitSubmission = (idempotencyKey: string, input: SubmissionInput) =>
  callApprovals<SubmissionResult>('submit', { idempotencyKey, input })

export type BatchResult = { id: string; seasonYear: number; submittedAt: string; emailSent: boolean }

export const submitBatch = (idempotencyKey: string, input: BatchInput) =>
  callApprovals<BatchResult>('batch', { idempotencyKey, input })

/** Refreshes the player mirror if it's stale. The server decides whether anything runs. */
export const syncPlayers = (force = false) => callApprovals<{ synced: boolean }>('sync-players', { force })

async function readApprovals<T>(path: string): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(`approvals/${path}`, { method: 'GET' })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const body = await error.context.json().catch(() => null)
      throw new ApprovalsError(body?.error ?? 'unknown')
    }
    throw new ApprovalsError('network')
  }
  return data!
}
function useApprovalRead<T>(key: string[], path: string, orgId: string, enabled = true) {
  const userId = useUserId()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['approvals', ...key, userId, orgId],
    enabled: enabled && !!userId && !!orgId,
    queryFn: () => readApprovals<T>(path),
    staleTime: 10_000, refetchInterval: 30_000, refetchOnWindowFocus: true,
    retry: (count, error) => !(error instanceof ApprovalsError && ['not_found', 'bad_request', 'access_denied', 'unauthorized', 'org_not_provisioned'].includes(error.code)) && count < 1,
  })
  useEffect(() => {
    if (query.error instanceof ApprovalsError && ['access_denied', 'unauthorized', 'org_not_provisioned'].includes(query.error.code))
      void client.invalidateQueries({ queryKey: ['portal-access'] })
  }, [client, query.error])
  return query
}
export const useTeamSubmissions = (orgId: string) => useApprovalRead<{ submissions: TeamSubmissionItem[] }>(['submissions'], 'dashboard', orgId)
export const useTeamSubmission = (orgId: string, id: string, kind: 'submission' | 'year_end') =>
  useApprovalRead<{ submission: TeamSubmissionDetail }>(['submission', kind, id], `${kind === 'year_end' ? 'batches' : 'submissions'}/${encodeURIComponent(id)}`, orgId)
export const useTeamRevision = (orgId: string, id: string) =>
  useApprovalRead<{ revision: TeamRevision }>(['revision', id], `revisions/${encodeURIComponent(id)}`, orgId, !!id)
