# USL Team Portal

## Automatic team sync

Supabase runs **uslpa-teams-sync** every minute, including while this computer is
off. It reads the Airtable Teams table using the existing server-side Airtable
credentials and mirrors these fields:

| Airtable | Supabase `public.teams` |
| --- | --- |
| Record ID | `airtable_rec_id` |
| Name | `name` |

New records create teams. Renaming an Airtable record updates the existing team
without changing its Supabase `id`, user assignments or access checkboxes.
Blank names are skipped. Airtable deletions do not delete Supabase teams.
Other Airtable fields are outside this mirror; compensation continues to load
through the existing compensation endpoints.

To test:

1. In Airtable **Teams**, create a record named **Portal sync test**.
2. Wait about a minute, then refresh the Supabase **teams** table. One row should
   appear with that name and the Airtable record ID.
3. Note its Supabase **id**. Rename the Airtable record to **Portal sync test renamed**.
4. Wait about a minute and refresh. The same row should have the new name and
   the same **id**. Existing user assignments and access switches stay unchanged.
5. Refresh the portal to load the updated team choices. For cleanup, delete your
   test record from Airtable and its matching test row from Supabase.

The private **teams_sync_state** table shows `status`, `last_success_at`,
`last_error` and counts for the last run. An API failure leaves the existing
teams intact and the next scheduled run retries. A leased run prevents overlap
and an expired worker cannot overwrite a newer sync.

For an immediate run from this repository:

```bash
node --env-file=.env.local scripts/sync-teams.mjs --dry-run
node --env-file=.env.local scripts/sync-teams.mjs
```

These use the deployed worker and the private `TEAMS_SYNC_WORKER_SECRET` already
configured in the ignored `.env.local`. The scheduled worker obtains its
credential from Supabase Vault. Credentials are not stored in migration files.
The gateway JWT and worker credential protect the endpoint; ordinary portal
accounts cannot invoke it or modify its internal state.

## Deleting Auth users

Administrators can open **Team portal users**, choose **Delete user** beside
an account, and confirm **Delete user permanently**. Cancel leaves the account
unchanged. Successful deletion removes the Auth account and its
`team_portal_users` row together, then removes the user from the list. Deleting
your own account also signs you out. Deletions are recorded in the private
administrator audit table. You can also use **Supabase → Authentication → Users**.

The former `Database error deleting user` was caused by review-history foreign keys that
blocked deletion. These user references now become NULL when an account is
deleted, preserving the review records and uploaded files. The associated
portal/staff memberships are removed automatically, without removing the team
or other team members.

An isolated verification is available with:

```bash
node --env-file=.env.local scripts/auth-user-deletion-live.mjs
```

It creates a temporary account, review audit row and staged file, deletes the
account, verifies that history and the file remain, then removes its fixtures.
No emails or submissions are sent.

The portal action, permissions, cancellation and self-deletion can be checked
using temporary accounts against the deployed backend:

```bash
PORTAL_ADMIN_BROWSER_URL=http://127.0.0.1:5188 node --env-file=.env.local scripts/portal-admin-delete-live.mjs
```

Browser layout/confirmation/retry checks use synthetic records in
`scripts/portal-admin-browser.mjs` at 1440px and 390px.

## Account access in Supabase

Open the Supabase Table Editor, choose **public.team_portal_users**, and find the
account by **email**. Set **team_id** to the club's **teams.id**, then edit the two
boolean fields:

| compensation_overview | image_rights_approvals | Account can use |
| --- | --- | --- |
| Checked | Unchecked | Compensation Overview |
| Unchecked | Checked | Image Rights Approvals |
| Checked | Checked | Both features |
| Unchecked | Unchecked | Neither feature |

Each Auth account has one user row and one optional team assignment. Multiple
users can share the same **team_id** and have different feature permissions.
New Auth accounts automatically receive an unassigned row with both switches
unchecked. Existing team assignments and feature permissions were migrated.
The email label follows Auth email changes; the login is identified by
**user_id**. Team records no longer contain an **auth_user_id** column.

Assign or move a user by editing **team_portal_users.team_id**. Clear that field
to remove team access, or change the individual feature switches to disable
one or both features. Changing/deleting one user does not detach teammates.
Any integration that assigned users through the old team field must now update
**team_portal_users.team_id** instead. **team_portal_access** remains a read-only,
RLS-preserving compatibility view for cached clients; use the user table for edits.

