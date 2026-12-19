import { strict as assert } from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import axios from "axios";
import GeminiTtsSvc from "../src/services/gemini-tts.service";
import SyntheticVoiceSvc from "../src/services/synthetic-voice.service";
import FileRepo from "../src/repositories/file.repository";
import FileSvc from "../src/services/file.service";
import S3Util from "../src/utils/s3.util";
import { readSeedVoiceProvenance } from "../src/utils/seed-voice-provenance.util";
import { prepareVoiceClips } from "../prisma/seeders/voiceNotes";
const audio = require("../src/utils/synthetic-voice-audio.util");

const originals = new Map<any, Map<string, any>>();
function stub(target: any, name: string, implementation: any) {
  if (!originals.has(target)) originals.set(target, new Map());
  if (!originals.get(target)!.has(name))
    originals.get(target)!.set(name, target[name]);
  target[name] = implementation;
}
const environment = {
  key: process.env.GEMINI_API_KEY,
  model: process.env.GEMINI_TTS_MODEL,
  provider: process.env.SYNTHETIC_VOICE_PROVIDER,
};
const voice = {
  name: "fil-ph-assistant-1",
  displayName: "Digital Assistant 1",
  languageCodes: ["fil-PH"],
  ssmlGender: "FEMALE",
};
beforeEach(() => {
  GeminiTtsSvc.clearCache();
  process.env.SYNTHETIC_VOICE_PROVIDER = "google";
  delete process.env.GEMINI_TTS_MODEL;
});
afterEach(() => {
  for (const [target, methods] of originals)
    for (const [name, method] of methods) target[name] = method;
  originals.clear();
  GeminiTtsSvc.clearCache();
  for (const [key, value] of Object.entries({
    GEMINI_API_KEY: environment.key,
    GEMINI_TTS_MODEL: environment.model,
    SYNTHETIC_VOICE_PROVIDER: environment.provider,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Gemini speech provider", () => {
  it("paginates the public prebuilt catalog and caches the result", async () => {
    let calls = 0;
    stub(
      GeminiTtsSvc,
      "request",
      async (_method: string, _path: string, _data: unknown, params: any) => {
        calls++;
        assert.equal(params.type, "prebuilt");
        return params.page_token
          ? {
              voices: [
                {
                  id: voice.name,
                  type: "prebuilt",
                  language_code: "fil-PH",
                  display_name: voice.displayName,
                  gender: "female",
                },
              ],
            }
          : {
              voices: [
                {
                  id: "kore",
                  type: "prebuilt",
                  language_code: "en-US",
                  display_name: "Kore",
                },
                { id: "private", type: "prompted", language_code: "en-US" },
              ],
              next_page_token: "next",
            };
      },
    );
    const catalog = await GeminiTtsSvc.voices();
    assert.deepEqual(
      catalog.map((v) => v.name),
      [voice.name, "kore"],
    );
    assert.deepEqual(catalog[0], voice);
    await GeminiTtsSvc.voices();
    assert.equal(calls, 2);
  });
  it("coalesces simultaneous catalog requests", async () => {
    let calls = 0;
    stub(GeminiTtsSvc, "request", async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 3));
      return {
        voices: [{ id: "kore", type: "prebuilt", language_code: "en-US" }],
      };
    });
    await Promise.all([GeminiTtsSvc.voices(), GeminiTtsSvc.voices()]);
    assert.equal(calls, 1);
  });
  it("rejects looping catalog cursors", async () => {
    stub(GeminiTtsSvc, "request", async () => ({
      voices: [],
      next_page_token: "repeat",
    }));
    await assert.rejects(
      () => GeminiTtsSvc.voices(),
      (e: any) => e.statusCode === 503,
    );
  });
  it("sends the exact transcript separately from style and accepts WAV output", async () => {
    let submitted: any;
    const wave = Buffer.alloc(48);
    wave.write("RIFF");
    wave.write("WAVE", 8);
    stub(GeminiTtsSvc, "voices", async () => [voice]);
    stub(
      GeminiTtsSvc,
      "request",
      async (_method: string, _path: string, body: any) => {
        submitted = body;
        return {
          steps: [
            { content: [{ type: "audio", data: wave.toString("base64") }] },
          ],
        };
      },
    );
    const generated = await GeminiTtsSvc.synthesize(
      "  Ang ganda ng laro!  ",
      voice.name,
      "fil-PH",
    );
    assert.equal(generated.audio.toString("ascii", 0, 4), "RIFF");
    assert.equal(submitted.input[0].content[0].text, "Ang ganda ng laro!");
    assert.equal(
      submitted.generation_config.speech_config[0].voice,
      voice.name,
    );
    assert.equal(submitted.store, false);
  });
  it("refuses unsupported voice/language combinations before synthesis", async () => {
    stub(GeminiTtsSvc, "voices", async () => [voice]);
    await assert.rejects(
      () => GeminiTtsSvc.synthesize("Hello", voice.name, "en-US"),
      /supported voice/,
    );
  });
  it("rejects missing or non-audio provider content", async () => {
    stub(GeminiTtsSvc, "voices", async () => [voice]);
    for (const data of [
      {},
      {
        output_audio: {
          data: Buffer.from("not an audio clip").toString("base64"),
        },
      },
    ]) {
      stub(GeminiTtsSvc, "request", async () => data);
      await assert.rejects(
        () => GeminiTtsSvc.synthesize("Hello", voice.name, "fil-PH"),
        (e: any) => e.statusCode === 503,
      );
    }
  });
  it("requires credentials and sanitizes provider errors", async () => {
    delete process.env.GEMINI_API_KEY;
    await assert.rejects(
      () => GeminiTtsSvc.request("GET", "/voices"),
      /credentials/,
    );
    process.env.GEMINI_API_KEY = "test-gemini-secret";
    stub(axios, "request", async () => {
      throw new Error("test-gemini-secret private request body");
    });
    await assert.rejects(
      () => GeminiTtsSvc.request("GET", "/voices"),
      (e: any) =>
        e.statusCode === 503 &&
        !e.message.includes("test-gemini-secret") &&
        !e.message.includes("request body"),
    );
  });
  it("uses the existing background mixer and preserves Gemini disclosure", async () => {
    process.env.SYNTHETIC_VOICE_PROVIDER = "gemini";
    let mixed = false,
      metadata: any;
    stub(GeminiTtsSvc, "voices", async () => [voice]);
    stub(GeminiTtsSvc, "synthesize", async () => ({
      audio: Buffer.from("speech"),
      model: "gemini-3.8-flash-lite-tts",
    }));
    stub(FileRepo, "findFileById", async () => ({
      fileUrl: "https://cdn.test/recordings/member/noise.wav",
    }));
    stub(S3Util, "getFile", async () => Buffer.from("background"));
    stub(
      audio,
      "renderSyntheticVoice",
      async (
        speech: Buffer,
        background: Buffer,
        level: number,
        limit: number,
      ) => {
        assert.equal(speech.toString(), "speech");
        assert.equal(background.toString(), "background");
        assert.equal(level, 0.12);
        assert.equal(limit, 7);
        mixed = true;
        return { audio: Buffer.from("mix"), duration: 3, waveform: [0.1] };
      },
    );
    stub(
      FileSvc,
      "uploadFile",
      async (_audio: Buffer, _name: string, _type: string, meta: any) => {
        metadata = meta;
        return { id: "file", fileUrl: "https://cdn.test/mix.mp3" };
      },
    );
    stub(FileSvc, "signFileUrl", async (file: any) => file);
    const result = await SyntheticVoiceSvc.generate(
      {
        text: "Ang ganda!",
        voiceName: voice.name,
        languageCode: "fil-PH",
        ambienceFileId: "background",
        ambienceLevel: 0.12,
      },
      "member",
    );
    assert.equal(mixed, true);
    assert.equal(result.isSynthetic, true);
    assert.equal(metadata.syntheticVoice.provider, "gemini");
    assert.equal(metadata.syntheticVoice.generatedBy, "member");
    assert.equal(metadata.syntheticVoice.label, "AI-generated");
    assert.equal(metadata.syntheticVoice.ambienceLevel, 0.12);
  });
});

