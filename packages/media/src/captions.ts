// Auto-captions (Phase 7).
// No free, keyless, on-device speech-to-text is bundled with this
// app, so captions are generated from the voiceover script with
// ESTIMATED timing: words are spread evenly at a speaking rate of
// ~150 words per minute (adjustable). Every caption the UI shows from
// this module is labelled "estimated" — it is never presented as
// measured speech timing. When a real speech-to-text becomes
// available (user's key, or an on-device model), it should replace
// `estimateCaptions` with measured word timings in the same
// `CaptionCue[]` shape.

export interface CaptionCue {
  /** Cue index, starting at 0. */
  index: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
  /** Always "estimated" from this module — see the header note. */
  timing: "estimated";
}

export interface CaptionOptions {
  /** Words per minute to spread the script over. Default 150. */
  wordsPerMinute?: number;
  /** Max words per caption line. Default 6. */
  maxWordsPerCue?: number;
  /** Total video length; words past this are dropped. Required. */
  durationSeconds: number;
  /** Earliest time a caption may start (seconds). Default 0. */
  startOffsetSeconds?: number;
}

export const DEFAULT_WORDS_PER_MINUTE = 150;
export const DEFAULT_MAX_WORDS_PER_CUE = 6;

/** Split a script into words (whitespace split, punctuation kept). */
export function splitScriptWords(script: string): string[] {
  return script
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

/**
 * Build caption cues from a script with estimated timing. Words are
 * grouped into cues of up to `maxWordsPerCue` words; each word takes
 * 60 / wordsPerMinute seconds. Cues that would end after
 * `durationSeconds` are cut off (the last cue is clamped to the end).
 * Returns an empty array for an empty script.
 */
export function estimateCaptions(script: string, opts: CaptionOptions): CaptionCue[] {
  const wpm = opts.wordsPerMinute ?? DEFAULT_WORDS_PER_MINUTE;
  const maxWords = opts.maxWordsPerCue ?? DEFAULT_MAX_WORDS_PER_CUE;
  const startOffset = opts.startOffsetSeconds ?? 0;
  if (wpm <= 0 || maxWords <= 0 || opts.durationSeconds <= 0) return [];
  const words = splitScriptWords(script);
  if (words.length === 0) return [];
  const secondsPerWord = 60 / wpm;
  const cues: CaptionCue[] = [];
  for (let i = 0; i < words.length; i += maxWords) {
    const chunk = words.slice(i, i + maxWords);
    const start = startOffset + i * secondsPerWord;
    if (start >= opts.durationSeconds) break;
    const end = Math.min(start + chunk.length * secondsPerWord, opts.durationSeconds);
    cues.push({ index: cues.length, startSeconds: round3(start), endSeconds: round3(end), text: chunk.join(" "), timing: "estimated" });
  }
  return cues;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Format seconds as SRT time "HH:MM:SS,mmm". */
export function formatSrtTime(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const s = Math.floor(totalMs / 1000) % 60;
  const m = Math.floor(totalMs / 60000) % 60;
  const h = Math.floor(totalMs / 3600000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

/** Format seconds as ASS time "H:MM:SS.cc" (centiseconds). */
export function formatAssTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const cs = totalCs % 100;
  const s = Math.floor(totalCs / 100) % 60;
  const m = Math.floor(totalCs / 6000) % 60;
  const h = Math.floor(totalCs / 360000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

/** Build an .srt subtitle file from cues. */
export function buildSrt(cues: CaptionCue[]): string {
  return cues
    .map((c) => `${c.index + 1}\n${formatSrtTime(c.startSeconds)} --> ${formatSrtTime(c.endSeconds)}\n${c.text}\n`)
    .join("\n");
}

/**
 * Build an .ass subtitle file (libass via FFmpeg's `subtitles` /
 * `ass` filter). ASS is used for the export because it carries the
 * font size, colours and bottom-centre placement; SRT carries none.
 * Font size is scaled to the export height (base: 48 px at 1280 px
 * height). Colours are ASS &HBBGGRR.
 */
export function buildAss(cues: CaptionCue[], videoHeight: number): string {
  const fontSize = Math.max(20, Math.round((48 * videoHeight) / 1280));
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 720",
    "PlayResY: 1280",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,Noto Sans Bengali,${fontSize},&H00FFFFFF,&H000000FF,&H80000000,&H80000000,1,0,0,0,100,100,0,0,1,2,0,2,20,20,60,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const events = cues.map(
    (c) => `Dialogue: 0,${formatAssTime(c.startSeconds)},${formatAssTime(c.endSeconds)},Default,,0,0,0,,${escapeAssText(c.text)}`,
  );
  return [...header, ...events, ""].join("\n");
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}").replace(/\n/g, "\\N");
}
