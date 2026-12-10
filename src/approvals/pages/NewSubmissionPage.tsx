import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, CheckCircle2, Link2, Loader2, RefreshCw, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useOrg } from '@/approvals/components/ApprovalsLayout'
import { MultiCombobox, SelectCombobox } from '@/approvals/components/form/Combobox'
import { CheckboxGroup, ChoiceGroup, Field, FormSection, Notice, Reveal } from '@/approvals/components/form/primitives'
import { DropZone, MAX_FILE_LABEL, UploadRow } from '@/approvals/components/form/UploadList'
import { OrgSummary } from '@/approvals/components/OrgSummary'
import { RevisionSummary, SubmissionStart, type SubmissionStartValue } from '@/approvals/components/SubmissionStart'
import {
  ApprovalsError,
  submitSubmission,
  syncPlayers,
  useAffiliates,
  useMaterialTypes,
  useRoster,
  useSponsors,
  type SubmissionResult,
} from '@/approvals/lib/queries'
import {
  alreadyUsedLocked,
  formatDeadline,
  isHttpUrl,
  isTemplateSubmission,
  MEDIA_TYPES,
  PLATFORM_CONTROL_OPTIONS,
  PRODUCT_KINDS,
  TRACK_LABELS,
  USAGE_CHANNELS,
  validateSubmission,
  type FieldErrors,
  type FieldKey,
  type SubmissionInput,
} from '@/approvals/lib/rules'
import { useStagedUploads } from '@/approvals/lib/useStagedUploads'

const YES_NO = (yes: string, no: string) => [
  { value: 'no' as const, label: no },
  { value: 'yes' as const, label: yes },
]

const toChoice = (value: boolean | null) => (value === null ? '' : value ? 'yes' : 'no')

export default function NewSubmissionPage() {
  const [result, setResult] = useState<SubmissionResult | null>(null)
  // Bumping the key gives a blank form, with a new idempotency key, after a success.
  const [formKey, setFormKey] = useState(0)
  const [start, setStart] = useState<SubmissionStartValue | null>(null)
  const navigate = useNavigate()

  if (result) {
    return (
      <SubmissionConfirmation
        result={result}
        onAnother={() => {
          setResult(null)
          setStart(null)
          setFormKey((k) => k + 1)
          navigate('/approvals/new', { replace: true })
        }}
      />
    )
  }
  if (!start) return <SubmissionStart onStart={value => {
    setStart(value)
    navigate(value.revision ? `/approvals/new?revision=${encodeURIComponent(value.revision.code)}` : '/approvals/new', { replace: true })
  }} />
  return <SubmissionForm key={formKey} start={start} onSubmitted={setResult} onStartOver={() => { setStart(null); navigate('/approvals/new', { replace: true }) }} />
}

