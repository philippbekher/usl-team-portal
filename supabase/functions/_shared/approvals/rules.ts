// Field rules for the approvals forms. Both the portal and the Edge Function
// import this file, so what the form enforces and what the server enforces can't
// drift apart. It must stay free of Deno, DOM and npm imports.
//
// Things the client may want to change later all live at the top of this file.

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const BUCKET = 'approvals'

/**
 * Largest single upload. Above this the form asks for a share link instead.
 * Keep in step with the bucket's file_size_limit (see the storage migration).
 * 50 MB is the safe limit on any Supabase plan; Pro allows far more.
 */
export const MAX_FILE_BYTES = 50 * 1024 * 1024

/** Season year and displayed dates follow this zone. Reply-by is stored as an exact instant. */
export const APPROVALS_TIME_ZONE = 'America/New_York'

const SUPPORTED_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'pdf', 'mp4']
const INDEX_EXTENSIONS = ['xlsx', 'csv']

export const YEAR_END_INDEX_COLUMNS = ['File name', 'Media type', 'Sponsor', 'Players depicted', 'Usage channels', 'Usage dates']

const MAX_TEXT = 2000
const MAX_NAME = 200
const MAX_LIST = 100

// ---------------------------------------------------------------------------
// Picklists (values match the Postgres enums)
// ---------------------------------------------------------------------------

export type MediaType = 'graphic' | 'video' | 'product_mockup'
export type ProductKind = 'neither' | 'licensed_product' | 'giveaway_premium'
export type PlatformControl = 'club' | 'league' | 'third_party'
export type UsageChannel =
  | 'social_media'
  | 'website_or_app'
  | 'email_or_newsletter'
  | 'in_stadium'
  | 'billboards_ooh'
  | 'printed_materials'
  | 'retail_display'
export type Track = 'pre_approval' | 'post_use' | 'streamlined'

export const MEDIA_TYPES: { value: MediaType; label: string; help: string }[] = [
  { value: 'graphic', label: 'Graphic', help: 'PNG or JPG (PDF for print).' },
  { value: 'video', label: 'Video', help: 'MP4 upload or a share link.' },
  { value: 'product_mockup', label: 'Product mockup', help: 'Mockup image or vendor proof PDF.' },
]

export const PRODUCT_KINDS: { value: ProductKind; label: string }[] = [
  { value: 'neither', label: 'Neither' },
  { value: 'licensed_product', label: 'Licensed product' },
  { value: 'giveaway_premium', label: 'Giveaway / Premium' },
]

export const PLATFORM_CONTROL_OPTIONS: { value: PlatformControl; label: string }[] = [
  { value: 'club', label: 'Our club (own social, website, app, stadium, etc.)' },
  { value: 'league', label: 'The league (USL)' },
  { value: 'third_party', label: 'A third party or licensed affiliate, outside our direct control' },
]

export const USAGE_CHANNELS: { value: UsageChannel; label: string }[] = [
  { value: 'social_media', label: 'Social media' },
  { value: 'website_or_app', label: 'Club website or app' },
  { value: 'email_or_newsletter', label: 'Email or newsletter' },
  { value: 'in_stadium', label: 'In-stadium / video board' },
  { value: 'billboards_ooh', label: 'Billboards and out-of-home' },
  { value: 'printed_materials', label: 'Printed materials' },
  { value: 'retail_display', label: 'Retail or merchandise display' },
]

export const TRACK_LABELS: Record<Track, string> = {
  pre_approval: 'Pre-approval',
  post_use: 'Post-use',
  streamlined: 'Streamlined',
}

export const mediaTypeLabel = (value: string) =>
  MEDIA_TYPES.find((m) => m.value === value)?.label ?? value

// ---------------------------------------------------------------------------
// Form shape
// ---------------------------------------------------------------------------

/** A file already uploaded to the staging folder. */
export type StagedFile = { path: string; name: string }

export type SubmissionInput = {
  mediaType: MediaType | ''
  videoLength: string
  playerTimestamps: string
  productKind: ProductKind | ''
  productType: string
  estimatedQuantity: string
  licensee: string
  distributionDate: string
  distributionEvent: string
  platformControl: PlatformControl[]
  affiliateIds: string[]
  newAffiliateNames: string[]
  usageChannels: UsageChannel[]
  usageOther: string
  firstUseDate: string
  runThroughDate: string
  isTemplate: boolean | null
  alreadyUsed: boolean | null
  materialTypeCode: string
  sponsorIds: string[]
  newSponsorNames: string[]
  playerIds: string[]
  revisionOf: string
  stagedFiles: StagedFile[]
  links: string[]
}

