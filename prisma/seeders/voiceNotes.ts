import { PrismaClient } from "@prisma/client";
import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import S3Util from "../../src/utils/s3.util";
import { readSeedVoiceProvenance } from "../../src/utils/seed-voice-provenance.util";
import { seedAssetPath } from "./assetPath";

/**
 * Turns a folder of MP3s into reusable voice-note attachments for seeded chats.
 *
 * Drop files in `prisma/seed-assets/voice/`. Anything with an audio extension is
 * picked up; an empty or missing folder makes this a no-op, so the chat seeder
 * still runs normally without it.
 *
 * Each clip is probed for its real duration, has a real waveform extracted from
 * its audio, is uploaded to S3 once, and is recorded as a `File` row. Messages
 * then reference that row via `RoomMessage.voiceMessageId`.
 *
 * Uploads go to the bucket in AWS_S3_BUCKET_NAME under the `seed/voice/` prefix,
 * keyed by a hash of the file's contents — so re-running never re-uploads an
 * unchanged clip, and a changed clip lands on a new key instead of serving stale
 * bytes from a CDN cache.
 */

const VOICE_NAMESPACE = "7c2f5a91-3e8d-4b17-9a24-6d1f0e8c5b33";

/** Where to look for source audio, relative to the api package root. */
const ASSETS_DIR = seedAssetPath("voice");

const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".aac", ".wav", ".ogg"]);

/** Bars drawn by VoiceMessageBubble. Its own fallback array is 20 long. */
const WAVEFORM_BUCKETS = 32;

function uuidV5(name: string, namespace: string = VOICE_NAMESPACE): string {
  const nsHex = namespace.replace(/-/g, "");
  const nameBytes = new TextEncoder().encode(name);

  const input = new Uint8Array(16 + nameBytes.length);
  for (let i = 0; i < 16; i++) {
    input[i] = parseInt(nsHex.slice(i * 2, i * 2 + 2), 16);
  }
  input.set(nameBytes, 16);

  const digest = crypto.createHash("sha1").update(input).digest();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = digest[i];
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/**
 * Resolve the bundled ffmpeg/ffprobe binaries.
 *
 * `ffmpeg-static` and `ffprobe-static` are already dependencies (the audio-merge
 * worker uses them), so nothing has to be installed on the machine or on PATH —
 * which is just as well, because neither is on PATH here.
 */
function resolveBinaries(): { ffmpeg: string | null; ffprobe: string | null } {
  let ffmpeg: string | null = null;
  let ffprobe: string | null = null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("ffmpeg-static");
    ffmpeg = typeof mod === "string" ? mod : (mod?.default ?? null);
  } catch {
    ffmpeg = null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("ffprobe-static");
    ffprobe = typeof mod === "string" ? mod : (mod?.path ?? null);
  } catch {
    ffprobe = null;
  }

  return { ffmpeg, ffprobe };
}

/** Duration in seconds, or null when it can't be determined. */
function probeDuration(ffprobe: string | null, file: string): number | null {
  if (!ffprobe) return null;
  try {
    const out = execFileSync(
      ffprobe,
      ["-v", "quiet", "-print_format", "json", "-show_format", file],
      { maxBuffer: 1024 * 1024 },
    ).toString();
    const seconds = Number(JSON.parse(out)?.format?.duration);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    return null;
  }
}

/**
 * Extract a real waveform by decoding to mono 8kHz PCM and taking the RMS of
 * each bucket.
 *
 * RMS rather than peak: peak amplitude in a short bucket is dominated by
 * transients, which renders as a row of near-identical full-height bars. RMS
 * tracks perceived loudness and produces a shape that actually resembles the
 * speech in the clip.
 *
 * Values are normalised to 0..1 because VoiceMessageBubble multiplies each by
 * its 30px max bar height.
 */