describe("seeded audio disclosure", () => {
  let directory: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "chumme-voice-provenance-"),
    );
  });
  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const marker = {
    version: 1,
    provider: "gemini",
    label: "AI-generated",
    voiceName: voice.name,
    languageCode: "fil-PH",
    ambienceLevel: 0.12,
  };
  it("reads the generated sidecar and gives it a seed-generator attribution", () => {
    const file = path.join(directory, "comment.mp3");
    fs.writeFileSync(
      `${file}.json`,
      JSON.stringify({ syntheticVoice: marker }),
    );
    assert.deepEqual(readSeedVoiceProvenance(file), {
      ...marker,
      generatedBy: "seed-generator",
    });
  });
  it("refuses broken disclosures rather than silently seeding unmarked audio", () => {
    const file = path.join(directory, "comment.mp3");
    for (const value of [
      "not JSON",
      JSON.stringify({ syntheticVoice: { provider: "gemini" } }),
    ]) {
      fs.writeFileSync(`${file}.json`, value);
      assert.throws(
        () => readSeedVoiceProvenance(file),
        /Invalid AI disclosure/,
      );
    }
  });
  it("does not invent an AI marker for a recording without a sidecar", () => {
    assert.equal(
      readSeedVoiceProvenance(path.join(directory, "recording.mp3")),
      null,
    );
  });
  it("adds disclosure to an already uploaded seed clip without reuploading it", async () => {
    const file = path.join(directory, "comment.mp3");
    fs.writeFileSync(file, Buffer.from("existing-audio"));
    fs.writeFileSync(
      `${file}.json`,
      JSON.stringify({ syntheticVoice: marker }),
    );
    let updated: any,
      uploads = 0;
    stub(S3Util, "uploadFileWithKey", async () => {
      uploads++;
    });
    const prisma = {
      file: {
        findUnique: async () => ({
          id: "seed",
          fileUrl: "https://cdn.test/seed/voice/audio.mp3",
          metaData: { duration: 4, waveform: [0.2] },
        }),
        update: async (query: any) => {
          updated = query.data.metaData;
        },
      },
    };
    const clips = await prepareVoiceClips(prisma as any, directory);
    assert.equal(clips.length, 1);
    assert.equal(uploads, 0);
    assert.equal(updated.syntheticVoice.label, "AI-generated");
    assert.equal(updated.syntheticVoice.provider, "gemini");
    assert.deepEqual(updated.waveform, [0.2]);
  });
  it("stores the disclosure with a newly uploaded seed clip", async () => {
    const file = path.join(directory, "comment.mp3");
    fs.writeFileSync(file, Buffer.from("new-audio"));
    fs.writeFileSync(
      `${file}.json`,
      JSON.stringify({ syntheticVoice: marker }),
    );
    stub(
      S3Util,
      "uploadFileWithKey",
      async (_audio: Buffer, key: string) => `https://cdn.test/${key}`,
    );
    let created: any;
    const prisma = {
      file: {
        findUnique: async () => null,
        upsert: async (query: any) => {
          created = query.create;
        },
      },
    };
    const clips = await prepareVoiceClips(prisma as any, directory);
    assert.equal(clips.length, 1);
    assert.match(created.fileUrl, /seed\/voice\//);
    assert.equal(created.metaData.syntheticVoice.label, "AI-generated");
    assert.equal(created.metaData.seeded, true);
  });
});
