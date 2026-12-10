import { useState, type FormEvent } from 'react'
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
  const uploads = useStagedUploads(org.org_code)
  const [folderUrl, setFolderUrl] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID())
  const [attempted, setAttempted] = useState(false)
  const [serverErrors, setServerErrors] = useState<BatchFieldErrors>({})
  const [typeError, setTypeError] = useState<string | null>(null)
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
          help={`An xlsx or csv file with one row per item. All six columns are required: ${YEAR_END_INDEX_COLUMNS.join(', ')}.`}
          error={indexError}
        >
          {item ? (
            <ul>
              <UploadRow
                item={item}
                onRemove={() => uploads.remove(item)}
                onRetry={() => uploads.retry(item)}
              />
            </ul>
          ) : (
            <DropZone
              id="indexFile"
              multiple={false}
              accept=".xlsx,.csv"
              invalid={!!indexError}
              onFiles={(files) => {
                const [file] = files
                if (!file) return
                if (!isIndexFile(file.name)) {
                  setTypeError('The index must be an xlsx or csv file.')
                  return
                }
                setTypeError(null)
                setServerErrors((current) => ({ ...current, indexFile: undefined }))
                uploads.add([file])
              }}
            />
          )}
        </Field>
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
        <Button type="submit" variant="hero" size="lg" disabled={submitting || uploads.uploading}>
          {submitting ? <Loader2 className="animate-spin" /> : null}
          {submitting ? 'Submitting…' : uploads.uploading ? 'Waiting for upload…' : 'Submit year-end batch'}
          {!submitting && !uploads.uploading && <ArrowRight />}
        </Button>
      </div>
    </form>
  )
}