export const EMPTY_SUBMISSION: SubmissionInput = {
  mediaType: '',
  videoLength: '',
  playerTimestamps: '',
  productKind: '',
  productType: '',
  estimatedQuantity: '',
  licensee: '',
  distributionDate: '',
  distributionEvent: '',
  platformControl: [],
  affiliateIds: [],
  newAffiliateNames: [],
  usageChannels: [],
  usageOther: '',
  firstUseDate: '',
  runThroughDate: '',
  isTemplate: null,
  alreadyUsed: null,
  materialTypeCode: '',
  sponsorIds: [],
  newSponsorNames: [],
  playerIds: [],
  revisionOf: '',
  stagedFiles: [],
  links: [],
}

export type FieldKey = keyof SubmissionInput | 'files' | 'affiliates' | 'sponsors'
export type FieldErrors = Partial<Record<FieldKey, string>>

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export function isHttpUrl(value: string) {
  try {
    const { protocol, hostname } = new URL(value)
    return (protocol === 'http:' || protocol === 'https:') && hostname.includes('.')
  } catch {
    return false
  }
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
}

/** "1:30" or "1:02:30" to seconds; null if it isn't a valid non-zero length. */
export function parseVideoLength(value: string): number | null {
  const match = value.trim().match(/^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/)
  if (!match) return null
  const [, hours, minutes, seconds] = match
  if (hours && Number(minutes) > 59) return null
  const total = Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
  return total > 0 ? total : null
}

const extensionOf = (name: string) => name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? ''

/**
 * PSD, AI, INDD and anything else outside the accepted list. These are still
 * accepted, because a deadline must never be lost over a file type, but flagged.
 */
export const isUnsupportedFile = (name: string) => !SUPPORTED_EXTENSIONS.includes(extensionOf(name))

export const isIndexFile = (name: string) => INDEX_EXTENSIONS.includes(extensionOf(name))

/** Storage keys allow a limited character set; the original name is kept separately. */
export function safeFileName(name: string) {
  const clean = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+/, '')
  if (!clean) return 'file'
  const extension = clean.match(/\.[^.]{1,12}$/)?.[0] ?? ''
  const stem = clean.slice(0, clean.length - extension.length)
  return stem.slice(0, 120 - extension.length).replace(/[.-]+$/, '') + extension
}

/** Splits a staged path the server received, rejecting anything outside the caller's own folder. */
export function parseStagedPath(path: string, orgCode: string) {
  const match = path.match(/^([A-Z0-9]{2,5})\/(\d{4})\/_staging\/([0-9a-f-]{36})\/([A-Za-z0-9._-]+)$/)
  if (!match || match[1] !== orgCode) return null
  return { folder: path.slice(0, path.lastIndexOf('/')), name: match[4] }
}

const REVISION_ID = /^[A-Z0-9]{2,5}-(?:T-)?\d{4}-\d{3,}$/
export const normalizeRevisionId = (value: string) => value.trim().toUpperCase()

/**
 * Product mockups, products, giveaways and templates must be approved first, so "already used"
 * doesn't apply to them.
 */
export const isTemplateSubmission = (input: Pick<SubmissionInput, 'mediaType' | 'isTemplate'>) =>
  input.mediaType === 'graphic' && input.isTemplate === true

export const alreadyUsedLocked = (input: Pick<SubmissionInput, 'mediaType' | 'productKind' | 'isTemplate'>) =>
  input.mediaType === 'product_mockup' || input.productKind === 'licensed_product' || input.productKind === 'giveaway_premium' || isTemplateSubmission(input)

// ---------------------------------------------------------------------------
// Coercing untrusted request bodies
// ---------------------------------------------------------------------------

const text = (value: unknown, max = MAX_TEXT) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

const strings = (value: unknown, max = MAX_NAME) =>
  Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim().slice(0, max))
        .filter(Boolean)
        .slice(0, MAX_LIST)
    : []

const nullableBoolean = (value: unknown) => (typeof value === 'boolean' ? value : null)

