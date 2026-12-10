import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleLeagueAdmin } from '../supabase/functions/_shared/league-admin.ts'

const organization = '11111111-1111-4111-8111-111111111111'
const userId = '22222222-2222-4222-8222-222222222222'
const add = { action: 'add-league-user', email: 'member@example.test', organization_id: organization }

test('league additions notify new and reused accounts after membership saving', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Deno')
  Object.defineProperty(globalThis, 'Deno', { configurable: true, value: { env: { get: (name: string) => ({ RESEND_API_KEY: 'test-key', APPROVALS_EMAIL_FROM: 'access@example.test' })[name] } } })
  t.after(() => previous ? Object.defineProperty(globalThis, 'Deno', previous) : Reflect.deleteProperty(globalThis, 'Deno'))
  let existing = false, mailStatus = 200, saveError: object | null = null, events: string[] = []
  const user = { id: userId, email: add.email }
  const admin = {
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: organization }, error: null }) }) }) }) }),
    auth: { admin: {
      listUsers: async () => ({ data: { users: existing ? [user] : [] }, error: null }),
      createUser: async () => { events.push('create'); return { data: { user }, error: null } },
    } },
    rpc: async () => { events.push('save'); return { data: { organization_id: organization, user_id: userId }, error: saveError } },
  }
  t.mock.method(globalThis, 'fetch', async () => { events.push('email'); return new Response('{}', { status: mailStatus }) })
  const created = (await handleLeagueAdmin(admin as never, 'actor-id', add))!
  assert.equal(created.status, 201)
  assert.equal((await created.json()).welcome_email, 'sent')
  assert.deepEqual(events, ['create', 'save', 'email'])

  events = []; existing = true
  const reused = (await handleLeagueAdmin(admin as never, 'actor-id', add))!
  assert.equal(reused.status, 200)
  assert.equal((await reused.json()).welcome_email, 'sent')
  assert.deepEqual(events, ['save', 'email'])

  events = []; mailStatus = 422
  const failedMail = (await handleLeagueAdmin(admin as never, 'actor-id', add))!
  assert.equal(failedMail.status, 200)
  assert.equal((await failedMail.json()).welcome_email, 'failed')
  assert.deepEqual(events, ['save', 'email'])

  events = []; saveError = { code: 'P0001', message: 'league_already_active' }
  assert.equal((await handleLeagueAdmin(admin as never, 'actor-id', add))!.status, 409)
  assert.deepEqual(events, ['save'])

  events = []; saveError = null
  const updated = (await handleLeagueAdmin(admin as never, 'actor-id', { action: 'save-league-user', user_id: userId, organization_id: organization, previous_organization_id: organization, display_name: 'Member', is_active: true }))!
  assert.equal(updated.status, 200)
  assert.equal((await updated.json()).welcome_email, undefined)
  assert.deepEqual(events, ['save'])
})
