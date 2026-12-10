import { FunctionsHttpError } from '@supabase/supabase-js'

import { supabase } from '@/lib/supabase'

export type PortalTeamOption = { id: string; name: string }
export type ManagedPortalUser = {
  user_id: string
  email: string | null
  team_id: string | null
  compensation_overview: boolean
  image_rights_approvals: boolean
  admin: boolean
  updated_at: string
}
export type UserAccessValues = Pick<ManagedPortalUser, 'team_id' | 'compensation_overview' | 'image_rights_approvals'>
export type LeagueOrganizationOption = { id: string; name: string; org_code: string }
export type ManagedLeagueUser = {
  organization_id: string; user_id: string; email: string | null; display_name: string | null
  is_active: boolean; created_at: string; league_name: string; org_code: string
}
export type LeagueAccessValues = Pick<ManagedLeagueUser, 'organization_id' | 'display_name' | 'is_active'>
export type WelcomeEmailStatus = 'sent' | 'failed'

const ERROR_MESSAGES: Record<string, string> = {
  not_admin: 'Administrator access is required. Refresh the page to check your access.',
  unauthorized: 'Your session has expired. Please sign in again.',
  user_exists: 'This email already has an account. Find the user below to update their access.',
  user_not_found: 'This account no longer exists. Refresh the users list.',
  invalid_team: 'Select an available team and try again.',
  invalid_league: 'Select an available league and try again.',
  membership_not_found: 'This league membership no longer exists. Refresh the list.',
  league_already_active: 'This account already has active access to another league. Change the league on its active membership instead.',
  bad_request: 'Check the form fields and try again.',
  user_creation_failed: 'The account could not be created. Check the email address and try again.',
  user_deletion_failed: 'The account could not be deleted. Please try again.',
}

export class PortalAdminError extends Error {
  readonly code: string

  constructor(code: string) {
    super(ERROR_MESSAGES[code] ?? 'Unable to complete this request. Please try again.')
    this.code = code
  }
}

async function request<T>(body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>('team-portal-admin', { body })
  if (error) {
    const details = error instanceof FunctionsHttpError ? await error.context.json().catch(() => null) : null
    throw new PortalAdminError(details?.error ?? 'network')
  }
  return data!
}

export const fetchPortalTeams = async () => (await request<{ teams: PortalTeamOption[] }>({ action: 'teams' })).teams
export const fetchPortalUsers = async () => (await request<{ users: ManagedPortalUser[] }>({ action: 'list-users' })).users
export const createPortalUser = async (email: string, access: UserAccessValues) =>
  request<{ user: ManagedPortalUser; welcome_email: WelcomeEmailStatus }>({ action: 'create-user', email, ...access })
export const updatePortalUser = async (userId: string, access: UserAccessValues) =>
  (await request<{ user: ManagedPortalUser }>({ action: 'update-user', user_id: userId, ...access })).user
export const deletePortalUser = (userId: string) => request<{ user_id: string }>({ action: 'delete-user', user_id: userId })

export const fetchLeagueOrganizations = async () => (await request<{ organizations: LeagueOrganizationOption[] }>({ action: 'league-organizations' })).organizations
export const fetchLeagueUsers = async () => (await request<{ representatives: ManagedLeagueUser[] }>({ action: 'list-league-users' })).representatives
export const addLeagueUser = (email: string, organization_id: string, display_name: string | null) =>
  request<{ representative: LeagueAccessValues; account_created: boolean; welcome_email: WelcomeEmailStatus }>({ action: 'add-league-user', email, organization_id, display_name })
export const saveLeagueUser = (user_id: string, previous_organization_id: string, values: LeagueAccessValues) =>
  request<{ representative: LeagueAccessValues; account_created: boolean }>({ action: 'save-league-user', user_id, previous_organization_id, ...values })
