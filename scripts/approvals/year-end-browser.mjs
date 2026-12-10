// Synthetic backend only: verifies the instructions and actual CSV download.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { workbook } from './fixtures/batch-workbook.ts'

const base = process.env.PORTAL_TEST_BASE_URL || 'http://127.0.0.1:5188'
const api = new URL(process.env.VITE_SUPABASE_URL)
const storage = new URL(api)
if (storage.hostname.endsWith('.supabase.co')) storage.hostname = storage.hostname.replace('.supabase.co', '.storage.supabase.co')
const out = process.env.PORTAL_TEST_SCREENSHOTS || 'screenshots/year-end-index'
await mkdir(out, { recursive: true })
const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const user = { id: id(1), email: 'streamlined.member@example.test', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
const session = { user, access_token: 'synthetic-team-session', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, acceptDownloads: true })
    await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: `sb-${api.hostname.split('.')[0]}-auth-token`, session })
    const page = await context.newPage(), errors = []
    let track = 'streamlined', knownLookups = false, offset = 0, uploadLength = 0
    page.on('pageerror', error => errors.push(error.message))
    await page.route(`${storage.origin}/storage/v1/upload/resumable**`, async route => {
      const request = route.request(), method = request.method()
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST,PATCH,HEAD,OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'Location,Upload-Offset,Upload-Length,Tus-Resumable', 'Tus-Resumable': '1.0.0' }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (method === 'POST') {
        uploadLength = Number(request.headers()['upload-length'])
        offset = request.postDataBuffer()?.length ?? 0
        return route.fulfill({ status: 201, headers: { ...headers, Location: `${storage.origin}/storage/v1/upload/resumable/fixture`, 'Upload-Offset': String(offset) } })
      }
      if (method === 'PATCH') offset += request.postDataBuffer()?.length ?? 0
      assert.ok(method === 'PATCH' || method === 'HEAD')
      return route.fulfill({ status: method === 'HEAD' ? 200 : 204, headers: { ...headers, 'Upload-Offset': String(offset), 'Upload-Length': String(uploadLength) } })
    })
    await page.route(`${api.origin}/**`, async route => {
      const path = new URL(route.request().url()).pathname
      const send = body => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) })
      if (path.includes('/auth/v1/')) return send(user)
      if (path.endsWith('/team_portal_users')) return send([{ team_id: id(2), admin: false, compensation_overview: false, image_rights_approvals: true }])
      if (path.endsWith('/team-summary')) return send({ name: 'Example Club', league: 'USL Super League', logoUrl: null })
      if (path.endsWith('/approvals_organizations')) return send([{ id: id(3), name: 'Example Club', org_code: 'CLUB', team_airtable_rec_id: 'team-one', track, league: { name: 'USL Super League' } }])
      if (path.endsWith('/approvals/dashboard')) return send({ submissions: [] })
      if (path.endsWith('/approvals/sync-players')) return send({ synced: false })
      if (path.endsWith('/approvals_sponsors')) return send(knownLookups ? [{ id: id(20), name: 'Second' }] : [])
      if (path.endsWith('/approvals_players')) return send(knownLookups ? [{ id: id(30), full_name: 'Alex Jones' }] : [])
      if (path.startsWith('/storage/v1/object/approvals')) return send([])
      if (path.endsWith('/approvals_material_types') || path.endsWith('/approvals_sponsors') || path.endsWith('/approvals_players') || path.endsWith('/approvals_affiliates')) return send([])
      throw new Error(`Unexpected backend request: ${path}`)
    })
    await page.goto(`${base}/approvals/year-end`)
    await page.getByRole('button', { name: 'Download blank template', exact: true }).waitFor()
    await page.getByText(/1–500 items, up to 2 MiB/).waitFor()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download blank template', exact: true }).click()
    const download = await downloading
    assert.equal(download.suggestedFilename(), 'year-end-index-template.csv')
    const destination = `${out}/year-end-index-${width}.csv`
    await download.saveAs(destination)
    assert.equal(await readFile(destination, 'utf8'), 'File name,Media type,Sponsor,Players depicted,Usage channels,Usage dates\r\n')
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `${out}/year-end-index-${width}.png`, fullPage: true, animations: 'disabled' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, 'Year-end form overflows horizontally')
    await page.getByRole('button', { name: 'Submit year-end batch', exact: true }).click()
    await page.getByText('Upload the index spreadsheet.', { exact: true }).waitFor()
    const index = page.locator('#indexFile')
    await index.setInputFiles({ name: 'large.csv', mimeType: 'text/csv', buffer: Buffer.alloc(2 * 1024 * 1024 + 1) })
    await page.getByText('The index exceeds the 2 MiB limit.', { exact: true }).waitFor()
    const headers = 'File name,Media type,Sponsor,Players depicted,Usage channels,Usage dates'
    await index.setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv', buffer: Buffer.from(headers+'\nposter.png,Graphic,,Unknown Player,Social media,2026-03-01') })
    await page.getByText('Row 2, Sponsor: This field is required.', { exact: true }).waitFor()
    await page.getByText('Row 2, Players depicted: No matching roster player for Unknown Player.', { exact: true }).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, 'Validation issues overflow horizontally')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: `${out}/year-end-issues-${width}.png`, fullPage: true, animations: 'disabled' })
    knownLookups = true
    await index.setInputFiles({ name: 'valid-index.csv', mimeType: 'text/csv', buffer: Buffer.from(headers+'\nposter.png,Graphic,Second,Alex Jones,Social media,2026-03-01') })
    await page.locator('[aria-label="Uploaded"]').waitFor()
    assert.equal(await page.locator('[aria-label="Uploaded, unsupported file type"]').count(), 0, 'Valid CSV index must not show an artwork-type warning')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: `${out}/year-end-csv-uploaded-${width}.png`, fullPage: true, animations: 'disabled' })
    await page.getByRole('button', { name: 'Remove valid-index.csv', exact: true }).click()
    await index.setInputFiles({ name: 'valid-index.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await workbook()) })
    await page.locator('[aria-label="Uploaded"]').waitFor()
    assert.equal(await page.locator('[aria-label="Uploaded, unsupported file type"]').count(), 0, 'Valid XLSX index must not show an artwork-type warning')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: `${out}/year-end-xlsx-uploaded-${width}.png`, fullPage: true, animations: 'disabled' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width)
    track = 'standard'
    await page.reload()
    await page.waitForURL(`${base}/approvals/new`)
    assert.equal(await page.getByRole('link', { name: 'Year-end batch', exact: true }).count(), 0)
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('Year-end browser checks passed at 1440px/390px: six required columns, exact downloaded CSV, pre-upload size and scoped row validation, successful CSV/XLSX status without false warnings, Streamlined-only access and no overflow. Synthetic data only.')
} finally { await browser.close() }
