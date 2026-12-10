import { beginNewSubmission } from './approvals/browser-start.mjs'
// All Supabase traffic is synthetic. This exercises the administrator UI without
// creating accounts, sending email, or changing the live database.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'

const base = process.env.PORTAL_TEST_BASE_URL || 'http://127.0.0.1:5188'
const api = new URL(process.env.VITE_SUPABASE_URL)
const artifacts = process.env.PORTAL_TEST_SCREENSHOTS || 'screenshots/portal-admin'
await mkdir(artifacts, { recursive: true })
const id = '11111111-1111-4111-8111-111111111111'
const a = '22222222-2222-4222-8222-222222222222'
const b = '33333333-3333-4333-8333-333333333333'
const org = '44444444-4444-4444-8444-444444444444'
const teams = [{ id: a, name: 'DC Power' }, { id: b, name: 'Loudoun United FC' }]
const user = { id, aud: 'authenticated', role: 'authenticated', email: 'administrator@example.test', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
const session = { access_token: 'synthetic-admin-token', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const overflow = []
try {
  for (const width of [1440, 390]) {
    for (const assigned of [true, false]) {
      const label = assigned ? 'assigned' : 'unassigned'
      const context = await browser.newContext({ viewport: { width, height: 1000 } })
      await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: `sb-${api.hostname.split('.')[0]}-auth-token`, session })
      const page = await context.newPage()
      const flags = { team_id: assigned ? a : null, admin: true, compensation_overview: false, image_rights_approvals: false }
      const records = [
        { ...flags, user_id: id, email: user.email, updated_at: '2026-11-28T00:00:00Z' },
        { user_id: '55555555-5555-4555-8555-555555555555', email: 'long.club.administrator@the-example-football-club.test', team_id: b, compensation_overview: true, image_rights_approvals: true, admin: false, updated_at: '2026-11-28T00:00:00Z' },
      ]
      const calls = [], errors = []
      let failUpdate = false, failDelete = false, deleteRequests = 0, welcomeEmail = 'sent'
      page.on('pageerror', error => errors.push(error.message))
      await page.route(`${api.origin}/**`, async route => {
        const request = route.request(), url = new URL(request.url()), path = url.pathname
        calls.push({ path, search: url.search })
        const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) })
        if (path.includes('/auth/v1/')) return send(user)
        if (path.endsWith('/team_portal_users')) return send([flags])
        if (path.endsWith('/team-portal-admin')) {
          const input = request.postDataJSON()
          if (!flags.admin) return send({ error: 'not_admin' }, 403)
          if (input.action === 'teams') return send({ teams })
          if (input.action === 'list-users') return send({ users: records })
          if (input.action === 'delete-user') {
            assert.deepEqual(Object.keys(input).sort(), ['action', 'user_id'])
            deleteRequests++
            if (failDelete) { failDelete = false; return send({ error: 'user_deletion_failed' }, 500) }
            const index = records.findIndex(row => row.user_id === input.user_id)
            assert.ok(index >= 0)
            records.splice(index, 1)
            return send({ user_id: input.user_id })
          }
          assert.deepEqual(Object.keys(input).sort(), ['action', input.action === 'create-user' ? 'email' : 'user_id', 'team_id', 'compensation_overview', 'image_rights_approvals'].sort())
          assert.equal(typeof input.compensation_overview, 'boolean')
          assert.equal(typeof input.image_rights_approvals, 'boolean')
          if (input.action === 'create-user') {
            if (records.some(row => row.email === input.email)) return send({ error: 'user_exists' }, 409)
            const row = { ...input, user_id: '66666666-6666-4666-8666-666666666666', admin: false, updated_at: new Date().toISOString() }
            delete row.action
            records.push(row)
            return send({ user: row, welcome_email: welcomeEmail }, 201)
          }
          if (failUpdate) { failUpdate = false; return send({ error: 'server_error' }, 500) }
          const target = records.find(row => row.user_id === input.user_id)
          Object.assign(target, { team_id: input.team_id, compensation_overview: input.compensation_overview, image_rights_approvals: input.image_rights_approvals, updated_at: new Date().toISOString() })
          return send({ user: target })
        }
        if (path.endsWith('/team-summary')) {
          const teamId = url.searchParams.get('team') ?? flags.team_id
          if (!teamId) return send({ error: 'no_team' }, 404)
          return send({ name: teams.find(t => t.id === teamId)?.name, league: 'USL Super League', logoUrl: null, averageBaseCompensation: teamId === a ? 2200 : 3300, averageSalary: teamId === a ? 1800 : 2800 })
        }
        if (path.endsWith('/compensation-histogram')) return send({ league: 'USL Super League', positions: [], bands: [{ label: '$1,000–1,999', min: 1000, max: 1999 }], counts: { __unassigned__: [1] } })
        if (path.endsWith('/league-players')) throw new Error('Admin compensation preview requested the player/contract list')
        if (path.endsWith('/approvals_organizations')) return send([{ id: org, name: 'DC Power', org_code: 'DCPO', track: 'standard', league: { name: 'USL Super League' } }])
        if (path.endsWith('/approvals_material_types')) return send([{ code: 'other', label: 'Other' }])
        if (path.endsWith('/approvals_players') || path.endsWith('/approvals_sponsors') || path.endsWith('/approvals_affiliates') || path.endsWith('/approvals_submissions')) return send([])
        if (path.endsWith('/approvals/sync-players')) return send({ synced: false })
        if (path.endsWith('/approvals/dashboard')) return send({ submissions: [] })
        throw new Error(`Unexpected request: ${path}`)
      })
      await page.goto(`${base}/users`)
      await page.getByRole('heading', { name: 'Team portal users', exact: true }).waitFor()
      await page.getByRole('article').first().waitFor()
      const existingEmail = records[1].email
      const assertUserOrder = async emails => assert.deepEqual(await page.getByRole('article').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label'))), emails.map(email => `Access for ${email}`))
      await assertUserOrder(assigned ? [user.email, existingEmail] : [existingEmail, user.email])
      await page.screenshot({ path: `${artifacts}/users-team-sorted-${label}-${width}.png`, fullPage: true, animations: 'disabled' })
      const form = page.getByRole('form', { name: 'Add user', exact: true })
      await form.getByLabel('Email', { exact: true }).fill('new.person@example.test')
      await form.getByLabel('Team', { exact: true }).selectOption(b)
      await form.getByLabel('Compensation overview', { exact: true }).check()
      await form.getByRole('button', { name: 'Add user', exact: true }).click()
      await page.getByRole('status').filter({ hasText: 'new.person@example.test was added' }).waitFor()
      await form.getByRole('status').filter({ hasText: 'A welcome email with sign-in instructions was sent.' }).waitFor()
      await page.screenshot({ path: `${artifacts}/users-welcome-${label}-${width}.png`, fullPage: true })
      assert.equal(records.length, 3)
      await assertUserOrder(assigned ? [user.email, existingEmail, 'new.person@example.test'] : [existingEmail, 'new.person@example.test', user.email])
      const row = page.getByRole('article', { name: 'Access for new.person@example.test', exact: true })
      await row.getByLabel('Team', { exact: true }).selectOption(a)
      await row.getByLabel('Compensation overview', { exact: true }).uncheck()
      await row.getByLabel('Image Rights Approvals', { exact: true }).check()
      failUpdate = true
      await row.getByRole('button', { name: 'Save access', exact: true }).click()
      await row.getByRole('alert').waitFor()
      await row.getByRole('button', { name: 'Save access', exact: true }).click()
      await row.getByRole('status').filter({ hasText: 'Access saved.' }).waitFor()
      assert.equal(records[2].team_id, a)
      assert.equal(records[2].compensation_overview, false)
      assert.equal(records[2].image_rights_approvals, true)
      await assertUserOrder(assigned ? [user.email, 'new.person@example.test', existingEmail] : ['new.person@example.test', existingEmail, user.email])
      assert.equal(await page.getByRole('checkbox').count(), 8, 'Only two feature switches should be shown per user/form')
      await page.getByLabel('Find a user', { exact: true }).fill('new.person')
      assert.equal(await page.getByRole('article').count(), 1)
      await page.getByLabel('Find a user', { exact: true }).fill('')
      await form.getByLabel('Email', { exact: true }).fill('new.person@example.test')
      await form.getByLabel('Team', { exact: true }).selectOption(b)
      await form.getByRole('button', { name: 'Add user', exact: true }).click()
      await form.getByRole('alert').filter({ hasText: 'already has an account' }).waitFor()
      assert.equal(records.length, 3)
      await form.getByLabel('Email', { exact: true }).fill('')
      await row.getByRole('button', { name: 'Delete user', exact: true }).click()
      const confirmation = row.getByRole('group', { name: 'Delete new.person@example.test', exact: true })
      await confirmation.waitFor()
      assert.ok(await confirmation.getByRole('button', { name: 'Cancel', exact: true }).evaluate(element => document.activeElement === element))
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0) })
      await page.screenshot({ path: `${artifacts}/users-delete-${label}-${width}.png`, fullPage: true })
      if (await page.evaluate(() => document.documentElement.scrollWidth) > width) overflow.push({ label: `users-${label}`, width })
      await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
      assert.equal(deleteRequests, 0, 'Cancel must not send a deletion request')
      await row.getByRole('button', { name: 'Delete user', exact: true }).click()
      failDelete = true
      await confirmation.getByRole('button', { name: 'Delete user permanently', exact: true }).click()
      await confirmation.getByRole('alert').filter({ hasText: 'could not be deleted' }).waitFor()
      assert.equal(records.length, 3, 'Failed deletion must retain the user in the list')
      await confirmation.getByRole('button', { name: 'Delete user permanently', exact: true }).click()
      await page.getByRole('status').filter({ hasText: 'new.person@example.test was deleted.' }).waitFor()
      await row.waitFor({ state: 'detached' })
      assert.equal(records.length, 2)
      assert.equal(deleteRequests, 2)
      welcomeEmail = 'failed'
      await form.getByLabel('Email', { exact: true }).fill('new.person@example.test')
      await form.getByLabel('Team', { exact: true }).selectOption(b)
      await form.getByRole('button', { name: 'Add user', exact: true }).click()
      await form.getByRole('status').filter({ hasText: 'The welcome email could not be sent.' }).waitFor()
      assert.equal(records.length, 3, 'Email failure must still show the saved account')
      await page.screenshot({ path: `${artifacts}/users-email-failed-${label}-${width}.png`, fullPage: true })
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0) })
      await page.screenshot({ path: `${artifacts}/users-deleted-${label}-${width}.png`, fullPage: true })

      await page.getByRole('link', { name: 'Compensation overview', exact: true }).click()
      await page.getByRole('heading', { name: 'Compensation overview', exact: true }).waitFor()
      await page.getByLabel('Preview team', { exact: true }).selectOption(b)
      await page.locator('aside h2').filter({ hasText: 'Loudoun United FC' }).waitFor()
      assert.equal(await page.getByRole('heading', { name: 'League Players', exact: true }).count(), 0)
      assert.ok(calls.some(c => c.path.endsWith('/team-summary') && c.search.includes(b)))
      assert.ok(calls.some(c => c.path.endsWith('/compensation-histogram') && c.search.includes(b)))
      assert.equal(flags.team_id, assigned ? a : null)
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0) })
      await page.screenshot({ path: `${artifacts}/preview-${label}-${width}.png`, fullPage: true })
      if (await page.evaluate(() => document.documentElement.scrollWidth) > width) overflow.push({ label: `preview-${label}`, width })
      assert.equal(await page.getByRole('link', { name: 'Image Rights Approvals', exact: true }).count(), 0)
      if (assigned) {
        flags.image_rights_approvals = true
        await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
        const tab = page.getByRole('link', { name: 'Image Rights Approvals', exact: true })
        await tab.waitFor()
        await tab.click()
        await page.getByRole('link', { name: 'New submission', exact: true }).click()
        await beginNewSubmission(page)
        await page.locator('aside h2').filter({ hasText: 'DC Power' }).waitFor()
        assert.ok(!page.url().includes(b), 'A compensation preview leaked into the approvals route')
      }
      flags.admin = false
      flags.image_rights_approvals = false
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
      await page.getByRole('heading', { name: "Portal access isn't enabled", exact: true }).waitFor()
      await page.goto(`${base}/users`)
      await page.getByRole('heading', { name: "Portal access isn't enabled", exact: true }).waitFor()
      assert.equal(await page.getByRole('link', { name: 'Team portal users', exact: true }).count(), 0)
      assert.deepEqual(errors, [])
      await context.close()
    }
  }
  assert.deepEqual(overflow, [], 'Administrator pages overflow the viewport')
  console.log('Administrator browser checks passed: 1440px/390px, add/edit/delete, confirmation/cancel, failure/retry, keyboard focus, duplicate email, compensation-only previews, approvals scope and revocation; synthetic data only.')
} finally { await browser.close() }
