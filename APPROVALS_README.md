# Image Rights Approvals

A tab in the USL Team Portal where clubs submit player marketing materials to the USLPA and track their team's submissions, plus a year-end batch form for streamlined clubs. Full requirements: `forms_requirements/USLPA_APPROVALS_FORMS.md`.

**Clubs only.** League submissions use a separate application. Club users sign in with their existing portal accounts; multiple users can belong to the same team.

The feature is flag-gated and isolated so it can be removed cleanly. All new code is in `src/approvals/`, `supabase/functions/approvals/`, `supabase/functions/_shared/approvals/` and `scripts/approvals/`.

## How it works

- **Who:** the current `public.team_portal_users` row provides the assigned `team_id` and `image_rights_approvals` permission. The team maps to its approval organization by Airtable record ID. Portal admins can preview compensation for other teams, but approvals always use their assigned team and require the image-rights permission.
- **Reads:** form lookups use Postgres RLS. The dashboard uses authenticated GET routes in the `approvals` function; each query is scoped to the caller's currently assigned organization.
- **Writes:** only through the `approvals` Edge Function, which calls service-role-only Postgres functions. Users can't insert or update anything directly, so the ID, track, reply-by date and status can't be forged.
- **Files:** upload by resumable TUS to `{org}/{year}/_staging/{uuid}/{file}` as soon as they're picked, then move to `{org}/{year}/{submission_id}/{file}` on submit. A submission only exists once its files are complete.
- **Field rules:** one module, `supabase/functions/_shared/approvals/rules.ts`, used by both the form and the server.
- **Starting a request:** `/approvals/new` first asks New submission or Resubmission. New submission opens a blank form. Resubmission offers a searchable picker of the team's individual requests, with changes-requested/disapproved requests first. Year-end batches use their separate flow.
- **Resubmissions:** the selected request's editable answers are copied, with USLPA Feedback shown above the form. The prior ID is linked automatically; there is no manual ID field in section 4. Original files and share links remain in the previous submission; the user adds revised artwork to the new version. Existing `?revision=CODE` email/dashboard links preselect the matching team request. Unavailable material types need fresh choices; inactive/off-roster players are removed from the selection. Ordinary submissions require current players, while templates can leave players blank. Received time, deadline, status and submitter identity are newly calculated by the existing intake path. The original record is preserved.
- **Templates:** the template question applies to Graphic only. Video and Product mockup submissions ignore a stale template flag and allow multiple sponsors. Videos retain their ordinary already-used answer unless product/giveaway rules apply. The canonical intake RPC enforces the same graphic-only rule for track and deadline calculation.
- **Players for templates (client confirmed):** templates are approved before the team knows which players will appear, such as a future player-of-the-match graphic. The player selector and roster controls are hidden for templates, and section 4 contains only the sponsor. New template requests and revisions discard any earlier player selections, including in backend normalization/storage. Other submissions still require players. The one-sponsor limit, pre-approval track and 5-day deadline remain in place.
- **Year-end index:** the form and backend validate the six-column club index using the shared contract below.
- **Product mockups:** always pre-approval with a five-day response deadline, including when the product/giveaway answer is Neither or the club is Streamlined. The form displays No for already used and disables that question; the Edge Function and intake RPC discard any stale Yes value.
- **Emails:** the submitting team receives its own receipt, without a generic team portal link. Active admins and reviewers who have staff notifications enabled receive a separate new-submission notification, with a direct `/submissions/{uuid}` review link. Year-end notifications link to the review portal's batch queue. If no staff recipient is eligible, the submission or batch records a skipped notice. Turning staff notifications back on applies to future submissions. No personal developer inbox is hardcoded or BCC'd. Team receipts and staff notifications have independent delivery claims and provider idempotency keys.

## Year-end index contract

Streamlined clubs supply one materials folder and one UTF-8 CSV or XLSX index, up to 2 MiB (2,097,152 bytes) and 500 nonblank item rows. The header has exactly six columns, in any order: File name, Media type, Sponsor, Players depicted, Usage channels, Usage dates. All six cells are required on every item. The 2 MiB cap applies only to indexes.

Use a file name without a path, up to 255 characters. Use Graphic or Video. Sponsor names must match existing records for the submitting organization. Player full names must match active roster records for its assigned team. Matching ignores case and repeated whitespace. Unknown and ambiguous names block submission. Separate multiple sponsors, players or channels with a vertical bar (`|`), with at most 100 values per list. In CSV, quote cells containing commas, line breaks or double quotes and double embedded quotes.

