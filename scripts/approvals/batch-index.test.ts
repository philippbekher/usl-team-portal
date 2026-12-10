import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workbook } from './fixtures/batch-workbook.ts'
import {
  BATCH_INDEX_COLUMNS,
  MAX_BATCH_INDEX_BYTES,
  parseBatchIndex,
  validateBatchRows,
} from '../../supabase/functions/_shared/batch-index.ts'

const header = BATCH_INDEX_COLUMNS.join(',')
const encode = (s: string) => new TextEncoder().encode(s)
const csvRow =
  'poster.jpg,Graphic,"Sponsor, Inc. | Second",Alex Jones | Sam Tee,Social media | printed_materials,2026-03-01 to 2026-03-31'
const catalog = {
  seasonYear: 2026,
  submittedOn: '2026-05-01',
  sponsors: [
    { id: 's', name: 'Sponsor, Inc.' },
    { id: 's2', name: 'Second' },
  ],
  players: [
    { id: 'p', full_name: 'Alex Jones' },
    { id: 'p2', full_name: 'Sam Tee' },
  ],
}
test('approved CSV resolves lists, quoted sponsor names, team channel labels and date ranges', async () => {
  const parsed = await parseBatchIndex(encode('\uFEFF' + header + '\r\n\r\n' + csvRow))
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.rows[0].row, 3)
  assert.deepEqual(validateBatchRows(parsed.rows, catalog), {
    items: [
      {
        row: 3,
        file_name: 'poster.jpg',
        media_type: 'graphic',
        sponsor_ids: ['s', 's2'],
        player_ids: ['p', 'p2'],
        channels: ['social_media', 'printed_materials'],
        first_use_date: '2026-03-01',
        run_through_date: '2026-03-31',
      },
    ],
    errors: [],
  })
})

test('XLSX bytes resolve sparse row numbers, a real Excel date, shared rich strings and shortened video fields', async () => {
  const parsed = await parseBatchIndex(await workbook())
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(parsed.rows[0], {
    row: 7,
    fileName: 'clip.mp4',
    mediaType: 'video',
    sponsor: 'Second',
    playersDepicted: 'Alex Jones',
    usageChannels: 'In-stadium / video board',
    usageDates: '2026-03-01',
  })
  const result = validateBatchRows(parsed.rows, catalog)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.items[0], {
    row: 7,
    file_name: 'clip.mp4',
    media_type: 'video',
    sponsor_ids: ['s2'],
    player_ids: ['p'],
    channels: ['in_stadium'],
    first_use_date: '2026-03-01',
    run_through_date: null,
  })
  const mac = await parseBatchIndex(
    await workbook({ epoch1904: true, excelDate: '<c r="F7" s="1"><v>44620</v></c>' }),
  )
  assert.equal(mac.rows[0].usageDates, '2026-03-01')
})

test('invalid headers, empty spreadsheets and non-spreadsheet bytes produce blocking errors', async () => {
  for (const [source, message] of [
    [encode(header), /at least one item/],
    [encode('File name,File name,Media type\na,b,c'), /missing|appears more than once/],
    [encode(header + ',Video length\na,b,c,d,e,f,g'), /six template columns/],
    [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), /UTF-8 CSV/],
    [encode('PK bad archive'), /XLSX/],
    [encode(header + '\n"a'), /unclosed/],
  ] as const) {
    const result = await parseBatchIndex(source)
    assert.equal(result.rows.length, 0)
    assert.ok(result.errors.some((e) => message.test(e.message)))
  }
})