function extractWaveform(ffmpeg: string | null, file: string): number[] | null {
  if (!ffmpeg) return null;
  try {
    const pcm = execFileSync(
      ffmpeg,
      [
        "-v",
        "quiet",
        "-i",
        file,
        "-ac",
        "1",
        "-ar",
        "8000",
        "-f",
        "s16le",
        "-",
      ],
      { maxBuffer: 256 * 1024 * 1024 },
    );

    const sampleCount = Math.floor(pcm.length / 2);
    if (sampleCount < WAVEFORM_BUCKETS) return null;

    const perBucket = Math.floor(sampleCount / WAVEFORM_BUCKETS);
    const buckets: number[] = [];

    for (let b = 0; b < WAVEFORM_BUCKETS; b++) {
      let sumSquares = 0;
      const start = b * perBucket;
      for (let i = 0; i < perBucket; i++) {
        const sample = pcm.readInt16LE((start + i) * 2) / 32768;
        sumSquares += sample * sample;
      }
      buckets.push(Math.sqrt(sumSquares / perBucket));
    }

    // Normalise against the loudest bucket so quiet recordings still fill the
    // widget instead of drawing as a flat line.
    const peak = Math.max(...buckets);
    if (peak <= 0) return null;

    return buckets.map(
      (v) => Math.round(Math.min(1, (v / peak) * 0.95 + 0.05) * 100) / 100,
    );
  } catch {
    return null;
  }
}

/** A pleasant fallback shape for when ffmpeg is unavailable. */
function syntheticWaveform(seed: string): number[] {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Taper the ends so it reads as an utterance rather than white noise.
  return Array.from({ length: WAVEFORM_BUCKETS }, (_, i) => {
    const envelope = Math.sin((Math.PI * (i + 0.5)) / WAVEFORM_BUCKETS);
    return (
      Math.round(Math.max(0.08, envelope * (0.45 + rand() * 0.55)) * 100) / 100
    );
  });
}

export type VoiceClip = {
  fileId: string;
  /** Seconds — the client multiplies by 1000 for display. */
  duration: number;
  label: string;
  /** True when the File carries an AI-generated `syntheticVoice` disclosure. */
  synthetic?: boolean;
};

const MIME_BY_EXT: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

/**
 * Ingest the assets folder and return clips ready to attach to messages.
 * Returns an empty array when there is nothing to ingest.
 */
export async function prepareVoiceClips(
  prisma: PrismaClient,
  assetsDir: string = ASSETS_DIR,
): Promise<VoiceClip[]> {
  const shown = path.relative(path.join(__dirname, "..", ".."), assetsDir);
  if (!fs.existsSync(assetsDir)) {
    console.log(
      `🔇 No voice assets folder — skipping voice notes. Drop MP3s in ${shown}/ to enable.`,
    );
    return [];
  }

  const files = fs
    .readdirSync(assetsDir)
    .filter((f) => AUDIO_EXTENSIONS.has(path.extname(f).toLowerCase()))
    .sort();

  if (files.length === 0) {
    console.log(`🔇 ${shown}/ is empty — skipping voice notes.`);
    return [];
  }

  const bins = resolveBinariesLogged();
  const clips: VoiceClip[] = [];

  for (const name of files) {
    const fullPath = path.join(assetsDir, name);
    const clip = await ingestClip(prisma, name, fs.readFileSync(fullPath), fullPath, bins);
    if (clip) clips.push(clip);
  }

  console.log(`🎤 Voice clips ready: ${clips.length}`);
  return clips;
}

/** An audio file that arrived in memory — e.g. a multipart upload. */
export type VoiceSource = {
  name: string;
  buffer: Buffer;
  /** Used for the extension when `name` has none. */
  mimetype?: string;
  /**
   * The `<clip>.json` sidecar written by `npm run voice:generate:seeds`. When
   * present, its AI-generated disclosure is stored on the File so the app shows
   * the "AI-generated" label on the bubble.
   */
  sidecar?: Buffer;
};

const EXT_BY_MIME: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mpeg3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/ogg": ".ogg",
};

/**
 * Same as `prepareVoiceClips`, but for audio held in memory rather than read
 * from `prisma/seed-assets/voice/`. This is what the admin seed endpoint uses:
 * the deployed server has no clips on disk (they are git-ignored), so they are
 * sent with the request instead.
 *
 * ffprobe/ffmpeg only read from a path, so each buffer is written to a temp
 * file for the duration of its probe.
 */
