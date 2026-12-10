// Synthetic traffic only: no real Auth, membership or email changes.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'

const base = process.env.PORTAL_TEST_BASE_URL || 'http://127.0.0.1:5188'
const api = new URL(process.env.VITE_SUPABASE_URL)
const out = process.env.PORTAL_TEST_SCREENSHOTS || 'screenshots/league-users'
await mkdir(out, { recursive: true })
const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const user = { id: id(1), email: 'administrator@example.test', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
const session = { user, access_token: 'synthetic-admin-token', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const originalOrgs = [{ id: id(10), name: 'USL Super League', org_code: 'USLS' }, { id: id(11), name: 'USL League One', org_code: 'USL1' }]
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } })
    await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: `sb-${api.hostname.split('.')[0]}-auth-token`, session })
    const page = await context.newPage(), errors = [], calls = []
    page.on('pageerror', error => errors.push(error.message))
    const flags = { team_id: null, admin: true, compensation_overview: false, image_rights_approvals: false }
    let orgs = structuredClone(originalOrgs), fail = false, failList = false, welcomeEmail = 'sent'
    let records = [
      { organization_id: id(10), user_id: id(2), email: 'representative.with.a.long.address@the-example-league.test', display_name: 'Alex Representative', is_active: true, created_at: '2026-11-20T12:30:00Z', league_name: orgs[0].name, org_code: orgs[0].org_code },
      { organization_id: id(11), user_id: id(3), email: 'returning.member@example.test', display_name: null, is_active: false, created_at: '2026-10-01T14:00:00Z', league_name: orgs[1].name, org_code: orgs[1].org_code },
    ]
    await page.route(`${api.origin}/**`, async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) })
      if (path.includes('/auth/v1/')) return send(user)
      if (path.endsWith('/team_portal_users')) return send([flags])
      if (!path.endsWith('/team-portal-admin')) throw new Error(`Unexpected API request ${path}`)
      const input = request.postDataJSON(); calls.push(input)
      if (!flags.admin) return send({ error: 'not_admin' }, 403)
      if (input.action === 'league-organizations') return send({ organizations: orgs })
      if (input.action === 'list-league-users') return failList ? send({ error: 'server_error' }, 500) : send({ representatives: records })
      if (fail) { fail = false; return send({ error: 'server_error' }, 500) }
      assert.ok(['add-league-user', 'save-league-user'].includes(input.action))
      assert.ok(!['admin', 'team_id', 'compensation_overview', 'image_rights_approvals'].some(key => key in input))
      let row
      if (input.action === 'add-league-user') {
        const email = input.email.trim().toLowerCase()
        const current = records.find(row => row.email === email)
        row = records.find(row => row.email === email && row.organization_id === input.organization_id)
        if (!row) { row = { user_id: current?.user_id ?? id(4), email, created_at: new Date().toISOString() }; records.push(row) }
        Object.assign(row, { organization_id: input.organization_id, display_name: input.display_name, is_active: true })
      } else {
        row = records.find(row => row.user_id === input.user_id && row.organization_id === input.previous_organization_id)
        assert.ok(row)
        if (input.organization_id !== input.previous_organization_id) {
          row.is_active = false
          let destination = records.find(row => row.user_id === input.user_id && row.organization_id === input.organization_id)
          if (!destination) { destination = { ...row, created_at: new Date().toISOString() }; records.push(destination) }
          row = destination
        }
        Object.assign(row, { organization_id: input.organization_id, display_name: input.display_name, is_active: input.is_active })
      }
      const org = orgs.find(org => org.id === row.organization_id)
      Object.assign(row, { league_name: org.name, org_code: org.org_code })
      return send({ representative: row, account_created: false, ...(input.action === 'add-league-user' ? { welcome_email: welcomeEmail } : {}) })
    })
    const row = (email, code) => page.getByRole('article', { name: `League access for ${email} · ${code}`, exact: true })
    await page.goto(`${base}/league-users`)
    await page.getByRole('heading', { name: 'League portal users', exact: true }).waitFor()
    await row(records[0].email, 'USLS').waitFor()
    assert.equal(await page.locator('aside').count(), 0, 'An unassigned admin must not require a team')
    await page.screenshot({ path: `${out}/league-users-${width}.png`, fullPage: true })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width)
    const add = page.getByRole('form', { name: 'Add representative', exact: true })
    await add.getByLabel('Email', { exact: true }).fill('returning.member@example.test')
    await add.getByLabel('League', { exact: true }).selectOption(id(11))
    await add.getByRole('button', { name: 'Add representative', exact: true }).click()
    await page.getByText('League access saved for returning.member@example.test. A welcome email with sign-in instructions was sent.', { exact: true }).waitFor()
    await page.screenshot({ path: `${out}/welcome-${width}.png`, fullPage: true })
    assert.equal(records.length, 2, 'Reactivation created a duplicate row')
    assert.equal(records[1].created_at, '2026-10-01T14:00:00Z')
    await add.getByLabel('Email', { exact: true }).fill('new.member@example.test')
    welcomeEmail = 'failed'
    await add.getByLabel('Display name (optional)', { exact: true }).fill('New Representative')
    await add.getByRole('button', { name: 'Add representative', exact: true }).click()
    await row('new.member@example.test', 'USL1').waitFor()
    await add.getByRole('status').filter({ hasText: 'The welcome email could not be sent.' }).waitFor()
    await page.screenshot({ path: `${out}/email-failed-${width}.png`, fullPage: true })
    const email = records[0].email, member = row(email, 'USLS')
    await member.getByLabel('Display name', { exact: true }).fill('Renamed Representative')
    await member.getByRole('button', { name: 'Save details', exact: true }).click()
    await member.getByText('League membership saved.', { exact: true }).waitFor()
    await member.getByRole('button', { name: 'Remove league access', exact: true }).click()
    assert.ok(await member.getByRole('button', { name: 'Cancel', exact: true }).evaluate(element => element === document.activeElement))
    await page.screenshot({ path: `${out}/deactivate-${width}.png`, fullPage: true })
    await member.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.equal(records[0].is_active, true)
    await member.getByRole('button', { name: 'Remove league access', exact: true }).click()
    fail = true
    await member.getByRole('button', { name: 'Deactivate membership', exact: true }).click()
    await member.getByRole('alert').waitFor()
    assert.equal(records[0].is_active, true)
    await member.getByRole('button', { name: 'Deactivate membership', exact: true }).click()
    await member.getByText('Inactive', { exact: true }).waitFor()
    await member.getByRole('button', { name: 'Reactivate access', exact: true }).click()
    await member.getByText('Active', { exact: true }).waitFor()
    await member.getByLabel('League', { exact: true }).selectOption(id(11))
    await member.getByText('Saving grants access to USL League One and deactivates this membership. Existing submissions stay with USL Super League.', { exact: true }).waitFor()
    await member.getByRole('button', { name: 'Save details', exact: true }).click()
    await row(email, 'USL1').getByText('Active', { exact: true }).waitFor()
    await row(email, 'USLS').getByText('Inactive', { exact: true }).waitFor()
    assert.equal(records.filter(row => row.email === email && row.is_active).length, 1)
    await page.getByLabel('Find a representative', { exact: true }).fill(email)
    await page.getByLabel('Status', { exact: true }).selectOption('active')
    assert.equal(await page.getByRole('article').count(), 1)
    await page.getByLabel('Find a representative', { exact: true }).fill('no-match')
    await page.getByText('No memberships match your filters.', { exact: true }).waitFor()
    await page.getByLabel('Find a representative', { exact: true }).fill('')
    failList = true
    await page.getByRole('button', { name: 'Refresh league users', exact: true }).click()
    await page.getByRole('button', { name: 'Try again', exact: true }).waitFor()
    failList = false
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await row(email, 'USL1').waitFor()
    records = []; orgs = []
    await page.getByRole('button', { name: 'Refresh league users', exact: true }).click()
    await page.getByText('No leagues are available yet.', { exact: true }).waitFor()
    await page.getByText('No league representatives yet. Add the first representative above.', { exact: true }).waitFor()
    flags.admin = false
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    await page.getByRole('heading', { name: "Portal access isn't enabled", exact: true }).waitFor()
    const previousCalls = calls.length
    await page.goto(`${base}/league-users`)
    await page.getByRole('heading', { name: "Portal access isn't enabled", exact: true }).waitFor()
    assert.equal(calls.length, previousCalls, 'An ordinary user requested the membership directory')
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('League admin browser checks passed at 1440px/390px: unassigned admin, add/reuse, edit, deactivate/cancel/retry, reactivate, change league, filters, errors, empty state, revocation, direct-route protection and no overflow. Synthetic data only.')
} finally { await browser.close() }
