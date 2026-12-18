// Updates page helpers — B4: the latest release must show its download
// buttons even when the app is up to date.
import { describe, expect, it } from "vitest";
import { downloadButtons } from "./Updates";
import { bn } from "../i18n/bn";
import versionJson from "../../public/release/version.json";
import changelogJson from "../../public/release/changelog.json";

describe("downloadButtons (B4)", () => {
  it("returns one labelled button per platform asset for the latest release", () => {
    const latest = versionJson.releases[0];
    expect(latest?.version).toBe("0.5.1");
    const buttons = downloadButtons(latest as never, bn);
    expect(buttons.map((b) => b.label)).toEqual([
      bn.updates.downloadWindows,
      bn.updates.downloadMacos,
      bn.updates.downloadLinux,
      bn.updates.downloadLinuxAppImage,
      bn.updates.downloadAndroid,
      bn.updates.downloadExtension,
    ]);
    expect(buttons[0]?.href).toContain("Social.Hub_0.5.1_x64_en-US.msi");
    expect(buttons[4]?.href).toBe("https://shop.bulbulhub.com/download/social-hub.apk");
  });

  it("returns no buttons for a release with no download map (0.2.0)", () => {
    const v020 = versionJson.releases.find((r) => r.version === "0.2.0");
    expect(v020).toBeDefined();
    expect(downloadButtons(v020 as never, bn)).toEqual([]);
    const v020Changelog = changelogJson.releases.find((r) => r.version === "0.2.0");
    expect(downloadButtons(v020Changelog as never, bn)).toEqual([]);
  });

  it("the changelog copy agrees with version.json on the latest release", () => {
    expect(changelogJson.releases[0]?.version).toBe(versionJson.releases[0]?.version);
    expect(downloadButtons(changelogJson.releases[0] as never, bn).length).toBeGreaterThan(0);
  });
});
