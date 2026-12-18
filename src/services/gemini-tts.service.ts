import axios from "axios";
import { BadRequestError } from "../utils/error.util";
import type { SyntheticVoice } from "./synthetic-voice.service";

const BASE = "https://generativelanguage.googleapis.com/v1beta";
const MODELS = new Set(["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]);
const unavailable = () =>
  Object.assign(
    new Error(
      "Gemini speech generation is unavailable. Check TTS access and try again.",
    ),
    { statusCode: 503 },
  );

/** Gemini Developer API; credentials and provider responses stay on the server. */
export default class GeminiTtsSvc {
  private static catalog?: { expiresAt: number; voices: SyntheticVoice[] };
  private static loading?: Promise<SyntheticVoice[]>;

  static model() {
    const model = (
      process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts"
    ).trim();
    if (!MODELS.has(model))
      throw new BadRequestError("Choose a supported Gemini 3.8 TTS model");
    return model;
  }

  static async request(
    method: "GET" | "POST",
    path: string,
    data?: unknown,
    params?: Record<string, string | number>,
  ) {
    const key = (process.env.GEMINI_API_KEY || "").trim();
    if (!key)
      throw Object.assign(
        new Error("Gemini API credentials are not configured"),
        { statusCode: 503 },
      );
    try {
      const response = await axios.request({
        method,
        url: `${BASE}${path}`,
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        params,
        data,
        timeout: method === "GET" ? 15_000 : 90_000,
        maxRedirects: 0,
        maxContentLength: 8 * 1024 * 1024,
      });
      return response.data;
    } catch {
      throw unavailable();
    }
  }

  static clearCache() {
    this.catalog = undefined;
    this.loading = undefined;
  }

  static async voices(): Promise<SyntheticVoice[]> {
    if (this.catalog && this.catalog.expiresAt > Date.now())
      return this.catalog.voices;
    if (this.loading) return this.loading;
    this.loading = this.loadVoices();
    try {
      return await this.loading;
    } finally {
      this.loading = undefined;
    }
  }

  private static async loadVoices(): Promise<SyntheticVoice[]> {
    const voices = new Map<string, SyntheticVoice>();
    let pageToken: string | undefined;
    const seen = new Set<string>();
    // Prebuilt voices only: never enumerate an account's private custom voices.
    for (let page = 0; page < 50; page++) {
      const result = await this.request("GET", "/voices", undefined, {
        type: "prebuilt",
        page_size: 100,
        ...(pageToken ? { page_token: pageToken } : {}),
      });
      if (!Array.isArray(result?.voices)) throw unavailable();
      for (const voice of result.voices) {
        if (
          voice.type !== "prebuilt" ||
          typeof voice.id !== "string" ||
          !voice.id ||
          voice.id.length > 150 ||
          typeof voice.language_code !== "string"
        )
          continue;
        const current = voices.get(voice.id);
        if (current) {
          if (!current.languageCodes.includes(voice.language_code))
            current.languageCodes.push(voice.language_code);
        } else
          voices.set(voice.id, {
            name: voice.id,
            displayName:
              typeof voice.display_name === "string"
                ? voice.display_name
                : voice.id,
            languageCodes: [voice.language_code],
            ssmlGender:
              typeof voice.gender === "string"
                ? voice.gender.toUpperCase()
                : "UNSPECIFIED",
          });
      }
      if (!result.next_page_token) {
        const list = [...voices.values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        if (!list.length) throw unavailable();
        this.catalog = {
          voices: list,
          expiresAt: Date.now() + 6 * 60 * 60 * 1000,
        };
        return list;
      }
      if (
        typeof result.next_page_token !== "string" ||
        seen.has(result.next_page_token)
      )
        throw unavailable();
      seen.add(result.next_page_token);
      pageToken = result.next_page_token;
    }
    throw unavailable();
  }

  static async synthesize(
    text: string,
    voiceName: string,
    languageCode: string,
  ) {
    const voice = (await this.voices()).find(
      (v) => v.name === voiceName && v.languageCodes.includes(languageCode),
    );
    if (!voice)
      throw new BadRequestError("Choose a supported voice for this language");
    const model = this.model();
    const response = await this.request("POST", "/interactions", {
      model,
      input: [
        {
          type: "user_input",
          content: [
            {
              type: "text",
              text: text.trim(),
              annotations: [
                {
                  type: "speech_metadata",
                  style: `Natural, friendly conversational delivery in ${languageCode}.`,
                },
              ],
            },
          ],
        },
      ],
      response_format: { type: "audio", mime_type: "audio/wav" },
      generation_config: { speech_config: [{ voice: voice.name }] },
      store: false,
    });
    const parts = Array.isArray(response?.steps)
      ? response.steps.flatMap((step: any) =>
          Array.isArray(step.content) ? step.content : [],
        )
      : [];
    const item =
      parts
        .filter(
          (part: any) =>
            part?.type === "audio" && typeof part.data === "string",
        )
        .pop() || response?.output_audio;
    if (typeof item?.data !== "string" || item.data.length > 8 * 1024 * 1024)
      throw unavailable();
    const audio = Buffer.from(item.data, "base64");
    if (
      audio.length < 44 ||
      audio.toString("ascii", 0, 4) !== "RIFF" ||
      audio.toString("ascii", 8, 12) !== "WAVE"
    )
      throw unavailable();
    return { audio, model };
  }
}
