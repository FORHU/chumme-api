import axios from "axios";
import { GoogleAuth } from "google-auth-library";
import FileRepo from "../repositories/file.repository";
import FileSvc from "./file.service";
import S3Util from "../utils/s3.util";
import { BadRequestError, ForbiddenError } from "../utils/error.util";
import { renderSyntheticVoice } from "../utils/synthetic-voice-audio.util";

export interface SyntheticVoice {
  name: string;
  languageCodes: string[];
  ssmlGender: string;
}

export interface SyntheticVoiceInput {
  text: string;
  voiceName: string;
  languageCode: string;
  ambienceFileId?: string;
  ambienceLevel?: number;
}

const ENDPOINT = "https://texttospeech.googleapis.com/v1";
const auth = new GoogleAuth({
  scopes: ["https://www.googleapis.com/auth/cloud-platform"],
});

/** Server-side Google TTS for authenticated users; keys never reach the app. */
export default class SyntheticVoiceSvc {
  private static voicesCache?: { expiresAt: number; voices: SyntheticVoice[] };

  static async request<T>(
    method: "GET" | "POST",
    path: string,
    data?: unknown,
  ) {
    const key = (process.env.GOOGLE_TTS_API_KEY || "").trim();
    let headers: Record<string, string>;
    try {
      if (key) {
        headers = { "X-Goog-Api-Key": key };
      } else {
        const token = await auth.getAccessToken();
        if (!token) throw new Error("No Google access token");
        headers = { Authorization: `Bearer ${token}` };
      }
    } catch {
      throw Object.assign(
        new Error("Google Text-to-Speech credentials are not configured"),
        { statusCode: 503 },
      );
    }
    try {
      const response = await axios.request<T>({
        method,
        url: `${ENDPOINT}${path}`,
        headers,
        data,
        timeout: 30_000,
        maxContentLength: 8 * 1024 * 1024,
      });
      return response.data;
    } catch {
      // Provider errors contain credentials and the submitted comment. Do not
      // expose or log them; leave retrying and publishing under user control.
      throw Object.assign(
        new Error(
          "Google Text-to-Speech is unavailable. Please try again later.",
        ),
        { statusCode: 503 },
      );
    }
  }

  static async voices(): Promise<SyntheticVoice[]> {
    if (this.voicesCache && this.voicesCache.expiresAt > Date.now()) {
      return this.voicesCache.voices;
    }
    const result = await this.request<{ voices?: SyntheticVoice[] }>(
      "GET",
      "/voices",
    );
    const voices = (result.voices ?? [])
      .filter((voice) => voice.name && voice.languageCodes?.length)
      .sort((a, b) => a.name.localeCompare(b.name));
    this.voicesCache = { voices, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
    return voices;
  }

  static async generate(
    input: SyntheticVoiceInput,
    userId: string,
    maxSeconds = 7,
  ) {
    const voice = (await this.voices()).find(
      (candidate) =>
        candidate.name === input.voiceName &&
        candidate.languageCodes.includes(input.languageCode),
    );
    if (!voice) {
      throw new BadRequestError("Choose a supported voice for this language");
    }

    let ambience: Buffer | undefined;
    if (input.ambienceFileId) {
      const file = await FileRepo.findFileById(input.ambienceFileId);
      if (!file?.fileUrl || file.deletedAt)
        throw new BadRequestError("Ambience audio was not found");
      const key = S3Util.getKeyFromUrl(file.fileUrl);
      if (!key?.startsWith(`recordings/${userId}/`)) {
        throw new ForbiddenError("Choose ambience audio you uploaded");
      }
      // Read from our bucket, never an arbitrary user-supplied remote URL.
      ambience = await S3Util.getFile(file.fileUrl, 10 * 1024 * 1024);
    }

    const response = await this.request<{ audioContent?: string }>(
      "POST",
      "/text:synthesize",
      {
        input: { text: input.text.trim() },
        voice: { name: voice.name, languageCode: input.languageCode },
        audioConfig: { audioEncoding: "MP3" },
      },
    );
    if (!response.audioContent) {
      throw Object.assign(new Error("Google returned no speech audio"), {
        statusCode: 503,
      });
    }
    const rendered = await renderSyntheticVoice(
      Buffer.from(response.audioContent, "base64"),
      ambience,
      input.ambienceLevel ?? 0.15,
      maxSeconds,
    );
    const syntheticVoice = {
      version: 1,
      provider: "google",
      label: "AI-generated",
      generatedBy: userId,
      voiceName: voice.name,
      languageCode: input.languageCode,
      ambienceFileId: input.ambienceFileId ?? null,
      ambienceLevel: ambience ? (input.ambienceLevel ?? 0.15) : 0,
    };
    const file = await FileSvc.uploadFile(
      rendered.audio,
      "ai-voice-comment.mp3",
      "audio/mpeg",
      {
        duration: rendered.duration,
        waveform: rendered.waveform,
        syntheticVoice,
      },
    );
    const signed = await FileSvc.signFileUrl(file);
    return {
      fileId: file.id,
      audioUrl: signed.fileUrl,
      duration: rendered.duration,
      waveform: rendered.waveform,
      isSynthetic: true,
      label: syntheticVoice.label,
    };
  }
}
