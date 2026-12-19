// src/app.ts
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { connectToPrisma } from "./utils/prisma";
import router from "./routes";
import { CORS_ORIGINS, isDev } from "./config";
import setup from "./setup";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import RedisUtil from "./utils/redis.util";
import { errorHandler } from "./middleware/error-handler.middleware";
import { safeErrorResponse } from "./middleware/safe-error-response.middleware";

import { SchedulingService } from "./services/net-communities/ingestion/scheduling.service";
import { AudioMergeWorker } from "./listeners/audio-merge.listener";
import { IngestionWorker } from "./listeners/ingestion.listener";
import SportPollingService from "./services/sport-polling.service";
import SportReminderWorker from "./services/sport-reminder-worker.service";

// BigInt serialization fix for JSON responses
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

const app = express();

app.set("trust proxy", 1);

// Requests without an Origin (the mobile app, curl, server-to-server) always
// pass. Browser origins need to be in CORS_ORIGINS outside development.
// No `credentials`: auth is a bearer header, not a cookie.
const isAllowedOrigin = (origin: string | undefined) =>
  !origin || isDev || CORS_ORIGINS.includes(origin);

const corsOrigin = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) => callback(null, isAllowedOrigin(origin));

app.use(cors({ origin: corsOrigin }));

app.use(express.json());

// Set up rate limiting middleware
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // limit each IP to 100 requests per windowMs
});

if (!isDev) app.use(limiter);

// Set up security headers
app.use(helmet());
app.disable("x-powered-by");

// Strip internal error details (Prisma, stack traces, keys) from responses
app.use(safeErrorResponse);

// Use router for routing
app.use("/api", router);
app.use((err: any, req: any, res: any, next: any) => {
  logger.error("[ErrorHandler]", err);
  errorHandler(err, req, res, next);
});

const server = createServer(app);

export const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ["GET", "POST"],
  },
});

(global as any).io = io;

import events from "./events";
import logger from "./utils/logger";

events(io);

// Connect to PostgreSQL via Prisma
connectToPrisma()
  .then(async () => {
    // Run setup
    await setup();

    // Initialize Redis Adapter for horizontal scaling
    const { pubClient, subClient } = RedisUtil.getAdapterClients();
    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
    logger.info("[Socket] Redis adapter initialized");

    // Initialize Workers (conditional)
    const startWorkers = process.env.START_WORKERS !== "false";

    if (startWorkers) {
      // Sports fixtures, live scores and kickoff reminders. A match room only
      // opens once the poller has saved its fixture. First, because the
      // ingestion scheduler below waits for a whole pass before it returns.
      //
      // worker.ts starts these too. Where it runs as its own process, set
      // START_WORKERS=false here, or ESPN is polled twice.
      try {
        SportReminderWorker.start();
        await SportPollingService.start();
        logger.info("Sports poller & reminders initialized successfully");
      } catch (error) {
        logger.error("Failed to initialize Sports poller:", error);
      }

      // Audio Merge Worker (background FFmpeg processing)
      try {
        const audioMergeWorker = new AudioMergeWorker();
        await audioMergeWorker.start();
        logger.info("Audio Merge worker initialized successfully");
      } catch (error) {
        logger.error("Failed to initialize Audio Merge worker:", error);
      }

      // Ingestion Worker & Scheduler
      try {
        const ingestionWorker = new IngestionWorker();
        await ingestionWorker.start();

        await SchedulingService.start();
        logger.info("Ingestion Pipeline & Scheduler initialized successfully");
      } catch (error) {
        logger.error("Failed to initialize Ingestion Pipeline:", error);
      }

      // Media Processing Worker (Video/HLS) - DISABLED (Stale)
      try {
        const { MediaProcessingWorker } =
          await import("./listeners/media-processing.listener");
        const mediaWorker = new MediaProcessingWorker();
        await mediaWorker.start();
        logger.info("Media Processing worker initialized successfully");
      } catch (error) {
        logger.error("Failed to initialize Media Processing worker:", error);
      }
    } else {
      logger.info("Workers disabled by START_WORKERS=false");
    }
  })
  .catch((err: any) => {
    logger.error(err);
  });

export default server;
