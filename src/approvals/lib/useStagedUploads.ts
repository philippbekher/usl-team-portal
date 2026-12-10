import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { BUCKET, isIndexFile, isUnsupportedFile, MAX_FILE_BYTES, safeFileName, type StagedFile } from '@/approvals/lib/rules'
import { supabase } from '@/lib/supabase'

// Files upload to a staging folder as soon as they're picked, so the submit itself
// is instant and a submission only ever exists once its files are complete. Every
// upload is resumable (TUS), which also survives dropped connections.

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
const PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

/** The direct Storage host is the documented, faster route for resumable uploads. */
function resumableEndpoint() {
  const url = new URL(SUPABASE_URL)
  if (url.hostname.endsWith('.supabase.co')) {
    url.hostname = url.hostname.replace('.supabase.co', '.storage.supabase.co')
  }
  return `${url.origin}/storage/v1/upload/resumable`
}

const CHUNK_SIZE = 6 * 1024 * 1024 // Supabase requires exactly 6 MB

export type UploadStatus = 'uploading' | 'done' | 'too_large' | 'failed'

export type UploadItem = {
  id: string
  name: string
  size: number
  status: UploadStatus
  progress: number
  path: string
  unsupported: boolean
}

export function useStagedUploads(orgCode: string | undefined, fileType: 'material' | 'index' = 'material') {
  const [items, setItems] = useState<UploadItem[]>([])
  const files = useRef(new Map<string, File>())
  const running = useRef(new Map<string, { abort: (terminate: boolean) => Promise<void> }>())

  const patch = useCallback((id: string, changes: Partial<UploadItem>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...changes } : item)))
  }, [])

  const start = useCallback(
    async (id: string, file: File, path: string) => {
      patch(id, { status: 'uploading', progress: 0 })
      // Loaded on demand so the upload library never weighs down the rest of the portal.
      const { Upload } = await import('tus-js-client')
      const upload = new Upload(file, {
        endpoint: resumableEndpoint(),
        retryDelays: [0, 1000, 3000, 5000, 10000],
        chunkSize: CHUNK_SIZE,
        uploadDataDuringCreation: true,
        removeFingerprintOnSuccess: true,
        headers: { apikey: PUBLISHABLE_KEY, 'x-upsert': 'false' },
        metadata: {
          bucketName: BUCKET,
          objectName: path,
          contentType: file.type || 'application/octet-stream',
          cacheControl: '3600',
        },
        // Fetched per request: a long upload can outlast the one-hour access token.
        onBeforeRequest: async (request) => {
          const { data } = await supabase.auth.getSession()
          request.setHeader('Authorization', `Bearer ${data.session?.access_token}`)
        },
        onProgress: (sent, total) => patch(id, { progress: total ? sent / total : 0 }),
        onSuccess: () => {
          running.current.delete(id)
          patch(id, { status: 'done', progress: 1 })
        },
        onError: (error) => {
          running.current.delete(id)
          console.error('upload failed', error)
          patch(id, { status: 'failed' })
        },
      })
      running.current.set(id, upload)
      upload.start()
    },
    [patch],
  )

  const add = useCallback(
    (picked: File[]) => {
      if (!orgCode) return
      const year = new Date().getFullYear()
      const next = picked.map((file) => {
        const id = crypto.randomUUID()
        const tooLarge = file.size > MAX_FILE_BYTES
        files.current.set(id, file)
        return {
          id,
          name: file.name,
          size: file.size,
          status: tooLarge ? 'too_large' : 'uploading',
          progress: 0,
          path: `${orgCode}/${year}/_staging/${id}/${safeFileName(file.name)}`,
          unsupported: fileType === 'index' ? !isIndexFile(file.name) : isUnsupportedFile(file.name),
        } satisfies UploadItem
      })
      setItems((current) => [...current, ...next])
      for (const item of next) {
        if (item.status === 'uploading') void start(item.id, files.current.get(item.id)!, item.path)
      }
    },
    [orgCode, start, fileType],
  )

  const retry = useCallback(
    (item: UploadItem) => {
      const file = files.current.get(item.id)
      if (file) void start(item.id, file, item.path)
    },
    [start],
  )

  const remove = useCallback((item: UploadItem) => {
    const upload = running.current.get(item.id)
    if (upload) {
      running.current.delete(item.id)
      void upload.abort(true).catch(() => {})
    }
    files.current.delete(item.id)
    setItems((current) => current.filter((i) => i.id !== item.id))
    // Best effort; anything left behind is swept later.
    if (item.status === 'done') void supabase.storage.from(BUCKET).remove([item.path])
  }, [])

  const reset = useCallback(() => {
    files.current.clear()
    running.current.clear()
    setItems([])
  }, [])

  // Stop anything still in flight if the user leaves the page.
  useEffect(() => {
    const inFlight = running.current
    return () => {
      for (const upload of inFlight.values()) void upload.abort(false).catch(() => {})
    }
  }, [])

  const staged = useMemo<StagedFile[]>(
    () => items.filter((i) => i.status === 'done').map((i) => ({ path: i.path, name: i.name })),
    [items],
  )

  return {
    items,
    staged,
    add,
    retry,
    remove,
    reset,
    uploading: items.some((i) => i.status === 'uploading'),
    hasProblem: items.some((i) => i.status === 'failed' || i.status === 'too_large'),
  }
}
