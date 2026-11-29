// Gemini key store — the user's own free key, kept in THIS browser only.
// The key is stored encrypted with AES-GCM under a random per-device key
// (also in localStorage, separate entry); it is NEVER sent to any Social
// Hub server and API calls go directly from the client to
// generativelanguage.googleapis.com. Honest limit: this is obfuscation
// against casual inspection / other sites, not protection against
// someone with full access to this browser profile — the key must be
// readable by the app to call the API. Fallback (no WebCrypto): a
// keyed XOR + base64, labelled as such.
export interface KeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const GEMINI_KEY_STORAGE_KEY = "sh_gemini_key_enc_v1";
export const GEMINI_DEVICE_KEY_STORAGE_KEY = "sh_gemini_device_key_v1";

function b64encode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function xorObfuscate(text: string, key: string): string {
  const data = new TextEncoder().encode(text);
  const kb = new TextEncoder().encode(key);
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ kb[i % kb.length];
  return b64encode(out);
}

function xorReveal(encoded: string, key: string): string {
  const data = b64decode(encoded);
  const kb = new TextEncoder().encode(key);
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ kb[i % kb.length];
  return new TextDecoder().decode(out);
}

async function getOrCreateDeviceKey(storage: KeyStorage): Promise<string> {
  let key = storage.getItem(GEMINI_DEVICE_KEY_STORAGE_KEY);
  if (!key) {
    const bytes = new Uint8Array(32);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    key = b64encode(bytes);
    storage.setItem(GEMINI_DEVICE_KEY_STORAGE_KEY, key);
  }
  return key;
}

async function importAesKey(rawB64: string): Promise<CryptoKey | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    return await subtle.importKey("raw", b64decode(rawB64), { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);
  } catch {
    return null;
  }
}

export class GeminiKeyStore {
  private storage: KeyStorage;

  constructor(storage: KeyStorage) {
    this.storage = storage;
  }

  async saveKey(apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error("empty key");
    const deviceKey = await getOrCreateDeviceKey(this.storage);
    const aes = await importAesKey(deviceKey);
    if (aes) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const cipher = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        aes,
        new TextEncoder().encode(trimmed),
      );
      const combined = new Uint8Array(iv.length + cipher.byteLength);
      combined.set(iv, 0);
      combined.set(new Uint8Array(cipher), iv.length);
      this.storage.setItem(GEMINI_KEY_STORAGE_KEY, `aes:${b64encode(combined)}`);
      return;
    }
    // No WebCrypto — keyed XOR fallback (obfuscation only).
    this.storage.setItem(GEMINI_KEY_STORAGE_KEY, `xor:${xorObfuscate(trimmed, deviceKey)}`);
  }

  async getKey(): Promise<string | null> {
    const raw = this.storage.getItem(GEMINI_KEY_STORAGE_KEY);
    if (!raw) return null;
    const deviceKey = this.storage.getItem(GEMINI_DEVICE_KEY_STORAGE_KEY);
    if (!deviceKey) return null;
    if (raw.startsWith("aes:")) {
      const aes = await importAesKey(deviceKey);
      if (!aes) return null;
      try {
        const combined = b64decode(raw.slice(4));
        const iv = combined.slice(0, 12);
        const cipher = combined.slice(12);
        const plain = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, aes, cipher);
        return new TextDecoder().decode(plain);
      } catch {
        return null;
      }
    }
    if (raw.startsWith("xor:")) {
      try {
        return xorReveal(raw.slice(4), deviceKey);
      } catch {
        return null;
      }
    }
    return null;
  }

  async hasKey(): Promise<boolean> {
    return (await this.getKey()) !== null;
  }

  clearKey(): void {
    this.storage.removeItem(GEMINI_KEY_STORAGE_KEY);
  }

  /** For tests only: an in-memory storage. */
  static memoryStorage(): KeyStorage {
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
}

/** Browser default: localStorage-backed store. */
export function browserKeyStore(): GeminiKeyStore {
  const storage: KeyStorage = {
    getItem: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    setItem: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        // Storage unavailable — key will not persist.
      }
    },
    removeItem: (k) => {
      try {
        localStorage.removeItem(k);
      } catch {
        // Ignore.
      }
    },
  };
  return new GeminiKeyStore(storage);
}
