// TTS voiceover tests (Phase 7): voice picking + speech timing.
import { describe, expect, it, vi } from "vitest";
import {
  pickVoice,
  estimateSpeechDurationSeconds,
  speakPreview,
  stopPreview,
  type SpeechSynthesisLike,
  type TtsVoice,
} from "../tts";

const voices: TtsVoice[] = [
  { name: "Google US English", lang: "en-US", isDefault: false },
  { name: "Bangla Voice", lang: "bn-BD", isDefault: false },
  { name: "System Default", lang: "en-GB", isDefault: true },
];

describe("pickVoice", () => {
  it("prefers an exact voice name, then exact lang, then family, then default", () => {
    expect(pickVoice(voices, { lang: "bn-BD" })?.name).toBe("Bangla Voice");
    expect(pickVoice(voices, { lang: "bn-IN" })?.name).toBe("Bangla Voice"); // family fallback
    expect(pickVoice(voices, { lang: "fr-FR" })?.name).toBe("System Default");
    expect(pickVoice(voices, { voiceName: "Google US English" })?.lang).toBe("en-US");
    expect(pickVoice(voices, { voiceName: "No Such Voice", lang: "en-US" })?.name).toBe("Google US English");
    expect(pickVoice([])).toBeNull();
  });
});

describe("estimateSpeechDurationSeconds", () => {
  it("150 words take 60s at 150 wpm", () => {
    const script = Array.from({ length: 150 }, () => "শব্দ").join(" ");
    expect(estimateSpeechDurationSeconds(script)).toBe(60);
    expect(estimateSpeechDurationSeconds("")).toBe(0);
  });
});

describe("speakPreview", () => {
  function fakeSynth(): SpeechSynthesisLike & { spoken: unknown[]; cancelled: number } {
    const s = {
      spoken: [] as unknown[],
      cancelled: 0,
      speaking: false,
      getVoices: () => voices,
      speak: (u: unknown) => {
        s.spoken.push(u);
      },
      cancel: () => {
        s.cancelled += 1;
      },
    };
    return s;
  }

  it("speaks with the picked voice and rate, returns the voice", () => {
    const synth = fakeSynth();
    const used = speakPreview("হ্যালো বিশ্ব", synth, { lang: "bn-BD", rate: 1.2 });
    expect(used?.name).toBe("Bangla Voice");
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0]).toMatchObject({ text: "হ্যালো বিশ্ব", lang: "bn-BD", rate: 1.2 });
  });

  it("returns null with no synth or empty script", () => {
    expect(speakPreview("hi", null)).toBeNull();
    expect(speakPreview("   ", fakeSynth())).toBeNull();
  });

  it("stopPreview cancels without throwing", () => {
    const synth = fakeSynth();
    const cancel = vi.spyOn(synth, "cancel");
    stopPreview(synth);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(() => stopPreview(null)).not.toThrow();
  });
});
