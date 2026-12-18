/**
 * Seed conversation for the "BLACKPINK Broome" community (Broome, WA).
 *
 * Pure data: consumed by blackpinkBroome.seeder.ts when run with --with-chat.
 * Room keys match planBlackpinkBroome(): "lounge" plus one room per member
 * persona (PERSONA_DATA[].persona). Authors are usernames from the PERSONAS
 * array in roomChat.seeder.ts.
 *
 * Keys are used to derive UUIDv5 ids: never reuse or renumber an existing key.
 */

export type BlackpinkChatLine = {
  /** Stable unique slug within its room, e.g. "lounge-001". Never reuse. */
  key: string;
  /** PERSONAS username. */
  author: string;
  text: string;
  /** Key of an earlier line in the SAME room (threaded reply). */
  replyTo?: string;
  /** No duplicate (author, emoji) per line. */
  reactions?: { author: string; emoji: string }[];
  /** How long ago it was posted; strictly decreasing through each room's array. */
  minutesAgo: number;
  /** Optional index 0..7 into the curated BLACKPINK clip list; the seeder appends that URL. */
  linkSlot?: number;
};

export const BLACKPINK_CHAT: Record<string, BlackpinkChatLine[]> = {
  lounge: [
    {
      key: "lounge-001",
      author: "sara_bnt",
      text: "ok it's official, broome has enough blinks for its own room now 🖤💗",
      minutesAgo: 14300,
      reactions: [
        { author: "mira_dlc", emoji: "💗" },
        { author: "tomobrien", emoji: "🖤" },
        { author: "thao.ng", emoji: "💗" },
      ],
    },
    {
      key: "lounge-002",
      author: "mira_dlc",
      text: "finally!! hi from manila, consider me an honorary broome local",
      replyTo: "lounge-001",
      minutesAgo: 14280,
    },
    {
      key: "lounge-003",
      author: "tomobrien",
      text: "up here on a working holiday till march. did not expect to find blinks in broome of all places",
      minutesAgo: 14250,
    },
    {
      key: "lounge-004",
      author: "sara_bnt",
      text: "you'd be surprised, the hammer-bongs come out every time there's a karaoke night",
      replyTo: "lounge-003",
      minutesAgo: 14230,
      reactions: [{ author: "tomobrien", emoji: "😂" }],
    },
    {
      key: "lounge-005",
      author: "aisyah_r",
      text: "flying KL to broome via perth next month. bonus: same timezone so no jetlag for watching lives lol",
      minutesAgo: 14000,
    },
    {
      key: "lounge-006",
      author: "minseo.h",
      text: "wait, perth time is the same as KL? so you're only an hour behind seoul",
      replyTo: "lounge-005",
      minutesAgo: 13950,
    },
    {
      key: "lounge-007",
      author: "aisyah_r",
      text: "yep both +8. finally a fandom timezone that works for me",
      minutesAgo: 13930,
      reactions: [{ author: "minseo.h", emoji: "👍" }],
    },
    {
      key: "lounge-008",
      author: "thao.ng",
      text: "omg watch this, the crowd singing along is everything",
      minutesAgo: 13000,
      linkSlot: 0,
      reactions: [
        { author: "bea_santos", emoji: "💗" },
        { author: "mira_dlc", emoji: "🔥" },
      ],
    },
    {
      key: "lounge-009",
      author: "bea_santos",
      text: "the hammer-bong ocean never gets old",
      minutesAgo: 12900,
    },
    {
      key: "lounge-010",
      author: "jihoon.p",
      text: "maybe unpopular but kill this love still has their best intro",
      minutesAgo: 12000,
    },
    {
      key: "lounge-011",
      author: "priya_sh",
      text: "the horns!! can't argue with that",
      replyTo: "lounge-010",
      minutesAgo: 11950,
      reactions: [{ author: "jihoon.p", emoji: "🖤" }],
    },
    {
      key: "lounge-012",
      author: "yuki.tnk",
      text: "ok but the how you like that dance break though",
      minutesAgo: 11900,
    },
    {
      key: "lounge-013",
      author: "mira_dlc",
      text: "omg watch this, i've rewatched it way too many times today",
      minutesAgo: 11000,
      linkSlot: 1,
    },
    {
      key: "lounge-014",
      author: "sara_bnt",
      text: "cable beach at sunset with pink venom on full blast. highly recommend",
      minutesAgo: 10500,
      reactions: [
        { author: "aisyah_r", emoji: "😍" },
        { author: "thao.ng", emoji: "💗" },
      ],
    },
    {
      key: "lounge-015",
      author: "tomobrien",
      text: "did exactly that last weekend and a camel train walked past mid chorus 😭",
      replyTo: "lounge-014",
      minutesAgo: 10450,
      reactions: [
        { author: "sara_bnt", emoji: "😂" },
        { author: "bea_santos", emoji: "😂" },
        { author: "priya_sh", emoji: "😂" },
      ],
    },
    {
      key: "lounge-016",
      author: "bea_santos",
      text: "that is the most broome sentence i've ever read",
      minutesAgo: 10400,
    },
    {
      key: "lounge-017",
      author: "thao.ng",
      text: "rewatching born pink fancams again. shut down live just hits different",
      minutesAgo: 9600,
    },
    {
      key: "lounge-018",
      author: "minseo.h",
      text: "omg watch this one then",
      minutesAgo: 9550,
      linkSlot: 2,
      reactions: [{ author: "thao.ng", emoji: "🔥" }],
    },
    {
      key: "lounge-019",
      author: "aisyah_r",
      text: "question for the locals: anywhere in town that would host a kpop night? want to plan something for when i'm there",
      minutesAgo: 9000,
    },
    {
      key: "lounge-020",
      author: "sara_bnt",
      text: "a few of us have been talking about a karaoke thing. ddu-du ddu-du as the opener obviously",
      replyTo: "lounge-019",
      minutesAgo: 8950,
      reactions: [
        { author: "aisyah_r", emoji: "💗" },
        { author: "tomobrien", emoji: "👍" },
      ],
    },
    {
      key: "lounge-021",
      author: "tomobrien",
      text: "i'll bring the speaker. not singing though, nobody needs that",
      minutesAgo: 8900,
    },
    {
      key: "lounge-022",
      author: "priya_sh",
      text: "rosé and bruno mars on apt. is still stuck in my head and i blame all of you",
      minutesAgo: 8000,
    },
    {
      key: "lounge-023",
      author: "yuki.tnk",
      text: "omg watch this, you're welcome",
      minutesAgo: 7950,
      linkSlot: 3,
    },
    {
      key: "lounge-024",
      author: "jihoon.p",
      text: "lisa's rockstar era was so good. those visuals!!",
      minutesAgo: 7500,
    },
    {
      key: "lounge-025",
      author: "mira_dlc",
      text: "and money still gets played at every party i go to",
      replyTo: "lounge-024",
      minutesAgo: 7450,
      reactions: [{ author: "jihoon.p", emoji: "🔥" }],
    },
    {
      key: "lounge-026",
      author: "thao.ng",
      text: "jennie's mantra has been on repeat on my commute all week",
      minutesAgo: 7000,
    },
    {
      key: "lounge-027",
      author: "bea_santos",
      text: "jisoo's flower deserves more love in here. the choreo is so graceful",
      minutesAgo: 6950,
      reactions: [{ author: "yuki.tnk", emoji: "💗" }],
    },
    {
      key: "lounge-028",
      author: "minseo.h",
      text: "anyone else seeing comeback rumours? not getting my hopes up until yg actually posts something",
      minutesAgo: 6000,
    },
    {
      key: "lounge-029",
      author: "priya_sh",
      text: "same. i'll believe it when a teaser drops, not before",
      replyTo: "lounge-028",
      minutesAgo: 5950,
      reactions: [{ author: "minseo.h", emoji: "👍" }],
    },
    {
      key: "lounge-030",
      author: "yuki.tnk",
      text: "omg watch this while we wait",
      minutesAgo: 5000,
      linkSlot: 4,
    },
    {
      key: "lounge-031",
      author: "tomobrien",
      text: "apparently the staircase to the moon is on tonight. bringing the hammer-bong for scale",
      minutesAgo: 4500,
    },
    {
      key: "lounge-032",
      author: "sara_bnt",
      text: "pics or it didn't happen",
      minutesAgo: 4450,
    },
    {
      key: "lounge-033",
      author: "tomobrien",
      text: "my phone camera did not cope. picture a pink blob over the mudflats 🖤",
      replyTo: "lounge-032",
      minutesAgo: 4200,
      reactions: [
        { author: "sara_bnt", emoji: "😂" },
        { author: "mira_dlc", emoji: "🖤" },
      ],
    },
    {
      key: "lounge-034",
      author: "aisyah_r",
      text: "booked!! broome in february. who's coming to the karaoke night",
      minutesAgo: 3000,
    },
    {
      key: "lounge-035",
      author: "bea_santos",
      text: "me, in spirit, from manila",
      replyTo: "lounge-034",
      minutesAgo: 2950,
      reactions: [{ author: "aisyah_r", emoji: "💗" }],
    },
    {
      key: "lounge-036",
      author: "jihoon.p",
      text: "omg watch this, best stage of that tour imo",
      minutesAgo: 2000,
      linkSlot: 5,
    },
    {
      key: "lounge-037",
      author: "thao.ng",
      text: "the way they still hype each other up on stage after all these years 💗",
      minutesAgo: 1500,
    },
    {
      key: "lounge-038",
      author: "mira_dlc",
      text: "omg watch this one before bed",
      minutesAgo: 900,
      linkSlot: 6,
    },
    {
      key: "lounge-039",
      author: "priya_sh",
      text: "goodnight blinks, it is way too late in india for this",
      minutesAgo: 400,
    },
    {
      key: "lounge-040",
      author: "sara_bnt",
      text: "night! perth time crew still going",
      minutesAgo: 120,
    },
    {
      key: "lounge-041",
      author: "minseo.h",
      text: "blackpink in your area 🖤💗",
      minutesAgo: 30,
      reactions: [
        { author: "sara_bnt", emoji: "🖤" },
        { author: "thao.ng", emoji: "💗" },
        { author: "aisyah_r", emoji: "💗" },
      ],
    },
  ],

  "blackpink-jennie": [
    {
      key: "jennie-001",
      author: "thao.ng",
      text: "opening this room with SOLO (2018). still iconic",
      minutesAgo: 13000,
      reactions: [{ author: "mira_dlc", emoji: "🖤" }],
    },
    {
      key: "jennie-002",
      author: "mira_dlc",
      text: "and then mantra in 2024. she just keeps going",
      replyTo: "jennie-001",
      minutesAgo: 9000,
    },
    {
      key: "jennie-003",
      author: "bea_santos",
      text: "her stage presence on the born pink tour was unreal",
      minutesAgo: 6000,
    },
    {
      key: "jennie-004",
      author: "priya_sh",
      text: "mantra choreo attempt #4. my knees have filed a complaint",
      minutesAgo: 2500,
      reactions: [{ author: "thao.ng", emoji: "😂" }],
    },
  ],

  "blackpink-lisa": [
    {
      key: "lisa-001",
      author: "jihoon.p",
      text: "LALISA and money in 2021, rockstar in 2024. no skips",
      minutesAgo: 12500,
      reactions: [
        { author: "yuki.tnk", emoji: "🔥" },
        { author: "aisyah_r", emoji: "💗" },
      ],
    },
    {
      key: "lisa-002",
      author: "yuki.tnk",
      text: "the money dance break lives in my brain permanently",
      minutesAgo: 8500,
    },
    {
      key: "lisa-003",
      author: "tomobrien",
      text: "tried it on cable beach. sand is not a good dance floor",
      replyTo: "lisa-002",
      minutesAgo: 5500,
      reactions: [{ author: "yuki.tnk", emoji: "😂" }],
    },
    {
      key: "lisa-004",
      author: "aisyah_r",
      text: "southeast asian lisa fans checking in 💗",
      minutesAgo: 1800,
    },
    {
      key: "lisa-005",
      author: "sara_bnt",
      text: "rockstar mv rewatch count: too many to admit",
      minutesAgo: 600,
    },
  ],

  "blackpink-rose": [
    {
      key: "rose-001",
      author: "bea_santos",
      text: "on the ground is still my comfort song",
      minutesAgo: 12000,
    },
    {
      key: "rose-002",
      author: "minseo.h",
      text: "apt. with bruno mars being literally everywhere was such a fun moment",
      minutesAgo: 8800,
      reactions: [{ author: "sara_bnt", emoji: "💗" }],
    },
    {
      key: "rose-003",
      author: "sara_bnt",
      text: "my nephew sings it nonstop and has no idea who blackpink is. we're working on that",
      replyTo: "rose-002",
      minutesAgo: 7000,
      reactions: [
        { author: "minseo.h", emoji: "😂" },
        { author: "bea_santos", emoji: "😂" },
      ],
    },
    {
      key: "rose-004",
      author: "priya_sh",
      text: "her live vocals are something else",
      minutesAgo: 3000,
    },
    {
      key: "rose-005",
      author: "sara_bnt",
      text: "reminder that aussie blinks get to claim her, she grew up in melbourne 💗",
      minutesAgo: 1000,
    },
  ],

  "blackpink-jisoo": [
    {
      key: "jisoo-001",
      author: "thao.ng",
      text: "FLOWER (2023) supremacy, that's the post",
      minutesAgo: 11500,
      reactions: [{ author: "jihoon.p", emoji: "💗" }],
    },
    {
      key: "jisoo-002",
      author: "jihoon.p",
      text: "the choreo is so graceful, i could watch it on loop",
      replyTo: "jisoo-001",
      minutesAgo: 7800,
    },
    {
      key: "jisoo-003",
      author: "yuki.tnk",
      text: "jisoo's facial expressions during stages are a whole genre",
      minutesAgo: 4800,
      reactions: [
        { author: "aisyah_r", emoji: "😂" },
        { author: "thao.ng", emoji: "😂" },
      ],
    },
    {
      key: "jisoo-004",
      author: "aisyah_r",
      text: "oldest member and somehow still the funniest one",
      minutesAgo: 1200,
    },
  ],
};
