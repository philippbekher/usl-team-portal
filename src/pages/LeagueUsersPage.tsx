import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Building2, Loader2, RefreshCw, Save, ShieldOff, UserPlus } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { useLeagueOrganizations, useLeagueUsers } from '@/lib/portal-admin-queries'
import { addLeagueUser, saveLeagueUser, type LeagueOrganizationOption, type ManagedLeagueUser } from '@/lib/portal-admin-api'

function LeagueField({ id, value, organizations, onChange }: {
  id: string; value: string; organizations: LeagueOrganizationOption[]; onChange: (value: string) => void
}) {
  return <div className="min-w-0 space-y-2">
    <label htmlFor={id} className="text-sm font-medium">League</label>
    <NativeSelect id={id} value={value} required onChange={event => onChange(event.target.value)}>
      <option value="" disabled>Choose a league</option>
      {organizations.map(org => <option key={org.id} value={org.id}>{org.name} ({org.org_code})</option>)}
    </NativeSelect>
  </div>
}

function useLeagueSave() {
  const client = useQueryClient()
  return {
    saved: async () => {
      await client.invalidateQueries({ queryKey: ['portal-admin', 'league-users'] })
      void client.invalidateQueries({ queryKey: ['portal-admin', 'users'] })
    },
    failed: () => { void client.invalidateQueries({ queryKey: ['portal-access'] }) },
  }
}

function AddRepresentative({ organizations }: { organizations: LeagueOrganizationOption[] }) {
  const [email, setEmail] = useState(''), [name, setName] = useState(''), [league, setLeague] = useState('')
  const [message, setMessage] = useState('')
  const callbacks = useLeagueSave()
  const mutation = useMutation({
    mutationFn: () => addLeagueUser(email, league, name.trim() || null),
    onSuccess: async ({ welcome_email }) => {
      await callbacks.saved(); setMessage(`League access saved for ${email.trim().toLowerCase()}. ${welcome_email === 'sent' ? 'A welcome email with sign-in instructions was sent.' : 'The welcome email could not be sent. Please share the league portal link with them; they can sign in using an email code.'}`)
      setEmail(''); setName('')
    },
    onError: callbacks.failed,
  })
  function submit(event: FormEvent) { event.preventDefault(); setMessage(''); mutation.mutate() }
  return <Card className="space-y-6 p-5 sm:p-6">
    <div className="flex items-start gap-3"><div className="rounded-xl bg-secondary p-2.5"><UserPlus className="h-5 w-5 text-primary" /></div><div>
      <h2 className="text-2xl font-semibold">Add representative</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">A welcome email with the league portal link and sign-in instructions is sent after access is saved.</p>
    </div></div>
    <form aria-label="Add representative" onSubmit={submit}>
      <fieldset disabled={mutation.isPending || !organizations.length} className="grid min-w-0 gap-5 sm:grid-cols-2 xl:grid-cols-[1.1fr_1fr_1.3fr_auto] xl:items-end">
        <div className="min-w-0 space-y-2"><label htmlFor="league-new-email" className="text-sm font-medium">Email</label><Input id="league-new-email" type="email" maxLength={254} required autoComplete="off" placeholder="name@league.com" value={email} onChange={event => { setEmail(event.target.value); mutation.reset(); setMessage('') }} /></div>
        <div className="min-w-0 space-y-2"><label htmlFor="league-new-name" className="text-sm font-medium">Display name <span className="font-normal text-muted-foreground">(optional)</span></label><Input id="league-new-name" maxLength={160} value={name} onChange={event => setName(event.target.value)} /></div>
        <LeagueField id="league-new-org" value={league} organizations={organizations} onChange={setLeague} />
        <Button variant="hero" type="submit" disabled={!league || !email || mutation.isPending}>{mutation.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />}{mutation.isPending ? 'Adding…' : 'Add representative'}</Button>
      </fieldset>
      {!organizations.length && <p className="mt-4 text-sm text-muted-foreground">No leagues are available yet.</p>}
      {mutation.isError && <p role="alert" className="mt-4 text-sm text-destructive">{mutation.error.message}</p>}
      {message && <p role="status" className="mt-4 break-words rounded-lg bg-secondary p-3 text-sm">{message}</p>}
    </form>
  </Card>
}

