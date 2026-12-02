import { expect } from "chai";
import { afterEach, beforeEach, describe, it } from "mocha";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { UserRole } from "@prisma/client";
import router from "../src/routes/synthetic-voice.route";
import UserRepo from "../src/repositories/user.repository";
import FileRepo from "../src/repositories/file.repository";
import FileSvc from "../src/services/file.service";
import SyntheticVoiceSvc from "../src/services/synthetic-voice.service";
import S3Util from "../src/utils/s3.util";
import { renderSyntheticVoice } from "../src/utils/synthetic-voice-audio.util";

const audio = require("../src/utils/synthetic-voice-audio.util") as {
  renderSyntheticVoice: typeof renderSyntheticVoice;
};
const voice = {
  name: "en-US-Neural2-A",
  languageCodes: ["en-US"],
  ssmlGender: "MALE",
};
const input = {
  text: "What a goal!",
  voiceName: voice.name,
  languageCode: "en-US",
};
const generated = {
  fileId: "preview",
  audioUrl: "https://example.test/preview.mp3",
  duration: 2,
  waveform: [0.2, 0.4],
  isSynthetic: true,
  label: "AI-generated",
};

describe("synthetic voice authenticated routes", () => {
  const originalUser = UserRepo.findUserForAuth;
  const originalVoices = SyntheticVoiceSvc.voices;
  const originalGenerate = SyntheticVoiceSvc.generate;
  let role: UserRole = UserRole.ADMIN;
  let durationLimit: number | undefined;
  const app = express().use(express.json()).use("/synthetic-voice", router);
  const token = jwt.sign({ userId: "staff" }, process.env.ACCESS_TOKEN_SECRET!);

  beforeEach(() => {
    role = UserRole.ADMIN;
    UserRepo.findUserForAuth = async () =>
      ({ id: `staff-${role}`, role, isDeleted: false }) as any;
    SyntheticVoiceSvc.voices = async () => [voice];
    SyntheticVoiceSvc.generate = async (_input, _id, limit) => {
      durationLimit = limit;
      return generated;
    };
  });
  afterEach(() => {
    UserRepo.findUserForAuth = originalUser;
    SyntheticVoiceSvc.voices = originalVoices;
    SyntheticVoiceSvc.generate = originalGenerate;
  });

  it("requires authentication", async () => {
    await request(app).get("/synthetic-voice/voices").expect(401);
    await request(app)
      .post("/synthetic-voice/generate")
      .send(input)
      .expect(401);
  });
  it("lets signed-in members list voices and generate labeled comments within seven seconds", async () => {
    role = UserRole.USER;
    await request(app)
      .get("/synthetic-voice/voices")
      .auth(token, { type: "bearer" })
      .expect(200);
    await request(app)
      .post("/synthetic-voice/generate")
      .auth(token, { type: "bearer" })
      .send(input)
      .expect(201);
    expect(durationLimit).to.equal(7);
  });
  it("lists voices and creates a labeled preview for staff", async () => {
    const voices = await request(app)
      .get("/synthetic-voice/voices")
      .auth(token, { type: "bearer" })
      .expect(200);
    expect(voices.body.voices).to.deep.equal([voice]);
    const preview = await request(app)
      .post("/synthetic-voice/generate")
      .auth(token, { type: "bearer" })
      .send(input)
      .expect(201);
    expect(preview.body).to.deep.equal(generated);
    expect(durationLimit).to.equal(30);
  });
  it("rejects empty text, overly long text, and invalid ambience levels", async () => {
    for (const invalid of [
      { text: " " },
      { text: "a".repeat(401) },
      { ambienceLevel: 1 },
      { ambienceFileId: "bad" },
    ]) {
      await request(app)
        .post("/synthetic-voice/generate")
        .auth(token, { type: "bearer" })
        .send({ ...input, ...invalid })
        .expect(400);
    }
  });
  it("does not leak provider errors or credentials", async () => {
    SyntheticVoiceSvc.generate = async () => {
      throw new Error("secret-provider-key");
    };
    const response = await request(app)
      .post("/synthetic-voice/generate")
      .auth(token, { type: "bearer" })
      .send(input)
      .expect(500);
    expect(response.text).not.to.include("secret-provider-key");
  });
});

