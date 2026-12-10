// Opt-in deployed-function check. Mail goes only to Resend's delivery simulator.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

assert.equal(process.env.RUN_LIVE_WELCOME_TESTS, 'true', 'Set RUN_LIVE_WELCOME_TESTS=true to run isolated live checks')
const url = process.env.VITE_SUPABASE_URL
assert.equal(url, 'https://hhjwscudrubwoaddzbmr.supabase.co')
const options = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, options)
const checked = async promise => { const { data, error } = await promise; if (error) throw error; return data }
const run = randomUUID(), team = randomUUID(), people = new Set(), addresses = new Set()
const email = kind => { const value = `delivered+portal-${kind}-${run}@resend.dev`; addresses.add(value); return value }
let token
async function call(body, status) {
  const response = await fetch(`${url}/functions/v1/team-portal-admin`, {
    method: 'POST', headers: { apikey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
  })
  const data = await response.json()
  assert.equal(response.status, status, JSON.stringify(data))
  return data
}
try {
  const actor = (await checked(admin.auth.admin.createUser({ email: email('actor'), email_confirm: true }))).user
  people.add(actor.id)
  await checked(admin.from('team_portal_users').update({ admin: true }).eq('user_id', actor.id))
  const signIn = await checked(admin.auth.admin.generateLink({ type: 'magiclink', email: actor.email }))
  const client = createClient(url, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, options)
  token = (await checked(client.auth.verifyOtp({ token_hash: signIn.properties.hashed_token, type: 'magiclink' }))).session.access_token
  await checked(admin.from('teams').insert({ id: team, airtable_rec_id: `rec${randomBytes(7).toString('hex')}`, name: `QA welcome mail ${run}` }))
  const created = await call({ action: 'create-user', email: email('team'), team_id: team, compensation_overview: true, image_rights_approvals: false }, 201)
  people.add(created.user.user_id)
  assert.equal(created.welcome_email, 'sent', 'Team welcome must be accepted by Resend')
  assert.equal(created.user.team_id, team)
  const account = (await checked(admin.auth.admin.getUserById(created.user.user_id))).user
  assert.ok(account.email_confirmed_at)
  assert.ok(!account.invited_at, 'Welcome mail must preserve email-code sign-in')
  const login = await checked(admin.auth.admin.generateLink({ type: 'magiclink', email: account.email }))
  const signedIn = await checked(createClient(url, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, options).auth.verifyOtp({ token_hash: login.properties.hashed_token, type: 'magiclink' }))
  assert.equal(signedIn.user.id, account.id)

  const leagues = await checked(admin.from('approvals_organizations').select('id').eq('organization_type', 'league').limit(1))
  assert.ok(leagues.length, 'Expected an existing league organization')
  const leagueEmail = email('league')
  const added = await call({ action: 'add-league-user', email: leagueEmail, organization_id: leagues[0].id, display_name: 'QA Welcome Mail' }, 201)
  people.add(added.representative.user_id)
  assert.equal(added.account_created, true)
  assert.equal(added.welcome_email, 'sent', 'League welcome must be accepted by Resend')
  const reused = await call({ action: 'add-league-user', email: leagueEmail, organization_id: leagues[0].id, display_name: 'QA Welcome Mail' }, 200)
  assert.equal(reused.account_created, false)
  assert.equal(reused.welcome_email, 'sent')
  assert.equal(reused.representative.user_id, added.representative.user_id)
  console.log('Live welcome checks passed: team/league provider acceptance, existing-account reuse, passwordless sign-in and preserved permissions. Recipients: Resend delivery simulator only.')
} finally {
  // Recover IDs even if a response was lost after creating the account.
  for (let page = 1; ; page++) {
    const listed = await checked(admin.auth.admin.listUsers({ page, perPage: 1000 }))
    for (const user of listed.users) if (addresses.has(user.email)) people.add(user.id)
    if (listed.users.length < 1000) break
  }
  for (const id of people) await checked(admin.auth.admin.deleteUser(id))
  await checked(admin.from('teams').delete().eq('id', team))
  console.log('Removed isolated live-check accounts, league memberships and team.')
}
