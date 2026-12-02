// Media library store tests (AI image generation). Storage is an
// in-memory stand-in for localStorage; no network, no real images.
import { describe, expect, it } from "vitest";
import {
  dataUrlByteSize,
  loadLibraryImages,
  MAX_LIBRARY_IMAGES,
  removeLibraryImage,
  saveLibraryImage,
  type LibraryImage,
  type StorageLike,
} from "./mediaLibrary";

function memoryStorage(): StorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };
}

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function newImage(prompt: string): Parameters<typeof saveLibraryImage>[2] {
  return {
    name: prompt,
    prompt,
    aspectRatio: "1:1",
    mimeType: "image/png",
    dataUrl: PNG_1PX,
  };
}

describe("dataUrlByteSize", () => {
  it("decodes the base64 length (1px PNG is 70 bytes)", () => {
    expect(dataUrlByteSize(PNG_1PX)).toBe(70);
  });

  it("returns 0 for an empty data URL", () => {
    expect(dataUrlByteSize("data:image/png;base64,")).toBe(0);
  });
});

describe("media library", () => {
  it("starts empty and round-trips a saved image", () => {
    const store = memoryStorage();
    expect(loadLibraryImages(store, "ws1")).toEqual([]);
    const list = saveLibraryImage(store, "ws1", newImage("a tea stall"));
    expect(list).toHaveLength(1);
    const [item] = list as [LibraryImage];
    expect(item.prompt).toBe("a tea stall");
    expect(item.source).toBe("gemini");
    expect(item.dataUrl).toBe(PNG_1PX);
    expect(loadLibraryImages(store, "ws1")).toHaveLength(1);
  });

  it("is scoped per workspace", () => {
    const store = memoryStorage();
    saveLibraryImage(store, "ws1", newImage("one"));
    saveLibraryImage(store, "ws2", newImage("two"));
    expect(loadLibraryImages(store, "ws1")).toHaveLength(1);
    expect(loadLibraryImages(store, "ws1")[0]?.prompt).toBe("one");
    expect(loadLibraryImages(store, "ws2")[0]?.prompt).toBe("two");
  });

  it("drops the oldest image past the cap", () => {
    const store = memoryStorage();
    let list: LibraryImage[] = [];
    for (let i = 0; i < MAX_LIBRARY_IMAGES + 2; i++) {
      list = saveLibraryImage(store, "ws1", newImage(`image ${i}`));
    }
    expect(list).toHaveLength(MAX_LIBRARY_IMAGES);
    expect(list[0]?.prompt).toBe("image 2");
    expect(list[list.length - 1]?.prompt).toBe(`image ${MAX_LIBRARY_IMAGES + 1}`);
  });

  it("removes one image and keeps the rest", () => {
    const store = memoryStorage();
    const list = saveLibraryImage(store, "ws1", newImage("keep me"));
    saveLibraryImage(store, "ws1", newImage("drop me"));
    const after = removeLibraryImage(store, "ws1", list[0]?.id ?? "");
    expect(after).toHaveLength(1);
    expect(after[0]?.prompt).toBe("drop me");
  });

  it("ignores garbage rows instead of crashing", () => {
    const store = memoryStorage();
    store.setItem("sh_media_library_v1", JSON.stringify([{ nope: true }, "x", null]));
    expect(loadLibraryImages(store, "ws1")).toEqual([]);
  });
});