The portal hides unavailable tabs and redirects direct URLs to an allowed
feature. Approval-only accounts receive no compensation figures in the sidebar
or team-summary response. Backend APIs, database read policies and Storage also
enforce the permissions. Accounts can read their own switches but cannot edit
them. Backend restrictions take effect on the next request; an open portal
refreshes its permissions and team assignment within 30 seconds or when returning
to its tab. Team-specific queries reload and the approvals draft resets when an
account is reassigned, so a draft cannot carry over to a different club.

These switches control the Team Portal. League submissions and USLPA review
staff use their existing, separate memberships.

## Team Portal administrators

In **public.team_portal_users**, check **admin** for the account that should manage
the portal. It defaults to unchecked for every account. Administrator status is
set in Supabase; the portal does not let users promote themselves or anyone else.

Administrators have a **Team portal users** tab. They can add an account by selecting a team,
entering its email, and setting the two feature checkboxes. They can also change
an existing user's team and feature access, or clear their team assignment.
Several users can be assigned to the same team.

The existing-user list is sorted by team name A–Z, with users without a team
last. Users on the same team are sorted by email. Search retains this order,
and saving a changed team assignment moves the user into the appropriate place.

New accounts use the existing email-code sign-in. After access is saved, a
welcome email tells the user they can start using the app, links to the team portal, and explains how to request
their sign-in code. It contains no password or expiring authentication link.
Duplicate emails must be edited through the existing user's entry.

Administrators can select any team in **Compensation overview** to preview its
averages and compensation charts, even if their compensation checkbox is off or
they have no assigned team. These previews omit the player/contract list. A team
preview does not change the administrator's team assignment. Image approvals
still require their own checkbox and use only the account's assigned team.
The compensation checkbox on an admin account does not remove its admin previews.

The protected `team-portal-admin` API verifies the caller's current database role
and is the only portal path for account changes. Changes to assignments and
feature switches are recorded in **team_portal_admin_audit**. Direct browser
writes to user rows and access to other users' rows remain blocked by RLS.
Revoking admin takes effect on the next API request; the UI refreshes account
permissions within 30 seconds or on returning to the tab.

Validation: `node --test scripts/portal-admin.test.ts scripts/portal-access.test.ts scripts/approvals/*.test.ts`,
`npm run build`, `npm run lint`, and the access SQL/browser/live checks in
`supabase/checks/team_portal_access.sql`, `supabase/checks/team_portal_memberships.sql`,
`supabase/checks/team_portal_admin.sql`, `scripts/portal-access-*.mjs`,
`scripts/portal-admin-browser.mjs`, `scripts/portal-admin-live.mjs` and
`scripts/portal-memberships-live.mjs`. Browser checks use synthetic data at 1440px
and 390px; live checks use temporary accounts and clean them up. Disable welcome
emails as described below before bulk live checks; these create no submissions.

## League user administration

Administrators can open **League portal users** (`/league-users`) even with no assigned
team. The page lists email, display name, league/code, active status and membership
creation time, including inactive historical memberships. Search by email, name
or league and filter by active status.

- **Add representative:** select a league organization and enter an email. The
  server normalizes the email and reuses the existing Auth account, or creates a
  confirmed account with the existing email-code login. After membership saving
  succeeds, a welcome email links to the league portal and explains sign-in.
  Existing accounts added as representatives receive this notification too.
- **Save details:** edit the membership display name or change its league. A
  league change deactivates the source and grants the destination in one database
  transaction. Existing requests, sponsors and files remain with their original
  organization. Returning to a previous league reuses that membership row and
  preserves its original creation timestamp.
- **Remove league access:** deactivate the membership. **Reactivate access**
  enables it again. Reactivation fails if another league is currently active;
  change the league on the active membership instead.

The league picker reads `approvals_organizations` with
`organization_type='league'`. Its value is the organization UUID, distinct from
the competition `league_id`. Memberships use the composite
`(organization_id,user_id)` key in `approvals_league_reps`; emails are read from
Auth on the server and are not copied into the membership table.

