import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { json } from './http.ts'
import type { UserAccessInput } from './portal-admin-rules.ts'
import { sendWelcomeEmail } from './portal-welcome-email.ts'

export async function savePortalUser(admin: SupabaseClient, actorId: string, input: UserAccessInput): Promise<Response> {
  if (input.team_id) {
    const { data: team, error } = await admin.from('teams').select('id').eq('id', input.team_id).maybeSingle()
    if (error) throw error
    if (!team) return json({ error: 'invalid_team' }, 400)
  }
  let createdUserId: string | undefined
  try {
    let userId: string
    if (input.action === 'create-user') {
      const { data, error } = await admin.auth.admin.createUser({ email: input.email, email_confirm: true })
      if (error) {
        if (error.code === 'email_exists' || error.code === 'user_already_exists') return json({ error: 'user_exists' }, 409)
        console.error('portal user creation failed', error.code)
        return json({ error: 'user_creation_failed' }, error.status === 429 ? 429 : 400)
      }
      if (!data.user) throw new Error('Auth did not return the created account')
      userId = createdUserId = data.user.id
    } else userId = input.user_id
    const { data, error } = await admin.rpc('team_portal_admin_save_user', {
      p_actor: actorId, p_user: userId, p_team: input.team_id,
      p_compensation: input.compensation_overview, p_approvals: input.image_rights_approvals,
    })
    if (error) throw error
    // Account and access now exist. Notification failure must not delete them.
    createdUserId = undefined
    const welcomeEmail = input.action === 'create-user'
      ? await sendWelcomeEmail({ email: input.email, userId, portal: 'team' }) : undefined
    return json({ user: data, ...(welcomeEmail ? { welcome_email: welcomeEmail } : {}) }, input.action === 'create-user' ? 201 : 200)
  } catch (error) {
    if (createdUserId) {
      const cleanup = await admin.auth.admin.deleteUser(createdUserId)
      if (cleanup.error) console.error('disabled portal account cleanup failed', createdUserId, cleanup.error.code)
    }
    throw error
  }
}