export async function prepareVoiceClipsFromBuffers(
  prisma: PrismaClient,
  sources: VoiceSource[],
): Promise<VoiceClip[]> {
  if (sources.length === 0) return [];

  const bins = resolveBinariesLogged();
  const clips: VoiceClip[] = [];

  for (const source of sources) {
    let name = path.basename(source.name || "clip");
    let ext = path.extname(name).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(ext)) {
      const fromMime = source.mimetype ? EXT_BY_MIME[source.mimetype] : undefined;
      if (!fromMime) {
        console.log(`   ⤫ ${name}: not an accepted audio type — skipped`);
        continue;
      }
      name = `${name}${fromMime}`;
      ext = fromMime;
    }

    const tmp = path.join(os.tmpdir(), `seed-voice-${crypto.randomUUID()}${ext}`);
    fs.writeFileSync(tmp, asBytes(source.buffer));
    // Same layout as on disk (`<audio>.json` beside the audio), so the one
    // provenance reader serves both paths.
    if (source.sidecar) fs.writeFileSync(`${tmp}.json`, asBytes(source.sidecar));
    try {
      const clip = await ingestClip(prisma, name, source.buffer, tmp, bins);
      if (clip) clips.push(clip);
    } finally {
      fs.rmSync(tmp, { force: true });
      fs.rmSync(`${tmp}.json`, { force: true });
    }
  }

  console.log(`🎤 Voice clips ready: ${clips.length}`);
  return clips;
}

