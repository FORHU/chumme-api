import fs from "fs/promises";
import os from "os";
import path from "path";
import { ffmpeg, getMediaMetadata } from "./media.utils";
import { BadRequestError } from "./error.util";

export const SYNTHETIC_VOICE_MAX_SECONDS = 30;

/** Mix a quiet ambience loop beneath the speech; never pad or truncate words. */
export async function renderSyntheticVoice(
  speech: Buffer,
  ambience?: Buffer,
  ambienceLevel = 0.15,
  maxSeconds = SYNTHETIC_VOICE_MAX_SECONDS,
) {
  if (
    !Number.isFinite(ambienceLevel) ||
    ambienceLevel < 0 ||
    ambienceLevel > 0.3
  ) {
    throw new BadRequestError("Ambience level must be between 0 and 0.3");
  }
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "chumme-ai-voice-"),
  );
  const speechPath = path.join(directory, "speech.mp3");
  const speechNormalized = path.join(directory, "speech.wav");
  const ambiencePath = path.join(directory, "ambience.audio");
  const ambienceLoop = path.join(directory, "ambience.wav");
  const output = path.join(directory, "comment.mp3");
  try {
    await fs.writeFile(speechPath, speech);
    const metadata = await getMediaMetadata(speechPath);
    if (
      !metadata.hasAudio ||
      !Number.isFinite(metadata.duration) ||
      metadata.duration <= 0
    ) {
      throw new BadRequestError("The generated speech is not valid audio");
    }
    if (metadata.duration > maxSeconds) {
      throw new BadRequestError(
        `Speech exceeds ${maxSeconds} seconds. Please shorten the comment.`,
      );
    }
    await new Promise<void>((resolve, reject) => {
      ffmpeg({ timeout: 30 })
        .input(speechPath)
        .noVideo()
        .audioFilters("loudnorm=I=-16:TP=-2:LRA=7")
        .audioCodec("pcm_s16le")
        .audioFrequency(48000)
        .audioChannels(1)
        .on("end", () => resolve())
        .on("error", reject)
        .save(speechNormalized);
    });
    if (ambience) {
      await fs.writeFile(ambiencePath, ambience);
      const background = await getMediaMetadata(ambiencePath).catch(() => {
        throw new BadRequestError("Choose a valid audio file for ambience");
      });
      if (
        !background.hasAudio ||
        !Number.isFinite(background.duration) ||
        background.duration <= 0
      ) {
        throw new BadRequestError("Choose a valid audio file for ambience");
      }
      // A seekable PCM file loops reliably, including when the original audio
      // has streaming headers or a codec without accurate seek timestamps.
      await new Promise<void>((resolve, reject) => {
        ffmpeg({ timeout: 30 })
          .input(ambiencePath)
          .noVideo()
          .audioFilters("loudnorm=I=-20:TP=-3:LRA=7")
          .audioCodec("pcm_s16le")
          .audioFrequency(48000)
          .audioChannels(1)
          .duration(maxSeconds)
          .on("end", () => resolve())
          .on("error", reject)
          .save(ambienceLoop);
      });
    }
    await new Promise<void>((resolve, reject) => {
      const command = ffmpeg({ timeout: 40 }).input(speechNormalized);
      const speechFilter = "aresample=48000,asetpts=PTS-STARTPTS";
      if (ambience) {
        command.input(ambienceLoop).inputOptions(["-stream_loop", "-1"]);
        command.complexFilter([
          `[0:a]${speechFilter}[speech]`,
          `[1:a]aresample=48000,asetpts=PTS-STARTPTS,volume=${ambienceLevel}[ambience]`,
          "[speech][ambience]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]",
        ]);
        command.outputOptions(["-map", "[out]"]);
      } else {
        command.audioFilters(speechFilter);
      }
      command
        .audioCodec("libmp3lame")
        .audioFrequency(48000)
        .audioChannels(1)
        .audioBitrate(128)
        .outputOptions([
          "-map_metadata",
          "-1",
          "-metadata",
          "comment=AI-generated voice comment",
          "-t",
          String(metadata.duration),
        ])
        .on("end", () => resolve())
        .on("error", reject)
        .save(output);
    });
    const rendered = await getMediaMetadata(output);
    const pcm = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const command = ffmpeg({ timeout: 15 })
        .input(output)
        .audioFrequency(8000)
        .audioChannels(1)
        .format("s16le")
        .on("error", reject);
      const stream = command.pipe();
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("error", reject);
      stream.on("end", () => resolve(Buffer.concat(chunks)));
    });
    const waveform: number[] = [];
    const samples = Math.floor(pcm.length / 2);
    for (let bin = 0; bin < 40; bin++) {
      let sum = 0;
      const start = Math.floor((bin * samples) / 40);
      const end = Math.floor(((bin + 1) * samples) / 40);
      for (let index = start; index < end; index++) {
        const sample = pcm.readInt16LE(index * 2) / 32768;
        sum += sample * sample;
      }
      waveform.push(Math.min(1, Math.sqrt(sum / Math.max(1, end - start)) * 4));
    }
    return {
      audio: await fs.readFile(output),
      duration: rendered.duration,
      waveform,
    };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
