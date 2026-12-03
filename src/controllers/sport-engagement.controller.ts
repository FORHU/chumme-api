import { Request, Response } from "express";
import Joi from "joi";
import SportEngagementSvc from "../services/sport-engagement.service";

export default class SportEngagementCtrl {
  private static async respond(res: Response, action: () => Promise<unknown>) {
    try {
      return res.json(await action());
    } catch (error: any) {
      const status = error.statusCode || 500;
      return res
        .status(status)
        .json({
          message:
            status < 500 || status === 503
              ? error.message
              : "Could not update your sports preferences. Please try again.",
        });
    }
  }

  static follows(req: Request, res: Response) {
    return SportEngagementCtrl.respond(res, async () => ({
      teams: await SportEngagementSvc.follows(req.user.id),
    }));
  }
  static follow(req: Request, res: Response) {
    return SportEngagementCtrl.respond(res, async () => {
      await SportEngagementSvc.follow(req.user.id, req.params.teamId);
      return { followed: true };
    });
  }
  static unfollow(req: Request, res: Response) {
    return SportEngagementCtrl.respond(res, async () => {
      await SportEngagementSvc.unfollow(req.user.id, req.params.teamId);
      return { followed: false };
    });
  }
  static summary(req: Request, res: Response) {
    return SportEngagementCtrl.respond(res, () =>
      SportEngagementSvc.summary(req.user.id, req.params.eventId),
    );
  }

  static vote(req: Request, res: Response) {
    const { error, value } = Joi.object({
      choice: Joi.string().valid("HOME", "AWAY", "DRAW").required(),
    }).validate(req.body);
    if (error) return res.status(400).json({ message: error.message });
    return SportEngagementCtrl.respond(res, () =>
      SportEngagementSvc.vote(req.user.id, req.params.eventId, value.choice),
    );
  }

  static remind(req: Request, res: Response) {
    const { error, value } = Joi.object({
      minutesBefore: Joi.number().integer().valid(5, 10, 30).required(),
    }).validate(req.body);
    if (error) return res.status(400).json({ message: error.message });
    return SportEngagementCtrl.respond(res, () =>
      SportEngagementSvc.remind(
        req.user.id,
        req.params.eventId,
        value.minutesBefore,
      ),
    );
  }

  static cancelReminder(req: Request, res: Response) {
    return SportEngagementCtrl.respond(res, async () => {
      await SportEngagementSvc.cancelReminder(req.user.id, req.params.eventId);
      return { reminder: null };
    });
  }
}
