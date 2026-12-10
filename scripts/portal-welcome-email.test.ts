import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sendWelcomeEmail, welcomeEmail } from '../supabase/functions/_shared/portal-welcome-email.ts'

test('welcome messages link to the correct login and explain passwordless sign-in', () => {
  for (const portal of ['team', 'league'] as const) {
    const message = welcomeEmail(portal, 'member@example.test', `https://${portal}.example.test/`)
    assert.ok(message.subject.includes(portal === 'team' ? 'Team Portal' : 'League Portal'))
    assert.ok(message.text.includes(`https://${portal}.example.test/login`))
    assert.ok(message.html.includes(`href="https://${portal}.example.test/login"`))
    assert.ok(message.text.includes('member@example.test'))
    assert.ok(message.text.includes('No password is needed.'))
  }
  const escaped = welcomeEmail('team', '<member&>@example.test', 'https://portal.example.test')
  assert.ok(escaped.html.includes('&lt;member&amp;&gt;@example.test'))
  assert.throws(() => welcomeEmail('team', 'member@example.test', 'javascript:alert(1)'))
  assert.throws(() => welcomeEmail('team', 'member@example.test', 'https://name:secret@example.test'))
})

test('welcome delivery handles configuration, test isolation and provider failures', async t => {
  const settings: Record<string, string> = {}
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Deno')
  Object.defineProperty(globalThis, 'Deno', { configurable: true, value: { env: { get: (name: string) => settings[name] } } })
  t.after(() => previous ? Object.defineProperty(globalThis, 'Deno', previous) : Reflect.deleteProperty(globalThis, 'Deno'))
  const requests: { body: Record<string, unknown>; headers: Headers; signal: AbortSignal | null | undefined }[] = []
  let statuses: (number | Error)[] = [200]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.resend.com/emails')
    requests.push({ body: JSON.parse(String(init.body)), headers: new Headers(init.headers), signal: init.signal })
    const status = statuses.shift() ?? 200
    if (status instanceof Error) throw status
    return new Response('{}', { status })
  })
  const recipient = { email: ' Member@Example.test ', userId: 'account-id', portal: 'team' as const }

  await t.test('missing credentials and disabled mode send nothing', async () => {
    assert.equal(await sendWelcomeEmail(recipient), 'failed')
    settings.RESEND_API_KEY = 'test-key'
    settings.AUTH_SENDER_EMAIL = 'access@example.test'
    settings.PORTAL_WELCOME_EMAIL_DISABLED = 'true'
    assert.equal(await sendWelcomeEmail(recipient), 'failed')
    assert.equal(requests.length, 0)
    delete settings.PORTAL_WELCOME_EMAIL_DISABLED
  })
  await t.test('normal delivery uses configured sender, portal URL and normalized recipient', async () => {
    settings.APPROVALS_PORTAL_URL = 'https://team.example.test'
    assert.equal(await sendWelcomeEmail(recipient), 'sent')
    const request = requests.pop()!
    assert.deepEqual(request.body.to, ['member@example.test'])
    assert.equal(request.body.from, 'access@example.test')
    assert.ok(String(request.body.text).includes('https://team.example.test/login'))
    assert.equal(request.headers.get('Idempotency-Key'), 'portal-welcome/team/account-id')
    assert.ok(request.signal instanceof AbortSignal)
  })
  await t.test('league mail uses its own URL, preferred sender and test redirect', async () => {
    settings.PORTAL_WELCOME_EMAIL_FROM = 'USLPA <support@example.test>'
    settings.PORTAL_WELCOME_EMAIL_REDIRECT_TO = 'test-inbox@example.test'
    settings.LEAGUE_APPROVALS_PORTAL_URL = 'https://league.example.test'
    // Approvals suppression does not accidentally suppress account mail.
    settings.APPROVALS_EMAIL_DISABLED = 'true'
    assert.equal(await sendWelcomeEmail({ ...recipient, portal: 'league', organizationId: 'league-id' }), 'sent')
    const request = requests.pop()!
    assert.deepEqual(request.body.to, ['test-inbox@example.test'])
    assert.equal(request.body.from, settings.PORTAL_WELCOME_EMAIL_FROM)
    assert.ok(String(request.body.text).includes('https://league.example.test/login'))
    assert.equal(request.headers.get('Idempotency-Key'), 'portal-welcome/league/account-id/league-id')
    delete settings.PORTAL_WELCOME_EMAIL_REDIRECT_TO
  })
  await t.test('rate limits, server errors and ambiguous network failures retry identically', async () => {
    for (const status of [429, 503, new Error('network timeout')]) {
      statuses = [status, 200]
      assert.equal(await sendWelcomeEmail(recipient), 'sent')
      assert.equal(requests.length, 2)
      assert.deepEqual(requests[0].body, requests[1].body)
      assert.equal(requests[0].headers.get('Idempotency-Key'), requests[1].headers.get('Idempotency-Key'))
      requests.length = 0
    }
  })
  await t.test('permanent errors stop immediately, exhausted retries return failure', async () => {
    statuses = [422]
    assert.equal(await sendWelcomeEmail(recipient), 'failed')
    assert.equal(requests.length, 1)
    requests.length = 0
    statuses = [503, 503, 503]
    assert.equal(await sendWelcomeEmail(recipient), 'failed')
    assert.equal(requests.length, 3)
    requests.length = 0
    settings.APPROVALS_PORTAL_URL = 'invalid-url'
    assert.equal(await sendWelcomeEmail(recipient), 'failed')
    assert.equal(requests.length, 0)
  })
})