Enter a single ISO date or an inclusive range, e.g. `2026-03-01 to 2026-03-31`. The start must be on or before the batch receipt day in America/New_York. Both dates must be in the batch season. A date-formatted Excel cell also works for a single date. Put data in one nonempty worksheet and use literal values. The supported channels are the Team form labels (Social media, Club website or app, Email or newsletter, In-stadium / video board, Billboards and out-of-home, Printed materials, Retail or merchandise display) or their stored codes. Products, giveaways and templates use the separate pre-approval form.

The browser checks the selected index before uploading, including roster and sponsor lookups under the caller’s RLS. The authenticated `approvals/batch` action checks the stored object's size and revalidates the bytes and scoped catalogs before accepting a new batch. Existing idempotency keys reuse the original receipt. Staff preview the original index, resolve each actual material and explicitly import it in the USLPA review portal.

The two repositories share identical copies of `supabase/functions/_shared/batch-index.ts`, `batch-xlsx.ts` and `csv-records.ts`. Synchronize these files and their parser fixtures when changing the contract. XLSX uses `@zip.js/zip.js@2.25.1` and `saxes@6.0.0`, pinned for both Vite and Deno. Run `node --test scripts/approvals/*.test.ts` after updating them.

## Team submissions dashboard

`/approvals` opens **Team submissions**. It lists all requests, revisions and year-end batches for the current team, including requests sent by other members of that team. All years and statuses are included by default. Search by ID or material type, filter by status/year, and use Show more for longer histories.

Each record opens its own detail page with status, received time, response deadline, submitted materials and team-facing feedback. Approved and deemed-approved statuses remain distinct. Changes requested and disapproved requests link to the existing revision form with the prior submission ID filled in. An approved template from an earlier New York calendar year displays an expiry warning while preserving its historical decision.

Statuses refresh every 30 seconds while the page is visible, on returning to the page, or through Refresh. A passing deadline alone never changes the displayed status: the review workflow must record `deemed_approved`. Reading the dashboard does not send notifications or run approval automation.

Year-end review statuses come from the review portal's batch record. Private staff notes are never returned. Uploaded files open through the signed-in user's Storage permission check and a short-lived URL. Foreign-team and missing IDs return the same not-found result. No schema or email configuration changes are needed for the dashboard.

API routes: `GET /approvals/dashboard`, `GET /approvals/submissions/{uuid}` and `GET /approvals/batches/{uuid}`. No client-supplied organization or team selector is accepted.

`GET /approvals/revisions/{uuid}` returns only the current team's editable answers, team-facing feedback, current eligible reference IDs and previous-file labels. It excludes staff notes, prior decision fields and reusable upload paths. Reading it does not create a submission or send an email.

## Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `VITE_FEATURE_APPROVALS` | `.env.local`, DigitalOcean build env | `true` shows the tab. Read at build time, so changing it needs a rebuild |
| `FEATURE_APPROVALS` | Edge secret | `true` enables the function; anything else returns 404. The server kill switch |
| `RESEND_API_KEY` | Edge secret | Confirmation emails. Without it, submissions still work and the user is told no email was sent |
| `APPROVALS_EMAIL_FROM` | Edge secret | Sender on the verified Resend domain, e.g. `USL Team Portal <no-reply@mail.uslplayers.org>` |
| `REVIEW_PORTAL_URL` | Shared Edge secret | Base URL of the USLPA review portal; used for staff notification links |
| `APPROVALS_EMAIL_REDIRECT_TO` | Edge secret | Optional bulk-test override: replaces all recipients of both receipts and staff notifications |
| `APPROVALS_EMAIL_DISABLED` | Edge secret | `true` suppresses all approvals email during bulk tests; submissions still succeed |
| `APPROVALS_PORTAL_URL` | Shared Edge secret | Team portal base URL for review decision/resubmission emails; intake receipts have no portal link |

The function also uses the existing `AIRTABLE_TOKEN` and `AIRTABLE_BASE_ID` secrets to refresh the player mirror.

`APPROVALS_NOTIFICATION_EMAIL` is obsolete and no longer read. Staff recipients come from active, unmuted review memberships and the corresponding Auth account emails. The separate review portal's decision/reminder test routing is not changed by team intake notifications.

## Schema and migrations

