import { CsvReadError, readCsvRecords } from './csv-records.ts'
import { readWorkbookRows, type IndexGridRow } from './batch-xlsx.ts'

export const MAX_BATCH_INDEX_BYTES = 2 * 1024 * 1024
export const MAX_BATCH_ITEMS = 500
const maxCellLength = 32767 // Excel's limit for a text cell.
const maxListValues = 100 // Same limit as the Team submission form.
export const BATCH_INDEX_COLUMNS = [
  'File name',
  'Media type',
  'Sponsor',
  'Players depicted',
  'Usage channels',
  'Usage dates',
] as const
const fields = ['fileName', 'mediaType', 'sponsor', 'playersDepicted', 'usageChannels', 'usageDates'] as const
type Column = (typeof BATCH_INDEX_COLUMNS)[number]
export type BatchIndexRow = Record<(typeof fields)[number], string> & { row: number }
export type BatchIndexError = { row: number | null; column: string | null; message: string }
export type BatchIndexItem = {
  row: number
  file_name: string
  media_type: 'graphic' | 'video'
  sponsor_ids: string[]
  player_ids: string[]
  channels: string[]
  first_use_date: string
  run_through_date: string | null
}
type Catalog = {
  seasonYear: number
  submittedOn: string
  sponsors: { id: string; name: string }[]
  players: { id: string; full_name: string }[]
}

const canonical = (s: string) => s.trim().normalize('NFC').replace(/\s+/gu, ' ').toLowerCase()
const displayValue = (s: string) => (s.length > 100 ? s.slice(0, 100) + '…' : s)
export async function parseBatchIndex(
  bytes: Uint8Array,
): Promise<{ rows: BatchIndexRow[]; errors: BatchIndexError[] }> {
  const fail = (message: string, row: number | null = null) => ({
    rows: [],
    errors: [{ row, column: null, message }],
  })
  if (!bytes.length) return fail('The submitted spreadsheet is empty.')
  if (bytes.length > MAX_BATCH_INDEX_BYTES) return fail('The submitted index exceeds the 2 MiB limit.')
  let grid: IndexGridRow[]
  try {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      grid = await readWorkbookRows(bytes, MAX_BATCH_ITEMS + 1)
    } else {
      let csv: string
      try {
        csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        return fail('Use a readable UTF-8 CSV file or XLSX workbook.')
      }
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(csv))
        return fail('Use a readable UTF-8 CSV file or XLSX workbook.')
      grid = readCsvRecords(csv, MAX_BATCH_ITEMS + 1, 128)
    }
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : 'The submitted spreadsheet could not be read.',
      error instanceof CsvReadError ? error.row : null,
    )
  }
  if (!grid.length) return fail('Provide a header row and at least one item.')
  const [header, ...data] = grid
  const headers = header.cells.map(canonical)
  const errors: BatchIndexError[] = []
  const positions = BATCH_INDEX_COLUMNS.map((column) => {
    const label = canonical(column)
    const position = headers.indexOf(label)
    if (position === -1) errors.push({ row: header.row, column, message: 'Required column is missing.' })
    else if (headers.lastIndexOf(label) !== position)
      errors.push({ row: header.row, column, message: 'This column appears more than once.' })
    return position
  })
  const expected = new Set(BATCH_INDEX_COLUMNS.map(canonical))
  for (const [i, name] of headers.entries()) {
    const column = displayValue(header.cells[i]) || `Column ${i + 1}`
    if (!expected.has(name))
      errors.push({ row: header.row, column, message: 'Use only the six template columns.' })
    const headerIssue = header.issues?.get(i)
    if (headerIssue) errors.push({ row: header.row, column, message: headerIssue })
  }
  if (!data.length)
    errors.push({
      row: null,
      column: null,
      message: 'The index must contain at least one item below its headers.',
    })
  if (errors.length) return { rows: [], errors }
  const rows = data.map((record) => {
    if (record.cells.length > headers.length)
      errors.push({
        row: record.row,
        column: `Column ${headers.length + 1}`,
        message: 'Remove the extra column or quote a value that contains a comma.',
      })
    const row = { row: record.row } as BatchIndexRow
    for (const [i, field] of fields.entries()) {
      const col = positions[i]
      const source = record.cells[col]?.trim() || ''
      row[field] = source.slice(0, maxCellLength)
      const issue =
        source.length > maxCellLength ? 'Use at most 32,767 characters in a cell.' : record.issues?.get(col)
      if (issue) errors.push({ row: record.row, column: BATCH_INDEX_COLUMNS[i], message: issue })
    }
    return row
  })
  return { rows, errors }
}

// Match the Team form's labels and its stored enum values.
const channelLabels = {
  social_media: 'Social media',
  website_or_app: 'Club website or app',
  email_or_newsletter: 'Email or newsletter',
  in_stadium: 'In-stadium / video board',
  billboards_ooh: 'Billboards and out-of-home',
  printed_materials: 'Printed materials',
  retail_display: 'Retail or merchandise display',
}
const channelsByName = new Map(
  Object.entries(channelLabels).flatMap(
    ([code, label]) =>
      [
        [code, code],
        [canonical(label), code],
      ] as const,
  ),
)

