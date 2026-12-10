import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { json } from './http.ts'
import { parseLeagueAdminInput } from './league-admin-rules.ts'
import { sendWelcomeEmail } from './portal-welcome-email.ts'

const ACTIONS = ['league-organizations', 'list-league-users', 'add-league-user', 'save-league-user']

/** Auth is authoritative for email. Never change team profiles to grant a league. */
async function findAuthAccount(admin: SupabaseClient, email: string) {
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw error
    const user = data.users.find(user => user.email?.trim().toLowerCase() === email)
    if (user) return user
    if (data.users.length < 1000) return null
  }
}

/** Called only after getUser and getPortalAccess have verified a current admin. */
export async function handleLeagueAdmin(admin: SupabaseClient, actorId: string, body: Record<string, unknown>): Promise<Response | null> {
  if (typeof body.action !== 'string' || !ACTIONS.includes(body.action)) return null
  try {
    if (body.action === 'league-organizations' || body.action === 'list-league-users') {
      if (Object.keys(body).some(key => key !== 'action')) return json({ error: 'bad_request' }, 400)
      const organizations = body.action === 'league-organizations'
      const records: Record<string, unknown>[] = []
      for (let start = 0; ; start += 500) {
        const query = organizations
          ? admin.from('approvals_organizations').select('id,name,org_code').eq('organization_type', 'league').order('name').order('id')
          : admin.from('approvals_league_reps').select('organization_id,user_id,display_name,is_active,created_at,organization:approvals_organizations!inner(name,org_code,organization_type)')
            .eq('organization.organization_type', 'league').order('created_at', { ascending: false }).order('organization_id').order('user_id')
        const { data, error } = await query.range(start, start + 499)
        if (error) throw error
        records.push(...(data ?? []))
        if (!data || data.length < 500) break
      }
      if (organizations) return json({ organizations: records })
      // A representative can have several historical memberships. Resolve each
      // Auth identity once, in bounded batches, without exposing account metadata.
      const emails = new Map<string, string | null>()
      const ids = [...new Set(records.map(row => String(row.user_id)))]
      for (let start = 0; start < ids.length; start += 10) {
        await Promise.all(ids.slice(start, start + 10).map(async id => {
          const { data, error } = await admin.auth.admin.getUserById(id)
          if (error && error.status !== 404) throw error
          emails.set(id, data.user?.email ?? null)
        }))
      }
      return json({ representatives: records.map(row => {
        const org = (Array.isArray(row.organization) ? row.organization[0] : row.organization) as Record<string, unknown>
        return { organization_id: row.organization_id, user_id: row.user_id, email: emails.get(String(row.user_id)) ?? null,
          display_name: row.display_name, is_active: row.is_active, created_at: row.created_at, league_name: org.name, org_code: org.org_code }
      }) })
    }
    const input = parseLeagueAdminInput(body)
    if (!input) return json({ error: 'bad_request' }, 400)
    // Validate league identity before creating an Auth account.
    const { data: league, error: leagueError } = await admin.from('approvals_organizations')
      .select('id').eq('id', input.organization_id).eq('organization_type', 'league').maybeSingle()
    if (leagueError) throw leagueError
    if (!league) return json({ error: 'invalid_league' }, 400)
    let userId: string, accountCreated = false
    if (input.action === 'add-league-user') {
      let user = await findAuthAccount(admin, input.email)
      if (!user) {
        const created = await admin.auth.admin.createUser({ email: input.email, email_confirm: true })
        if (created.error) {
          // Another request may have created this shared account after lookup.
          if (['email_exists', 'user_already_exists'].includes(created.error.code ?? '')) user = await findAuthAccount(admin, input.email)
          if (!user) return json({ error: 'user_creation_failed' }, created.error.status === 429 ? 429 : 400)
        } else { user = created.data.user; accountCreated = true }
      }
      if (!user) throw new Error('Auth did not return the account')
      userId = user.id
    } else userId = input.user_id
    const { data, error } = await admin.rpc('team_portal_admin_save_league_rep', {
      p_actor: actorId, p_user: userId, p_organization: input.organization_id, p_display_name: input.display_name,
      p_active: input.action === 'add-league-user' ? true : input.is_active,
      p_previous_organization: input.action === 'add-league-user' ? null : input.previous_organization_id,
    })
    if (error) throw error
    const welcomeEmail = input.action === 'add-league-user'
      ? await sendWelcomeEmail({ email: input.email, userId, portal: 'league', organizationId: input.organization_id }) : undefined
    return json({ representative: data, account_created: accountCreated, ...(welcomeEmail ? { welcome_email: welcomeEmail } : {}) }, accountCreated ? 201 : 200)
  } catch (error) {
    const value = error as { code?: string; message?: string }
    if (value.code === '42501') return json({ error: 'not_admin' }, 403)
    if (value.code === 'P0002') return json({ error: value.message === 'membership_not_found' ? 'membership_not_found' : 'user_not_found' }, 404)
    if (value.code === 'P0001' && value.message === 'league_already_active') return json({ error: 'league_already_active' }, 409)
    if (value.code === '23505') return json({ error: 'league_already_active' }, 409)
    if (value.code === '22023' || value.code === '23503') return json({ error: 'invalid_league' }, 400)
    // Retain a newly created, disabled account if saving the membership fails.
    // A retry reuses it; deleting it could destroy concurrently granted access.
    console.error('league administration failed', value.code ?? 'unknown')
    return json({ error: 'server_error' }, 500)
  }
}
