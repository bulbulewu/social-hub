// MCP server CLI — Phase 9, Prompt 9.3.
//
// Run:  node src/cli.ts        (Node 24 runs TypeScript directly)
// Env:  SOCIAL_HUB_MCP_TOKEN_HASH — SHA-256 of the token (from Settings)
//       SOCIAL_HUB_MCP_TOKEN      — the token itself (Claude Desktop config)
//       SOCIAL_HUB_MCP_STORE      — optional JSON store path (default ./mcp-store.json)
//       SOCIAL_HUB_MCP_RATE_LIMIT — optional max calls per minute (default 30)
//
// Auth is checked at startup; a mismatch exits non-zero and the
// server never starts. All diagnostics go to stderr — stdout is the
// MCP protocol and must stay clean.
import { createInterface } from "node:readline";
import { checkStartupAuth } from "./auth.ts";
import { serveMcp } from "./server.ts";
import { createFileStore } from "./store.ts";
import { CallLog, RateLimiter } from "./ratelimit.ts";

const authError = checkStartupAuth(process.env as Record<string, string | undefined>);
if (authError) {
  console.error(`social-hub MCP: ${authError}`);
  process.exit(1);
}

const storePath = process.env.SOCIAL_HUB_MCP_STORE ?? "mcp-store.json";
const rateLimit = Number(process.env.SOCIAL_HUB_MCP_RATE_LIMIT ?? "30") || 30;
const log = new CallLog();

const rl = createInterface({ input: process.stdin, terminal: false });
const lines = (async function* (): AsyncIterable<string> {
  for await (const line of rl) yield line;
})();

await serveMcp(
  lines,
  (line) => process.stdout.write(`${line}\n`),
  {
    store: createFileStore(storePath),
    limiter: new RateLimiter(rateLimit),
    log,
    onLog: (line) => console.error(`[mcp] ${line}`),
  },
);