test('every required cell, channel, unknown or ambiguous name and invalid use date is reported at its source row/column', async () => {
  const parsed = await parseBatchIndex(
    encode(
      header + '\n,,,,,\nclip.mp4,video,,,,\nclip2.mp4,Video,Second,Alex Jones|Unavailable,Bad,2026-02-30',
    ),
  )
  assert.deepEqual(parsed.errors, [])
  const result = validateBatchRows(parsed.rows, {
    ...catalog,
    players: [...catalog.players, { id: 'dup', full_name: ' alex  JONES ' }],
  })
  assert.deepEqual(result.items, [])
  assert.deepEqual(
    result.errors.filter((e) => e.row === 3).map((e) => e.column),
    ['Sponsor', 'Players depicted', 'Usage channels', 'Usage dates'],
  )
  assert.match(
    result.errors.find((e) => e.row === 4 && e.column === 'Players depicted')!.message,
    /multiple records/,
  )
  assert.ok(
    result.errors.some(
      (e) =>
        e.row === 4 && e.column === 'Players depicted' && e.message.includes('No matching roster player'),
    ),
  )
  assert.ok(result.errors.some((e) => e.row === 4 && e.column === 'Usage channels'))
  assert.ok(result.errors.some((e) => e.row === 4 && e.column === 'Usage dates'))
  const row = parsed.rows[1]
  assert.ok(
    validateBatchRows([{ ...row, sponsor: 'Unknown' }], catalog).errors.some((e) =>
      e.message.includes('No matching organization sponsor'),
    ),
  )
  assert.ok(
    validateBatchRows([{ ...row, sponsor: 'Second' }], {
      ...catalog,
      sponsors: [...catalog.sponsors, { id: 's3', name: 'SECOND' }],
    }).errors.some((e) => e.column === 'Sponsor' && e.message.includes('multiple')),
  )
})

test('date bounds, reversed ranges, non-material rows and unsafe file names block normalization', async () => {
  const {
    rows: [row],
  } = await parseBatchIndex(encode(header + '\n' + csvRow))
  for (const date of [
    '2025-01-01',
    '2026-01-01 to 2027-01-01',
    '2026-06-01',
    '2026-04-04 to 2026-03-30',
    '3/4/26',
  ]) {
    assert.equal(validateBatchRows([{ ...row, usageDates: date }], catalog).errors[0].column, 'Usage dates')
  }
  for (const mediaType of ['product_mockup', 'giveaway', 'template'])
    assert.equal(validateBatchRows([{ ...row, mediaType }], catalog).errors[0].column, 'Media type')
  for (const fileName of ['folder/clip.png', '../clip.png', 'https://example.test/clip.mp4'])
    assert.equal(validateBatchRows([{ ...row, fileName }], catalog).errors[0].column, 'File name')
})

test('workbook rejects additional populated sheets, formulas, oversized uploads, expanded parts and too many rows', async () => {
  assert.match(
    (await parseBatchIndex(await workbook({ secondSheet: true }))).errors[0].message,
    /more than one nonempty sheet/,
  )
  const formula = await parseBatchIndex(
    await workbook({ excelDate: '<c r="F7" s="1"><f>NOW()</f><v>46082</v></c>' }),
  )
  assert.deepEqual(formula.errors, [
    { row: 7, column: 'Usage dates', message: 'Replace the formula with its displayed value.' },
  ])
  const tooLarge = await parseBatchIndex(new Uint8Array(MAX_BATCH_INDEX_BYTES + 1))
  assert.match(tooLarge.errors[0].message, /2 MiB/)
  assert.match(
    (await parseBatchIndex(await workbook({ padding: 17 * 1024 * 1024 }))).errors[0].message,
    /expanded workbook/,
  )
  const overflow = await parseBatchIndex(encode(header + '\n' + Array(501).fill(csvRow).join('\n')))
  assert.equal(overflow.errors[0].row, 502)
})

test('oversized cell values and long lists show bounded row-level errors', async () => {
  const {
    rows: [row],
  } = await parseBatchIndex(encode(header + '\n' + csvRow))
  const list = validateBatchRows([{ ...row, sponsor: Array(101).fill('Second').join('|') }], catalog)
  assert.deepEqual(list.errors, [{ row: 2, column: 'Sponsor', message: 'List at most 100 values per cell.' }])
  const parsed = await parseBatchIndex(
    encode(header + '\nfile.png,graphic,' + 'x'.repeat(32768) + ',Alex Jones,social_media,2026-03-01'),
  )
  assert.deepEqual(parsed.errors, [
    { row: 2, column: 'Sponsor', message: 'Use at most 32,767 characters in a cell.' },
  ])
})
