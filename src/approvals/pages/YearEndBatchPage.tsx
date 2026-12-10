import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, CheckCircle2, Download, Link2, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useOrg } from '@/approvals/components/ApprovalsLayout'
import { Field, FormSection, Notice } from '@/approvals/components/form/primitives'
import { DropZone, UploadRow } from '@/approvals/components/form/UploadList'
import { OrgSummary } from '@/approvals/components/OrgSummary'
import { ApprovalsError, submitBatch, type BatchResult } from '@/approvals/lib/queries'
import {
  formatDeadline,
  isIndexFile,
  validateBatch,
  YEAR_END_INDEX_COLUMNS,
  type BatchFieldErrors,
} from '@/approvals/lib/rules'
import type { BatchIndexError } from '../../../supabase/functions/_shared/batch-index.ts'
import { db } from '@/approvals/lib/db'
import { useStagedUploads } from '@/approvals/lib/useStagedUploads'

function downloadTemplate() {
  const blob = new Blob([`${YEAR_END_INDEX_COLUMNS.join(',')}\r\n`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'year-end-index-template.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export default function YearEndBatchPage() {
  const queryClient = useQueryClient()
  const org = useOrg()
  const uploads = useStagedUploads(org.org_code, 'index')
  const [folderUrl, setFolderUrl] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID())
  const [attempted, setAttempted] = useState(false)
  const [serverErrors, setServerErrors] = useState<BatchFieldErrors>({})
  const [typeError, setTypeError] = useState<string | null>(null)
  const [indexIssues, setIndexIssues] = useState<BatchIndexError[]>([])
  const [issueCount, setIssueCount] = useState(0)
  const [checking, setChecking] = useState(false)
  const selection = useRef(0)
  useEffect(() => () => { selection.current++ }, [])
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<BatchResult | null>(null)

  // Only streamlined organizations have this form; the server enforces it too.
  if (org.track !== 'streamlined') return <Navigate to="/approvals/new" replace />

  const [item] = uploads.items
  const indexFile = uploads.staged[0] ?? null
  const clientErrors = validateBatch({ folderUrl, indexFile })
  const folderError = serverErrors.folderUrl ?? (attempted || folderUrl ? clientErrors.folderUrl : undefined)
  const indexError = typeError ?? serverErrors.indexFile ?? (attempted && !item ? clientErrors.indexFile : undefined)

  const chooseIndex = async ([file]: File[]) => {
    if (!file) return
    const selected = ++selection.current
    setTypeError(null)
    setIndexIssues([])
    setIssueCount(0)
    setServerErrors((current) => ({ ...current, indexFile: undefined }))
    if (!isIndexFile(file.name)) {
      setChecking(false)
      setTypeError('The index must be an xlsx or csv file.')
      return
    }
    setChecking(true)
    try {
      const { inspectTeamIndex } = await import('../../../supabase/functions/_shared/approvals/team-batch-index.ts')
      const errors = await inspectTeamIndex(file, db, org)
      if (selection.current !== selected) return
      if (errors.length) {
        setTypeError('Correct the spreadsheet and choose it again.')
        setIndexIssues(errors.slice(0, 50))
        setIssueCount(errors.length)
      } else {
        uploads.add([file])
      }
    } catch {
      if (selection.current === selected) setTypeError('The index or club roster could not be read. Choose the file again to retry.')
    } finally {
      if (selection.current === selected) setChecking(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setAttempted(true)
    setFormError(null)
    if (Object.keys(clientErrors).length > 0) return

    setSubmitting(true)
    try {
      const response = await submitBatch(idempotencyKey, { folderUrl: folderUrl.trim(), indexFile })
      void queryClient.invalidateQueries({ queryKey: ['approvals', 'submissions'] })
      window.scrollTo({ top: 0 })
      setResult(response)
    } catch (error) {
      if (error instanceof ApprovalsError && error.code === 'validation') {
        setServerErrors(error.fields)
        setIndexIssues(error.indexIssues)
        setIssueCount(error.indexIssueCount)
      } else {
        setFormError("We couldn't reach the server, so your batch may not have gone through. Please try again.")
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (result) {
    return (
      <section className="rounded-2xl border bg-card p-10 shadow-soft animate-in fade-in-0 duration-300">
        <div className="mb-6 flex h-11 w-11 items-center justify-center rounded-xl bg-accent/10 text-accent">
          <CheckCircle2 className="h-5 w-5" />
        </div>
        <h2 className="text-3xl font-bold">Year-end batch received</h2>
        <p className="mt-2 text-muted-foreground">
          {org.name} · {result.seasonYear} season · received {formatDeadline(result.submittedAt)}
        </p>
        <div className="mt-6">
          {result.emailSent ? (
            <p className="text-muted-foreground">You&apos;ll get a confirmation email shortly.</p>
          ) : (
            <Notice variant="warning">
              Your batch is safe, but we couldn&apos;t send the confirmation email. Please keep a note of this page.
            </Notice>
          )}
        </div>
        <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild><Link to={`/approvals/batches/${result.id}`}>View batch <ArrowRight /></Link></Button>
        <Button
          variant="outline"
          onClick={() => {
            setResult(null)
            setFolderUrl('')
            setAttempted(false)
            setIdempotencyKey(crypto.randomUUID())
            setIndexIssues([])
            setIssueCount(0)
            setServerErrors({})
            setTypeError(null)
            uploads.reset()
          }}
        >
          Submit another batch
        </Button>
        </div>
      </section>
    )
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <OrgSummary org={org} />

      <Notice>
        Due 5 days after the championship match. Items you already submitted during the season with the main form
        don&apos;t need to be repeated here.
      </Notice>

      <FormSection number={1} title="Materials folder">
        <Field
          label="Folder link with all materials used"
          htmlFor="folderUrl"
          required
          help="For example a Drive or Dropbox folder."
          error={folderError}
        >
          <div className="relative">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="folderUrl"
              type="url"
              value={folderUrl}
              placeholder="https://"
              className="pl-9"
              onChange={(e) => {
                setFolderUrl(e.target.value)
                setServerErrors((current) => ({ ...current, folderUrl: undefined }))
              }}
              aria-invalid={!!folderError}
            />
          </div>
        </Field>
      </FormSection>

      <FormSection number={2} title="Index spreadsheet">
        <Field
          label="Index spreadsheet"
          htmlFor="indexFile"
          required
          help={<>
            Upload a UTF-8 CSV or XLSX with 1–500 items, up to 2 MiB. Include all six columns — {YEAR_END_INDEX_COLUMNS.join(', ')}.
            Separate multiple names or channels with |. Enter usage dates as YYYY-MM-DD or YYYY-MM-DD to YYYY-MM-DD.
          </>}
          error={indexError}
        >
          {item ? (
            <ul>
              <UploadRow
                item={item}
                onRemove={() => {
                  uploads.remove(item)
                  setServerErrors((current) => ({ ...current, indexFile: undefined }))
                  setIndexIssues([])
                  setIssueCount(0)
                }}
                onRetry={() => uploads.retry(item)}
              />
            </ul>
          ) : checking ? (
            <p role="status" className="text-sm text-muted-foreground">Checking spreadsheet and club roster…</p>
          ) : (
            <DropZone
              id="indexFile"
              multiple={false}
              accept=".xlsx,.csv"
              invalid={!!indexError}
              onFiles={chooseIndex}
            />
          )}
        </Field>
        {indexIssues.length > 0 && (
          <div role="alert" className="space-y-2 break-words text-sm text-destructive">
            {issueCount > indexIssues.length && <p>Showing the first {indexIssues.length} of {issueCount} issues.</p>}
            <ul className="list-disc space-y-1 pl-5">
              {indexIssues.map((issue, i) => <li key={i}>
                {[issue.row !== null ? `Row ${issue.row}` : null, issue.column].filter(Boolean).join(', ')}
                {(issue.row !== null || issue.column) ? ': ' : ''}{issue.message}
              </li>)}
            </ul>
          </div>
        )}
        <Button type="button" variant="outline" size="sm" onClick={downloadTemplate}>
          <Download />
          Download blank template
        </Button>
      </FormSection>

      {formError && (
        <p className="flex items-center gap-2 text-sm text-destructive" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {formError}
        </p>
      )}

      <div className="flex justify-end pb-6">
        <Button type="submit" variant="hero" size="lg" disabled={submitting || checking || uploads.uploading}>
          {submitting ? <Loader2 className="animate-spin" /> : null}
          {submitting ? 'Submitting…' : uploads.uploading ? 'Waiting for upload…' : 'Submit year-end batch'}
          {!submitting && !uploads.uploading && <ArrowRight />}
        </Button>
      </div>
    </form>
  )
}
