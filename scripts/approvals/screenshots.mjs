// Walks the club and streamlined-club journeys in a real browser, with real
// uploads, and captures each state at desktop widths.
//
//   VITE_FEATURE_APPROVALS=true npx vite                 (in another terminal)
//   node --env-file=.env.local scripts/approvals/test-fixtures.mjs setup
//   node --env-file=.env.local scripts/approvals/screenshots.mjs [outDir]
//   node --env-file=.env.local scripts/approvals/test-fixtures.mjs teardown
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { chromium } from 'playwright'

import { admin, TEST_USERS } from './test-fixtures.mjs'

const out = process.argv[2] ?? 'screenshots/approvals'
const base = process.env.APPROVALS_TEST_BASE_URL ?? 'http://localhost:5173'
const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' }).format(new Date()))
mkdirSync(out, { recursive: true })

// Small real files for the upload inputs.
const fixtures = join(out, 'fixtures')
mkdirSync(fixtures, { recursive: true })
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
writeFileSync(join(fixtures, 'Sponsor Night Hero.png'), PNG_BYTES)
writeFileSync(join(fixtures, 'working-file.psd'), Buffer.from('8BPS not really'))
writeFileSync(join(fixtures, 'season-index.csv'), 'File name,Media type,Sponsor,Players depicted,Usage channels,Usage dates\r\nhero.png,Graphic,Acme,Alex,Social media,2026-03-01\r\n')
// Big enough to need more than one 6 MB chunk, so the resumable path is really exercised.
const large = join(fixtures, 'matchday-video.mp4')
writeFileSync(large, Buffer.alloc(14 * 1024 * 1024, 7))
const tooLarge = join(fixtures, 'too-large-video.mp4')
writeFileSync(tooLarge, Buffer.alloc(51 * 1024 * 1024, 7))

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE })
const problems = []

function watch(page, label) {
  page.on('pageerror', (e) => problems.push(`${label}: ${e.message}`))
  page.on('console', (m) => {
    // The team lookup legitimately returns 404 no_team for a login without a club.
    if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) problems.push(`${label}: ${m.text()}`)
  })
}

