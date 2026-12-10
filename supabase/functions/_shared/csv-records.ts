export type CsvRecord = { row: number; cells: string[] }

export class CsvReadError extends Error {
  row: number
  constructor(row: number, message: string) {
    super(message)
    this.row = row
  }
}

/** CSV record numbers follow spreadsheet rows, including empty rows but not embedded newlines. */
export function readCsvRecords(source: string, maxRecords = Infinity, maxColumns = Infinity): CsvRecord[] {
  const input = source.replace(/^\uFEFF/, '')
  const records: CsvRecord[] = []
  let row = 1,
    cells: string[] = [],
    value = '',
    quoted = false,
    closed = false
  function endCell() {
    if (cells.length >= maxColumns) throw new CsvReadError(row, 'The row contains too many columns.')
    cells.push(value.trim())
    value = ''
    closed = false
  }
  function endRow() {
    endCell()
    if (cells.some(Boolean)) {
      if (records.length >= maxRecords)
        throw new CsvReadError(row, `The index exceeds the limit of ${maxRecords - 1} items.`)
      records.push({ row, cells })
    }
    cells = []
    row++
  }
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (quoted) {
      if (c !== '"') value += c
      else if (input[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',') endCell()
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && input[i + 1] === '\n') i++
      endRow()
    } else if (closed) throw new CsvReadError(row, 'Unexpected text after a quoted CSV field.')
    else if (c === '"') {
      if (value) throw new CsvReadError(row, 'Unexpected quote in CSV.')
      quoted = true
    } else value += c
  }
  if (quoted) throw new CsvReadError(row, 'The CSV contains an unclosed quoted field.')
  endRow()
  return records
}
