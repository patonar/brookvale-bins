# Brookvale Bins

A public subscription calendar for alternating Wednesday collections: **black bins on 21 October 2026**, **recycling on 28 October 2026**, then alternating weekly for two calendar years (through 20 October 2028, inclusive). The last scheduled collection is 18 October 2028: 105 all-day events.

- Website: https://patonar.github.io/brookvale-bins/
- Calendar feed: https://patonar.github.io/brookvale-bins/brookvale-bins.ics

## Develop

Python 3.12+; standard library only. Use the existing checkout; no extra worktree is necessary.

```sh
python3 -m unittest discover -s tests -v
python3 scripts/generate.py
python3 -m http.server 8000 --directory _site
```

Generated files are in ignored `_site/`. No credentials, packages, database, or external services are needed to build. The webpage reads the CSV to display the next collection.

## Change an exceptional date

Edit `collections.csv`, changing only the `date` cell for the affected event (ISO `YYYY-MM-DD`). **Keep its `event_id` unchanged**, even when the date no longer matches the identifier. This preserves calendar identity so subscribers receive an update instead of a duplicate. Collection values are `Black bins` and `Recycling`. Preserve the three-column format. Rows can be reordered; the generator sorts actual dates. Keep IDs unique and do not reuse deleted IDs.

The default-schedule test checks a baseline fixture; exceptional dates in the CSV do not break that test. The published-CSV test checks valid, unique events, and the exception test verifies identity preservation. To extend the calendar, append new rows with new permanent IDs and update the coverage text and schedule test.

The feed uses UTC modification timestamps, CRLF line endings, UTF-8 line folding, stable UIDs, and date-only DTSTART / exclusive next-day DTEND. It publishes concrete events instead of recurrence rules, allowing each date to move independently. Subscription refresh timing is controlled by the calendar provider. Downloading the feed once does not subscribe. Each event contains a DISPLAY VALARM with TRIGGER:-P1D (one day before the all-day event start). No specific local reminder time is promised. Calendar providers may ignore subscription alarms; the webpage explains how to check calendar notification settings and suggests a Tuesday phone reminder when subscription alerts are unavailable.

## Publish

Push to `main` to run `.github/workflows/pages.yml`: test, generate, upload, and deploy using GitHub Pages Actions and OIDC. No personal access token is stored in this repository.

In GitHub repository **Settings → Pages → Build and deployment → Source**, select **GitHub Actions**. If Actions are disabled, enable them in **Settings → Actions → General** and permit the official actions referenced in the workflow. Run **Actions → Deploy Brookvale Bins → Run workflow** if needed after enabling Pages. Check the successful deployment, then request both public URLs above. Publication is only verified when both return HTTP 200 and the feed contains the expected events.

## v2: optional push reminders (Cloudflare Free)

The website and ICS remain on GitHub Pages with unchanged URLs and UIDs.
The Worker imports a generated JSON schedule from the same CSV. Cloudflare
Cron runs at 18:00 and 19:00 UTC; the Europe/London check chooses exactly
19:00 local time and the next day's *actual* collection date. Cloudflare
Queues dispatch one device per invocation, with a small concurrency cap and
two retries. Delivery can be delayed by the queue, push provider or device.
The service does not send queued reminders after local midnight.

### One-time account configuration (before production merge)

The deployment workflow checks for the queue and creates it if missing, checks the existing Worker secret names, and generates the VAPID private key only if absent. The key is piped directly into the Cloudflare encrypted secret command, never logged or committed. The following manual instructions are a fallback if the GitHub API token lacks Queue or Workers permissions.

1. Keep the account on Workers Free; verify unused limits on KV, Queues and
   Cron (account-wide). Existing Worker: `brookvale-bins-push`; existing
   namespace binding: `SUBSCRIPTIONS`.
2. In Cloudflare dashboard → Storage & databases → Queues, create
   `brookvale-bins-reminders`. No paid plan needed. Ensure the GitHub
   Cloudflare token can edit Workers, scheduled triggers and Queues in this
   account (the initial Workers template may need Queues Write).
3. In a trusted terminal with Node 24+, run `node scripts/vapid.mjs`. This
   prints a new private JWK. In the existing Worker's Settings → Variables
   and Secrets add an **encrypted secret** called `VAPID_PRIVATE_JWK`, with
   the entire JSON as its value. Do not paste it into chat, GitHub source,
   GitHub Actions logs, or shell history. Do this only once; replacing the key
   will break existing push subscriptions. The public key is derived on
   demand. Keep a secure backup of the private key.