async function open(width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  // Never send real sign-in emails; the code below is minted without one.
  await page.route('**/auth/v1/otp**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  )
  // Optionally exercise a local copy of the Edge Function against the same DB.
  // Never fall back to the deployed mailer when a local request fails.
  if (process.env.APPROVALS_TEST_FUNCTION_URL) {
    const functionBase = process.env.APPROVALS_TEST_FUNCTION_URL
    await page.route('**/functions/v1/approvals/**', async (route) => {
      const action = new URL(route.request().url()).pathname.split('/').pop()
      const response = await route.fetch({ url: `${functionBase}/${action}` })
      await route.fulfill({ response })
    })
  }
  return { page, close: () => context.close() }
}

async function signInVia(page, key, startUrl = '/') {
  const { email } = TEST_USERS[key]
  await page.goto(base + startUrl, { waitUntil: 'networkidle' })
  await page.getByLabel('Work email').fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByText('Check your email').waitFor()
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  await page.keyboard.type(data.properties.email_otp)
}

const shot = (page, name, opts = {}) => page.screenshot({ path: join(out, `${name}.png`), ...opts })
const settle = (page) => page.waitForTimeout(400)

// Click the visible label, as a person would. Playwright then waits until nothing
// (a closing dropdown, say) is covering it.
const choose = (page, name) =>
  page.locator('label').filter({ has: page.getByRole('radio', { name, exact: typeof name === 'string' }) }).click()
const tick = (page, name) =>
  page.locator('label').filter({ has: page.getByRole('checkbox', { name, exact: typeof name === 'string' }) }).click()

/** Waits for the closing animation too, and fails if Escape doesn't actually close it. */
async function closeDropdown(page) {
  await page.keyboard.press('Escape')
  await page.locator('[cmdk-input]').waitFor({ state: 'detached', timeout: 3000 })
}

async function pickFrom(page, triggerId, search, optionName) {
  await page.locator(`#${triggerId}`).click()
  if (search) await page.getByPlaceholder(/Search/).fill(search)
  await page.getByRole('option', { name: optionName }).first().click()
  await closeDropdown(page)
}

// ---------------------------------------------------------------------------
// Club
// ---------------------------------------------------------------------------
{
  console.log('club journey')
  const { page, close } = await open(1440)
  watch(page, 'club')
  await signInVia(page, 'club')
  await page.waitForURL(`${base}/`)
  await page.getByRole('navigation', { name: 'Portal' }).waitFor()
  await settle(page)
  await shot(page, '01-dashboard-with-tabs')

  await page.getByRole('link', { name: 'Image Rights Approvals' }).click()
  await page.waitForURL(`${base}/approvals/new`)
  await page.getByRole('heading', { name: 'Image Rights Approvals' }).waitFor()
  await page.waitForLoadState('networkidle')
  await settle(page)
  await shot(page, '02-form-top')
  await shot(page, '03-form-blank-full', { fullPage: true })

  // Empty submit: every required field reports inline.
  await page.getByRole('button', { name: 'Submit for approval' }).click()
  await page.waitForTimeout(900)
  await shot(page, '04-form-errors-full', { fullPage: true })
  assert.ok(await page.getByText('Choose a media type.').isVisible(), 'media type error')
  assert.ok(await page.getByText('Add at least one sponsor.').isVisible(), 'sponsor error')

  // Video reveals its fields.
  await choose(page, /^Video/)
  await settle(page)
  assert.ok(await page.getByLabel('Video length').isVisible(), 'video fields appear')
  await page.getByLabel('Video length').fill('1:30')
  await page.getByLabel('Timestamps where players appear').fill('0:12, 0:45')

  // Neither reveals the usage panel, with the club's labels.
  await choose(page, 'Neither')
  await settle(page)
  await tick(page, /A third party or licensed affiliate/)
  await tick(page, /Our club/)
  await settle(page)
  await page.locator('#affiliates').click()
  await page.getByPlaceholder(/Search or type a new name/).fill('Regional Sports Network')
  await page.getByRole('option', { name: /Add “Regional Sports Network”/ }).click()
  await closeDropdown(page)
  await tick(page, 'Social media')
  await tick(page, 'Email or newsletter')
  await page.getByLabel('First use (or planned) date').fill(`${year}-12-01`)

  // Template locks "already used" and limits the sponsor to one.
  await choose(page, 'Yes, one sponsor only')
  await settle(page)
  assert.ok(await page.getByText('Products, giveaways and templates need approval first.').isVisible(), 'lock explained')
  assert.ok(await page.getByRole('radio', { name: 'Yes, already used' }).isDisabled(), 'locked')
  await shot(page, '05-template-locks-already-used')
  await choose(page, 'No')
  await settle(page)
  await choose(page, 'No, seeking approval before use')

  await page.locator('#materialType').click()
  await page.getByRole('option', { name: 'Matchday social graphic' }).click()

  // Sponsor not listed.
  await page.locator('#sponsors').click()
  await page.getByPlaceholder(/Search, or type a sponsor/).fill('  Acme   Roofing ')
  await page.getByRole('option', { name: /Sponsor not listed: add/ }).click()
  await closeDropdown(page)

  await pickFrom(page, 'players', 'alex', /Alex Test TS1/)
  await pickFrom(page, 'players', 'casey', /Casey Test TS1/)
  await shot(page, '06-sponsors-players')

  // Real uploads: a multi-chunk video, an image, a flagged PSD, and one over the limit.
  await page.setInputFiles('#files', [large, join(fixtures, 'Sponsor Night Hero.png'), join(fixtures, 'working-file.psd'), tooLarge])
  await page.getByText('over the 50 MB upload limit').waitFor()
  await page.getByText('Unsupported file type.').waitFor()
  await page.waitForFunction(() => !document.body.innerText.includes('Waiting for uploads'), null, { timeout: 180_000 })
  await settle(page)
  await page.getByText('over the 50 MB upload limit').scrollIntoViewIfNeeded()
  await shot(page, '07-uploads')

  // A failed or over-limit file must be dealt with before submitting, and says so.
  await page.getByRole('button', { name: 'Submit for approval' }).click()
  await page.getByText('Retry or remove the files that failed').waitFor()
  await page.getByRole('button', { name: 'Remove too-large-video.mp4' }).click()
  await page.getByText('Retry or remove the files that failed').waitFor({ state: 'detached' })

  // A link that was pasted but never added still counts.
  await page.getByLabel('Share links').fill('https://vimeo.com/123456')
  await page.getByRole('button', { name: 'Add link' }).click()
  await settle(page)
  await shot(page, '08-form-complete-full', { fullPage: true })

  await page.getByRole('button', { name: 'Submit for approval' }).click()
  await page.getByText('Submission received').waitFor({ timeout: 30_000 })
  await settle(page)
  await shot(page, '09-confirmation')

  const code = (await page.locator('dd.font-mono').textContent()).trim()
  console.log('  submitted', code)
  assert.match(code, new RegExp(`^TS1-${year}-\\d{3}$`))

  // What was actually stored.
  const { data: row, error } = await admin
    .from('approvals_submissions')
    .select('*, files:approvals_submission_files(*), sponsors:approvals_submission_sponsors(sponsor:approvals_sponsors(name, status)), players:approvals_submission_players(player_name_snapshot), affiliates:approvals_submission_affiliates(affiliate:approvals_affiliates(name, status))')
    .eq('submission_code', code)
    .single()
  if (error) throw error
  assert.equal(row.media_type, 'video')
  assert.equal(row.video_length_seconds, 90)
  assert.equal(row.track, 'pre_approval')
  assert.equal(row.sponsors[0].sponsor.name, 'Acme Roofing')
  assert.equal(row.sponsors[0].sponsor.status, 'unverified')
  assert.equal(row.affiliates[0].affiliate.name, 'Regional Sports Network')
  assert.equal(row.players.length, 2)
  assert.ok(row.flags.includes('unsupported_file_type'))
  const uploaded = row.files.filter((f) => f.storage_path)
  assert.equal(uploaded.length, 3)
  assert.ok(uploaded.every((f) => f.storage_path.startsWith(`TS1/${year}/${code}/`)), 'files in the final folder')
  assert.equal(uploaded.find((f) => f.file_name === 'matchday-video.mp4').size_bytes, 14 * 1024 * 1024, 'the whole multi-chunk file arrived')
  assert.equal(row.files.filter((f) => f.external_url).length, 1)

  // "Submit another" is a blank form with a fresh key; the new sponsor is now listed.
  await page.getByRole('button', { name: 'Submit another' }).click()
  await page.getByRole('radio', { name: /^Graphic/ }).waitFor()
  await page.locator('#sponsors').click()
  await page.getByRole('option', { name: /Acme Roofing/ }).waitFor()
  await closeDropdown(page)

  // Product path: the notice shows, the usage panel goes.
  await choose(page, 'Licensed product')
  await settle(page)
  assert.ok(await page.getByText('Requires approval before use. Reply due within 5 days.').isVisible(), 'product notice')
  assert.ok(!(await page.getByRole('checkbox', { name: 'Social media' }).isVisible()), 'usage panel hidden')
  assert.ok(await page.getByRole('radio', { name: 'Yes, already used' }).isDisabled(), 'already-used locked')
  await shot(page, '10-product-path-full', { fullPage: true })

  // Revision pre-filled from the URL, then checked against this organization.
  await page.goto(`${base}/approvals?revision=${code.toLowerCase()}`, { waitUntil: 'networkidle' })
  await page.waitForURL(/\/approvals\/new\?revision=/)
  assert.equal(await page.getByLabel(/Revision of prior ID/).inputValue(), code)
  await page.getByLabel(/Revision of prior ID/).fill(`TS2-${year}-001`)
  await page.getByLabel(/Revision of prior ID/).blur()
  await page.getByText("We can't find that ID for your organization").waitFor()
  await page.getByText("We can't find that ID for your organization").scrollIntoViewIfNeeded()
  await shot(page, '11-revision-error')

  // Only this club's roster, with no other club's players.
  await page.locator('#players').click()
  await page.getByRole('option', { name: /Alex Test TS1/ }).waitFor()
  assert.equal(await page.getByRole('option', { name: /TS2|TS3/ }).count(), 0, "no other club's players")
  await settle(page)
  await shot(page, '12-roster-own-club-only')
  await closeDropdown(page)

  // /approvals/year-end isn't for standard clubs.
  await page.goto(`${base}/approvals/year-end`, { waitUntil: 'networkidle' })
  await page.waitForURL(`${base}/approvals/new`)

  // Back to the existing dashboard tab.
  await page.getByRole('link', { name: 'Compensation overview' }).click()
  await page.waitForURL(`${base}/`)
  await close()
}

// ---------------------------------------------------------------------------
// Streamlined
// ---------------------------------------------------------------------------
{
  console.log('streamlined journey')
  const { page, close } = await open(1440)
  watch(page, 'streamlined')
  await signInVia(page, 'streamlined')
  await page.waitForURL(`${base}/`)
  await page.getByRole('link', { name: 'Image Rights Approvals' }).click()
  await page.getByRole('link', { name: 'Year-end batch' }).click()
  await page.waitForURL(`${base}/approvals/year-end`)
  await page.getByText('Due 5 days after the championship match.').waitFor()
  await settle(page)
  await shot(page, '15-year-end-blank')

  await page.getByRole('button', { name: 'Submit year-end batch' }).click()
  await page.getByText('Upload the index spreadsheet.').waitFor()
  await settle(page)
  await shot(page, '16-year-end-errors')

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download blank template' }).click()
  const template = await download
  assert.equal(template.suggestedFilename(), 'year-end-index-template.csv')

  await page.getByLabel('Folder link with all materials used').fill('https://drive.google.com/drive/folders/season')
  await page.setInputFiles('#indexFile', join(fixtures, 'season-index.csv'))
  await page.waitForFunction(() => !document.body.innerText.includes('Waiting for upload'), null, { timeout: 60_000 })
  await settle(page)
  await shot(page, '17-year-end-complete')
  await page.getByRole('button', { name: 'Submit year-end batch' }).click()
  await page.getByText('Year-end batch received').waitFor({ timeout: 30_000 })
  await settle(page)
  await shot(page, '18-year-end-confirmation')
  await close()
}

// ---------------------------------------------------------------------------
// A deep link survives signing in
// ---------------------------------------------------------------------------
{
  console.log('deep link through sign-in')
  const { page, close } = await open(1440)
  watch(page, 'deep link')
  await signInVia(page, 'club', `/approvals?revision=TS1-${year}-001`)
  await page.waitForURL(/\/approvals\/new\?revision=TS1-/, { timeout: 30_000 })
  assert.equal(await page.getByLabel(/Revision of prior ID/).inputValue(), `TS1-${year}-001`)
  await close()
}

// ---------------------------------------------------------------------------
// A login with no organization: unchanged screen on /, a clear message on the tab
// ---------------------------------------------------------------------------
{
  console.log('login with no organization')
  const { page, close } = await open(1440)
  watch(page, 'no org')
  await signInVia(page, 'noOrg')
  await page.getByText('No club linked yet').waitFor({ timeout: 30_000 })
  await settle(page)
  await shot(page, '19-no-org-dashboard')
  await page.goto(`${base}/approvals/new`, { waitUntil: 'networkidle' })
  await page.getByText('Not available yet').waitFor()
  await settle(page)
  await shot(page, '20-no-org-tab')
  assert.equal(await page.getByRole('button', { name: 'Submit for approval' }).count(), 0, 'no form without an organization')

  // Signing out from the tab must not bring the next sign-in back here.
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL(`${base}/login`)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('approvals:returnTo')), null, 'sign-out is not a deep link')
  await close()
}

// ---------------------------------------------------------------------------
// Other desktop widths
// ---------------------------------------------------------------------------
for (const width of [1280, 1920]) {
  console.log(`width ${width}`)
  const { page, close } = await open(width, 1000)
  watch(page, `w${width}`)
  await signInVia(page, 'club', '/approvals/new')
  await page.waitForURL(/\/approvals\/new/, { timeout: 30_000 })
  await page.getByRole('heading', { name: 'Image Rights Approvals' }).waitFor()
  await page.waitForLoadState('networkidle')
  await choose(page, 'Neither')
  await tick(page, /A third party or licensed affiliate/)
  await settle(page)
  await shot(page, `w${width}-form-full`, { fullPage: true })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
  assert.equal(overflow, false, `no sideways scroll at ${width}`)
  await page.evaluate(() => window.scrollTo(0, 0))
  await settle(page)
  await shot(page, `w${width}-form-top`)
  await close()
}

await browser.close()

if (problems.length) {
  console.log('\nBrowser errors:')
  for (const p of problems) console.log(`  ${p}`)
  process.exit(1)
}
console.log('\nAll journeys passed, with no browser errors.')