The existing `team-portal-admin` function implements `league-organizations`,
`list-league-users`, `add-league-user` and `save-league-user`. It checks the current
`team_portal_users.admin` permission for every request. All membership writes use
the service-only `team_portal_admin_save_league_rep` RPC, which rechecks the actor,
serializes changes per account and writes before/after membership snapshots to
the private `team_portal_admin_audit` log in the same transaction. Browser write
permissions and self-only membership RLS remain unchanged.

League administration preserves existing team assignments, feature checkboxes
and administrator status. Newly created accounts receive the existing disabled
team profile from the Auth trigger; league access is controlled separately. If
membership saving fails after Auth creation, the disabled account is retained so
a retry can reuse it without risking other concurrently granted portal access.

The League portal users page never deletes the shared Auth account. **Delete user** in
the separate Team portal users tab removes sign-in and access across all portals, including
league memberships; its confirmation explains this effect.

Validation:

```bash
node --test scripts/league-admin.test.ts
node --env-file=.env.local scripts/league-admin-browser.mjs
RUN_LIVE_LEAGUE_ADMIN_TESTS=true node --env-file=.env.local scripts/league-admin-live.mjs
```

The browser checks use synthetic API responses at 1440px and 390px. The opt-in
live checks create isolated accounts and organizations and remove only their
generated fixture IDs. They verify Auth reuse, disabled new team profiles,
non-admin/RLS denial, league API revocation, atomic transfer, historical ownership,
private auditing and concurrent grants. Disable welcome emails before these
bulk live checks as described below. The SQL checks in
`scripts/league-admin-transaction.sql` also simulate audit failure and must run
after the migration inside a transaction that ends with `ROLLBACK`.

## Welcome email delivery

Both add-user actions return `welcome_email: 'sent' | 'failed'`. The admin sees
whether the provider accepted the email. Delivery failures keep the saved
account and permissions intact and tell the admin to share the portal link.
Updates to existing users or representative details do not send welcome emails.
Failed account creation or access saving never sends one.

Set these **Supabase Edge Function secrets**, rather than browser variables:

| Secret | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Existing server-side Resend sending key |
| `PORTAL_WELCOME_EMAIL_FROM` | Optional verified sender; falls back to `APPROVALS_EMAIL_FROM`, then `AUTH_SENDER_EMAIL` |
| `APPROVALS_PORTAL_URL` | Team portal base URL; defaults to `https://team.uslplayers.org` |
| `LEAGUE_APPROVALS_PORTAL_URL` | League portal base URL; defaults to the current DigitalOcean league app |
| `PORTAL_WELCOME_EMAIL_DISABLED=true` | Suppress welcome emails during bulk live tests |
| `PORTAL_WELCOME_EMAIL_REDIRECT_TO` | Replace the welcome recipient with a test inbox during delivery testing |

The welcome settings are independent of approvals-mail test switches and Auth
SMTP. Unset the disabled/redirect settings for normal delivery. The sender
retries temporary provider/network failures and uses a stable Resend idempotency
key per account/portal (and league organization), preventing duplicate deliveries
from retries within Resend's 24-hour idempotency window. `sent` means provider
acceptance, not confirmed inbox delivery. There is no automatic background retry
after all three sending attempts fail.

Deploy `team-portal-admin` after the checks below. Existing hosted functions are
unchanged until deployment. No database migration or Auth template change is
needed.

```bash
node --test scripts/portal-welcome-email.test.ts scripts/portal-user-save.test.ts scripts/league-admin-email.test.ts
npm run build
npm run lint
node --env-file=.env.local scripts/portal-admin-browser.mjs
node --env-file=.env.local scripts/league-admin-browser.mjs
supabase functions deploy team-portal-admin --project-ref hhjwscudrubwoaddzbmr --use-api
```

Browser checks intercept all backend calls. Before running the older bulk live
administration checks, set `PORTAL_WELCOME_EMAIL_DISABLED=true` on the hosted
function or redirect welcome mail to your approved test inbox. Restore the
normal welcome settings afterwards.

For an isolated check of deployed welcome delivery, run
`RUN_LIVE_WELCOME_TESTS=true node --env-file=.env.local scripts/portal-welcome-live.mjs`.
It uses Resend's delivery simulator addresses, verifies both add-user actions
and passwordless sign-in, and removes only its generated accounts/memberships
and team. It does not send mail to real users or create submissions.

## Development

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.