Migrations are `supabase/migrations/*_approvals_*.sql`. Each has a rollback in `supabase/rollbacks/approvals/`. Everything has the `approvals_` prefix and is additive. Nothing has a foreign key to `public.teams`, so existing team writes can't be affected. `20261119120000_approvals_staff_notifications.sql` adds independent staff-notification timestamps to submissions and year-end batches without sending historical notifications.

| Table | Holds |
|---|---|
| `approvals_organizations` | One row per club: code, league, track, fee paid, Airtable team id |
| `approvals_submissions` and `_sponsors`, `_players`, `_affiliates`, `_files` | Submissions, including nullable decision fields for the future USLPA screens |
| `approvals_sponsors`, `approvals_affiliates` | Deduped by trimmed, case-insensitive name; new ones start Unverified |
| `approvals_players` | Mirror of Airtable players: names and team links only, never payroll or personal fields. Refreshed from the form when over 6 hours old |
| `approvals_year_end_batches` | Year-end folder link and index sheet |
| `approvals_id_counters` | Atomic per-organization, per-year sequence |
| `approvals_leagues`, `approvals_material_types`, `approvals_sync_state` | Lookups and the refresh lease |

**Never add a policy to `public.teams`.** `getCallerTeam` trusts RLS to return one row, so a broader policy could serve another club's compensation data.

## Storage

Private bucket `approvals`. There is no MIME allowlist on purpose, because PSD and similar files must be accepted and flagged rather than rejected. Users can read their own organization's folder, upload only into its `_staging` folder, and delete only their own staged files.

To raise the 50 MB per-file limit, change three things together: `MAX_FILE_BYTES` in `rules.ts`, the bucket's `file_size_limit` in a new migration, and, on Pro, the global limit under Storage settings. The Free plan can't go above 50 MB.

## Common changes

| Change | Where |
|---|---|
| Material type list | Rows in `approvals_material_types` |
| Club codes | `scripts/approvals/org-codes.json`. Codes end up in IDs and file paths, so the sync script never changes an existing one |
| Accepted file types, upload limit, time zone | Top of `rules.ts` |
| Mark a club streamlined | `update approvals_organizations set track = 'streamlined', streamlined_fee_paid = true where org_code = 'LOU';` |
| Change who submits for a club | Update the user's team and image-rights checkbox in Team portal users, or in `team_portal_users` |

## Testing

```bash
node --test scripts/approvals/rules.test.ts                                   # field rules
node --test scripts/approvals/email.test.ts                                   # recipient restrictions; no real email
node --test scripts/approvals/delivery.test.ts                                # active staff, separate receipts, retry safety; no real email
node --test scripts/approvals/dashboard.test.ts                               # statuses, filters, totals, expiry and routes
node --test scripts/approvals/revision.test.ts                                # copied answers, fresh artwork, optional template players
node --env-file=.env.local scripts/approvals/revision-browser.mjs             # synthetic starting choice, picker, prefill, feedback, revision submit/retry, desktop/mobile
node --env-file=.env.local scripts/approvals/year-end-browser.mjs             # synthetic index, size and row validation plus Streamlined-only route, desktop/mobile
node --env-file=.env.local scripts/approvals/dashboard-browser.mjs            # synthetic desktop/mobile dashboard checks; all APIs intercepted
RUN_LIVE_DASHBOARD_TESTS=true node --env-file=.env.local scripts/approvals/dashboard-live.mjs # temporary isolated teams/accounts, no email calls, exact-ID cleanup
node --env-file=.env.local scripts/approvals/navigation.mjs                  # persistent sidebar, navigation and auth; no submissions or emails
node --env-file=.env.local scripts/approvals/templates.mjs                   # graphic/video switching and sponsor rules; no submissions or emails
supabase db query --linked -f supabase/checks/approvals_mockup_preapproval.sql # isolated intake/clock regression; all fixtures rolled back

node --env-file=.env.local scripts/approvals/test-fixtures.mjs setup
node --env-file=.env.local scripts/approvals/e2e.mjs                          # IDs, tracks, RLS, storage
VITE_FEATURE_APPROVALS=true npx vite                                          # in another terminal
node --env-file=.env.local scripts/approvals/screenshots.mjs                  # browser journeys
node --env-file=.env.local scripts/approvals/test-fixtures.mjs teardown       # removes all test data
```

