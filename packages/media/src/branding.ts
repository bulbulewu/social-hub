// White-label branding — SINGLE-INSTANCE, not multi-tenant.
//
// One install of Social Hub = one brand. These settings let the user
// rebrand their own instance (custom app name, logo, primary color)
// and give each workspace its own display name + logo for its
// dashboard. There is NO custom-domain support and NO separate
// white-label app per client here — that is deliberately out of
// scope, and the Settings UI says so plainly.
//
// Storage follows the Brand Kit pattern (brandkit.ts): demo mode
// stores in localStorage, keyed per workspace for workspace
// branding; the same shapes are ready for Supabase tables
// (`instance_branding` / `workspace_branding`) when live. No
// server call happens here.
import { isValidHexColor } from "./design.js";
import type { KeyValueStorage } from "./brandkit.js";

export const DEFAULT_APP_NAME = "Social Hub";
export const DEFAULT_PRIMARY_COLOR = "#2563EB";
/** App / workspace display names are capped so headers never overflow. */
export const MAX_BRAND_NAME_LENGTH = 50;
/** Decoded logo bytes. A logo is a data URL kept in localStorage
 *  (~5 MB per origin, shared with everything else), so it must stay
 *  small — 200 KB is enough for a header logo. */
export const MAX_LOGO_BYTES = 200 * 1024;

/** A few preset swatches offered next to the custom color input. */
export const BRAND_PRESET_COLORS = [
  "#2563EB",
  "#059669",
  "#DC2626",
  "#D97706",
  "#7C3AED",
  "#0F766E",
  "#111827",
] as const;

export interface InstanceBranding {
  /** Custom app name, or null to keep "Social Hub". */
  appName: string | null;
  /** Logo as a data URL (uploaded in the browser), or null. */
  logoDataUrl: string | null;
  /** Primary brand color, #RRGGBB. */
  primaryColor: string;
  /**
   * When true, the custom brand replaces "Social Hub" wherever it
   * is shown (header, login screen, PDF reports). When false, the
   * default Social Hub branding is shown even if a custom name /
   * logo / color is saved — the toggle is the on/off switch.
   */
  hideSocialHubBranding: boolean;
}

export function defaultInstanceBranding(): InstanceBranding {
  return {
    appName: null,
    logoDataUrl: null,
    primaryColor: DEFAULT_PRIMARY_COLOR,
    hideSocialHubBranding: false,
  };
}

/** Approximate decoded byte size of a base64 data URL (no decoding). */
export function dataUrlByteSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const clean = b64.replace(/\s/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function validateInstanceBranding(value: unknown): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (typeof value !== "object" || value === null) {
    return { ok: false, errors: ["branding must be an object"] };
  }
  const b = value as Partial<InstanceBranding>;
  if (b.appName !== null && b.appName !== undefined) {
    if (typeof b.appName !== "string" || !b.appName.trim()) {
      errors.push("appName must be a non-empty string or null");
    } else if (b.appName.trim().length > MAX_BRAND_NAME_LENGTH) {
      errors.push(`appName must be at most ${MAX_BRAND_NAME_LENGTH} characters`);
    }
  }
  if (b.logoDataUrl !== null && b.logoDataUrl !== undefined) {
    if (typeof b.logoDataUrl !== "string" || !b.logoDataUrl.startsWith("data:image/")) {
      errors.push("logoDataUrl must be a data:image/... URL or null");
    } else if (dataUrlByteSize(b.logoDataUrl) > MAX_LOGO_BYTES) {
      errors.push(`logoDataUrl must be at most ${MAX_LOGO_BYTES / 1024} KB`);
    }
  }
  if (typeof b.primaryColor !== "string" || !isValidHexColor(b.primaryColor)) {
    errors.push("primaryColor must be a #RRGGBB color");
  }
  if (typeof b.hideSocialHubBranding !== "boolean") {
    errors.push("hideSocialHubBranding must be a boolean");
  }
  return { ok: errors.length === 0, errors };
}

export interface EffectiveBrand {
  /** Name to show: the custom name when branding is on, else "Social Hub". */
  appName: string;
  /** Logo to show, or null for the default app icon. */
  logoDataUrl: string | null;
  /** Primary color to use for brand accents. */
  primaryColor: string;
  /** True when a custom name or logo is actually being shown. */
  isCustom: boolean;
}

/**
 * Resolve what the app should actually display. Falls back to the
 * default "Social Hub" branding whenever a field is unset, and
 * whenever the hide toggle is off — saved custom values alone never
 * change what is shown.
 */
export function effectiveBrand(branding: InstanceBranding): EffectiveBrand {
  const on = branding.hideSocialHubBranding;
  const name = on && branding.appName?.trim() ? branding.appName.trim() : DEFAULT_APP_NAME;
  const logo = on ? branding.logoDataUrl : null;
  return {
    appName: name,
    logoDataUrl: logo,
    primaryColor: on ? branding.primaryColor : DEFAULT_PRIMARY_COLOR,
    isCustom: on && (name !== DEFAULT_APP_NAME || logo !== null),
  };
}