function SubmissionForm({ onSubmitted, start, onStartOver }: { onSubmitted: (result: SubmissionResult) => void; start: SubmissionStartValue; onStartOver: () => void }) {
  const org = useOrg()
  const queryClient = useQueryClient()

  const materialTypes = useMaterialTypes()
  const sponsors = useSponsors(org.id)
  const affiliates = useAffiliates(org.id)
  const roster = useRoster(org.id)
  const uploads = useStagedUploads(org.org_code)

  const [input, setInput] = useState<SubmissionInput>(() => ({
    ...structuredClone(start.input),
    ...(isTemplateSubmission(start.input) ? { playerIds: [] } : {}),
  }))
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [touched, setTouched] = useState<Set<FieldKey>>(new Set())
  const [attempted, setAttempted] = useState(false)
  const [serverErrors, setServerErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [pendingLink, setPendingLink] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)
  const scrollToError = useRef(false)

  const set = <K extends keyof SubmissionInput>(key: K, value: SubmissionInput[K]) => {
    setInput((current) => ({
      ...current,
      [key]: value,
      ...(key === 'mediaType' ? { isTemplate: value === 'graphic' ? null : false } : {}),
      ...(key === 'isTemplate' && value === true ? { playerIds: [] } : {}),
    }))
    touch(key)
    setServerErrors((current) => {
      if (!current[key] && key !== 'mediaType' && key !== 'isTemplate') return current
      const next = { ...current }
      delete next[key]
      if (key === 'mediaType' || key === 'isTemplate') {
        delete next.isTemplate
        delete next.sponsors
        delete next.alreadyUsed
        delete next.playerIds
      }
      return next
    })
  }
  const touch = (key: FieldKey) => setTouched((current) => (current.has(key) ? current : new Set(current).add(key)))

  // Refresh the roster in the background if it's stale, then show the new one.
  useEffect(() => {
    syncPlayers()
      .then(({ synced }) => {
        if (synced) void queryClient.invalidateQueries({ queryKey: ['approvals', 'roster'] })
      })
      .catch((error) => console.error('roster refresh failed', error))
  }, [queryClient])

  const candidate = useMemo(() => {
    const available = new Set((roster.data ?? []).map(player => player.id))
    const playerIds = isTemplateSubmission(input) ? []
      : start.revision && roster.isSuccess ? input.playerIds.filter(id => available.has(id)) : input.playerIds
    return { ...input, playerIds, stagedFiles: uploads.staged }
  }, [input, uploads.staged, start.revision, roster.data, roster.isSuccess])
  const rosterChanged = !isTemplateSubmission(input) && candidate.playerIds.length !== input.playerIds.length
  const clientErrors = useMemo(() => validateSubmission(candidate), [candidate])

  const errorFor = (key: FieldKey): string | undefined => {
    if (serverErrors[key]) return serverErrors[key]
    return attempted || touched.has(key) ? clientErrors[key] : undefined
  }

  // A failed upload needs dealing with first; while files are in the list, "add a
  // file" isn't what's wrong, even if none has finished yet.
  const uploadProblem = uploads.hasProblem ? 'Retry or remove the files that failed before submitting.' : undefined
  const filesError =
    serverErrors.files ??
    (attempted ? uploadProblem : undefined) ??
    (uploads.items.length === 0 ? errorFor('files') : undefined)
  const blockers: FieldErrors = uploadProblem ? { ...clientErrors, files: uploadProblem } : clientErrors
  const clearFilesError = () =>
    setServerErrors((current) => {
      if (!current.files) return current
      const next = { ...current }
      delete next.files
      return next
    })

  // Where a failed submit should take the user.
  useEffect(() => {
    if (!scrollToError.current) return
    scrollToError.current = false
    document.querySelector('[data-invalid]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })

  const refreshRoster = async () => {
    setRefreshing(true)
    try {
      await syncPlayers(true)
      await queryClient.invalidateQueries({ queryKey: ['approvals', 'roster'] })
    } catch (error) {
      console.error('roster refresh failed', error)
    } finally {
      setRefreshing(false)
    }
  }

  const addLink = () => {
    const link = pendingLink.trim()
    if (!link) return
    if (!isHttpUrl(link)) {
      setLinkError('Enter a full link, starting with https://')
      return
    }
    setLinkError(null)
    setPendingLink('')
    if (!input.links.includes(link)) set('links', [...input.links, link])
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setAttempted(true)
    setFormError(null)

    if (Object.keys(blockers).length > 0 || serverErrors.revisionOf) {
      scrollToError.current = true
      return
    }

    setSubmitting(true)
    try {
      const response = await submitSubmission(idempotencyKey, candidate)
      void queryClient.invalidateQueries({ queryKey: ['approvals', 'sponsors'] })
      void queryClient.invalidateQueries({ queryKey: ['approvals', 'affiliates'] })
      void queryClient.invalidateQueries({ queryKey: ['approvals', 'submissions'] })
      window.scrollTo({ top: 0 })
      onSubmitted(response)
    } catch (error) {
      if (error instanceof ApprovalsError && error.code === 'validation') {
        setServerErrors(error.fields)
        scrollToError.current = true
      } else {
        // Nothing is lost: retrying reuses the same key, so it can't create a duplicate.
        setFormError("We couldn't reach the server, so your submission may not have gone through. Please try again.")
      }
      setSubmitting(false)
    }
  }

  const isProduct = input.productKind === 'licensed_product' || input.productKind === 'giveaway_premium'
  const isNeither = input.productKind === 'neither'
  const usedLocked = alreadyUsedLocked(input)
  const isTemplate = isTemplateSubmission(input)
  const rosterOptions = useMemo(() => (roster.data ?? []).map((p) => ({ id: p.id, label: p.full_name })), [roster.data])
  const sponsorOptions = useMemo(
    () => (sponsors.data ?? []).map((s) => ({ id: s.id, label: s.name, hint: s.status === 'unverified' ? 'Unverified' : null })),
    [sponsors.data],
  )
  const affiliateOptions = useMemo(
    () => (affiliates.data ?? []).map((a) => ({ id: a.id, label: a.name, hint: a.status === 'unverified' ? 'Unverified' : null })),
    [affiliates.data],
  )
  const hasUnsupported = uploads.items.some((i) => i.unsupported)

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <OrgSummary org={org} />
      <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm font-medium">{start.revision ? 'Resubmission' : 'New submission'}</p><Button variant="ghost" type="button" disabled={submitting} title="Discard this draft and return to submission selection" onClick={onStartOver}>Start over</Button></div>
      {start.revision && <RevisionSummary revision={start.revision} />}
      {rosterChanged && <Notice variant="warning">The roster has changed since this submission. Review the Players depicted field and select the players in your revised artwork.</Notice>}
      {errorFor('revisionOf') && <div role="alert" data-invalid className="rounded-xl border border-destructive/30 bg-card p-4 text-sm text-destructive">{errorFor('revisionOf')} Choose Start over to select another previous submission.</div>}

      <FormSection number={1} title="Media">
        <Field label="Media type" required error={errorFor('mediaType')} help="No PSD, AI or working files.">
          <ChoiceGroup
            name="mediaType"
            value={input.mediaType}
            options={MEDIA_TYPES}
            onChange={(value) => set('mediaType', value)}
            invalid={!!errorFor('mediaType')}
          />
        </Field>
        <Reveal open={input.mediaType === 'video'}>
          <div className="grid grid-cols-[10rem_1fr] gap-4">
            <Field label="Video length" htmlFor="videoLength" required error={errorFor('videoLength')}>
              <Input
                id="videoLength"
                value={input.videoLength}
                placeholder="mm:ss"
                onChange={(e) => set('videoLength', e.target.value)}
                aria-invalid={!!errorFor('videoLength')}
              />
            </Field>
            <Field label="Timestamps where players appear" htmlFor="playerTimestamps" required error={errorFor('playerTimestamps')}>
              <Input
                id="playerTimestamps"
                value={input.playerTimestamps}
                placeholder="e.g. 0:12, 0:45, 1:10"
                onChange={(e) => set('playerTimestamps', e.target.value)}
                aria-invalid={!!errorFor('playerTimestamps')}
              />
            </Field>
          </div>
        </Reveal>
      </FormSection>

      <FormSection number={2} title="Product or usage">
        <Field label="Is this a consumer product or promotional giveaway?" required error={errorFor('productKind')}>
          <ChoiceGroup
            name="productKind"
            value={input.productKind}
            options={PRODUCT_KINDS}
            onChange={(value) => set('productKind', value)}
            invalid={!!errorFor('productKind')}
          />
        </Field>

        <Reveal open={isProduct}>
          <div className="space-y-5">
            <Notice variant="warning">Requires approval before use. Reply due within 5 days.</Notice>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Product type" htmlFor="productType" required error={errorFor('productType')}>
                <Input
                  id="productType"
                  value={input.productType}
                  placeholder="e.g. Bobblehead"
                  onChange={(e) => set('productType', e.target.value)}
                  aria-invalid={!!errorFor('productType')}
                />
              </Field>
              <Field label="Estimated quantity" htmlFor="estimatedQuantity" required error={errorFor('estimatedQuantity')}>
                <Input
                  id="estimatedQuantity"
                  type="number"
                  min={1}
                  step={1}
                  value={input.estimatedQuantity}
                  onChange={(e) => set('estimatedQuantity', e.target.value)}
                  aria-invalid={!!errorFor('estimatedQuantity')}
                />
              </Field>
            </div>
            <Field label="Licensee / manufacturer" htmlFor="licensee" required error={errorFor('licensee')}>
              <Input
                id="licensee"
                value={input.licensee}
                onChange={(e) => set('licensee', e.target.value)}
                aria-invalid={!!errorFor('licensee')}
              />
            </Field>
            <div className="grid grid-cols-[12rem_1fr] gap-4">
              <Field label="Distribution date" htmlFor="distributionDate" required error={errorFor('distributionDate')}>
                <Input
                  id="distributionDate"
                  type="date"
                  className="block"
                  value={input.distributionDate}
                  onChange={(e) => set('distributionDate', e.target.value)}
                  aria-invalid={!!errorFor('distributionDate')}
                />
              </Field>
              <Field label="Event (optional)" htmlFor="distributionEvent">
                <Input
                  id="distributionEvent"
                  value={input.distributionEvent}
                  placeholder="e.g. Bobblehead Night presented by Sponsor A"
                  onChange={(e) => set('distributionEvent', e.target.value)}
                />
              </Field>
            </div>
          </div>
        </Reveal>

        <Reveal open={isNeither}>
          <div className="space-y-5">
            <Field label="Who controls the platform where it will appear?" required error={errorFor('platformControl')}>
              <CheckboxGroup
                values={input.platformControl}
                options={PLATFORM_CONTROL_OPTIONS}
                onChange={(values) => set('platformControl', values)}
                invalid={!!errorFor('platformControl')}
              />
            </Field>

            <Reveal open={input.platformControl.includes('third_party')}>
              <Field
                label="Third party / affiliate name(s)"
                htmlFor="affiliates"
                required
                help="For example a sponsor's own social channels, a retailer, a broadcaster or an agency."
                error={errorFor('affiliates')}
              >
                <MultiCombobox
                  id="affiliates"
                  options={affiliateOptions}
                  value={input.affiliateIds}
                  onChange={(ids) => set('affiliateIds', ids)}
                  newNames={input.newAffiliateNames}
                  onNewNamesChange={(names) => {
                    set('newAffiliateNames', names)
                    touch('affiliates')
                  }}
                  createLabel={(name) => `Add “${name}” as a new affiliate`}
                  placeholder="Pick or add third parties"
                  searchPlaceholder="Search or type a new name…"
                  emptyText="Type a name to add it."
                  loading={affiliates.isPending}
                  invalid={!!errorFor('affiliates')}
                />
              </Field>
            </Reveal>

            <Field label="Where will this be used?" required error={errorFor('usageChannels')}>
              <CheckboxGroup
                columns={2}
                values={input.usageChannels}
                options={USAGE_CHANNELS}
                onChange={(values) => set('usageChannels', values)}
                invalid={!!errorFor('usageChannels')}
              />
            </Field>
            <Field label="Other (describe)" htmlFor="usageOther">
              <Input
                id="usageOther"
                value={input.usageOther}
                onChange={(e) => set('usageOther', e.target.value)}
              />
            </Field>

            <div className="grid grid-cols-2 gap-4">
              <Field label="First use (or planned) date" htmlFor="firstUseDate" required error={errorFor('firstUseDate')}>
                <Input
                  id="firstUseDate"
                  type="date"
                  className="block"
                  value={input.firstUseDate}
                  onChange={(e) => set('firstUseDate', e.target.value)}
                  aria-invalid={!!errorFor('firstUseDate')}
                />
              </Field>
              <Field label="Run through date (optional)" htmlFor="runThroughDate" error={errorFor('runThroughDate')}>
                <Input
                  id="runThroughDate"
                  type="date"
                  className="block"
                  value={input.runThroughDate}
                  onChange={(e) => set('runThroughDate', e.target.value)}
                  aria-invalid={!!errorFor('runThroughDate')}
                />
              </Field>
            </div>
          </div>
        </Reveal>
      </FormSection>

      <FormSection number={3} title="Approval details">
        {input.mediaType === 'graphic' && (
          <Field label="Is this a template (same design, different players)?" required error={errorFor('isTemplate')}>
            <ChoiceGroup
              columns={2}
              name="isTemplate"
              value={toChoice(input.isTemplate)}
              options={YES_NO('Yes, one sponsor only', 'No')}
              onChange={(value) => set('isTemplate', value === 'yes')}
              invalid={!!errorFor('isTemplate')}
            />
          </Field>
        )}
        <Field
          label="Has this already been used?"
          required={!usedLocked}
          error={usedLocked ? undefined : errorFor('alreadyUsed')}
          help={input.mediaType === 'product_mockup'
            ? 'Product mockups require approval before use. USLPA reply due within 5 days.'
            : usedLocked ? 'Products, giveaways and templates need approval first.' : undefined}
        >
          <ChoiceGroup
            columns={2}
            name="alreadyUsed"
            value={usedLocked ? 'no' : toChoice(input.alreadyUsed)}
            options={YES_NO('Yes, already used', 'No, seeking approval before use')}
            onChange={(value) => set('alreadyUsed', value === 'yes')}
            disabled={usedLocked}
            invalid={!usedLocked && !!errorFor('alreadyUsed')}
          />
        </Field>
        <Field label="Material type" htmlFor="materialType" required error={errorFor('materialTypeCode')}>
          <SelectCombobox
            id="materialType"
            options={(materialTypes.data ?? []).map((m) => ({ value: m.code, label: m.label }))}
            value={input.materialTypeCode}
            onChange={(value) => set('materialTypeCode', value)}
            placeholder="Choose a material type"
            loading={materialTypes.isPending}
            invalid={!!errorFor('materialTypeCode')}
          />
        </Field>
      </FormSection>

      <FormSection number={4} title={isTemplate ? 'Sponsor' : 'Sponsors and players'}>
        <Field
          label={isTemplate ? 'Sponsor' : 'Sponsor(s)'}
          htmlFor="sponsors"
          required
          help={isTemplate ? 'A template is limited to exactly one sponsor.' : undefined}
          error={errorFor('sponsors')}
        >
          <MultiCombobox
            id="sponsors"
            options={sponsorOptions}
            value={input.sponsorIds}
            onChange={(ids) => {
              set('sponsorIds', ids)
              touch('sponsors')
            }}
            newNames={input.newSponsorNames}
            onNewNamesChange={(names) => {
              set('newSponsorNames', names)
              touch('sponsors')
            }}
            createLabel={(name) => `Sponsor not listed: add “${name}”`}
            placeholder={isTemplate ? 'Pick or add the sponsor' : 'Pick or add sponsors'}
            searchPlaceholder="Search, or type a sponsor that isn't listed…"
            emptyText="Type a sponsor's name to add it."
            loading={sponsors.isPending}
            max={isTemplate ? 1 : undefined}
            invalid={!!errorFor('sponsors')}
          />
        </Field>

        {!isTemplate && <Field
          label="Players depicted"
          htmlFor="players"
          required
          help={
            <span>
              Search your club&apos;s roster.{' '}
              <span className="whitespace-nowrap">
                Someone missing?{' '}
                <Button
                  type="button"
                  variant="link"
                  className="h-auto gap-1 p-0 align-bottom font-medium"
                  onClick={refreshRoster}
                  disabled={refreshing}
                >
                  <RefreshCw className={refreshing ? 'animate-spin' : ''} />
                  Refresh roster
                </Button>
              </span>
            </span>
          }
          error={errorFor('playerIds')}
        >
          <MultiCombobox
            id="players"
            options={rosterOptions}
            value={candidate.playerIds}
            onChange={(ids) => set('playerIds', ids)}
            placeholder="Pick one or more players"
            searchPlaceholder="Search by name…"
            emptyText="No players found."
            loading={roster.isPending}
            invalid={!!errorFor('playerIds')}
          />
        </Field>}

      </FormSection>

      <FormSection
        number={5}
        title="Files"
        description="Upload at least one file or paste at least one share link."
      >
        <Field
          label="Upload files"
          htmlFor="files"
          help={`PNG, JPG, GIF, PDF or MP4 (H.264), up to ${MAX_FILE_LABEL} each. For anything larger, paste a share link below.`}
          error={filesError}
        >
          <DropZone
            id="files"
            onFiles={(files) => {
              uploads.add(files)
              touch('files')
              clearFilesError()
            }}
            invalid={!!filesError}
          />
        </Field>

        {uploads.items.length > 0 && (
          <ul className="space-y-2">
            {uploads.items.map((item) => (
              <UploadRow
                key={item.id}
                item={item}
                onRemove={() => {
                  uploads.remove(item)
                  clearFilesError()
                }}
                onRetry={() => uploads.retry(item)}
              />
            ))}
          </ul>
        )}

        {hasUnsupported && (
          <Notice variant="warning">
            <strong className="font-semibold">Unsupported file type.</strong> PSD, AI, INDD and other working files
            can&apos;t be previewed by reviewers. You can still submit, so you won&apos;t miss a deadline, but the
            submission will be flagged. Add a PNG, JPG, PDF or MP4 if you can.
          </Notice>
        )}

        <Field
          label="Share links"
          htmlFor="link"
          help="Drive, Dropbox, Vimeo, YouTube, etc."
          error={linkError ?? undefined}
        >
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="link"
                type="url"
                value={pendingLink}
                placeholder="https://"
                className="pl-9"
                onChange={(e) => {
                  setPendingLink(e.target.value)
                  if (linkError) setLinkError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addLink()
                  }
                }}
                // Picks up a link that was pasted but never added, e.g. right before Submit.
                onBlur={addLink}
                aria-invalid={!!linkError}
              />
            </div>
            <Button type="button" variant="outline" onClick={addLink}>
              Add link
            </Button>
          </div>
        </Field>

        {input.links.length > 0 && (
          <ul className="space-y-2">
            {input.links.map((link) => (
              <li key={link} className="flex items-center gap-3 rounded-xl border bg-card p-3 animate-in fade-in-0 duration-200">
                <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm">{link}</span>
                <button
                  type="button"
                  aria-label={`Remove ${link}`}
                  className="shrink-0 rounded-md p-1 text-muted-foreground transition-smooth hover:bg-secondary hover:text-foreground"
                  onClick={() => set('links', input.links.filter((l) => l !== link))}
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </FormSection>

      {formError && (
        <p className="flex items-center gap-2 text-sm text-destructive" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {formError}
        </p>
      )}

      <div className="flex items-center justify-end gap-4 pb-6">
        {attempted && Object.keys(blockers).length > 0 && (
          <p className="text-sm text-destructive">Please fix the highlighted fields.</p>
        )}
        <Button type="submit" variant="hero" size="lg" disabled={submitting || uploads.uploading}>
          {submitting ? <Loader2 className="animate-spin" /> : null}
          {submitting ? 'Submitting…' : uploads.uploading ? 'Waiting for uploads…' : 'Submit for approval'}
          {!submitting && !uploads.uploading && <ArrowRight />}
        </Button>
      </div>
    </form>
  )
}

function SubmissionConfirmation({ result, onAnother }: { result: SubmissionResult; onAnother: () => void }) {
  return (
    <section className="rounded-2xl border bg-card p-10 shadow-soft animate-in fade-in-0 duration-300">
      <div className="mb-6 flex h-11 w-11 items-center justify-center rounded-xl bg-accent/10 text-accent">
        <CheckCircle2 className="h-5 w-5" />
      </div>
      <h2 className="text-3xl font-bold">Submission received</h2>

      <dl className="mt-8 grid grid-cols-2 gap-6 rounded-xl border bg-secondary/40 p-6">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Submission ID</dt>
          <dd className="mt-1.5 font-mono text-2xl font-semibold">{result.submissionCode}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">USLPA reply by</dt>
          <dd className="mt-1.5 text-lg font-semibold">
            {result.replyBy ? formatDeadline(result.replyBy) : 'No per-item deadline'}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Track</dt>
          <dd className="mt-1.5 text-sm font-medium">{TRACK_LABELS[result.track]}</dd>
        </div>
        {result.version > 1 && (
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Version</dt>
            <dd className="mt-1.5 text-sm font-medium tabular-nums">{result.version}</dd>
          </div>
        )}
      </dl>

      <div className="mt-6 space-y-3">
        {result.emailSent ? (
          <p className="text-muted-foreground">
            You&apos;ll get an email with your submission ID and the USLPA&apos;s response deadline.
          </p>
        ) : (
          <Notice variant="warning">
            Your submission is safe, but we couldn&apos;t send the confirmation email. Please keep a note of this ID.
          </Notice>
        )}
        {result.unsupportedFiles.length > 0 && (
          <Notice variant="warning">
            <strong className="font-semibold">Unsupported file type:</strong> {result.unsupportedFiles.join(', ')}. Your
            submission was accepted and flagged for the USLPA.
          </Notice>
        )}
      </div>

      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild><Link to={result.id ? `/approvals/submissions/${result.id}` : '/approvals'}>{result.id ? 'View submission' : 'Team submissions'} <ArrowRight /></Link></Button>
        <Button variant="outline" onClick={onAnother}>Submit another</Button>
      </div>
    </section>
  )
}
