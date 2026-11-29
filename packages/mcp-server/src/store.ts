// File-backed MCP store — drafts survive server restarts.
// A small JSON file (default ./mcp-store.json, or SOCIAL_HUB_MCP_STORE).
// Sync reads/writes: the file is tiny and the server is single-user.
// Writes go to a temp file + rename, so a crash cannot half-write it.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { McpDraft, McpMetricRow, McpStore } from "./tools.ts";

interface StoreFile {
  drafts: McpDraft[];
  metrics: McpMetricRow[];
  seq: number;
}

export function createFileStore(filePath: string): McpStore {
  let data: StoreFile = { drafts: [], metrics: [], seq: 0 };
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreFile>;
    if (Array.isArray(parsed.drafts)) data.drafts = parsed.drafts;
    if (Array.isArray(parsed.metrics)) data.metrics = parsed.metrics;
    if (typeof parsed.seq === "number") data.seq = parsed.seq;
  } catch {
    // Missing or corrupt file: start empty (a corrupt file is never
    // overwritten until the first mutation saves a good one).
    data = { drafts: [], metrics: [], seq: 0 };
  }

  const save = (): void => {
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    renameSync(tmp, filePath);
  };

  return {
    createDraft(body, platforms) {
      data.seq += 1;
      const draft: McpDraft = {
        id: `mcp_draft_${data.seq}`,
        body,
        platforms,
        status: "draft",
        createdAt: new Date().toISOString(),
      };
      data.drafts.push(draft);
      save();
      return { ...draft };
    },
    getDraft(id) {
      const d = data.drafts.find((x) => x.id === id);
      return d ? { ...d } : undefined;
    },
    listScheduled() {
      return data.drafts.filter((d) => d.status === "scheduled").map((d) => ({ ...d }));
    },
    updateDraft(draft) {
      const i = data.drafts.findIndex((x) => x.id === draft.id);
      if (i >= 0) data.drafts[i] = { ...draft };
      save();
    },
    listMetrics() {
      return data.metrics.map((m) => ({ ...m }));
    },
  };
}
