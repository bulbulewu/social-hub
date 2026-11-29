// Text-to-speech voiceover (Phase 7).
// Voiceover uses the browser / OS voices first
// (`window.speechSynthesis`) — free, no key, no server. A key-based
// cloud TTS (e.g. Gemini TTS) is a later option; nothing here calls
// one. Two honest limits, recorded for the UI:
//   1. speechSynthesis audio cannot be captured into a file — the
//      preview plays through the speakers only. The exported MP4
//      gets a voiceover only when the user uploads/records an audio
//      file (see `voiceoverFileName` on the timeline).
//   2. Voice availability depends on the OS/browser; `pickVoice`
//      prefers an exact language match, then the same language
//      family, then the default voice — and reports when none match.
import { DEFAULT_WORDS_PER_MINUTE, splitScriptWords } from "./captions.js";

export interface TtsVoice {
  name: string;
  lang: string;
  /** True when this is the browser/OS default voice. */
  isDefault: boolean;
}

/** Minimal speech-synthesis shape (injected so tests can fake it). */
export interface SpeechSynthesisLike {
  getVoices(): TtsVoice[];
  speak(utterance: { text: string; lang: string; rate: number; voice: TtsVoice | null }): void;
  cancel(): void;
  readonly speaking: boolean;
}

export interface VoiceoverOptions {
  /** BCP 47 tag, e.g. "bn-BD" or "en-US". Default "bn-BD". */
  lang?: string;
  /** Preferred voice name (exact match wins). */
  voiceName?: string;
  /** Speech rate 0.5–2. Default 1. */
  rate?: number;
}

/**
 * Pick the best voice for a language: exact voice name first, then
 * exact lang, then same language family ("bn" for "bn-BD"), then the
 * default voice, then the first voice. Returns null when there are
 * no voices at all.
 */
export function pickVoice(voices: TtsVoice[], opts: VoiceoverOptions = {}): TtsVoice | null {
  if (voices.length === 0) return null;
  if (opts.voiceName) {
    const named = voices.find((v) => v.name === opts.voiceName);
    if (named) return named;
  }
  const lang = (opts.lang ?? "bn-BD").toLowerCase();
  const exact = voices.find((v) => v.lang.toLowerCase() === lang);
  if (exact) return exact;
  const family = lang.split("-")[0];
  const familial = voices.find((v) => v.lang.toLowerCase().startsWith(family));
  if (familial) return familial;
  const def = voices.find((v) => v.isDefault);
  return def ?? voices[0] ?? null;
}

/** Estimated spoken length of a script at a speaking rate (seconds). */
export function estimateSpeechDurationSeconds(script: string, wordsPerMinute = DEFAULT_WORDS_PER_MINUTE): number {
  const words = splitScriptWords(script).length;
  if (words === 0) return 0;
  return Math.round(((words / wordsPerMinute) * 60) * 10) / 10;
}

/** List the voices the browser/OS currently offers (empty until
 *  voices load — callers should re-check on `voiceschanged`). */
export function listBrowserVoices(synth: SpeechSynthesisLike | null | undefined): TtsVoice[] {
  if (!synth) return [];
  try {
    return synth.getVoices();
  } catch {
    return [];
  }
}

/** Play a voiceover preview through the speakers. Returns the voice
 *  used, or null when speech synthesis is unavailable. */
export function speakPreview(
  script: string,
  synth: SpeechSynthesisLike | null | undefined,
  opts: VoiceoverOptions = {},
): TtsVoice | null {
  if (!synth || !script.trim()) return null;
  const voice = pickVoice(synth.getVoices(), opts);
  try {
    synth.cancel();
    synth.speak({
      text: script,
      lang: opts.lang ?? "bn-BD",
      rate: Math.min(2, Math.max(0.5, opts.rate ?? 1)),
      voice,
    });
  } catch {
    return null;
  }
  return voice;
}

export function stopPreview(synth: SpeechSynthesisLike | null | undefined): void {
  try {
    synth?.cancel();
  } catch {
    // Ignore — stopping a preview must never throw.
  }
}
