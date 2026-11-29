// Headless FFmpeg.wasm export test (Phase 7) — GATED.
// Run ONLY with SH_HEADLESS_EXPORT=1, e.g.:
//   SH_HEADLESS_EXPORT=1 pnpm --filter @social-hub/media test -- headless-export
// It downloads the ~30 MB single-threaded core from the jsDelivr CDN
// and renders a real 3-second 720x1280 MP4 from a generated solid
// PNG + ASS captions. It is skipped in the normal suite so `pnpm
// test` stays fast and offline-safe.
//
// HEADLESS STATUS (2026-11-28, recorded honestly — see
// docs/PROGRESS.md Phase 7): FFmpeg.wasm CANNOT run headlessly in
// this VM. Attempt 1 — direct vitest/Node run: @ffmpeg/ffmpeg
// 0.12.15's Node entry is a stub that throws "ffmpeg.wasm does not
// support nodejs". Attempt 2 — bypassing the stub by importing the
// browser ESM build with a worker_threads Worker shim
// (globalThis.Worker = Worker, classWorkerURL shim forwarding
// parentPort): the load handshake hung with no reply for the full
// 170 s timeout ("loading core from local files..." then silence).
// So this test is EXPECTED TO FAIL in Node; the real verification
// is a browser check (open Video Studio → Export in Chrome/Firefox).
import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { buildSlideshowExportArgs, FFMPEG_OUTPUT_FILE } from "../ffmpeg";

const RUN = process.env.SH_HEADLESS_EXPORT === "1";

function crc32(buf: Buffer): number {
  let table = (crc32 as unknown as { table?: number[] }).table;
  if (!table) {
    table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    (crc32 as unknown as { table: number[] }).table = table;
  }
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] as number ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Minimal solid-colour PNG encoder (no canvas needed). */
function solidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r;
    row[1 + x * 3 + 1] = g;
    row[1 + x * 3 + 2] = b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return new Uint8Array(png);
}

describe.skipIf(!RUN)("headless FFmpeg.wasm export", () => {
  it(
    "exports a real 3s 720x1280 MP4 with burned-in captions",
    async () => {
      const { FFmpeg } = await import("@ffmpeg/ffmpeg");
      const { toBlobURL } = await import("@ffmpeg/util");
      const ffmpeg = new FFmpeg();
      await ffmpeg.load({
        coreURL: await toBlobURL(
          "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.9/dist/esm/ffmpeg-core.js",
          "text/javascript",
        ),
        wasmURL: await toBlobURL(
          "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.9/dist/esm/ffmpeg-core.wasm",
          "application/wasm",
        ),
      });
      await ffmpeg.writeFile("slide-0.png", solidPng(720, 1280, 30, 58, 138));
      await ffmpeg.writeFile(
        "captions.ass",
        [
          "[Script Info]",
          "ScriptType: v4.00+",
          "PlayResX: 720",
          "PlayResY: 1280",
          "",
          "[V4+ Styles]",
          "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
          "Style: Default,sans-serif,48,&H00FFFFFF,&H000000FF,&H80000000,&H80000000,1,0,0,0,100,100,0,0,1,2,0,2,20,20,60,1",
          "",
          "[Events]",
          "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
          "Dialogue: 0,0:00:00.00,0:00:02.50,Default,,0,0,0,,Hello world",
          "",
        ].join("\n"),
      );
      const args = buildSlideshowExportArgs({
        width: 720,
        height: 1280,
        slides: [{ file: "slide-0.png", durationSeconds: 3 }],
        captionsFile: "captions.ass",
      });
      await ffmpeg.exec(args);
      const data = await ffmpeg.readFile(FFMPEG_OUTPUT_FILE);
      const bytes = data as Uint8Array;
      expect(bytes.length).toBeGreaterThan(1000);
      // MP4 ftyp box near the start of the file.
      expect(Buffer.from(bytes.subarray(0, 32)).toString("latin1")).toContain("ftyp");
    },
    180_000,
  );
});