describe("synthetic voice generation", () => {
  const original = {
    voices: SyntheticVoiceSvc.voices,
    request: SyntheticVoiceSvc.request,
    findFile: FileRepo.findFileById,
    getFile: S3Util.getFile,
    render: audio.renderSyntheticVoice,
    upload: FileSvc.uploadFile,
    sign: FileSvc.signFileUrl,
  };
  let submitted: any;
  let uploadedMeta: any;
  let readLimit: number | undefined;

  beforeEach(() => {
    SyntheticVoiceSvc.voices = async () => [voice];
    SyntheticVoiceSvc.request = (async (
      _method: unknown,
      _path: unknown,
      data: unknown,
    ) => {
      submitted = data;
      return { audioContent: Buffer.from("speech").toString("base64") };
    }) as typeof SyntheticVoiceSvc.request;
    FileRepo.findFileById = async () =>
      ({ fileUrl: "https://cdn.test/recordings/admin/ambience.wav" }) as any;
    S3Util.getFile = async (_url, limit) => {
      readLimit = limit;
      return Buffer.from("ambience");
    };
    audio.renderSyntheticVoice = async (speech, ambience, level) => {
      expect(speech.toString()).to.equal("speech");
      if (ambience) expect(ambience.toString()).to.equal("ambience");
      expect(level).to.be.at.most(0.3);
      return { audio: Buffer.from("mixed"), duration: 2, waveform: [0.2, 0.4] };
    };
    FileSvc.uploadFile = async (_buffer, _name, type, meta) => {
      expect(type).to.equal("audio/mpeg");
      uploadedMeta = meta;
      return { id: "preview", fileUrl: generated.audioUrl } as any;
    };
    FileSvc.signFileUrl = async (file) => file;
  });
  afterEach(() => {
    SyntheticVoiceSvc.voices = original.voices;
    SyntheticVoiceSvc.request = original.request;
    FileRepo.findFileById = original.findFile;
    S3Util.getFile = original.getFile;
    audio.renderSyntheticVoice = original.render;
    FileSvc.uploadFile = original.upload;
    FileSvc.signFileUrl = original.sign;
  });

  it("uses the selected Google voice and stores provenance with the uploaded audio", async () => {
    const preview = await SyntheticVoiceSvc.generate(input, "admin");
    expect(submitted).to.deep.equal({
      input: { text: input.text },
      voice: { name: voice.name, languageCode: "en-US" },
      audioConfig: { audioEncoding: "MP3" },
    });
    expect(uploadedMeta.syntheticVoice).to.include({
      version: 1,
      provider: "google",
      label: "AI-generated",
      generatedBy: "admin",
      voiceName: voice.name,
    });
    expect(preview.isSynthetic).to.equal(true);
    expect(preview.fileId).to.equal("preview");
  });
  it("rejects a voice that does not support the selected language", async () => {
    try {
      await SyntheticVoiceSvc.generate(
        { ...input, languageCode: "fr-FR" },
        "admin",
      );
      throw new Error("Expected rejection");
    } catch (error: any) {
      expect(error.statusCode).to.equal(400);
    }
  });
  it("reads bounded ambience from our storage and records the mix settings", async () => {
    await SyntheticVoiceSvc.generate(
      { ...input, ambienceFileId: "ambience", ambienceLevel: 0.1 },
      "admin",
    );
    expect(readLimit).to.equal(10 * 1024 * 1024);
    expect(uploadedMeta.syntheticVoice).to.include({
      ambienceFileId: "ambience",
      ambienceLevel: 0.1,
    });
  });

  it("does not use another user's private audio as ambience", async () => {
    FileRepo.findFileById = async () =>
      ({
        fileUrl: "https://cdn.test/recordings/another-user/private.wav",
      }) as any;
    let fetched = false;
    S3Util.getFile = async () => {
      fetched = true;
      return Buffer.alloc(0);
    };
    try {
      await SyntheticVoiceSvc.generate(
        { ...input, ambienceFileId: "private" },
        "admin",
      );
      throw new Error("Expected rejection");
    } catch (error: any) {
      expect(error.statusCode).to.equal(403);
    }
    expect(fetched).to.equal(false);
  });
});
