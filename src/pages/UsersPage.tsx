import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, RefreshCw, Save, Trash2, UserPlus, Users } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { useAuth } from '@/lib/auth'
import { usePortalTeams, usePortalUsers } from '@/lib/portal-admin-queries'
import { createPortalUser, updatePortalUser, deletePortalUser, type ManagedPortalUser, type PortalTeamOption, type UserAccessValues } from '@/lib/portal-admin-api'

const emptyAccess: UserAccessValues = { team_id: null, compensation_overview: false, image_rights_approvals: false }

function AccessCheckboxes({ value, onChange }: { value: UserAccessValues; onChange: (value: UserAccessValues) => void }) {
  return (
    <fieldset className="space-y-3">
      <legend className="mb-3 text-sm font-medium">Feature access</legend>
      {([
        ['compensation_overview', 'Compensation overview'],
        ['image_rights_approvals', 'Image Rights Approvals'],
      ] as const).map(([field, label]) => (
        <label key={field} className="flex cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" checked={value[field]} onChange={event => onChange({ ...value, [field]: event.target.checked })} className="h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" />
          {label}
        </label>
      ))}
    </fieldset>
  )
}

function TeamField({ id, value, onChange, teams, required = false }: {
  id: string; value: string | null; onChange: (id: string | null) => void; teams: PortalTeamOption[]; required?: boolean
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">Team</label>
      <NativeSelect id={id} value={value ?? ''} required={required} onChange={event => onChange(event.target.value || null)}>
        <option value="" disabled={required}>{required ? 'Choose a team' : 'No team assigned'}</option>
        {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
      </NativeSelect>
    </div>
  )
}

function useSaveUsers() {
  const client = useQueryClient()
  const { session, signOut } = useAuth()
  return {
    saved: (user: ManagedPortalUser) => {
      client.setQueryData<ManagedPortalUser[]>(['portal-admin', 'users', session?.user.id], current =>
        [...(current ?? []).filter(row => row.user_id !== user.user_id), user].sort((a, b) => (a.email ?? '').localeCompare(b.email ?? '')),
      )
      if (user.user_id === session?.user.id) void client.invalidateQueries({ queryKey: ['portal-access'] })
    },
    failed: () => { void client.invalidateQueries({ queryKey: ['portal-access'] }) },
    deleted: async (userId: string) => {
      client.setQueryData<ManagedPortalUser[]>(['portal-admin', 'users', session?.user.id], current => current?.filter(user => user.user_id !== userId))
      if (userId === session?.user.id) await signOut()
    },
  }
}

function AddUser({ teams }: { teams: PortalTeamOption[] }) {
  const [email, setEmail] = useState('')
  const [access, setAccess] = useState(emptyAccess)
  const [message, setMessage] = useState('')
  const callbacks = useSaveUsers()
  const mutation = useMutation({
    mutationFn: () => createPortalUser(email.trim(), access),
    onSuccess: ({ user, welcome_email }) => {
      callbacks.saved(user)
      setEmail('')
      setAccess(emptyAccess)
      setMessage(`${user.email} was added. ${welcome_email === 'sent' ? 'A welcome email with sign-in instructions was sent.' : 'The welcome email could not be sent. Please share the portal link with them; they can sign in using an email code.'}`)
    },
    onError: callbacks.failed,
  })
  function submit(event: FormEvent) {
    event.preventDefault()
    setMessage('')
    mutation.mutate()
  }
  return (
    <Card className="p-5 sm:p-6">
      <div className="mb-6 flex items-start gap-3">
        <span className="rounded-xl bg-secondary p-2.5 text-primary"><UserPlus className="h-5 w-5" /></span>
        <div>
          <h2 className="text-2xl font-semibold">Add user</h2>
          <p className="mt-1 text-sm text-muted-foreground">Assign a team and choose the features this person can use.</p>
        </div>
      </div>
      <form onSubmit={submit} aria-label="Add user">
        <fieldset disabled={mutation.isPending} className="grid min-w-0 gap-6 lg:grid-cols-[1fr_1fr_1.2fr_auto] lg:items-end">
          <div className="min-w-0 space-y-2">
            <label htmlFor="new-user-email" className="text-sm font-medium">Email</label>
            <Input id="new-user-email" type="email" required maxLength={254} value={email} onChange={event => { setEmail(event.target.value); mutation.reset() }} placeholder="name@club.com" autoComplete="off" />
          </div>
          <TeamField id="new-user-team" value={access.team_id} teams={teams} required onChange={team_id => setAccess({ ...access, team_id })} />
          <AccessCheckboxes value={access} onChange={setAccess} />
          <Button type="submit" variant="hero" disabled={!access.team_id || mutation.isPending}>
            {mutation.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />} {mutation.isPending ? 'Adding…' : 'Add user'}
          </Button>
        </fieldset>
        {mutation.isError && <p role="alert" className="mt-4 text-sm text-destructive">{mutation.error.message}</p>}
        {message && <p role="status" className="mt-4 break-words rounded-lg bg-secondary p-3 text-sm">{message}</p>}
      </form>
    </Card>
  )
}

function UserRow({ user, teams, onDeleted }: { user: ManagedPortalUser; teams: PortalTeamOption[]; onDeleted: (email: string) => void }) {
  const [draft, setDraft] = useState<UserAccessValues | null>(null)
  const access = draft ?? { team_id: user.team_id, compensation_overview: user.compensation_overview, image_rights_approvals: user.image_rights_approvals }
  const callbacks = useSaveUsers()
  const [saved, setSaved] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const deleteRef = useRef<HTMLButtonElement>(null)
  const { session } = useAuth()
  useEffect(() => { if (confirming) cancelRef.current?.focus() }, [confirming])
  const mutation = useMutation({
    mutationFn: () => updatePortalUser(user.user_id, access),
    onSuccess: result => { callbacks.saved(result); setDraft(null); setSaved(true) },
    onError: callbacks.failed,
  })
  const deletion = useMutation({
    mutationFn: () => deletePortalUser(user.user_id),
    onSuccess: async () => { onDeleted(user.email ?? 'The user'); await callbacks.deleted(user.user_id) },
    onError: callbacks.failed,
  })
  const dirty = access.team_id !== user.team_id || access.compensation_overview !== user.compensation_overview || access.image_rights_approvals !== user.image_rights_approvals
  const change = (value: UserAccessValues) => { setDraft(value); setSaved(false); mutation.reset() }
  return (
    <article aria-label={`Access for ${user.email ?? user.user_id}`} className="min-w-0 border-t px-5 py-6 first:border-t-0 sm:px-6">
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 break-all font-sans text-sm font-semibold tracking-normal">{user.email ?? 'Email unavailable'}</h3>
          {user.admin && <Badge variant="secondary">Admin</Badge>}
        </div>
        <Button ref={deleteRef} type="button" variant="destructive-ghost" size="sm" className="shrink-0 self-start" disabled={mutation.isPending || confirming} onClick={() => { deletion.reset(); setConfirming(true) }}>
          <Trash2 /> Delete user
        </Button>
      </div>
      <form onSubmit={event => { event.preventDefault(); mutation.mutate() }}>
        <fieldset disabled={mutation.isPending || confirming} className="grid min-w-0 gap-5 sm:grid-cols-2 lg:grid-cols-[1fr_1.2fr_auto] lg:items-end">
          <TeamField id={`team-${user.user_id}`} value={access.team_id} teams={teams} onChange={team_id => change({ ...access, team_id })} />
          <AccessCheckboxes value={access} onChange={change} />
          <Button type="submit" variant="outline" disabled={!dirty || mutation.isPending} className="sm:col-span-2 lg:col-span-1">
            {mutation.isPending ? <Loader2 className="animate-spin" /> : <Save />} {mutation.isPending ? 'Saving…' : 'Save access'}
          </Button>
        </fieldset>
        {user.admin && <p className="mt-3 text-xs text-muted-foreground">Admin access includes compensation previews for every team.</p>}
        {mutation.isError && <p role="alert" className="mt-3 text-sm text-destructive">{mutation.error.message}</p>}
        {saved && !dirty && <p role="status" className="mt-3 text-sm text-muted-foreground">Access saved.</p>}
      </form>
      {confirming && (
        <div role="group" aria-label={`Delete ${user.email ?? 'user'}`} className="mt-5 space-y-3 rounded-xl border border-destructive/25 bg-destructive/5 p-4">
          <h4 className="break-all text-sm font-semibold">Delete {user.email ?? 'this user'}?</h4>
          <p className="text-sm text-muted-foreground">This permanently removes their shared sign-in and access across all portals, including league access. Review history and uploaded files are kept.{session?.user.id === user.user_id ? ' This is your account, so you will also be signed out.' : ''}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button ref={cancelRef} type="button" variant="outline" disabled={deletion.isPending} onClick={() => { setConfirming(false); deletion.reset(); requestAnimationFrame(() => deleteRef.current?.focus()) }}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={deletion.isPending} onClick={() => deletion.mutate()}>
              {deletion.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />} {deletion.isPending ? 'Deleting…' : 'Delete user permanently'}
            </Button>
          </div>
          {deletion.isError && <p role="alert" className="text-sm text-destructive">{deletion.error.message}</p>}
        </div>
      )}
    </article>
  )
}

export default function UsersPage() {
  const teams = usePortalTeams()
  const users = usePortalUsers()
  const [search, setSearch] = useState('')
  const [deletedMessage, setDeletedMessage] = useState('')
  const deletedRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => { if (deletedMessage) deletedRef.current?.focus() }, [deletedMessage])
  const loading = teams.isPending || users.isPending
  const failed = teams.isError || users.isError
  const teamNames = new Map(teams.data?.map(team => [team.id, team.name]))
  const filtered = (users.data?.filter(user => !search.trim() || user.email?.toLowerCase().includes(search.trim().toLowerCase())) ?? [])
    .sort((a, b) => {
      const teamA = a.team_id ? teamNames.get(a.team_id) : undefined
      const teamB = b.team_id ? teamNames.get(b.team_id) : undefined
      if (teamA === undefined && teamB !== undefined) return 1
      if (teamA !== undefined && teamB === undefined) return -1
      return (teamA ?? '').localeCompare(teamB ?? '', 'en', { sensitivity: 'base', numeric: true })
        || (a.email ?? '').localeCompare(b.email ?? '', 'en', { sensitivity: 'base' })
        || a.user_id.localeCompare(b.user_id)
    })
  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-10 sm:px-10">
      <div className="space-y-2">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground"><Users className="h-4 w-4" /> Administration</div>
        <h1 className="text-4xl font-bold">Team portal users</h1>
        <p className="max-w-2xl text-muted-foreground">Manage each person&apos;s team and access to compensation and image approvals.</p>
      </div>
      {deletedMessage && <p ref={deletedRef} tabIndex={-1} role="status" className="break-words rounded-xl border bg-card p-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{deletedMessage}</p>}
      {loading && <p role="status" className="flex items-center gap-2 py-10 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading users and teams…</p>}
      {failed && (
        <Card role="alert" className="space-y-4 p-6">
          <p>{teams.error?.message ?? users.error?.message}</p>
          <Button variant="outline" onClick={() => { void teams.refetch(); void users.refetch() }}>Try again</Button>
        </Card>
      )}
      {!loading && !failed && (
        <>
          <AddUser teams={teams.data!} />
          <Card className="overflow-hidden">
            <div className="space-y-5 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-2xl font-semibold">Existing users <span className="text-muted-foreground">({users.data!.length})</span></h2>
                <Button variant="ghost" size="sm" disabled={users.isFetching} onClick={() => users.refetch()}><RefreshCw className={users.isFetching ? 'animate-spin' : ''} /> Refresh users</Button>
              </div>
              <p className="text-sm text-muted-foreground">Sorted by team A–Z, then email. Users without a team appear last.</p>
              <div className="max-w-sm space-y-2">
                <label htmlFor="find-user" className="text-sm font-medium">Find a user</label>
                <Input id="find-user" type="search" placeholder="Search by email" value={search} onChange={event => setSearch(event.target.value)} />
              </div>
            </div>
            <div>{filtered.map(user => <UserRow key={user.user_id} user={user} teams={teams.data!} onDeleted={email => setDeletedMessage(`${email} was deleted.`)} />)}</div>
            {!filtered.length && <p className="px-6 pb-6 text-sm text-muted-foreground">{search ? 'No users match this email.' : 'No users yet. Add the first user above.'}</p>}
          </Card>
        </>
      )}
    </div>
  )
}