export function normalizeSubmission(raw: unknown): SubmissionInput {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const mediaType = text(r.mediaType) as MediaType
  return {
    mediaType,
    videoLength: text(r.videoLength, 20),
    playerTimestamps: text(r.playerTimestamps),
    productKind: text(r.productKind) as ProductKind,
    productType: text(r.productType, MAX_NAME),
    estimatedQuantity: text(r.estimatedQuantity, 12),
    licensee: text(r.licensee, MAX_NAME),
    distributionDate: text(r.distributionDate, 10),
    distributionEvent: text(r.distributionEvent, MAX_NAME),
    platformControl: strings(r.platformControl) as PlatformControl[],
    affiliateIds: strings(r.affiliateIds),
    newAffiliateNames: strings(r.newAffiliateNames),
    usageChannels: strings(r.usageChannels) as UsageChannel[],
    usageOther: text(r.usageOther),
    firstUseDate: text(r.firstUseDate, 10),
    runThroughDate: text(r.runThroughDate, 10),
    isTemplate: mediaType === 'graphic' ? nullableBoolean(r.isTemplate) : false,
    alreadyUsed: nullableBoolean(r.alreadyUsed),
    materialTypeCode: text(r.materialTypeCode, MAX_NAME),
    sponsorIds: strings(r.sponsorIds),
    newSponsorNames: strings(r.newSponsorNames),
    playerIds: mediaType === 'graphic' && r.isTemplate === true ? [] : strings(r.playerIds),
    revisionOf: text(r.revisionOf, 40),
    stagedFiles: Array.isArray(r.stagedFiles)
      ? r.stagedFiles
          .slice(0, MAX_LIST)
          .map((f) => ({ path: text(f?.path, 400), name: text(f?.name, 400) }))
          .filter((f) => f.path)
      : [],
    links: strings(r.links, MAX_TEXT),
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validateSubmission(input: SubmissionInput): FieldErrors {
  const errors: FieldErrors = {}

  if (!MEDIA_TYPES.some((m) => m.value === input.mediaType)) errors.mediaType = 'Choose a media type.'
  if (input.mediaType === 'video') {
    if (parseVideoLength(input.videoLength) === null) errors.videoLength = 'Enter the length as mm:ss, e.g. 1:30.'
    if (!input.playerTimestamps) errors.playerTimestamps = 'Say where players appear, e.g. 0:12, 0:45.'
  }

  if (!PRODUCT_KINDS.some((p) => p.value === input.productKind)) {
    errors.productKind = 'Choose one.'
  } else if (input.productKind !== 'neither') {
    if (!input.productType) errors.productType = 'Enter the product type.'
    if (!/^[1-9]\d*$/.test(input.estimatedQuantity) || Number(input.estimatedQuantity) > 2_000_000_000) {
      errors.estimatedQuantity = 'Enter a whole number above zero.'
    }
    if (!input.licensee) errors.licensee = 'Enter the licensee or manufacturer.'
    if (!isDate(input.distributionDate)) errors.distributionDate = 'Choose the distribution date.'
  } else {
    const allowed = PLATFORM_CONTROL_OPTIONS.map((o) => o.value)
    if (input.platformControl.length === 0 || input.platformControl.some((p) => !allowed.includes(p))) {
      errors.platformControl = 'Choose at least one.'
    }
    if (
      input.platformControl.includes('third_party') &&
      input.affiliateIds.length + input.newAffiliateNames.length === 0
    ) {
      errors.affiliates = 'Name at least one third party or affiliate.'
    }
    if (input.affiliateIds.some((id) => !isUuid(id))) errors.affiliates = 'Pick affiliates from the list.'

    const channels = USAGE_CHANNELS.map((c) => c.value)
    if (input.usageChannels.some((c) => !channels.includes(c))) {
      errors.usageChannels = 'Choose from the list.'
    } else if (input.usageChannels.length === 0 && !input.usageOther) {
      errors.usageChannels = 'Choose at least one, or describe it under Other.'
    }

    if (!isDate(input.firstUseDate)) errors.firstUseDate = 'Choose the first use date.'
    if (input.runThroughDate) {
      if (!isDate(input.runThroughDate)) errors.runThroughDate = 'Enter a valid date.'
      else if (isDate(input.firstUseDate) && input.runThroughDate < input.firstUseDate) {
        errors.runThroughDate = 'Must be on or after the first use date.'
      }
    }
  }

  if (input.mediaType === 'graphic' && input.isTemplate === null) errors.isTemplate = 'Choose one.'
  if (!alreadyUsedLocked(input) && input.alreadyUsed === null) errors.alreadyUsed = 'Choose one.'
  if (!input.materialTypeCode) errors.materialTypeCode = 'Choose a material type.'

  const sponsorCount = input.sponsorIds.length + input.newSponsorNames.length
  if (sponsorCount === 0) errors.sponsors = 'Add at least one sponsor.'
  else if (isTemplateSubmission(input) && sponsorCount > 1) errors.sponsors = 'A template is limited to one sponsor.'
  if (input.sponsorIds.some((id) => !isUuid(id))) errors.sponsors = 'Pick sponsors from the list.'

  if (!isTemplateSubmission(input)) {
    if (input.playerIds.length === 0) errors.playerIds = 'Add at least one player.'
    else if (input.playerIds.some((id) => !isUuid(id))) errors.playerIds = 'Pick players from the list.'
  }

  if (input.revisionOf && !REVISION_ID.test(normalizeRevisionId(input.revisionOf))) {
    errors.revisionOf = 'Enter an ID in the form LOU-2026-033.'
  }

  if (input.stagedFiles.length + input.links.length === 0) {
    errors.files = 'Upload at least one file or paste a share link.'
  } else if (input.links.some((link) => !isHttpUrl(link))) {
    errors.files = 'One of the share links is not a valid URL.'
  }

  return errors
}

/**
 * What actually gets stored: fields hidden by the form's conditions are dropped,
 * so a value typed before the user changed their mind can't end up in the record.
 */
export function toStoredFields(input: SubmissionInput) {
  const isVideo = input.mediaType === 'video'
  const isProduct = input.productKind !== 'neither'
  const thirdParty = !isProduct && input.platformControl.includes('third_party')
  return {
    mediaType: input.mediaType,
    videoLengthSeconds: isVideo ? parseVideoLength(input.videoLength) : null,
    playerTimestamps: isVideo ? input.playerTimestamps : null,
    productKind: input.productKind,
    productType: isProduct ? input.productType : null,
    estimatedQuantity: isProduct ? input.estimatedQuantity : null,
    licensee: isProduct ? input.licensee : null,
    distributionDate: isProduct ? input.distributionDate : null,
    distributionEvent: isProduct ? input.distributionEvent || null : null,
    platformControl: isProduct ? [] : input.platformControl,
    affiliateIds: thirdParty ? input.affiliateIds : [],
    newAffiliateNames: thirdParty ? input.newAffiliateNames : [],
    usageChannels: isProduct ? [] : input.usageChannels,
    usageOther: isProduct ? null : input.usageOther || null,
    firstUseDate: isProduct ? null : input.firstUseDate,
    runThroughDate: isProduct ? null : input.runThroughDate || null,
    isTemplate: isTemplateSubmission(input),
    alreadyUsed: alreadyUsedLocked(input) ? false : input.alreadyUsed === true,
    materialTypeCode: input.materialTypeCode,
    sponsorIds: input.sponsorIds,
    newSponsorNames: input.newSponsorNames,
    playerIds: isTemplateSubmission(input) ? [] : input.playerIds,
    revisionOf: input.revisionOf ? normalizeRevisionId(input.revisionOf) : null,
    links: input.links,
  }
}

export type BatchInput = {
  folderUrl: string
  indexFile: StagedFile | null
}

export function normalizeBatch(raw: unknown): BatchInput {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const file = r.indexFile as Record<string, unknown> | null | undefined
  return {
    folderUrl: text(r.folderUrl),
    indexFile: file ? { path: text(file.path, 400), name: text(file.name, 400) } : null,
  }
}

export type BatchFieldErrors = Partial<Record<keyof BatchInput, string>>

export function validateBatch(input: BatchInput): BatchFieldErrors {
  const errors: BatchFieldErrors = {}
  if (!isHttpUrl(input.folderUrl)) errors.folderUrl = 'Paste a link to the folder, e.g. on Drive or Dropbox.'
  if (!input.indexFile) errors.indexFile = 'Upload the index spreadsheet.'
  else if (!isIndexFile(input.indexFile.name)) errors.indexFile = 'The index must be an xlsx or csv file.'
  return errors
}

// ---------------------------------------------------------------------------
// Server failure codes (raised by the Postgres functions) as form errors
// ---------------------------------------------------------------------------

export const SERVER_FIELD_ERRORS: Record<string, { field: FieldKey; message: string }> = {
  revision_not_found: {
    field: 'revisionOf',
    message: "We can't find that ID for your organization. Check it and try again.",
  },
  files_required: { field: 'files', message: 'Upload at least one file or paste a share link.' },
  file_missing: { field: 'files', message: "One of your uploads didn't finish. Remove it and upload it again." },
  material_type_invalid: { field: 'materialTypeCode', message: 'Choose a material type.' },
  players_required: { field: 'playerIds', message: 'Add at least one player.' },
  players_invalid: { field: 'playerIds', message: 'One of these players is no longer on your roster. Refresh the roster and try again.' },
  sponsors_required: { field: 'sponsors', message: 'Add at least one sponsor.' },
  sponsors_invalid: { field: 'sponsors', message: 'One of these sponsors could not be used. Remove it and try again.' },
  template_one_sponsor: { field: 'sponsors', message: 'A template is limited to one sponsor.' },
  affiliates_required: { field: 'affiliates', message: 'Name at least one third party or affiliate.' },
  affiliates_invalid: { field: 'affiliates', message: 'One of these affiliates could not be used. Remove it and try again.' },
}

// ---------------------------------------------------------------------------
// Shared formatting for the confirmation screen and the email
// ---------------------------------------------------------------------------

export function formatDeadline(iso: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: APPROVALS_TIME_ZONE,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso))
}
