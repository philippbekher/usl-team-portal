import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { BATCH_INDEX_COLUMNS } from '../../../supabase/functions/_shared/batch-index.ts'

const xmlEscape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const stringCell = (r: string, s: string) => `<c r="${r}" t="inlineStr"><is><t>${xmlEscape(s)}</t></is></c>`
const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNs = 'http://schemas.openxmlformats.org/package/2006/relationships'
const officeNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export async function workbook({
  sponsor = 'Second',
  player = 'Alex Jones',
  secondSheet = false,
  extraCell = '',
  excelDate = '<c r="F7" s="1"><v>46082</v></c>',
  epoch1904 = false,
  padding = 0,
} = {}) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const override = (part: string, kind: string) =>
    `<Override PartName="/xl/${part}" ContentType="${mime}${kind}+xml"/>`
  const parts = [
    override('workbook.xml', 'sheet.main'),
    override('worksheets/sheet1.xml', 'worksheet'),
    override('styles.xml', 'styles'),
    override('sharedStrings.xml', 'sharedStrings'),
  ]
  if (secondSheet) parts.push(override('worksheets/sheet2.xml', 'worksheet'))
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${parts.join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${relNs}"><Relationship Id="root" Type="${officeNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheetNs}" xmlns:r="${officeNs}"><workbookPr date1904="${Number(epoch1904)}"/><sheets><sheet name="Index" sheetId="1" r:id="main"/>${secondSheet ? '<sheet name="Other" sheetId="2" r:id="second"/>' : ''}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${relNs}"><Relationship Id="main" Type="${officeNs}/worksheet" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="styles" Type="${officeNs}/styles" Target="styles.xml"/><Relationship Id="strings" Type="${officeNs}/sharedStrings" Target="sharedStrings.xml"/>${secondSheet ? `<Relationship Id="second" Type="${officeNs}/worksheet" Target="worksheets/sheet2.xml"/>` : ''}</Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${sheetNs}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="${sheetNs}"><si><r><t>${xmlEscape(player.split(' ')[0])} </t></r><r><t>${xmlEscape(player.split(' ').slice(1).join(' '))}</t></r></si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheetNs}"><sheetData><row r="1">${BATCH_INDEX_COLUMNS.map((h, i) => stringCell(String.fromCharCode(65 + i) + '1', h)).join('')}</row><row r="7">${stringCell('A7', 'clip.mp4')}${stringCell('B7', 'video')}${stringCell('C7', sponsor)}<c r="D7" t="s"><v>0</v></c>${stringCell('E7', 'In-stadium / video board')}${excelDate}${extraCell}</row></sheetData></worksheet>`,
  }
  if (secondSheet) files['xl/worksheets/sheet2.xml'] = files['xl/worksheets/sheet1.xml']
  if (padding) files['customXml/padding.xml'] = ' '.repeat(padding)
  for (const [path, data] of Object.entries(files)) await zip.add(path, new TextReader(data))
  return await zip.close()
}
