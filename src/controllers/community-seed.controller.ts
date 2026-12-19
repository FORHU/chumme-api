import { NextFunction, Request, Response } from "express";
import CommunitySeedSvc, {
  SeedError,
} from "../services/community-seed.service";

export default class CommunitySeedCtrl {
  static getPersonas(_req: Request, res: Response) {
    return res.json({ data: CommunitySeedSvc.personas() });
  }

  static async seedCommunity(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await CommunitySeedSvc.seedCommunity(req.body, req.user.id);
      return res.status(200).json({
        message: data.dryRun
          ? 'Dry run: nothing was written. Send "dryRun": false to add this.'
          : "Seeded",
        data,
      });
    } catch (error) {
      if (error instanceof SeedError) {
        return res
          .status(error.statusCode)
          .json({ message: error.message, details: error.details });
      }
      return next(error);
    }
  }
}
