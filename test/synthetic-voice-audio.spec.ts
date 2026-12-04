import { expect } from "chai";
import { describe, it } from "mocha";
import { renderSyntheticVoice } from "../src/utils/synthetic-voice-audio.util";

// Test sounds are built here as 16-bit mono WAV rather than with ffmpeg's
// lavfi sources: the Linux ffmpeg-static binary CI uses has no lavfi input.
function wav(seconds: number, sample: (t: number) => number): Buffer {
  const rate = 44_100;
  const count = Math.round(seconds * rate);
  const out = Buffer.alloc(44 + count * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + count * 2, 4);
  out.write("WAVE", 8);
  out.write("fmt ", 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    const v = Math.max(-1, Math.min(1, sample(i / rate)));
    out.writeInt16LE(Math.round(v * 32_767), 44 + i * 2);
  }
  return out;
}

const sine = (seconds: number) =>
  wav(seconds, (t) => 0.5 * Math.sin(2 * Math.PI * 500 * t));
const noise = (seconds: number) => wav(seconds, () => Math.random() - 0.5);

describe("synthetic voice audio", function () {
  this.timeout(30_000);

  it("loops short ambience under speech without extending the comment", async () => {
    const speech = sine(1);
    const ambience = noise(0.2);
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
    const speech = sine(31);
    try {
      await renderSyntheticVoice(speech);
      throw new Error("Expected rejection");
    } catch (error: any) {
      expect(error.statusCode).to.equal(400);
      expect(error.message).to.include("shorten");
    }
  });

  it("enforces the seven-second member limit on the rendered speech", async () => {
    const speech = sine(8);
    try {
      await renderSyntheticVoice(speech, undefined, 0.15, 7);
      throw new Error("Expected rejection");
    } catch (error: any) {
      expect(error.statusCode).to.equal(400);
      expect(error.message).to.include("7 seconds");
    }
  });
});
