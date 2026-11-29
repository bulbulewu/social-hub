// Brand Kit (Phase 6): logo, 3 colors, 2 fonts per workspace.
// Demo mode: stored locally in this browser (localStorage), keyed by
// workspace id. Live mode (Supabase): the same shape is stored in a
// `brand_kits` table — the web UI switches store by app mode, exactly
// like the posts store in Phase 2. No server call happens here.
import { isValidHexColor } from "./design.js";

export interface BrandKit {
  workspaceId: string;
  /** Logo as a data URL (uploaded in the browser), or null. */
  logoDataUrl: string | null;
  /** Exactly 3 brand colors, #RRGGBB. */
  colors: [string, string, string];
  /** Exactly 2 brand fonts (family names). */
  fonts: [string, string];
}

/** Fonts the editor offers (system + common web fonts). */
export const BRAND_FONT_CHOICES = [
  "Noto Sans Bengali",
  "Hind Siliguri",
  "Inter",
  "Poppins",
  "Roboto",
  "Georgia",
] as const;

export function defaultBrandKit(workspaceId: string): BrandKit {
  return {
    workspaceId,
    logoDataUrl: null,
    colors: ["#2563EB", "#F59E0B", "#111827"],
    fonts: ["Noto Sans Bengali", "Inter"],
  };
}

export function validateBrandKit(value: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (typeof value !== "object" || value === null) return { ok: false, errors: ["brand kit must be an object"] };
  const kit = value as Partial<BrandKit>;
  if (typeof kit.workspaceId !== "string" || !kit.workspaceId) {
    errors.push("workspaceId must be a non-empty string");
  }
  if (kit.logoDataUrl !== null && kit.logoDataUrl !== undefined) {
    if (typeof kit.logoDataUrl !== "string" || !kit.logoDataUrl.startsWith("data:image/")) {
      errors.push("logoDataUrl must be a data:image/... URL or null");
    }
  }
  if (!Array.isArray(kit.colors) || kit.colors.length !== 3) {
    errors.push("colors must be exactly 3 colors");
  } else {
    kit.colors.forEach((c, i) => {
      if (!isValidHexColor(c)) errors.push(`colors[${i}] must be a #RRGGBB color`);
    });
  }
  if (!Array.isArray(kit.fonts) || kit.fonts.length !== 2) {
    errors.push("fonts must be exactly 2 fonts");
  } else {
    kit.fonts.forEach((f, i) => {
      if (typeof f !== "string" || !f.trim()) errors.push(`fonts[${i}] must be a non-empty font name`);
    });
  }
  return { ok: errors.length === 0, errors };
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function brandKitKey(workspaceId: string): string {
  return `sh_brandkit_v1_${workspaceId}`;
}

/** Local (demo-mode) Brand Kit store. */
export class BrandKitStore {
  private storage: KeyValueStorage;

  constructor(storage: KeyValueStorage) {
    this.storage = storage;
  }

  load(workspaceId: string): BrandKit {
    try {
      const raw = this.storage.getItem(brandKitKey(workspaceId));
      if (!raw) return defaultBrandKit(workspaceId);
      const parsed: unknown = JSON.parse(raw);
      const check = validateBrandKit(parsed);
      if (!check.ok) return defaultBrandKit(workspaceId);
      return parsed as BrandKit;
    } catch {
      return defaultBrandKit(workspaceId);
    }
  }

  save(kit: BrandKit): void {
    const check = validateBrandKit(kit);
    if (!check.ok) throw new Error(`Invalid brand kit: ${check.errors.join("; ")}`);
    this.storage.setItem(brandKitKey(kit.workspaceId), JSON.stringify(kit));
  }

  clear(workspaceId: string): void {
    this.storage.removeItem(brandKitKey(workspaceId));
  }
}
