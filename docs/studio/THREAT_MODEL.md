# Kalantra Studio backend: threat model (30 December 2026)

What backend-ts protects, from whom, how, and what is still open. Written for whoever deploys or changes the backend. Read it with [PAGE_AUDIT.md](PAGE_AUDIT.md), whose last section lists the known limits of each feature.

## What is worth protecting

- **Accounts:** passwords (scrypt hashes), session tokens (only their SHA-256 is stored), and organisation roles.
- **Projects:** project files and revisions, media library files, review comments and approvals.
- **Money:** provider API keys (in the server's environment, never in the database), and per-project AI spend against its budget.
- **Consent:** each project's AI policy: cloud consent, local-only, budget. Tantra's model calls and media jobs go through it.
- **Audit trail:** the hash-chained `audit_logs`.

## Who might attack, and how

| Who | What they can reach | Main risks |
| --- | --- | --- |
| Anyone on the internet | Sign-up, sign-in, `/health`, review pages and their API with a token | Guessing passwords, mass sign-ups, flooding a review link, large requests |
| A reviewer with a link | One project's review copy, comments and approvals until the link expires or is revoked | Spam, reading past expiry, guessing other links |
| A signed-in user who is not a member | Their own projects | Reading or changing other people's projects by id (IDOR) |
| A project member (reviewer or editor) | The project, within their role | Doing more than the role allows: spending, changing the policy, managing people |
| A compromised desktop or panel | One user's session | Using the session until it expires or is revoked |
| Someone who reads the server's logs | Log lines | Keys and tokens written to logs |

## What is in place

- **Passwords:** scrypt hashing, a minimum length (`PASSWORD_MIN_LENGTH`) and a maximum length. Account deletion asks for the password again.
- **Sessions:** random 256-bit tokens with only their hash stored, a lifetime limit (`SESSION_TTL_MINUTES`), revocation on sign-out, and refresh that revokes the old session.
- **Rate limits, kept in the database so they survive restarts:**
  - sign-in per address and account, and per account from any address;
  - sign-ups per address;
  - comments and approvals per review link;
  - signed-in requests per account (`API_RATE_LIMIT`, 600 a minute; the model gateway keeps its own `TANTRA_RATE_LIMIT`).
  - The client address comes from the connection; `X-Forwarded-For` is used only with `TRUST_PROXY=1`, behind a proxy that sets it.
- **Access:** every `:projectId`, `:assetId` and `:jobId` route checks the caller's role. A sweep test covers more than 40 routes (`access.test.ts`), plus tests per feature.
  - Owner only: AI policy, invites, roles, review links.
  - Owner or editor: locks, revisions, media changes, jobs, Tantra history writes.
  - Members: reading.
- **Invites:** a one-time 256-bit code that lasts 7 days and is stored only as a hash. Access belongs to the account that accepts it, not to an email address.
- **Review links:** a 256-bit token stored as a hash, with an expiry and revocation. The reviewer page has a strict Content-Security-Policy with a nonce, and comments are inserted as text.
- **Requests:**
  - JSON bodies on `/api` are capped (`MAX_JSON_BYTES`, 2 MiB) and multipart uploads too (`MAX_MULTIPART_BYTES`, 512 MiB).
  - Large files use the streaming routes, capped per file (`MEDIA_MAX_UPLOAD_BYTES`, 8 GiB; revisions 200 MB).
  - The model gateway under `/v1` has its own limits.
  - File names are reduced to a base name; empty or cut-off uploads leave nothing on disk.
- **Responses:**
  - security headers on every answer: `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, HSTS, and a cross-origin opener policy;
  - `Cache-Control: no-store` unless a route says otherwise;
  - CORS from an explicit allowlist (`CORS_ORIGINS`), never reflected.
- **AI spend and consent:** model calls and media jobs need cloud consent, local-only off and budget left in the project. When the project belongs to an organisation, there must also be room under the organisation's monthly cap. Calls without a project are refused.
- **Organisations:**
  - Only owners set the cap; owners and admins see the spend per project.
  - A project joins or leaves an organisation only by its owner's choice.
  - Each organisation has its own SCIM tokens: made by owners or admins, shown once, stored as a hash, revocable. A token reaches only its organisation's directory.
  - A directory entry turned inactive or deleted removes that address from the organisation (owners stay). Nobody is added from the directory, because addresses are not verified.
- **Alerts:**
  - Repeated failed sign-ins on an account (once an hour, to its owner).
  - Spend reaching 80% and 100% of a project budget (to its owner) or an organisation cap (to its owners and admins), once per month for each level.
  - Server errors (once an hour).
  - Alerts are listed at `GET /api/v1/alerts`, acknowledged there, and posted to `ALERT_WEBHOOK_URL` when it is set.
- **Logs:** the server redacts provider keys, bearer tokens and long hex tokens from everything it logs (`redact.ts`).
- **Dependencies:** pnpm's release-age and build-approval checks stay on. CI runs `pnpm audit --audit-level high`, but only reports (it does not block), and Actions is off for billing, so the audit is run by hand.
- **Tantra's own requests (31 Dec, T-12):** the panel marks what it sends for Tantra (`x-tantra-mode`; Studio actions also `x-tantra-action` and `x-tantra-approved`). The backend runs the panel's mode matrix on them with the stricter of that mode and the project owner's cap (`studio_governance.tantra_max_mode`, set by the owner; `backend-ts/src/tantra-policy.ts`), for project actions and for media jobs (a job with a spend cap is Autopilot running it unasked). A refused request answers 403 with the reason.
  - What it cannot do: tell a person from a client that hides it is Tantra. Such a client acts with the user's own role, as the user could by hand. A client that claims approval it did not get is not detected either.

## Still open (later Phase C and Phase B)

- **HTTPS:** the backend speaks plain HTTP and expects a TLS proxy in front. Hosting is not decided.
- **Email:** there is no verification, password reset or alert mail; the mail provider is not chosen. Without verification, anyone can sign up with any address. Access does not depend on email (invites are codes), but names and addresses are not proven.
- **Multi-factor sign-in:** none. Decided 30 December: organisation admins do not need it for now (see Planned upgrades).
- **Sessions:** there is no "sign out everywhere", no revocation of other sessions on a password change, and no idle timeout.
- **SSO and SCIM:**
  - The configuration is stored, but there is no OIDC or SAML sign-in yet.
  - SCIM keeps one user name across all organisations, so two organisations cannot both use the same one.
  - SCIM groups are stored but do not change roles.
  - The old server-wide `SCIM_BEARER_TOKEN` still works, for entries outside any organisation.
- **Spend:**
  - Costs are estimated per job and call, not taken from provider invoices.
  - The organisation cap is checked before each call, so calls already running can go past it.
  - Personal projects (outside any organisation) have only their own budget.
- **Storage:**
  - Media and revisions sit on the backend's disk without encryption at rest. The S3 or R2 store is not wired to these routes.
  - Review media is streamed by the backend rather than through signed, short-lived storage URLs.
- **Monitoring:**
  - Alerts reach people through Settings ▸ Account and the webhook only: there is no email.
  - Nothing alerts on error rates or slow answers beyond one server-error alert an hour.

## Planned upgrades (long term)

- **Multi-factor sign-in for organisation admins:** TOTP with recovery codes, required for owners and admins and offered to everyone, with a step-up check before changing the spending cap, SCIM tokens or members. Deferred on 30 December; it builds on the mail provider for recovery (Phase B).
- **Passwords:** the minimum is 8 characters for now (decided 30 December). Raise `PASSWORD_MIN_LENGTH`, or add a breached-password check, once accounts hold paying customers' work.
