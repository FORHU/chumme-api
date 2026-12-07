import "dotenv/config";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import GeminiTtsSvc from "../src/services/gemini-tts.service";
import { renderSyntheticVoice } from "../src/utils/synthetic-voice-audio.util";

interface Entry {
  id: string;
  text: string;
  voiceName: string;
  languageCode: string;
  ambiencePath?: string;
  ambienceLevel?: number;
}

function argument(name: string) {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

async function main() {
  const manifest = argument("--manifest"),
    output = argument("--output");
  if (!manifest || !output)
    throw new Error(
      "Usage: npm run voice:generate:seeds -- --manifest <scripts.json> --output <folder>",
    );
  const manifestPath = path.resolve(manifest);
  if (fs.statSync(manifestPath).size > 256 * 1024)
    throw new Error("Use a manifest smaller than 256 KB");
  const entries: Entry[] = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(entries) || !entries.length || entries.length > 100)
    throw new Error("Use 1–100 explicitly listed comments per batch");
  const seen = new Set<string>();
  const voices = await GeminiTtsSvc.voices();
  const model = GeminiTtsSvc.model();
  // Validate the entire batch before making any paid speech requests.
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(entry.id) ||
      seen.has(entry.id)
    )
      throw new Error(
        "Use unique lowercase comment IDs containing letters, digits, underscores, or hyphens",
      );
    seen.add(entry.id);
    if (
      typeof entry.text !== "string" ||
      !entry.text.trim() ||
      entry.text.length > 400
    )
      throw new Error(`${entry.id}: use 1–400 characters of speech`);
    if (
      !voices.some(
        (voice) =>
          voice.name === entry.voiceName &&
          voice.languageCodes.includes(entry.languageCode),
      )
    )
      throw new Error(`${entry.id}: choose a supported voice and language`);
    if (
      entry.ambienceLevel !== undefined &&
      (typeof entry.ambienceLevel !== "number" ||
        !Number.isFinite(entry.ambienceLevel) ||
        entry.ambienceLevel < 0 ||
        entry.ambienceLevel > 0.3)
    )
      throw new Error(`${entry.id}: ambience level must be 0–0.3`);
    if (entry.ambiencePath) {
      if (typeof entry.ambiencePath !== "string")
        throw new Error(`${entry.id}: invalid ambience path`);
      const size = fs.statSync(
        path.resolve(path.dirname(manifestPath), entry.ambiencePath),
      ).size;
      if (size < 1 || size > 10 * 1024 * 1024)
        throw new Error(`${entry.id}: use background audio up to 10 MB`);
    }
  }
  const folder = path.resolve(output);
  fs.mkdirSync(folder, { recursive: true });
  for (const entry of entries) {
    const background = entry.ambiencePath
      ? fs.readFileSync(
          path.resolve(path.dirname(manifestPath), entry.ambiencePath),
        )
      : undefined;
    const fingerprint = crypto
      .createHash("sha256")
      .update(JSON.stringify({ ...entry, model }))
      .update(background || Buffer.alloc(0))
      .digest("hex");
    const file = path.join(folder, `${entry.id}.mp3`),
      sidecar = `${file}.json`;
    if (
      fs.existsSync(file) &&
      fs.existsSync(sidecar) &&
      JSON.parse(fs.readFileSync(sidecar, "utf8")).fingerprint === fingerprint
    ) {
      process.stdout.write(`${entry.id}: already generated\n`);
      continue;
    }
    const speech = await GeminiTtsSvc.synthesize(
      entry.text,
      entry.voiceName,
      entry.languageCode,
    );
    const rendered = await renderSyntheticVoice(
      speech.audio,
      background,
      entry.ambienceLevel ?? 0.12,
      7,
    );
    const syntheticVoice = {
      version: 1,
      label: "AI-generated",
      provider: "gemini",
      model,
      voiceName: entry.voiceName,
      languageCode: entry.languageCode,
      transcript: entry.text.trim(),
      generatedAt: new Date().toISOString(),
      ...(entry.ambiencePath
        ? {
            ambienceSource: path.basename(entry.ambiencePath),
            ambienceLevel: entry.ambienceLevel ?? 0.12,
          }
        : {}),
    };
    fs.writeFileSync(`${file}.tmp`, rendered.audio);
    fs.writeFileSync(
      `${sidecar}.tmp`,
      JSON.stringify(
        {
          fingerprint,
          duration: rendered.duration,
          waveform: rendered.waveform,
          syntheticVoice,
        },
        null,
        2,
      ),
    );
    fs.renameSync(`${file}.tmp`, file);
    fs.renameSync(`${sidecar}.tmp`, sidecar);
    process.stdout.write(
      `${entry.id}: ${rendered.duration.toFixed(2)}s, labeled AI-generated\n`,
    );
  }
  process.stdout.write(
    "Local audio generation complete. No database rows or storage objects were created.\n",
  );
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Voice generation failed"}\n`,
  );
  process.exitCode = 1;
});
