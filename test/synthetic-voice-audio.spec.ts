import { expect } from "chai";
import { describe, it } from "mocha";
import { ffmpeg } from "../src/utils/media.utils";
import { renderSyntheticVoice } from "../src/utils/synthetic-voice-audio.util";

function sound(source: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const command = ffmpeg({ timeout: 10 })
      .input(source)
      .inputFormat("lavfi")
      .format("wav")
      .on("error", reject);
    const stream = command.pipe();
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

describe("synthetic voice audio", function () {
  this.timeout(30_000);

  it("loops short ambience under speech without extending the comment", async () => {
    const speech = await sound("sine=frequency=500:duration=1");
    const ambience = await sound("anoisesrc=color=pink:duration=0.2");
    const dry = await renderSyntheticVoice(speech);
    const mixed = await renderSyntheticVoice(speech, ambience, 0.15);
    expect(mixed.duration).to.be.closeTo(1, 0.15);
    expect(mixed.waveform).to.have.length(40);
    expect(
      mixed.waveform.every(
        (value) => Number.isFinite(value) && value >= 0 && value <= 1,
      ),
    ).to.equal(true);
    expect(mixed.audio.equals(dry.audio)).to.equal(false);
    expect(
      mixed.audio.includes(Buffer.from("AI-generated voice comment")),
    ).to.equal(true);
  });
  it("rejects speech over 30 seconds rather than cutting off words", async () => {
    const speech = await sound("sine=frequency=500:duration=31");
    try {
      await renderSyntheticVoice(speech);
      throw new Error("Expected rejection");
    } catch (error: any) {
      expect(error.statusCode).to.equal(400);
      expect(error.message).to.include("shorten");
    }
  });

  it("enforces the seven-second member limit on the rendered speech", async () => {
    const speech = await sound("sine=frequency=500:duration=8");
    try {
      await renderSyntheticVoice(speech, undefined, 0.15, 7);
      throw new Error("Expected rejection");
    } catch (error: any) {
      expect(error.statusCode).to.equal(400);
      expect(error.message).to.include("7 seconds");
    }
  });
});
