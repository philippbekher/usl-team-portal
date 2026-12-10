import assert from 'node:assert/strict'
import { test } from 'node:test'
import { savePortalUser } from '../supabase/functions/_shared/portal-user-save.ts'

const input = { action: 'create-user' as const, email: 'new@example.test', team_id: 'team-id', compensation_overview: true, image_rights_approvals: false }

test('team welcome is sent only after account and access exist; failed mail keeps both', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Deno')
  Object.defineProperty(globalThis, 'Deno', { configurable: true, value: { env: { get: (name: string) => ({ RESEND_API_KEY: 'test-key', APPROVALS_EMAIL_FROM: 'access@example.test' })[name] } } })
  t.after(() => previous ? Object.defineProperty(globalThis, 'Deno', previous) : Reflect.deleteProperty(globalThis, 'Deno'))
  let events: string[] = [], saveError: object | null = null, createError: object | null = null, teamExists = true, mailStatus = 200
  const savedUser = { user_id: 'new-id', email: input.email, ...input }
  const admin = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: teamExists ? { id: input.team_id } : null, error: null }) }) }) }),
    auth: { admin: {
      createUser: async () => { events.push('create'); return { data: { user: { id: 'new-id' } }, error: createError } },
      deleteUser: async () => { events.push('delete'); return { error: null } },
    } },
    rpc: async () => { events.push('save'); return { data: savedUser, error: saveError } },
  }
  t.mock.method(globalThis, 'fetch', async () => { events.push('email'); return new Response('{}', { status: mailStatus }) })

  const result = await savePortalUser(admin as never, 'actor-id', input)
  assert.equal(result.status, 201)
  assert.equal((await result.json()).welcome_email, 'sent')
  assert.deepEqual(events, ['create', 'save', 'email'])

  events = []; mailStatus = 422
  const failedMail = await savePortalUser(admin as never, 'actor-id', input)
  assert.equal(failedMail.status, 201)
  assert.equal((await failedMail.json()).welcome_email, 'failed')
  assert.deepEqual(events, ['create', 'save', 'email'], 'A saved account must never be deleted because email failed')

  events = []; saveError = { code: '42501' }
  await assert.rejects(savePortalUser(admin as never, 'actor-id', input), error => error === saveError)
  assert.deepEqual(events, ['create', 'save', 'delete'], 'Access failure cleans up the new account without sending mail')

  events = []; saveError = null; createError = { code: 'email_exists' }
  assert.equal((await savePortalUser(admin as never, 'actor-id', input)).status, 409)
  assert.deepEqual(events, ['create'])

  events = []; createError = null; teamExists = false
  assert.equal((await savePortalUser(admin as never, 'actor-id', input)).status, 400)
  assert.deepEqual(events, [])

  events = []; teamExists = true
  const updated = await savePortalUser(admin as never, 'actor-id', { action: 'update-user', user_id: 'new-id', team_id: input.team_id, compensation_overview: false, image_rights_approvals: true })
  assert.equal(updated.status, 200)
  assert.equal((await updated.json()).welcome_email, undefined)
  assert.deepEqual(events, ['save'], 'Ordinary access edits must not send welcome mail')
})
