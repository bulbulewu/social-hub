// Avatar provider (Phase 7) — BYOK stub, nothing faked.
// Talking-avatar video needs a third-party avatar API (e.g. HeyGen,
// D-ID or similar) and a paid/keyed account; no such provider, key
// or account exists for this app. So this module defines the
// `AvatarProvider` interface a real adapter will implement, plus a
// stub adapter that:
//   - accepts and stores the user's own key (encrypted, via the same
//     EncryptedKeyStore as the stock keys),
//   - reports its status honestly (`not_configured` without a key,
//     `not_connected` with a key — no provider endpoint is wired),
//   - NEVER generates or returns an avatar video: `generate()` throws
//     `AvatarError("not_connected")` instead of returning fake media.
// The UI shows "Add your key to enable" and, until a real adapter
// lands, explains that avatar generation is not available yet.

export type AvatarProviderStatus = "not_configured" | "not_connected" | "ready";

export type AvatarErrorKind = "no_key" | "not_connected" | "quota" | "auth" | "server" | "network";

export class AvatarError extends Error {
  kind: AvatarErrorKind;
  constructor(kind: AvatarErrorKind, message: string) {
    super(message);
    this.name = "AvatarError";
    this.kind = kind;
  }
}

export interface AvatarGenerateInput {
  /** Script the avatar should speak. */
  script: string;
  /** BCP 47 language tag, e.g. "bn-BD" or "en-US". */
  language?: string;
  /** Optional reference image (data: URL) for the avatar's face. */
  avatarImageDataUrl?: string;
  /** Desired aspect, e.g. "9:16". */
  aspect?: string;
}

export interface AvatarGenerateResult {
  /** Data URL or https URL of the generated avatar video. */
  videoUrl: string;
  durationSeconds: number;
  provider: string;
}

/** What a real avatar adapter must implement (a future Phase 7.x). */
export interface AvatarProvider {
  readonly id: string;
  readonly displayName: string;
  /** Current state — never claims readiness it does not have. */
  status(): Promise<AvatarProviderStatus>;
  /** Save the user's own provider key (encrypted at rest). */
  configure(apiKey: string): Promise<void>;
  /** Remove the stored key. */
  clearKey(): Promise<void>;
  /** Generate a talking-avatar video. Throws AvatarError when the
   *  provider is not connected — never returns fake media. */
  generate(input: AvatarGenerateInput): Promise<AvatarGenerateResult>;
}

export interface AvatarKeyStore {
  hasKey(): Promise<boolean>;
  saveKey(key: string): Promise<void>;
  clearKey(): void;
}

/**
 * BYOK stub adapter. No provider endpoint is wired in this build, so
 * `status()` is `not_configured` (no key) or `not_connected` (key
 * saved, waiting for a real adapter) — never `ready` — and
 * `generate()` always throws `AvatarError("not_connected")`.
 */
export class ByokAvatarProvider implements AvatarProvider {
  readonly id = "byok-avatar";
  readonly displayName = "Avatar API (BYOK)";
  private readonly store: AvatarKeyStore;

  constructor(store: AvatarKeyStore) {
    this.store = store;
  }

  async status(): Promise<AvatarProviderStatus> {
    return (await this.store.hasKey()) ? "not_connected" : "not_configured";
  }

  async configure(apiKey: string): Promise<void> {
    if (!apiKey.trim()) throw new AvatarError("no_key", "No avatar API key was provided.");
    await this.store.saveKey(apiKey.trim());
  }

  async clearKey(): Promise<void> {
    this.store.clearKey();
  }

  async generate(_input: AvatarGenerateInput): Promise<AvatarGenerateResult> {
    const hasKey = await this.store.hasKey();
    if (!hasKey) {
      throw new AvatarError("no_key", "No avatar API key is set — add your key to enable avatar video.");
    }
    // A key alone is not a provider: no avatar endpoint is wired in
    // this build, so generating would be fake. Refuse honestly.
    throw new AvatarError(
      "not_connected",
      "No avatar provider is connected yet — avatar video is not available in this build.",
    );
  }
}

/** In-memory key store for tests (the app uses EncryptedKeyStore). */
export function memoryAvatarKeyStore(): AvatarKeyStore & { key: string | null } {
  let key: string | null = null;
  return {
    get key() {
      return key;
    },
    async hasKey() {
      return key !== null;
    },
    async saveKey(k: string) {
      key = k;
    },
    clearKey() {
      key = null;
    },
  };
}
