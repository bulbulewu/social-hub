// Encrypted local key store for stock-photo API keys (Unsplash /
// Pexels). Same design as the Gemini keystore in packages/ai: AES-GCM
// under a random per-device key in the same storage, XOR fallback when
// WebCrypto is unavailable, keys never leave this browser and never
// go to a Social Hub server. This is obfuscation against casual
// inspection, not protection against full browser-profile access.
import type { KeyValueStorage } from "./brandkit.js";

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

const DEVICE_KEY = "sh_media_device_key_v1";

async function getOrCreateDeviceKey(storage: KeyValueStorage): Promise<string> {
  let key = storage.getItem(DEVICE_KEY);
  if (!key) {
    const bytes = new Uint8Array(32);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    key = b64encode(bytes);
    storage.setItem(DEVICE_KEY, key);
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

/** One encrypted key entry (e.g. `sh_stock_key_unsplash_v1`). */
export class EncryptedKeyStore {
  private storage: KeyValueStorage;
  private storageKey: string;

  constructor(storage: KeyValueStorage, storageKey: string) {
    this.storage = storage;
    this.storageKey = storageKey;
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
      this.storage.setItem(this.storageKey, `aes:${b64encode(combined)}`);
      return;
    }
    this.storage.setItem(this.storageKey, `xor:${xorObfuscate(trimmed, deviceKey)}`);
  }

  async getKey(): Promise<string | null> {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return null;
    const deviceKey = this.storage.getItem(DEVICE_KEY);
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
    this.storage.removeItem(this.storageKey);
  }
}
