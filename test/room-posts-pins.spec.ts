import { expect } from "chai";
import { afterEach, describe, it } from "mocha";
import RoomMessageSvc from "../src/services/room-message.service";
import RoomMessagePinSvc from "../src/services/room-message-pin.service";
import RoomMediaPolicySvc from "../src/services/room-media-policy.service";
import RoomMessageRepo from "../src/repositories/room-message.repository";
import ChummeSubCategorySvc from "../src/services/chumme-subcategory.service";
import CacheUtil from "../src/utils/cache.util";

// Offline: the admin lookup, repository and cache are stubbed, so this never
// reaches the database, Redis or S3.
describe("Circle room posts and pins", function () {
  const originals: Array<[any, string, any]> = [];

  const stub = (target: any, name: string, impl: (...args: any[]) => any) => {
    originals.push([target, name, target[name]]);
    target[name] = impl;
  };

  afterEach(() => {
    while (originals.length) {
      const [target, name, fn] = originals.pop()!;
      target[name] = fn;
    }
  });

  const rejects = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err: any) {
      return err;
    }
    throw new Error("expected a rejection");
  };

  describe("assertPostShape", () => {
    const shape =
      (data: Record<string, unknown>, hasAttachment = false) =>
      () =>
        RoomMessageSvc.assertPostShape(data as any, hasAttachment);

    it("lets a post through with only a caption, a photo or a video", () => {
      expect(shape({ isPost: true, content: "Tour dates" })).not.to.throw();
      expect(
        shape({ isPost: true, content: "", imageMessageId: "f1" }),
      ).not.to.throw();
      expect(shape({ isPost: true, videoMessageId: "f1" })).not.to.throw();
    });

    it("refuses an empty post", () => {
      expect(shape({ isPost: true, content: "   " })).to.throw(
        /caption, a photo or a video/,
      );
    });

    it("refuses a photo outside a post", () => {
      expect(shape({ content: "hi", imageMessageId: "f1" })).to.throw(
        /only be shared in a post/,
      );
    });

    it("refuses a post that is a reply, a voice note, a GIF, or photo plus video", () => {
      expect(
        shape({ isPost: true, content: "x", parentMessageId: "m1" }),
      ).to.throw(/can't be a reply/);
      expect(shape({ isPost: true, voiceMessageId: "f1" })).to.throw(
        /not a voice note or GIF/,
      );
      expect(shape({ isPost: true, content: "x" }, true)).to.throw(
        /not a voice note or GIF/,
      );
      expect(
        shape({ isPost: true, imageMessageId: "f1", videoMessageId: "f2" }),
      ).to.throw(/not both/);
    });

    it("leaves ordinary chat messages alone", () => {
      expect(shape({ content: "hello" })).not.to.throw();
    });
  });

  describe("RoomMessagePinSvc.setPinned", () => {
    const message = (pinnedAt: Date | null, roomId = "r1") => ({
      id: "m1",
      chummeSubCategoryId: roomId,
      pinnedAt,
    });

    const given = (opts: {
      isAdmin: boolean;
      message?: ReturnType<typeof message> | null;
      count?: number;
    }) => {
      const calls: Array<string | null> = [];
      stub(RoomMediaPolicySvc, "isCommunityAdmin", async () => opts.isAdmin);
      stub(
        RoomMessageRepo,
        "findMessageById",
        async () => opts.message ?? null,
      );
      stub(RoomMessageRepo, "countPinned", async () => opts.count ?? 0);
      stub(
        RoomMessageRepo,
        "setPinned",
        async (_id: string, by: string | null) => {
          calls.push(by);
          return {};
        },
      );
      stub(RoomMessageRepo, "getPinnedMessages", async () => []);
      stub(
        ChummeSubCategorySvc,
        "mapMessageWithSignedUrl",
        async (m: any) => m,
      );
      stub(CacheUtil, "delByPattern", async () => undefined);
      return calls;
    };

    const pin = (pinned: boolean) =>
      RoomMessagePinSvc.setPinned({
        roomId: "r1",
        messageId: "m1",
        userId: "u1",
        pinned,
      });

    it("refuses anyone but the community admin", async () => {
      const calls = given({ isAdmin: false, message: message(null) });
      const err = await rejects(() => pin(true));
      expect(err.statusCode).to.equal(403);
      expect(calls).to.deep.equal([]);
    });

    it("pins for the admin and records who pinned", async () => {
      const calls = given({ isAdmin: true, message: message(null) });
      await pin(true);
      expect(calls).to.deep.equal(["u1"]);
    });

    it("unpins a pinned message", async () => {
      const calls = given({ isAdmin: true, message: message(new Date()) });
      await pin(false);
      expect(calls).to.deep.equal([null]);
    });

    it("is a no-op when the state already matches", async () => {
      const calls = given({ isAdmin: true, message: message(new Date()) });
      await pin(true);
      expect(calls).to.deep.equal([]);
    });

    it("stops at the room's pin limit", async () => {
      const calls = given({
        isAdmin: true,
        message: message(null),
        count: RoomMessagePinSvc.MAX_PINS,
      });
      const err = await rejects(() => pin(true));
      expect(err.statusCode).to.equal(400);
      expect(calls).to.deep.equal([]);
    });

    it("refuses a message from another room", async () => {
      given({ isAdmin: true, message: message(null, "other-room") });
      const err = await rejects(() => pin(true));
      expect(err.statusCode).to.equal(404);
    });
  });
});
