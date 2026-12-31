# Kalantra Studio TypeScript Backend (`backend-ts/`)

Unified **TypeScript + Hono 5 + Zod 4 + Node 22 SQLite (`node:sqlite`)** backend inside the `pnpm` workspace. Uses `@kalantra/tantra-contracts`, `@kalantra/tantra-core`, and `@kalantra/tantra-gateway` directly.

## Features
- **Auth & Sessions:** scrypt passwords, SHA-256 hashed session tokens, expiration + `/api/v1/auth/refresh`, session revoke.
- **Rate limits** (`429`, kept in the database so restarts do not reset them): sign-in per address and account and per account; sign-ups per address (20 per 10 minutes); comments and approvals per review link (60 per 10 minutes); signed-in requests per account (`API_RATE_LIMIT`, 600 a minute). The address is the connection's; set `TRUST_PROXY=1` only behind a proxy that sets `X-Forwarded-For`.
- **Web hardening:** security headers and `Cache-Control: no-store` on every answer; JSON bodies on `/api` up to `MAX_JSON_BYTES` (2 MiB), multipart uploads up to `MAX_MULTIPART_BYTES` (512 MiB), streamed files up to `MEDIA_MAX_UPLOAD_BYTES` (8 GiB). The server redacts keys and tokens from its own logs. See [the threat model](../docs/studio/THREAT_MODEL.md).
- **Passwords:** at least 8 characters (`PASSWORD_MIN_LENGTH`, 8 to 64), at most 128; very common passwords and ones made of the account's email or name are refused. Checked when a password is set, never at sign-in.
- **Your account:** `GET /api/v1/auth/me/export` returns everything kept about the account. `DELETE /api/v1/auth/me` with `{ "password" }` deletes it with its projects and their files, takes it off other projects, and keeps no id in what others keep; the only owner of an organisation hands it over first.
- **Organisations:** `/api/v1/orgs` (create, list mine) and `/api/v1/orgs/:id/members` with roles owner, admin and member. Admins manage members; only an owner grants the owner role; an organisation always keeps one owner.
- **Organisation controls:**
  - A project's owner moves it into an organisation they belong to, or out (`PUT /api/v1/projects/:id/org`).
  - Owners set a monthly AI cap over all its projects (`PATCH /api/v1/orgs/:id/cap`); owners and admins read the spend (`GET /api/v1/orgs/:id/spend`). The cap refuses model calls, voice and media jobs once it is reached.
  - SCIM tokens are made per organisation (`/api/v1/orgs/:id/scim-tokens`; the token is shown once). Deactivating or deleting a directory entry removes that address from the organisation.
- **Alerts:** failed sign-ins piling up, spend at 80% and 100% of a budget or cap, and server errors, at `GET /api/v1/alerts` (`POST /api/v1/alerts/:id/ack`). They are posted to `ALERT_WEBHOOK_URL` when it is set.
- **Audit log and SSO:** an organisation's hash-chained log (`/api/v1/enterprise/audit?org=`, `/audit/verify?org=`) and SSO settings (`/api/v1/enterprise/sso`, with `org_id`) are for its owners and admins; without `org`, the log shows the account's own activity. A domain belongs to the first organisation that claims it (not verified yet). SSO settings are stored only: SAML and OIDC sign-in are not built yet.
- **Cloud calls:** model prompts and voice (`/v1/tantra/model`, `/v1/voice/*`) need `X-Kalantra-Project-Id` for a project the caller may use, with cloud consent given, local-only AI off and budget left.
- **Projects, Branches, Revisions & Collaborators:** `/api/v1/projects/*`.
- **Review:** timecode/frame-anchored comments, resolve, and approvals (`/api/v1/projects/:id/review/*`).
- **Media Assets:** streamed upload (`POST /api/v1/projects/:id/media/file`), multipart upload, list, download with byte ranges, and remove (`/api/v1/projects/:id/media`).
- **Governance & Monthly USD Budget:** local-only AI mode, cloud consent, monthly USD spend tracking (`YYYY-MM`).
- **Standard Tantra Media Job API:** mounts `createJobRoutes()` (`/v1/jobs`, `/v1/jobs/:jobId`, `/v1/jobs/:jobId/cancel`, SSE `/v1/projects/:projectId/jobs/events`) with idempotency keys, server-computed USD cost, and `{ error: TantraError }` errors.
- **QC Reports:** `/api/v1/projects/:id/qc`.

## Quick Start

```bash
pnpm install
pnpm --filter kalantra-backend-ts test
pnpm --filter kalantra-backend-ts start
```

- Health check: `http://127.0.0.1:8788/health`