function RepresentativeRow({ member, organizations }: { member: ManagedLeagueUser; organizations: LeagueOrganizationOption[] }) {
  const [draft, setDraft] = useState<{ name: string; league: string } | null>(null)
  const [confirming, setConfirming] = useState(false), [saved, setSaved] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null), removeRef = useRef<HTMLButtonElement>(null)
  const callbacks = useLeagueSave()
  const name = draft?.name ?? member.display_name ?? '', league = draft?.league ?? member.organization_id
  const moving = league !== member.organization_id
  const dirty = name.trim() !== (member.display_name ?? '') || moving
  const key = `${member.organization_id}-${member.user_id}`
  const mutation = useMutation({
    mutationFn: (active: boolean) => saveLeagueUser(member.user_id, member.organization_id, { organization_id: league, display_name: name.trim() || null, is_active: active }),
    onSuccess: async () => { await callbacks.saved(); setDraft(null); setSaved(true); setConfirming(false) },
    onError: callbacks.failed,
  })
  useEffect(() => { if (confirming) cancelRef.current?.focus() }, [confirming])
  const change = (value: { name: string; league: string }) => { setDraft(value); setSaved(false); mutation.reset() }
  const created = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(member.created_at))
  return <article aria-label={`League access for ${member.email ?? member.user_id} · ${member.org_code}`} className="min-w-0 space-y-5 border-t p-5 first:border-t-0 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1"><h3 className="break-all font-sans text-sm font-semibold tracking-normal">{member.email ?? 'Email unavailable'}</h3><p className="text-xs text-muted-foreground">{member.league_name} · {member.org_code}</p><p className="text-xs text-muted-foreground">Membership created <time dateTime={member.created_at}>{created}</time></p></div>
      <Badge variant={member.is_active ? 'accent' : 'secondary'}>{member.is_active ? 'Active' : 'Inactive'}</Badge>
    </div>
    <form onSubmit={event => { event.preventDefault(); mutation.mutate(moving ? true : member.is_active) }}>
      <fieldset disabled={mutation.isPending || confirming} className="grid min-w-0 gap-5 sm:grid-cols-2 xl:grid-cols-[1fr_1.3fr_auto] xl:items-end">
        <div className="min-w-0 space-y-2"><label htmlFor={`name-${key}`} className="text-sm font-medium">Display name</label><Input id={`name-${key}`} maxLength={160} value={name} onChange={event => change({ name: event.target.value, league })} /></div>
        <LeagueField id={`league-${key}`} value={league} organizations={organizations} onChange={value => change({ name, league: value })} />
        <Button type="submit" variant="outline" disabled={!dirty || mutation.isPending} className="sm:col-span-2 xl:col-span-1">{mutation.isPending ? <Loader2 className="animate-spin" /> : <Save />}{mutation.isPending ? 'Saving…' : 'Save details'}</Button>
      </fieldset>
      {moving && <p className="mt-3 text-sm text-muted-foreground">Saving grants access to {organizations.find(org => org.id === league)?.name} and deactivates this membership. Existing submissions stay with {member.league_name}.</p>}
    </form>
    <div className="flex flex-wrap items-center gap-3">
      {member.is_active ? <Button ref={removeRef} type="button" variant="destructive-ghost" size="sm" disabled={dirty || mutation.isPending || confirming} onClick={() => { mutation.reset(); setConfirming(true) }}><ShieldOff />Remove league access</Button>
        : <Button type="button" variant="outline" size="sm" disabled={dirty || mutation.isPending} onClick={() => { setSaved(false); mutation.mutate(true) }}>Reactivate access</Button>}
      {dirty && <span className="text-xs text-muted-foreground">Save your changes before changing active status.</span>}
      {saved && !dirty && <p role="status" className="text-sm text-muted-foreground">League membership saved.</p>}
    </div>
    {confirming && <div role="group" aria-label={`Remove access to ${member.league_name}`} className="space-y-3 rounded-xl border border-destructive/25 bg-destructive/5 p-4">
      <h4 className="text-sm font-semibold">Remove access to {member.league_name}?</h4>
      <p className="text-sm text-muted-foreground">This deactivates the league membership. Their shared account, other portal permissions and historical submissions are kept.</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end"><Button ref={cancelRef} type="button" variant="outline" disabled={mutation.isPending} onClick={() => { setConfirming(false); requestAnimationFrame(() => removeRef.current?.focus()) }}>Cancel</Button><Button type="button" variant="destructive" disabled={mutation.isPending} onClick={() => mutation.mutate(false)}>{mutation.isPending ? <Loader2 className="animate-spin" /> : <ShieldOff />}Deactivate membership</Button></div>
    </div>}
    {mutation.isError && <p role="alert" className="text-sm text-destructive">{mutation.error.message}</p>}
  </article>
}