4. Existing repository secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` are passed only to the deployment step.
   The workflow gates Pages deployment on the Worker deploy and public-key
   health check. Deploying the Worker and Pages is not fully atomic; rerun
   failed workflow if needed. No workflow uses a token previously exposed
   in chat.

### Local checks

```sh
python3 -m unittest discover -s tests -v
python3 scripts/worker_schedule.py
npm test
npm ci
npx wrangler deploy --dry-run --outdir /tmp/brookvale-worker
python3 scripts/generate.py
python3 -m http.server 8000 --directory _site
```

On iOS 16.4+, install from Safari using Add to Home Screen, open the app,
enable reminders and send a test. Android Chromium and supported desktop
browsers can opt in directly. Push acceptance is not proof of delivery:
verify a Lock Screen notification on a real iPhone and Android device before
publicising the feature. The calendar subscription remains independent.

### Free limits and privacy

The service admits approximately 250 device subscriptions (KV is eventually
consistent, so this is not an atomic cap). Each reminder enumerates at most
250 devices and queues up to three batches, then sends one push per consumer
invocation. Approx. 750 queue operations for 250 deliveries, up to 500 more
for retries, versus 10,000 included operations/day; at most 250 delivery
markers on collection evenings against 1,000 free KV writes/day, plus new
subscriptions and expiry cleanup. Limits are shared with the account's other
services. The public API uses Cloudflare's per-location rate limiting, a
bounded request body, explicit browser origin, allowed push destinations,
random device credentials, one test per device/IP per minute and renewal
writes no more than weekly unless keys change. These controls mitigate, but
do not eliminate, abuse; the Free plan rejects excess usage rather than
automatically upgrading. If the service hits its capacity, calendar
subscriptions remain usable. Monitor Worker errors, queue failures and
account limits. Disable Cron or remove the Queue consumer if needed.

KV stores the push endpoint, encryption keys and a hash of a random
device credential (not names, addresses, email or IPs). Subscriptions expire
after 365 days without renewal, and 404/410 responses remove invalid
subscriptions. Turn off reminders removes the record and local browser
subscription. KV consistency and at-least-once queue delivery mean duplicate
delivery is possible in rare races or partial failures; delivery markers and
notification tags mitigate duplicates. No analytics or third-party push
service is used. CORS is not authentication: other pages on the same
GitHub Pages origin share that origin, and non-browser clients can forge it.
No public API accepts arbitrary notification content.

## Private admin dashboard

Open https://brookvale-bins-push.patonar.workers.dev/admin/ after configuring the following **Worker runtime secrets** in Cloudflare (Workers & Pages → brookvale-bins-push → Settings → Variables and Secrets, type Secret).

- `ADMIN_PASSWORD`: unique random password, at least 24 characters; store in your password manager. No default. Without it, private API routes are disabled.
- `GITHUB_SCHEDULE_TOKEN`: fine-grained GitHub personal access token, limited to `patonar/brookvale-bins`, repository **Contents: Read and write** only (Metadata read is automatically included). Give it an expiry date and rotate when needed. No workflow permission is required. The token stays in the Worker, not the browser.
- `ANALYTICS_READ_TOKEN` (optional): Cloudflare API token with **Account Analytics: Read** for your account. Used only to query the `brookvale_metrics` Analytics Engine dataset. Without it the registered-device count and date editor still work; activity totals are unavailable.

Do not paste any credentials in source, chat or a public issue. The existing VAPID secret and GitHub deployment secrets must not be replaced.

The dashboard login keeps the password in page memory only; sign out reloads the page. Each private API request is authenticated and rate-limited. The unauthenticated sign-in page contains no private data, and admin API responses are not cached or shared over CORS. Registered devices are counted by the `sub:` KV prefix; no device identifiers or push credentials are returned.

Usage metrics cover the preceding seven days, from the date this instrumentation is deployed. App opens are approximate (not unique individuals or calendar-only users); accepted push requests are not proof of display; failures count attempts, including retries. Analytics records only event type and count, with no device identifiers. The dataset is created automatically on first write, with optional read-only access. Usage signals never interrupt reminder delivery.

Date edits apply only to future collections, within two weeks of the original Wednesday, preserving the order and avoiding duplicate dates. The Worker reads the current GitHub CSV, validates it and commits the change with the exact file SHA to prevent concurrent overwrites. The established GitHub Actions workflow redeploys the Worker and Pages feed. Check the workflow linked from the admin view before relying on the new date; already-sent reminders cannot be recalled and calendar clients refresh on their own schedules. A failed deployment leaves the saved date in GitHub, and can be retried via Actions. All collection IDs, published URLs, and existing push credentials are retained.
