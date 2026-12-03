# REST API Worker — `social-hub-api` (Phase 11, features 12 + 13)

HTTPS JSON mirror of the MCP server's 6 tools
(`packages/mcp-server/src/tools.ts`) plus list accounts. Workspace-scoped
API keys live in Supabase `api_keys` (migration
`backend/supabase/migrations/0018_api_keys.sql`); only the SHA-256 hash
+ a public prefix are stored — the full key is shown ONCE in Settings
at creation and never stored anywhere.

## Endpoints

All `/v1/*` routes need `Authorization: Bearer shub_…`. Errors are
JSON `{ error, code }`: 401 bad/missing/revoked key, 403 insufficient
scope, 400 validation, 404 not found, 405 wrong method, 429 rate
limit (60 requests/minute per key, `Retry-After` header).

| Method | Path | Scope | What it does |
| --- | --- | --- | --- |
| GET | `/` , `/health` | — | Health, no auth: `{ ok, service, version }` |
| GET | `/v1/accounts` | `read:posts` | Connected accounts of the key's workspace |
| POST | `/v1/drafts` | `write:posts` | Create a draft `{ body, platforms? }` |
| POST | `/v1/posts` | `write:posts` | Schedule: `{ draftId \| body, platforms?, scheduledAt }` (future ISO) |
| GET | `/v1/posts/scheduled` | `read:posts` | Scheduled posts of the workspace |
| GET | `/v1/metrics[?postId=]` | `analytics` | Latest metrics snapshot per (post, provider) + totals |
| POST | `/v1/posts/:id/reschedule` | `write:posts` | `{ scheduledAt }` (future ISO) |
| POST | `/v1/posts/:id/publish-now` | `publish` | Needs `{ confirm: true }` — hands the post to the scheduler as due immediately |

`publish-now` never posts to a platform directly — exactly like the
MCP server's `publish_now`, it marks the post due now and the
scheduler Worker publishes it through the provider adapters.

Scopes: `read:posts`, `write:posts`, `publish`, `analytics`
(see the migration for the full list). Keys are per workspace: a key
can only ever read/write its own workspace's rows.

## Example

```bash
curl -s https://social-hub-api.<subdomain>.workers.dev/v1/posts/scheduled \
  -H "Authorization: Bearer shub_…"
```

## Deploy

Via the repo's Cloudflare helper (no wrangler — it cannot use the
stored token):

```bash
SUPABASE_SERVICE_ROLE_KEY='<key>' python3 deploy_workers.py social-hub-api
```

Secrets needed: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (set by
the deploy script from `.env`). No cron. The migration
`0018_api_keys.sql` must be applied in the Supabase dashboard first —
without the `api_keys` table every authenticated call fails.

## Tests

Mocked fetch + in-memory store; no account or Supabase project needed:

```bash
pnpm --filter @social-hub/api-worker test
pnpm --filter @social-hub/api-worker typecheck
```