- Set `APPROVALS_EMAIL_DISABLED=true` on the function before running `e2e.mjs`, because a run creates about 60 submissions. For a limited delivery test, set `APPROVALS_EMAIL_REDIRECT_TO` to your test inbox before setting `APPROVALS_EMAIL_DISABLED=false`. The redirect replaces both team and staff recipients. These settings do not change Auth SMTP; the test scripts mint login codes without sending sign-in emails.
- Run teardown between runs of `screenshots.mjs`.
- If Playwright can't find its browser, set `CHROME_EXE` to an already-downloaded Chromium.
- Set `APPROVALS_TEST_BASE_URL` if the test frontend is running somewhere other than `http://localhost:5173`.
- Set `APPROVALS_TEST_FUNCTION_URL` to test a local approvals function against the configured database. Both `e2e.mjs` and `screenshots.mjs` direct approvals calls there; database reads, authentication, and uploads still use `VITE_SUPABASE_URL`.
- Test users and organizations are temporary. Setup links each test login to an unlinked test team (`Testing team 3`, `Testing team 2`, `Testing Team`) and stops if one is already linked. Teardown only clears links it made itself.

## Going live

1. Have the client confirm `org-codes.json`.
2. Run `node --env-file=.env.local scripts/sync-teams.mjs`. `Fort Lauderdale United FC (Super League)` is in Airtable but not yet in `public.teams`.
3. Run `node --env-file=.env.local scripts/approvals/sync-organizations.mjs --dry-run`, check the output, then run it without `--dry-run`.
4. Mark streamlined clubs.
5. Merge the branch and set `VITE_FEATURE_APPROVALS=true` on DigitalOcean. Merging to `main` triggers the production deploy.

## Reverting

For only the optional-template-players change, revert its UI/shared-rule changes
and deploy the former `approvals` function, then run
`supabase/rollbacks/approvals/20261210190626_approvals_template_optional_players.down.sql`.
It restores the requirement for future submissions without modifying existing
templates. Its matching up migration must be applied before deploying the
updated `approvals` function and frontend. Both directions and the real intake
regression in `supabase/checks/approvals_template_optional_players.sql` were
verified in isolated PostgreSQL. The deployed database regression uses a
transaction that rolls back every fixture and sends no email.

Merging or not, the code is the easy part. These steps also remove what lives on the Supabase project. Run steps 3 to 6 from a checkout that still has this feature's files (`git checkout feature/uslpa-approvals-forms`, or `main` if it's merged and not yet reverted), and do the code removal last.

1. **Turn it off:** remove `VITE_FEATURE_APPROVALS` on DigitalOcean and rebuild, then run `supabase secrets set FEATURE_APPROVALS=false`.
2. **Export anything worth keeping.** The next steps destroy all approvals data and files.
3. **Remove the bucket** (a trigger blocks deleting it with SQL):
   ```bash
   node --env-file=.env.local scripts/approvals/remove-bucket.mjs --confirm
   ```
4. **Run the down scripts, in this order:**
   ```bash
   supabase db query --linked -f supabase/rollbacks/approvals/20261109100300_approvals_storage.down.sql
   supabase db query --linked -f supabase/rollbacks/approvals/20261109100200_approvals_rls.down.sql
   supabase db query --linked -f supabase/rollbacks/approvals/20261109100100_approvals_functions.down.sql
   supabase db query --linked -f supabase/rollbacks/approvals/20261109100000_approvals_core.down.sql
   ```
5. **Fix the migration history:**
   ```bash
   supabase migration repair --status reverted 20261109100000 20261109100100 20261109100200 20261109100300 20261109100400 20261119120000 20261119160000 20261119180000 20261210190626
   ```
6. **Remove the function and its secrets:**
   ```bash
   supabase functions delete approvals
   supabase secrets unset FEATURE_APPROVALS RESEND_API_KEY APPROVALS_EMAIL_FROM APPROVALS_PORTAL_URL APPROVALS_EMAIL_REDIRECT_TO APPROVALS_EMAIL_DISABLED
   ```
   `RESEND_API_KEY` here is only the function's copy. Sign-in emails use the separate Auth SMTP settings.
7. **Remove the code:**
   - Not merged: `git checkout main && git branch -D feature/uslpa-approvals-forms`, and `git push origin --delete feature/uslpa-approvals-forms` if it was pushed.
   - Merged: `git revert -m 1 <merge-commit>` on `main`.
8. **Clean up by hand** anything added outside the repo, such as a raised storage limit.

`supabase/rollbacks/approvals/20261109100400_approvals_sweep_keep_referenced.down.sql` is only for reverting that one migration on its own. Step 4 doesn't need it, because the functions rollback drops the function.

**Never run `supabase config push` from this repo for this feature:** the hosted auth settings differ from `config.toml` and would be overwritten.
