# Social Hub — MCP server

Local [MCP](https://modelcontextprotocol.io) server so Claude Desktop
(or ChatGPT with MCP support) can create drafts, schedule posts and
read metrics — Phase 9, Prompt 9.3.

## What it can and cannot do

| Tool | What happens |
| --- | --- |
| `create_draft` | Creates a draft in the server's local store. |
| `schedule_post` | Schedules a draft (or a new post) for a future ISO time. |
| `list_scheduled` | Lists scheduled posts. |
| `get_metrics` | Returns stored metrics (from the nightly metrics job). **Zeros with a note when none are stored — never invented.** |
| `reschedule` | Moves a scheduled post to a new future time. |
| `publish_now` | **Confirmation required.** Without `{ confirm: true }` the call is **refused** and the refusal is logged. With confirmation the post is marked due immediately so the **Cloudflare scheduler** publishes it through the provider adapters — this server never posts to a platform directly, because it holds no platform credentials. |

Every tool call is logged (tool name, time, ok/error — never the
post text) and rate-limited to 30 calls/minute by default.

## Setup (5 minutes)

1. **Generate a token in the app:** Settings → MCP server → "Generate
   token". The token is shown **once** — copy it. The app stores only
   its SHA-256 hash (localStorage); the token itself is never stored.
2. **Put the token in your Claude Desktop config** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "social-hub": {
      "command": "node",
      "args": ["/absolute/path/to/social-hub/packages/mcp-server/src/cli.ts"],
      "env": {
        "SOCIAL_HUB_MCP_TOKEN": "sh_pat_paste-the-token-here",
        "SOCIAL_HUB_MCP_TOKEN_HASH": "paste-the-hash-from-settings"
      }
    }
  }
}
```

   The hash is shown in Settings next to the token (copy it before
   closing the dialog). Node 24 runs the `.ts` file directly — no
   build step. Optional env: `SOCIAL_HUB_MCP_STORE` (JSON store path,
   default `./mcp-store.json` next to where you start it),
   `SOCIAL_HUB_MCP_RATE_LIMIT` (calls/minute, default 30).
3. **Restart Claude Desktop.** The server refuses to start if the
   token does not match the hash — regenerate the token in Settings
   if that happens.
4. **Try it:** ask Claude "list my scheduled posts", then "create a
   draft: Winter sale is live". Ask it to publish and watch it ask
   you to confirm — `publish_now` without `confirm: true` is refused.

## Security notes

- The token is a **local** credential: it only proves the process
  that spawned this server is your own desktop client. Never paste
  it into a chat, a screenshot or a repo. Revoke it in Settings
  (deletes the stored hash; the server then refuses to start).
- The server binds nothing to the network — stdio only.
- Drafts live in `mcp-store.json` on your machine. The server has no
  platform credentials, so it cannot publish anything by itself.

## Run it by hand

```sh
SOCIAL_HUB_MCP_TOKEN_HASH=<hash> SOCIAL_HUB_MCP_TOKEN=<token> \
  node packages/mcp-server/src/cli.ts
# then type: {"jsonrpc":"2.0","id":1,"method":"tools/list"}
```

## Tests

```sh
pnpm --filter @social-hub/mcp-server test
```