export default function LeagueUsersPage() {
  const organizations = useLeagueOrganizations(), users = useLeagueUsers()
  const [search, setSearch] = useState(''), [status, setStatus] = useState('all'), [visible, setVisible] = useState(25)
  const needle = search.trim().toLowerCase()
  const members = users.data ?? []
  const filtered = members.filter(row => (status === 'all' || row.is_active === (status === 'active')) && (!needle || [row.email, row.display_name, row.league_name, row.org_code].some(value => value?.toLowerCase().includes(needle))))
  const loading = organizations.isPending || users.isPending, failed = organizations.isError || users.isError
  return <div className="mx-auto max-w-6xl space-y-8 px-4 py-10 sm:px-10">
    <div className="space-y-2"><div className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground"><Building2 className="h-4 w-4" />Administration</div><h1 className="text-4xl font-bold">League portal users</h1><p className="max-w-2xl text-muted-foreground">Manage representatives and their access to the league submission portal.</p></div>
    {loading && <p role="status" className="flex items-center gap-2 py-10 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading league users…</p>}
    {failed && <Card role="alert" className="space-y-4 p-6"><p>{organizations.error?.message ?? users.error?.message}</p><Button variant="outline" onClick={() => { void organizations.refetch(); void users.refetch() }}>Try again</Button></Card>}
    {!loading && !failed && <>
      <AddRepresentative organizations={organizations.data!} />
      <Card className="overflow-hidden">
        <div className="space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-2xl font-semibold">League memberships <span className="text-muted-foreground">({members.length})</span></h2><Button variant="ghost" size="sm" disabled={users.isFetching || organizations.isFetching} onClick={() => { void users.refetch(); void organizations.refetch() }}><RefreshCw className={users.isFetching ? 'animate-spin' : ''} />Refresh league users</Button></div>
          <div className="grid max-w-2xl gap-4 sm:grid-cols-[1.6fr_1fr]"><div className="space-y-2"><label htmlFor="league-user-search" className="text-sm font-medium">Find a representative</label><Input id="league-user-search" type="search" placeholder="Search email, name or league" value={search} onChange={event => { setSearch(event.target.value); setVisible(25) }} /></div><div className="space-y-2"><label htmlFor="league-user-status" className="text-sm font-medium">Status</label><NativeSelect id="league-user-status" value={status} onChange={event => { setStatus(event.target.value); setVisible(25) }}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></NativeSelect></div></div>
        </div>
        {filtered.slice(0, visible).map(member => <RepresentativeRow key={`${member.organization_id}:${member.user_id}`} member={member} organizations={organizations.data!} />)}
        {!filtered.length && <p className="px-6 pb-6 text-sm text-muted-foreground">{members.length ? 'No memberships match your filters.' : 'No league representatives yet. Add the first representative above.'}</p>}
        {visible < filtered.length && <div className="border-t p-5"><Button variant="outline" onClick={() => setVisible(count => count + 25)}>Show more</Button></div>}
      </Card>
    </>}
  </div>
}
