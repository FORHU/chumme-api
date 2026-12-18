import { expect } from "chai";
import { describe, it } from "mocha";
import FileRepo from "../src/repositories/file.repository";
import { prisma } from "../src/utils/prisma";

describe("synthetic voice provenance", () => {
  it("retains the disclosure and waveform on an ordinary file update", async () => {
    const find = prisma.file.findUnique;
    const upsert = prisma.file.upsert;
    const metadata = {
      duration: 2,
      waveform: [0.2],
      syntheticVoice: { version: 1, label: "AI-generated" },
    };
    let update: any;
    try {
      prisma.file.findUnique = (async () => ({
        id: "file",
        fileUrl: "https://cdn.test/file.mp3",
        metaData: metadata,
      })) as any;
      prisma.file.upsert = (async (args: any) => {
        update = args.update;
        return {};
      }) as any;
      await FileRepo.upsertFile("file", {
        filename: "renamed.mp3",
        fileUrl: "https://cdn.test/file.mp3",
      });
      expect(update.metaData).to.deep.equal(metadata);
      expect(update.filename).to.equal("renamed.mp3");
    } finally {
      prisma.file.findUnique = find;
      prisma.file.upsert = upsert;
    }
  });
});