const INSTANCE_BRANDING_KEY = "sh_instance_branding_v1";

/** Local (demo-mode) instance branding store — one brand per install. */
export class InstanceBrandingStore {
  private storage: KeyValueStorage;

  constructor(storage: KeyValueStorage) {
    this.storage = storage;
  }

  load(): InstanceBranding {
    try {
      const raw = this.storage.getItem(INSTANCE_BRANDING_KEY);
      if (!raw) return defaultInstanceBranding();
      const parsed: unknown = JSON.parse(raw);
      const check = validateInstanceBranding(parsed);
      if (!check.ok) return defaultInstanceBranding();
      return parsed as InstanceBranding;
    } catch {
      return defaultInstanceBranding();
    }
  }

  save(branding: InstanceBranding): void {
    const check = validateInstanceBranding(branding);
    if (!check.ok) throw new Error(`Invalid branding: ${check.errors.join("; ")}`);
    this.storage.setItem(INSTANCE_BRANDING_KEY, JSON.stringify(branding));
  }

  clear(): void {
    this.storage.removeItem(INSTANCE_BRANDING_KEY);
  }
}

// ---------------------------------------------------------------------------
// Per-workspace client branding
// ---------------------------------------------------------------------------

export interface WorkspaceBranding {
  workspaceId: string;
  /** Display name shown on the workspace dashboard, or null to use the workspace name. */
  displayName: string | null;
  /** Logo as a data URL, or null. Same size limit as the instance logo. */
  logoDataUrl: string | null;
}

export function defaultWorkspaceBranding(workspaceId: string): WorkspaceBranding {
  return { workspaceId, displayName: null, logoDataUrl: null };
}

export function validateWorkspaceBranding(value: unknown): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (typeof value !== "object" || value === null) {
    return { ok: false, errors: ["workspace branding must be an object"] };
  }
  const b = value as Partial<WorkspaceBranding>;
  if (typeof b.workspaceId !== "string" || !b.workspaceId) {
    errors.push("workspaceId must be a non-empty string");
  }
  if (b.displayName !== null && b.displayName !== undefined) {
    if (typeof b.displayName !== "string" || !b.displayName.trim()) {
      errors.push("displayName must be a non-empty string or null");
    } else if (b.displayName.trim().length > MAX_BRAND_NAME_LENGTH) {
      errors.push(`displayName must be at most ${MAX_BRAND_NAME_LENGTH} characters`);
    }
  }
  if (b.logoDataUrl !== null && b.logoDataUrl !== undefined) {
    if (typeof b.logoDataUrl !== "string" || !b.logoDataUrl.startsWith("data:image/")) {
      errors.push("logoDataUrl must be a data:image/... URL or null");
    } else if (dataUrlByteSize(b.logoDataUrl) > MAX_LOGO_BYTES) {
      errors.push(`logoDataUrl must be at most ${MAX_LOGO_BYTES / 1024} KB`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Name to show on the workspace dashboard: its branding display name when set, else the workspace name. */
export function effectiveWorkspaceName(branding: WorkspaceBranding, fallbackName: string): string {
  return branding.displayName?.trim() ? branding.displayName.trim() : fallbackName;
}

function workspaceBrandingKey(workspaceId: string): string {
  return `sh_workspace_branding_v1_${workspaceId}`;
}

/** Local (demo-mode) per-workspace branding store. Same shape is
 *  ready for a Supabase `workspace_branding` table when live. */
export class WorkspaceBrandingStore {
  private storage: KeyValueStorage;

  constructor(storage: KeyValueStorage) {
    this.storage = storage;
  }

  load(workspaceId: string): WorkspaceBranding {
    try {
      const raw = this.storage.getItem(workspaceBrandingKey(workspaceId));
      if (!raw) return defaultWorkspaceBranding(workspaceId);
      const parsed: unknown = JSON.parse(raw);
      const check = validateWorkspaceBranding(parsed);
      if (!check.ok) return defaultWorkspaceBranding(workspaceId);
      return parsed as WorkspaceBranding;
    } catch {
      return defaultWorkspaceBranding(workspaceId);
    }
  }

  save(branding: WorkspaceBranding): void {
    const check = validateWorkspaceBranding(branding);
    if (!check.ok) throw new Error(`Invalid workspace branding: ${check.errors.join("; ")}`);
    this.storage.setItem(workspaceBrandingKey(branding.workspaceId), JSON.stringify(branding));
  }

  clear(workspaceId: string): void {
    this.storage.removeItem(workspaceBrandingKey(workspaceId));
  }
}
