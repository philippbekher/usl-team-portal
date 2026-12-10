// Isolated authorization checks. Temporary accounts only; account creation and
// generated sign-in links do not send email. No submissions, uploads or real
// account permissions are changed. Run after deploying the admin migration/API.
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'

const url = process.env.VITE_SUPABASE_URL
if (url !== 'https://hhjwscudrubwoaddzbmr.supabase.co') throw new Error('Unexpected project')
const options = { auth: { persistSession: false, autoRefreshToken: false } }
const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, options)
const checked = async promise => {
  const { data, error } = await promise
  if (error) throw error
  return data
}
const [team, otherTeam] = await Promise.all(['Testing team 3', 'Testing team 2'].map(name =>
  checked(service.from('teams').select('id,name').eq('name', name).single()),
))
const people = []
const fixtureEmails = new Set()
const email = () => {
  const value = `portal-admin-${crypto.randomUUID()}@example.test`
  fixtureEmails.add(value)
  return value
}

async function identity() {
  const address = email()
  const user = await checked(service.auth.admin.createUser({ email: address, email_confirm: true, user_metadata: { admin: true } }))
  const person = { id: user.user.id, email: address, client: createClient(url, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, options) }
  people.push(person)
  const profile = await checked(service.from('team_portal_users').select('*').eq('user_id', person.id).single())
  assert.equal(profile.admin, false, 'User metadata must not grant administrator access')
  const link = await checked(service.auth.admin.generateLink({ type: 'magiclink', email: address }))
  const verified = await checked(person.client.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' }))
  person.token = verified.session.access_token
  person.session = verified.session
  return person
}

async function call(person, path, body) {
  const response = await fetch(`${url}/functions/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { apikey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${person.token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(45000),
  })
  return { status: response.status, body: await response.json() }
}
const manage = (person, body) => call(person, 'team-portal-admin', body)
let actor

try {
  actor = await identity()
  const ordinary = await identity()
  assert.equal((await manage(ordinary, { action: 'list-users' })).status, 403)
  assert.equal((await manage(ordinary, { action: 'teams' })).status, 403)
  assert.equal((await call(ordinary, `team-summary?team=${otherTeam.id}`)).status, 403)
  await checked(service.from('team_portal_users').update({ admin: true, team_id: team.id }).eq('user_id', actor.id))

  const teams = await manage(actor, { action: 'teams' })
  assert.equal(teams.status, 200)
  assert.ok(teams.body.teams.some(t => t.id === otherTeam.id))
  const users = await manage(actor, { action: 'list-users' })
  assert.equal(users.status, 200)
  assert.ok(users.body.users.some(u => u.user_id === ordinary.id))
  assert.deepEqual(await checked(actor.client.from('teams').select('id')), [{ id: team.id }], 'Admin previews must not broaden team RLS')
  assert.deepEqual(await checked(actor.client.from('team_portal_users').select('user_id')), [{ user_id: actor.id }])
  const selfPromotion = await ordinary.client.from('team_portal_users').update({ admin: true }).eq('user_id', ordinary.id)
  assert.ok(selfPromotion.error)

  const preview = await call(actor, `team-summary?team=${otherTeam.id}`)
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  const histogram = await call(actor, `compensation-histogram?metric=salary&team=${otherTeam.id}`)
  assert.ok([200, 404].includes(histogram.status), JSON.stringify(histogram.body))
  assert.equal((await call(actor, `league-players?team=${otherTeam.id}`)).status, 403)
  assert.equal((await call(actor, 'league-players')).status, 403)
  assert.equal((await call(actor, 'approvals/submit', {})).status, 403)
  assert.deepEqual(await checked(actor.client.from('approvals_material_types').select('code')), [])
  const unchanged = await checked(service.from('team_portal_users').select('team_id').eq('user_id', actor.id).single())
  assert.equal(unchanged.team_id, team.id)
  await checked(service.from('team_portal_users').update({ team_id: null }).eq('user_id', actor.id))
  assert.equal((await call(actor, `team-summary?team=${otherTeam.id}`)).status, 200, 'An unassigned admin can preview compensation')

  const newEmail = email()
  const input = { action: 'create-user', email: newEmail, team_id: team.id, compensation_overview: true, image_rights_approvals: false }
  const created = await manage(actor, input)
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const newId = created.body.user.user_id
  assert.equal(created.body.user.admin, false)
  assert.equal(created.body.user.team_id, team.id)
  assert.equal(created.body.user.compensation_overview, true)
  assert.equal(created.body.user.image_rights_approvals, false)
  const authAccount = await checked(service.auth.admin.getUserById(newId))
  assert.ok(authAccount.user.email_confirmed_at)
  assert.ok(!authAccount.user.invited_at, 'Welcome email must preserve email-code Auth rather than an expiring Auth invitation')
  assert.ok(['sent', 'failed'].includes(created.body.welcome_email), 'Creation must report welcome email status')
  assert.equal((await manage(actor, input)).status, 409)
  assert.equal((await manage(actor, { ...input, email: email(), admin: true })).status, 400)
  const invalidEmail = email()
  assert.equal((await manage(actor, { ...input, email: invalidEmail, team_id: crypto.randomUUID() })).status, 400)
  assert.deepEqual(await checked(service.from('team_portal_users').select('user_id').eq('email', invalidEmail)), [])

  const update = { action: 'update-user', user_id: newId, team_id: otherTeam.id, compensation_overview: false, image_rights_approvals: true }
  const saved = await manage(actor, update)
  assert.equal(saved.status, 200)
  assert.equal(saved.body.user.team_id, otherTeam.id)
  assert.equal(saved.body.user.image_rights_approvals, true)
  assert.equal(saved.body.user.compensation_overview, false)
  assert.equal(saved.body.user.admin, false)
  assert.equal((await manage(actor, { ...update, admin: true })).status, 400)
  assert.equal((await manage(actor, { ...update, user_id: crypto.randomUUID() })).status, 404)
  const history = await checked(service.from('team_portal_admin_audit').select('actor_id,subject_id').eq('actor_id', actor.id))
  assert.equal(history.length, 2)
  assert.ok(history.every(row => row.subject_id === newId))

  if (process.env.PORTAL_ADMIN_BROWSER_URL) {
    const { chromium } = await import('playwright')
    const { mkdir } = await import('node:fs/promises')
    const artifacts = process.env.PORTAL_ADMIN_SCREENSHOTS || 'screenshots/portal-admin-live'
    await mkdir(artifacts, { recursive: true })
    const browser = await chromium.launch({ channel: 'chrome', headless: true })
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
      await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), {
        key: `sb-${new URL(url).hostname.split('.')[0]}-auth-token`, session: actor.session,
      })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`${process.env.PORTAL_ADMIN_BROWSER_URL}/users`)
      await page.getByRole('heading', { name: 'Team portal users', exact: true }).waitFor()
      const address = email()
      const form = page.getByRole('form', { name: 'Add user', exact: true })
      await form.getByLabel('Email', { exact: true }).fill(address)
      await form.getByLabel('Team', { exact: true }).selectOption(team.id)
      await form.getByLabel('Compensation overview', { exact: true }).check()
      await form.getByRole('button', { name: 'Add user', exact: true }).click()
      await page.getByRole('status').filter({ hasText: `${address} was added` }).waitFor()
      const row = page.getByRole('article', { name: `Access for ${address}`, exact: true })
      await row.getByLabel('Compensation overview', { exact: true }).uncheck()
      await row.getByLabel('Image Rights Approvals', { exact: true }).check()
      await row.getByLabel('Team', { exact: true }).selectOption(otherTeam.id)
      await row.getByRole('button', { name: 'Save access', exact: true }).click()
      await row.getByRole('status').filter({ hasText: 'Access saved.' }).waitFor()
      const profile = await checked(service.from('team_portal_users').select('*').eq('email', address).single())
      assert.equal(profile.admin, false)
      assert.equal(profile.team_id, otherTeam.id)
      assert.equal(profile.compensation_overview, false)
      assert.equal(profile.image_rights_approvals, true)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0) })
        await page.screenshot({ path: `${artifacts}/users-${width}.png`, fullPage: true })
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width)
      }
      await page.getByRole('link', { name: 'Compensation overview', exact: true }).click()
      await page.getByLabel('Preview team', { exact: true }).selectOption(otherTeam.id)
      await page.locator('aside h2').filter({ hasText: preview.body.name }).waitFor()
      assert.equal(await page.getByRole('heading', { name: 'League Players', exact: true }).count(), 0)
      assert.equal(await page.getByRole('link', { name: 'Image Rights Approvals', exact: true }).count(), 0)
      assert.deepEqual(errors, [])
      console.log('Live browser checks passed: added and edited a temporary account through the Users screen, verified saved values in Supabase, checked both viewport widths, and previewed another team without changing membership.')
      await context.close()
    } finally { await browser.close() }
  }

  await checked(service.from('team_portal_users').update({ admin: false }).eq('user_id', actor.id))
  assert.equal((await manage(actor, { action: 'teams' })).status, 403, 'Revoking admin takes effect with the existing JWT')
  assert.equal((await manage(actor, update)).status, 403)
  assert.equal((await call(actor, `team-summary?team=${otherTeam.id}`)).status, 403)
  console.log('Live administrator checks passed: user creation/edits, audit trail, no automatic invitations, compensation-only previews, unassigned admin, current-role revocation, own-row RLS and no privilege escalation.')
} finally {
  for (const person of people) await person.client.auth.signOut({ scope: 'local' })
  const fixtures = await checked(service.from('team_portal_users').select('user_id').in('email', [...fixtureEmails]))
  const ids = [...new Set([...people.map(p => p.id), ...fixtures.map(row => row.user_id)])]
  if (ids.length) {
    await checked(service.from('team_portal_admin_audit').delete().in('subject_id', ids))
    for (const id of ids) await checked(service.auth.admin.deleteUser(id))
    assert.deepEqual(await checked(service.from('team_portal_users').select('user_id').in('user_id', ids)), [])
  }
}