/** Zero-copy view: @types/node's Buffer won't narrow to the fs/crypto input types. */
function asBytes(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/**
 * Voice clips this seeder (or an earlier run of it) already uploaded, read back
 * from the database — for reusing them without having the audio at hand.
 *
 * Only `seeded: true` files. Real users' voice messages are never returned:
 * reposting someone's own recording under a synthetic persona in another
 * community would put words in their mouth.
 */
export async function findSeededVoiceClips(
  prisma: PrismaClient,
): Promise<(VoiceClip & { fileUrl: string | null; transcript?: string })[]> {
  const files = await prisma.file.findMany({
    where: {
      deletedAt: null,
      fileUrl: { contains: VOICE_KEY_PREFIX },
      metaData: { path: ["seeded"], equals: true },
    },
    select: { id: true, filename: true, fileUrl: true, metaData: true },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  return files.map((f) => {
    const meta = (f.metaData ?? {}) as any;
    return {
      fileId: f.id,
      duration: Number(meta.duration) || 3,
      label: f.filename ?? f.id,
      synthetic: meta.syntheticVoice?.version === 1,
      fileUrl: f.fileUrl,
      transcript: meta.syntheticVoice?.transcript,
    };
  });
}

type Binaries = { ffmpeg: string | null; ffprobe: string | null };

function resolveBinariesLogged(): Binaries {
  const bins = resolveBinaries();
  if (!bins.ffprobe) {
    console.log("⚠️ ffprobe unavailable — falling back to estimated durations.");
  }
  if (!bins.ffmpeg) {
    console.log("⚠️ ffmpeg unavailable — falling back to synthetic waveforms.");
  }
  return bins;
}

/**
 * Probe, upload and record one clip. Returns null when the upload fails, so a
 * single bad file doesn't abort the rest.
 */
async function ingestClip(
  prisma: PrismaClient,
  name: string,
  buffer: Buffer,
  fullPath: string,
  { ffmpeg, ffprobe }: Binaries,
): Promise<VoiceClip | null> {
  const ext = path.extname(name).toLowerCase();

  // Content hash, not filename: renaming a clip shouldn't orphan its upload,
  // and editing one shouldn't quietly keep serving the old bytes.
  // Zero-copy view rather than the Buffer itself: @types/node types Buffer
  // with an ArrayBufferLike backing store that won't narrow to BinaryLike.
  const contentHash = crypto
    .createHash("sha256")
    .update(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength))
    .digest("hex")
    .slice(0, 16);

  const fileId = uuidV5(`voice:${contentHash}`);
  const key = `${VOICE_KEY_PREFIX}${contentHash}${ext}`;

  // Throws on a malformed sidecar: a generated clip must never go up unlabeled.
  const syntheticVoice = readSeedVoiceProvenance(fullPath);

  const existing = await prisma.file.findUnique({
    where: { id: fileId },
    select: { id: true, fileUrl: true, metaData: true },
  });

  if (existing?.fileUrl) {
    const meta = (existing.metaData ?? {}) as any;
    // An earlier run may have uploaded these bytes before the sidecar existed.
    if (syntheticVoice && meta.syntheticVoice?.version !== 1) {
      await prisma.file.update({
        where: { id: fileId },
        data: { metaData: { ...meta, syntheticVoice } },
      });
      console.log(`   ↻ ${name} (already uploaded — AI label added)`);
    } else {
      console.log(`   ↻ ${name} (already uploaded)`);
    }
    return {
      fileId: existing.id,
      duration: Number(meta.duration) || 3,
      label: name,
      synthetic: Boolean(syntheticVoice) || meta.syntheticVoice?.version === 1,
    };
  }

  const duration =
    probeDuration(ffprobe, fullPath) ??
    // ~128kbps is the usual case for voice-grade MP3; only used when ffprobe
    // is missing, purely so the bubble shows something sane.
    Math.max(1, Math.round(buffer.length / 16000));

  const waveform =
    extractWaveform(ffmpeg, fullPath) ?? syntheticWaveform(contentHash);

  let fileUrl: string;
  try {
    fileUrl = await S3Util.uploadFileWithKey(
      buffer,
      key,
      MIME_BY_EXT[ext] ?? "audio/mpeg",
    );
  } catch (err: any) {
    console.error(`   ✗ ${name}: upload failed — ${err?.message ?? err}`);
    return null;
  }

  const metaData = {
    duration,
    waveform,
    seeded: true,
    ...(syntheticVoice ? { syntheticVoice } : {}),
  };
  await prisma.file.upsert({
    where: { id: fileId },
    update: { fileUrl, metaData },
    create: { id: fileId, filename: name, fileUrl, metaData },
  });

  console.log(
    `   ✓ ${name} — ${duration.toFixed(1)}s, ${waveform.length} bars → ${key}` +
      (syntheticVoice ? " (AI-generated)" : ""),
  );
  return { fileId, duration, label: name, synthetic: Boolean(syntheticVoice) };
}

/** Prefix every seeded clip is uploaded under. Scopes both listing and deletion. */
export const VOICE_KEY_PREFIX = "seed/voice/";

/**
 * Remove seeded voice notes: the S3 objects *and* the File rows pointing at them.
 *
 * Scoped by the `seed/voice/` key prefix, so uploads from real users — which go
 * to `uploads/` — are never touched.
 *
 * Messages referencing a clip have their `voiceMessageId` cleared first: the
 * column is a foreign key, so deleting the File out from under them would fail,
 * and this has to work whether or not the chat purge runs alongside it.
 */
export async function purgeSeededVoiceNotes(prisma: PrismaClient) {
  const files = await prisma.file.findMany({
    where: { fileUrl: { contains: VOICE_KEY_PREFIX } },
    select: { id: true },
  });

  if (files.length === 0) {
    console.log("🔇 No seeded voice notes to purge.");
    return;
  }

  const ids = files.map((f) => f.id);

  const detached = await prisma.roomMessage.updateMany({
    where: { voiceMessageId: { in: ids } },
    data: { voiceMessageId: null },
  });

  // A match-room voice note has no text, so detaching would leave an empty
  // message nobody can read. Those go; any that also carry text are detached.
  const sportRemoved = await prisma.sportRoomMessage.deleteMany({
    where: { voiceMessageId: { in: ids }, content: null },
  });
  await prisma.sportRoomMessage.updateMany({
    where: { voiceMessageId: { in: ids } },
    data: { voiceMessageId: null },
  });
  if (sportRemoved.count) {
    console.log(`🗑️  Match-room voice notes removed: ${sportRemoved.count}`);
  }

  const removed = await prisma.file.deleteMany({ where: { id: { in: ids } } });

  let objects = 0;
  try {
    objects = await S3Util.deleteByPrefix(VOICE_KEY_PREFIX);
  } catch (err: any) {
    console.error(
      `⚠️ S3 cleanup failed (${err?.message ?? err}). DB rows are gone; objects under ${VOICE_KEY_PREFIX} may remain.`,
    );
  }

  console.log(
    `✅ Voice notes purged: ${removed.count} File rows, ${detached.count} messages detached, ${objects} S3 objects.`,
  );
}
