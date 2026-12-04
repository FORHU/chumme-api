import { Request, Response } from "express";
import Joi from "joi";
import { UserRole } from "@prisma/client";
import SyntheticVoiceSvc from "../services/synthetic-voice.service";

const generationSchema = Joi.object({
  text: Joi.string().trim().min(1).max(400).required(),
  voiceName: Joi.string().max(150).required(),
  languageCode: Joi.string().max(35).required(),
  ambienceFileId: Joi.string().uuid().optional(),
  ambienceLevel: Joi.number().min(0).max(0.3).optional(),
});

export default class SyntheticVoiceCtrl {
  static async voices(_req: Request, res: Response) {
    try {
      return res.json({ voices: await SyntheticVoiceSvc.voices() });
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({
        message:
          "Could not load Google voices. Check the TTS configuration and try again.",
      });
    }
  }

  static async generate(req: Request, res: Response) {
    const { error, value } = generationSchema.validate(req.body);
    if (error) return res.status(400).json({ message: error.message });
    try {
      const staff = [
        UserRole.ADMIN,
        UserRole.SUPER_ADMIN,
        UserRole.DEVELOPER,
      ].includes(req.user.role);
      const comment = await SyntheticVoiceSvc.generate(
        value,
        req.user.id,
        staff ? 30 : 7,
      );
      return res.status(201).json(comment);
    } catch (error: any) {
      const status = error.statusCode || 500;
      return res.status(status).json({
        message:
          status < 500
            ? error.message
            : "Could not generate speech. Check Google TTS configuration or try again later.",
      });
    }
  }
}
