// Synthetic API responses only. No uploads, email or production submissions.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { EMPTY_SUBMISSION } from '../../supabase/functions/_shared/approvals/rules.ts'
import { beginNewSubmission } from './browser-start.mjs'

const base = process.env.PORTAL_TEST_BASE_URL || 'http://127.0.0.1:5188'
const api = new URL(process.env.VITE_SUPABASE_URL), out = process.env.PORTAL_TEST_SCREENSHOTS || 'screenshots/resubmissions'
await mkdir(out, { recursive: true })
const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const user = { id: id(1), email: 'team.member@example.test', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
const session = { user, access_token: 'synthetic-team-session', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const input = { ...EMPTY_SUBMISSION, mediaType: 'graphic', productKind: 'neither', platformControl: ['club'], usageChannels: ['social_media'], firstUseDate: '2026-12-10', runThroughDate: '2026-12-31', isTemplate: true, alreadyUsed: false, materialTypeCode: 'other', sponsorIds: [id(20)], playerIds: [], revisionOf: 'CLUB-2026-001' }
const records = [1, 2, 3].map((n) => ({ id: id(10 + n), kind: 'submission', code: `CLUB-2026-00${n}`, status: n === 2 ? 'rejected' : 'changes_requested', seasonYear: 2026, receivedAt: '2026-11-20T12:00:00Z', replyBy: '2026-11-25T12:00:00Z', mediaType: n === 2 ? 'video' : n === 3 ? 'product_mockup' : 'graphic', materialType: 'Other', track: 'pre_approval', version: 3, isTemplate: n === 1, templateCode: null, priorSubmission: null }))
const drafts = records.map((row, index) => ({ id: row.id, code: row.code, status: row.status, version: 3, feedback: 'Please replace the sponsor logo and upload revised artwork.', warnings: [], previousFiles: [{ id: id(80), name: 'Original artwork.png' }], input: { ...input, revisionOf: row.code, ...(index === 1 ? { mediaType: 'video', isTemplate: false, videoLength: '2:05', playerTimestamps: '0:15, 1:35', platformControl: ['third_party'], affiliateIds: [id(40)] } : index === 2 ? { mediaType: 'product_mockup', isTemplate: false, productKind: 'giveaway_premium', productType: 'Poster', estimatedQuantity: '250', licensee: 'Example printer', distributionDate: '2026-12-12', distributionEvent: 'Home match' } : {}) } }))
// Simulate a historical template response containing a former player selection.
drafts[0].input.playerIds = [id(30)]
const browser = await chromium.launch({ channel: 'chrome', headless: true })
let lastPage
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1100 } })
    await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: `sb-${api.hostname.split('.')[0]}-auth-token`, session })
    const page = await context.newPage(), errors = [], sent = []
    lastPage = page
    let failHistory = false, failRevision = false, failSubmit = true, empty = false
    const flags = { team_id: id(2), admin: false, image_rights_approvals: true, compensation_overview: false }
    page.on('pageerror', error => errors.push(error.message))
    await page.route(`${api.origin}/**`, async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) })
      if (path.includes('/auth/v1/')) return send(user)
      if (path.endsWith('/team_portal_users')) return send([flags])
      if (path.endsWith('/team-summary')) return send({ name: 'Example Club', league: 'USL Super League', logoUrl: null, averageSalary: null, averageBaseCompensation: null })
      if (path.endsWith('/approvals_organizations')) return send([{ id: id(3), name: 'Example Club', org_code: 'CLUB', track: 'standard', league: { name: 'USL Super League' } }])
      if (path.endsWith('/approvals/dashboard')) return failHistory ? send({ error: 'server_error' }, 500) : send({ submissions: empty ? [] : [...records, { ...records[0], id: id(99), kind: 'year_end', code: 'Year-end 2026' }] })
      if (path.includes('/approvals/revisions/')) {
        assert.equal(request.method(), 'GET')
        const draft = drafts.find(row => row.id === path.split('/').at(-1))
        return failRevision ? send({ error: 'server_error' }, 500) : draft ? send({ revision: draft }) : send({ error: 'not_found' }, 404)
      }
      if (path.endsWith('/approvals_material_types')) return send([{ code: 'other', label: 'Other' }])
      if (path.endsWith('/approvals_sponsors')) return send([{ id: id(20), name: 'Example Sponsor', status: 'verified' }])
      if (path.endsWith('/approvals_players')) return send([{ id: id(30), full_name: 'Example Player' }])
      if (path.endsWith('/approvals_affiliates')) return send([{ id: id(40), name: 'Example Affiliate', status: 'verified' }])
      if (path.endsWith('/approvals/sync-players')) return send({ synced: false })
      if (path.endsWith('/approvals/submit')) {
        sent.push(request.postDataJSON())
        if (failSubmit) { failSubmit = false; return send({ error: 'server_error' }, 500) }
        return send({ id: id(90), submissionCode: 'CLUB-2026-010', version: 4, track: 'pre_approval', receivedAt: new Date().toISOString(), replyBy: new Date(Date.now() + 5 * 86400_000).toISOString(), emailSent: true, unsupportedFiles: [] })
      }
      throw new Error(`Unexpected API request: ${path}`)
    })
    const pick = async code => {
      await page.getByLabel(/Select a previous submission/).click()
      await page.getByPlaceholder('Search ID or material type…').fill(code)
      await page.getByRole('option').filter({ hasText: code }).click()
      await page.getByRole('heading', { name: `Resubmission of ${code}`, exact: true }).waitFor()
    }
    await page.goto(`${base}/approvals/new`)
    await page.getByRole('heading', { name: 'Start a submission', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Submit for approval', exact: true }).count(), 0)
    await page.screenshot({ path: `${out}/start-${width}.png`, fullPage: true, animations: 'disabled' })
    await page.getByRole('radio', { name: 'Resubmission', exact: true }).locator('..').click()
    await page.getByLabel(/Select a previous submission/).click()
    await page.getByRole('option').filter({ hasText: records[0].code }).waitFor()
    assert.equal(await page.getByRole('option').count(), 3, 'Year-end batches were offered as individual revisions')
    await page.screenshot({ path: `${out}/picker-${width}.png`, fullPage: true, animations: 'disabled' })
    await page.getByRole('option').filter({ hasText: records[0].code }).click()
    await page.getByRole('heading', { name: 'Feedback', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Continue with resubmission', exact: true }).click()
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).waitFor()
    assert.equal(await page.locator('input[name="mediaType"][value="graphic"]').isChecked(), true)
    assert.equal(await page.locator('input[name="isTemplate"][value="yes"]').isChecked(), true)
    assert.equal(await page.locator('#firstUseDate').inputValue(), '2026-12-10')
    assert.equal(await page.locator('#players').count(), 0, 'Template revisions must not render a player selector')
    assert.equal(await page.getByRole('button', { name: 'Refresh roster', exact: true }).count(), 0)
    await page.getByText('Example Sponsor', { exact: true }).waitFor()
    assert.equal(await page.locator('#revisionOf').count(), 0, 'Manual prior ID field still appears in section 4')
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `${out}/prefilled-${width}.png`, fullPage: true, animations: 'disabled' })
    await page.locator('section').filter({ has: page.getByRole('heading', { name: 'Sponsor', exact: true }) }).last().screenshot({ path: `${out}/template-sponsor-only-${width}.png`, animations: 'disabled' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width)
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click()
    await page.getByText('Upload at least one file or paste a share link.', { exact: true }).waitFor()
    assert.equal(sent.length, 0, 'Old artwork was silently reused')
    await page.locator('input[name="isTemplate"][value="no"]').locator('..').click()
    await page.getByText('Add at least one player.', { exact: true }).waitFor()
    await page.locator('#players').click()
    await page.getByRole('option', { name: 'Example Player', exact: true }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Remove Example Player', exact: true }).waitFor()
    await page.locator('input[name="isTemplate"][value="yes"]').locator('..').click()
    assert.equal(await page.getByText('Add at least one player.', { exact: true }).count(), 0, 'Template selection must clear the ordinary player requirement')
    assert.equal(await page.locator('#players').count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Remove Example Player', exact: true }).count(), 0)
    await page.locator('input[name="isTemplate"][value="no"]').locator('..').click()
    await page.getByText('Add at least one player.', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Remove Example Player', exact: true }).count(), 0, 'Switching back must not restore a hidden player selection')
    await page.locator('input[name="isTemplate"][value="yes"]').locator('..').click()
    await page.getByLabel('Share links', { exact: true }).fill('https://example.test/revised-artwork.png')
    await page.getByRole('button', { name: 'Add link', exact: true }).click()
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click()
    await page.getByText("We couldn't reach the server, so your submission may not have gone through. Please try again.", { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click()
    await page.getByText('CLUB-2026-010', { exact: true }).waitFor()
    assert.equal(sent.length, 2)
    assert.equal(sent[0].idempotencyKey, sent[1].idempotencyKey)
    assert.equal(sent[1].input.revisionOf, records[0].code)
    assert.deepEqual(sent[1].input.stagedFiles, [])
    assert.deepEqual(sent[1].input.links, ['https://example.test/revised-artwork.png'])
    assert.deepEqual(sent[1].input.playerIds, [], 'A template revision must not require a player selection')
    await page.getByRole('button', { name: 'Submit another', exact: true }).click()
    await beginNewSubmission(page)
    assert.equal(await page.locator('input[name="mediaType"]:checked').count(), 0, 'Previous answers leaked into a new request')
    await page.locator('input[name="mediaType"][value="graphic"]').locator('..').click()
    await page.locator('input[name="isTemplate"][value="yes"]').locator('..').click()
    assert.equal(await page.locator('#players').count(), 0, 'New templates must not render a player selector')
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click()
    assert.equal(await page.getByText('Add at least one player.', { exact: true }).count(), 0, 'New templates must also allow unknown players')
    assert.equal(sent.length, 2, 'An otherwise incomplete new template must not be submitted')
    await page.getByRole('button', { name: 'Start over', exact: true }).click()
    await page.getByRole('radio', { name: 'Resubmission', exact: true }).locator('..').click()
    await pick(records[1].code)
    await page.getByRole('button', { name: 'Continue with resubmission', exact: true }).click()
    assert.equal(await page.locator('#videoLength').inputValue(), '2:05')
    await page.locator('#players').waitFor({ state: 'visible' })
    assert.equal(await page.locator('#playerTimestamps').inputValue(), '0:15, 1:35')
    await page.getByText('Example Affiliate', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Start over', exact: true }).click()
    await page.getByRole('radio', { name: 'Resubmission', exact: true }).locator('..').click()
    await pick(records[2].code)
    await page.getByRole('button', { name: 'Continue with resubmission', exact: true }).click()
    assert.equal(await page.locator('#productType').inputValue(), 'Poster')
    assert.equal(await page.locator('#estimatedQuantity').inputValue(), '250')
    await page.goto(`${base}/approvals/new?revision=${records[0].code}`)
    await page.getByRole('heading', { name: `Resubmission of ${records[0].code}`, exact: true }).waitFor()
    assert.equal(await page.getByRole('radio', { name: 'Resubmission', exact: true }).isChecked(), true)
    await page.goto(`${base}/approvals/new?revision=FOREIGN-2026-001`)
    await page.getByText('The linked submission is not available for your team. Choose a previous submission from the list.', { exact: true }).waitFor()
    failRevision = true
    await page.getByLabel(/Select a previous submission/).click()
    await page.getByPlaceholder('Search ID or material type…').fill(records[0].code)
    await page.getByRole('option').filter({ hasText: records[0].code }).click()
    await page.getByRole('button', { name: 'Retry previous submission', exact: true }).waitFor()
    failRevision = false
    await page.getByRole('button', { name: 'Retry previous submission', exact: true }).click()
    await page.getByRole('heading', { name: `Resubmission of ${records[0].code}`, exact: true }).waitFor()
    empty = true
    await page.goto(`${base}/approvals/new?revision=${records[0].code}`)
    await page.getByText("No previous submissions are available for your team. Choose New submission to start a request.", { exact: true }).waitFor()
    failHistory = true
    await page.reload()
    await page.getByText("Couldn't load previous submissions.", { exact: true }).waitFor()
    failHistory = false
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await page.getByText("No previous submissions are available for your team. Choose New submission to start a request.", { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('Resubmission browser checks passed at 1440px/390px: starting choice, team history picker/search, graphic/template/video/product prefill, feedback, fresh artwork requirement, linked submit/retry, blank new request, deep links and empty/error states. Synthetic data only.')
} catch (error) {
  if (lastPage && !lastPage.isClosed()) {
    console.log((await lastPage.locator('body').innerText()).slice(0, 5000))
    await lastPage.screenshot({ path: `${out}/failure.png`, fullPage: true, animations: 'disabled' })
  }
  throw error
} finally { await browser.close() }
