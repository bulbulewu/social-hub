// Media public-URL contract (bug 2026-12-01): the Composer stores the
// Supabase Storage public URL on each uploaded media item, and the
// scheduler Worker fetches the video bytes from that URL. This pins
// the exact URL shape `getPublicUrl` produces, so the web app and the
// Worker can never drift apart. Pure string building — no network.
import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";

describe("media public URL", () => {
  it("getPublicUrl builds the same URL the Worker reconstructs from a storagePath", () => {
    const supabase = createClient("https://test.supabase.co", "anon-key");
    const path = "media_1_clip.mp4";
    const { data } = supabase.storage.from("media").getPublicUrl(path);
    expect(data.publicUrl).toBe(
      "https://test.supabase.co/storage/v1/object/public/media/media_1_clip.mp4",
    );
  });
});