function namesIndex(entries: { id: string; name: string }[]) {
  const index = new Map<string, Set<string>>()
  for (const entry of entries) {
    const key = canonical(entry.name)
    const matches = index.get(key) ?? new Set<string>()
    matches.add(entry.id)
    index.set(key, matches)
  }
  return index
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(value + 'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value
}

export function validateBatchRows(
  rows: BatchIndexRow[],
  catalog: Catalog,
): { items: BatchIndexItem[]; errors: BatchIndexError[] } {
  const sponsors = namesIndex(catalog.sponsors)
  const players = namesIndex(catalog.players.map((p) => ({ id: p.id, name: p.full_name })))
  const errors: BatchIndexError[] = [],
    items: BatchIndexItem[] = []
  for (const row of rows) {
    const previousErrorCount = errors.length
    const issue = (column: Column, message: string) => errors.push({ row: row.row, column, message })
    for (const [i, field] of fields.entries())
      if (!row[field]) issue(BATCH_INDEX_COLUMNS[i], 'This field is required.')
    if (
      row.fileName &&
      (/[/\\\u0000-\u001f\u007f]/.test(row.fileName) ||
        ['.', '..'].includes(row.fileName) ||
        row.fileName.length > 255)
    )
      issue(
        'File name',
        'Enter a file name up to 255 characters, without a folder path, URL or control characters.',
      )
    const media = canonical(row.mediaType)
    if (media && media !== 'graphic' && media !== 'video')
      issue(
        'Media type',
        'Use Graphic or Video. Submit products, giveaways and templates for separate pre-approval.',
      )
    const list = (value: string, column: Column) => {
      if (!value) return []
      const parts = value.split('|', maxListValues + 1).map((s) => s.trim())
      if (parts.length > maxListValues) {
        issue(column, 'List at most 100 values per cell.')
        return []
      }
      if (parts.some((s) => !s)) issue(column, 'Provide a value on both sides of each | separator.')
      return [...new Set(parts.filter(Boolean))]
    }
    function resolve(value: string, column: 'Sponsor' | 'Players depicted', index: Map<string, Set<string>>) {
      const ids = new Set<string>()
      const missing: string[] = [],
        ambiguous: string[] = []
      for (const valueName of list(value, column)) {
        const matches = index.get(canonical(valueName))
        if (!matches?.size) missing.push(displayValue(valueName))
        else if (matches.size > 1) ambiguous.push(displayValue(valueName))
        else ids.add([...matches][0])
      }
      const role = column === 'Sponsor' ? 'organization sponsor' : 'roster player'
      if (ambiguous.length)
        issue(
          column,
          `Names matching multiple records: ${ambiguous.join(' | ')}. Resolve the ambiguous ${role} names.`,
        )
      if (missing.length) issue(column, `No matching ${role} for ${missing.join(' | ')}.`)
      return [...ids]
    }
    const sponsorIds = resolve(row.sponsor, 'Sponsor', sponsors)
    const playerIds = resolve(row.playersDepicted, 'Players depicted', players)
    const channels = new Set<string>()
    const unknownChannels: string[] = []
    for (const entry of list(row.usageChannels, 'Usage channels')) {
      const code = channelsByName.get(canonical(entry))
      if (code) channels.add(code)
      else unknownChannels.push(displayValue(entry))
    }
    if (unknownChannels.length)
      issue(
        'Usage channels',
        `Unknown usage channel: ${unknownChannels.join(' | ')}. Use a Team Portal channel label or code.`,
      )
    const dates = row.usageDates.split(/\s+to\s+/i)
    if (row.usageDates) {
      if (dates.length > 2 || !dates.every(isDate))
        issue('Usage dates', 'Enter YYYY-MM-DD or YYYY-MM-DD to YYYY-MM-DD using real calendar dates.')
      else if (dates.some((d) => Number(d.slice(0, 4)) !== catalog.seasonYear))
        issue('Usage dates', `Dates must fall in the ${catalog.seasonYear} batch season.`)
      else if (dates[0] > catalog.submittedOn)
        issue('Usage dates', 'First use cannot be after the batch receipt date.')
      else if (dates.length === 2 && dates[1] < dates[0])
        issue('Usage dates', 'The end date must be on or after the start date.')
    }
    if (errors.length === previousErrorCount && (media === 'graphic' || media === 'video'))
      items.push({
        row: row.row,
        file_name: row.fileName,
        media_type: media,
        sponsor_ids: sponsorIds,
        player_ids: playerIds,
        channels: [...channels],
        first_use_date: dates[0],
        run_through_date: dates[1] ?? null,
      })
  }
  return { items, errors }
}
