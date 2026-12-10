import { ZipReader, Uint8ArrayReader, type FileEntry } from '@zip.js/zip.js'
import { SaxesParser } from 'saxes'

export type IndexGridRow = { row: number; cells: string[]; issues?: Map<number, string> }
const maxExpanded = 16 * 1024 * 1024
class WorkbookReadError extends Error {}
const badWorkbook = () =>
  new WorkbookReadError(
    'The XLSX workbook is incomplete or unreadable. Save it as a new XLSX file or UTF-8 CSV.',
  )
type Attributes = Record<string, string>
type XmlHandlers = {
  open?(name: string, attrs: Attributes, parent?: string): void
  close?(name: string): void
  text?(s: string, tag?: string): void
}

// SAX avoids constructing a document tree for worksheets and rejects malformed XML.
function xml(source: string, root: string, handlers: XmlHandlers) {
  const parser = new SaxesParser({ xmlns: false })
  const stack: string[] = []
  let nodes = 0
  parser.on('doctype', () => {
    throw badWorkbook()
  })
  parser.on('error', () => {
    throw badWorkbook()
  })
  parser.on('opentag', (tag) => {
    const name = tag.name.split(':').pop()!
    if ((!stack.length && name !== root) || stack.length > 64 || ++nodes > 150000) throw badWorkbook()
    handlers.open?.(name, tag.attributes, stack.at(-1))
    stack.push(name)
  })
  const text = (value: string) => handlers.text?.(value, stack.at(-1))
  parser.on('text', text)
  parser.on('cdata', text)
  parser.on('closetag', () => {
    const name = stack.pop()!
    handlers.close?.(name)
  })
  parser.write(source).close()
}

