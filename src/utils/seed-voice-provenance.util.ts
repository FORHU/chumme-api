import fs from "fs";
import path from "path";

/** Generated audio carries a neighboring `<audio filename>.json` disclosure. */
export function readSeedVoiceProvenance(audioPath: string) {
  const sidecar = `${audioPath}.json`;
  if (!fs.existsSync(sidecar)) return null;
  try {
    if (fs.statSync(sidecar).size > 32 * 1024) throw new Error();
    const marker = JSON.parse(fs.readFileSync(sidecar, "utf8"))?.syntheticVoice;
    if (
      !marker ||
      marker.label !== "AI-generated" ||
      typeof marker.provider !== "string" ||
      !marker.provider ||
      marker.provider.length > 64
    )
      throw new Error();
    const result: Record<string, string | number> = {
      version: 1,
      label: "AI-generated",
      provider: marker.provider,
      generatedBy: "seed-generator",
    };
    for (const key of [
      "model",
      "voiceName",
      "languageCode",
      "transcript",
      "generatedAt",
      "ambienceSource",
    ]) {
      if (marker[key] === undefined) continue;
      if (typeof marker[key] !== "string" || marker[key].length > 1000)
        throw new Error();
      result[key] = marker[key];
    }
    if (marker.ambienceLevel !== undefined) {
      if (
        typeof marker.ambienceLevel !== "number" ||
        !Number.isFinite(marker.ambienceLevel) ||
        marker.ambienceLevel < 0 ||
        marker.ambienceLevel > 0.3
      )
        throw new Error();
      result.ambienceLevel = marker.ambienceLevel;
    }
    return result;
  } catch {
    throw new Error(
      `Invalid AI disclosure sidecar for ${path.basename(audioPath)}. Fix it before seeding.`,
    );
  }
}