function partName(base: string, target: string) {
  if (!target || target.startsWith('//') || /[\\?#]|^[a-z][a-z\d+.-]*:/i.test(target)) throw badWorkbook()
  return new URL(target, 'https://workbook.invalid/' + base).pathname.slice(1)
}
function relationships(source: string, base: string) {
  const rels = new Map<string, { type: string; path: string }>()
  xml(source, 'Relationships', {
    open(name, a) {
      if (name !== 'Relationship' || a.TargetMode === 'External') return
      if (!a.Id || !a.Type || rels.has(a.Id)) throw badWorkbook()
      rels.set(a.Id, { type: a.Type.split('/').pop()!, path: partName(base, a.Target) })
    },
  })
  return rels
}
function sharedStrings(source: string) {
  const strings: string[] = []
  let value = '',
    phonetic = false
  xml(source, 'sst', {
    open(name) {
      if (name === 'si') value = ''
      if (name === 'rPh') phonetic = true
    },
    text(s, tag) {
      if (tag === 't' && !phonetic) value += s
    },
    close(name) {
      if (name === 'si') strings.push(value)
      if (name === 'rPh') phonetic = false
    },
  })
  return strings
}
function dateStyles(source: string) {
  const formats = new Map<number, string>(),
    styles: boolean[] = []
  xml(source, 'styleSheet', {
    open(name, a, parent) {
      if (name === 'numFmt') formats.set(Number(a.numFmtId), a.formatCode || '')
      if (name !== 'xf' || parent !== 'cellXfs') return
      const id = Number(a.numFmtId)
      // Excel's built-in calendar formats and custom date formats (outside quoted literals).
      const format = (formats.get(id) || '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
      styles.push(
        (id >= 14 && id <= 17) ||
          id === 22 ||
          (id >= 27 && id <= 36) ||
          (id >= 50 && id <= 58) ||
          /[dy]/i.test(format),
      )
    },
  })
  return styles
}
function excelDate(serial: string, epoch1904: boolean) {
  const days = Number(serial)
  if (!serial || !Number.isInteger(days) || days < 0 || days > 2958465 || (!epoch1904 && days === 60))
    return ''
  const base = epoch1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30)
  return new Date(base + days * 86400000).toISOString().slice(0, 10)
}

function worksheet(
  source: string,
  strings: string[],
  styles: boolean[],
  epoch1904: boolean,
  maxRecords: number,
) {
  const rows: IndexGridRow[] = []
  let row: IndexGridRow | undefined,
    previousRow = 0,
    col = -1,
    cellType = '',
    style = 0
  let value = '',
    formula = false,
    inCell = false,
    phonetic = false,
    textBudget = 0
  xml(source, 'worksheet', {
    open(name, a, parent) {
      if (name === 'row' && parent === 'sheetData') {
        const n = a.r === undefined ? previousRow + 1 : Number(a.r)
        if (!Number.isInteger(n) || n <= previousRow || n > 1048576) throw badWorkbook()
        previousRow = n
        row = { row: n, cells: [] }
        col = -1
      } else if (row && parent === 'row' && name === 'c') {
        const ref = a.r && /^([A-Z]{1,3})([1-9]\d*)$/.exec(a.r)
        if (a.r && (!ref || Number(ref[2]) !== row.row)) throw badWorkbook()
        const next = ref ? [...ref[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : col + 1
        if (next <= col || next > 16383) throw badWorkbook()
        col = next
        value = ''
        formula = false
        inCell = true
        style = Number(a.s || 0)
        cellType = a.t || 'n'
      } else if (inCell && name === 'f') formula = true
      else if (inCell && name === 'rPh') phonetic = true
    },
    text(s, tag) {
      if (inCell && (tag === 'v' || (cellType === 'inlineStr' && tag === 't' && !phonetic))) value += s
    },
    close(name) {
      if (name === 'rPh') phonetic = false
      if (inCell && row && name === 'c') {
        inCell = false
        if (!value && !formula) return
        let issue = ''
        switch (cellType) {
          case 's':
            if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) throw badWorkbook()
            value = strings[Number(value)]
            break
          case 'n':
            if (styles[style]) {
              value = excelDate(value, epoch1904)
              if (!value) issue = 'Enter a calendar date without a time.'
            }
            break
          case 'd':
            value = value.replace(/T00:00:00(?:\.0+)?Z?$/, '')
            break
          case 'str':
          case 'inlineStr':
            break
          default:
            issue = 'Enter a literal text value or a calendar date.'
        }
        if (formula) issue = 'Replace the formula with its displayed value.'
        if (!value.trim() && !issue) return
        if (col >= 128)
          throw new WorkbookReadError(
            `Row ${row.row} has data outside the template columns. Remove the extra cells.`,
          )
        textBudget += value.length
        if (textBudget > maxExpanded)
          throw new WorkbookReadError('The expanded spreadsheet is too large to import.')
        // Keep sparse coordinates (including internal blank cells), without expanding remote row indices.
        while (row.cells.length < col) row.cells.push('')
        row.cells.push(value.trim())
        if (issue) (row.issues ??= new Map()).set(col, issue)
      } else if (name === 'row' && row) {
        if (row.cells.some(Boolean) || row.issues?.size) {
          if (rows.length >= maxRecords)
            throw new WorkbookReadError(`The index exceeds the limit of ${maxRecords - 1} items.`)
          rows.push(row)
        }
        row = undefined
      }
    },
  })
  return rows
}

export async function readWorkbookRows(bytes: Uint8Array, maxRecords: number) {
  const archive = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkSignature: true })
  const files = new Map<string, FileEntry>()
  let declared = 0,
    expanded = 0,
    count = 0
  async function part(path: string) {
    const entry = files.get(path)
    if (!entry || entry.encrypted) throw badWorkbook()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let s = ''
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          expanded += chunk.length
          if (expanded > maxExpanded)
            throw new WorkbookReadError('The expanded workbook exceeds the 16 MiB limit.')
          s += decoder.decode(chunk, { stream: true })
        },
      }),
    )
    return s + decoder.decode()
  }
  try {
    for await (const entry of archive.getEntriesGenerator()) {
      if (++count > 512)
        throw new WorkbookReadError(
          'The workbook contains too many internal parts. Save just the index worksheet.',
        )
      if (entry.directory) continue
      declared += entry.uncompressedSize
      if (declared > maxExpanded)
        throw new WorkbookReadError('The expanded workbook exceeds the 16 MiB limit.')
      if (files.has(entry.filename) || entry.encrypted) throw badWorkbook()
      files.set(entry.filename, entry)
    }
    const rootRels = relationships(await part('_rels/.rels'), '')
    const book = [...rootRels.values()].find((rel) => rel.type === 'officeDocument')?.path
    if (!book) throw badWorkbook()
    let xlsx = false
    xml(await part('[Content_Types].xml'), 'Types', {
      open(name, a) {
        if (
          name === 'Override' &&
          a.PartName === '/' + book &&
          a.ContentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
        )
          xlsx = true
      },
    })
    if (!xlsx) throw new WorkbookReadError('Use an XLSX workbook or a UTF-8 CSV index.')
    const sheets: string[] = []
    let epoch1904 = false
    xml(await part(book), 'workbook', {
      open(name, a, parent) {
        if (name === 'workbookPr') epoch1904 = ['1', 'true'].includes(a.date1904)
        if (name === 'sheet' && parent === 'sheets') {
          const attr = Object.keys(a).find((key) => key.endsWith(':id'))
          if (!attr) throw badWorkbook()
          sheets.push(a[attr])
        }
      },
    })
    const relPath = book.replace(/[^/]+$/, '_rels/$&.rels')
    const rels = relationships(await part(relPath), book)
    const find = (type: string) => [...rels.values()].find((r) => r.type === type)?.path
    const stringsPath = find('sharedStrings'),
      stylesPath = find('styles')
    const strings = stringsPath ? sharedStrings(await part(stringsPath)) : []
    const styles = stylesPath ? dateStyles(await part(stylesPath)) : []
    let result: IndexGridRow[] = []
    for (const id of sheets) {
      const rel = rels.get(id)
      if (!rel || rel.type !== 'worksheet')
        throw new WorkbookReadError('Keep a single data worksheet in the submitted XLSX workbook.')
      const rows = worksheet(await part(rel.path), strings, styles, epoch1904, maxRecords)
      if (rows.length && result.length)
        throw new WorkbookReadError(
          'Use one data worksheet. The workbook contains more than one nonempty sheet.',
        )
      if (rows.length) result = rows
    }
    return result
  } catch (error) {
    if (error instanceof WorkbookReadError) throw error
    throw badWorkbook()
  } finally {
    await archive.close()
  }
}
