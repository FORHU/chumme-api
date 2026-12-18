import os from "os";
import http from "http";
import { connectToPrisma } from "./utils/prisma";
import logger from "./utils/logger";
import { workerMetrics } from "./utils/worker-metrics";
import { AudioMergeWorker } from "./listeners/audio-merge.listener";
import { MediaProcessingWorker } from "./listeners/media-processing.listener";
import SportReminderWorker from "./services/sport-reminder-worker.service";

const WORKER_PORT = Number(process.env.WORKER_HEALTH_PORT || 8080);
const cpuCount = os.cpus().length;

let isHealthy = false;
// SQS consumers to drain on shutdown. A job cut off by the hard exit is not
// lost: its message reappears once the visibility timeout lapses.
const stoppables: { stop(): Promise<void> }[] = [];

const healthServer = http.createServer((req, res) => {
  if (req.url === "/health") {
    if (isHealthy) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(workerMetrics.getSnapshot()));
    } else {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "starting" }));
    }
  } else {
    res.writeHead(404);
    res.end();
  }
});

async function main() {
  logger.info(
    `[Worker] Starting on ${os.hostname()} (${cpuCount} CPUs, ${Math.round(os.totalmem() / 1024 / 1024)}MB RAM)`,
  );

  if (cpuCount <= 1) {
    logger.warn(`[Worker] Only ${cpuCount} CPU core(s) available.`);
  }

  await connectToPrisma();

  try {
    const audioWorker = new AudioMergeWorker();
    await audioWorker.start();
    stoppables.push(audioWorker);
    logger.info("[Worker] AudioMergeWorker started");
  } catch (error) {
    logger.error("[Worker] Failed to start AudioMergeWorker:", error);
    process.exit(1);
  }

  try {
    const mediaWorker = new MediaProcessingWorker();
    await mediaWorker.start();
    stoppables.push(mediaWorker);
    logger.info("[Worker] MediaProcessingWorker started");
  } catch (error) {
    logger.error("[Worker] Failed to start MediaProcessingWorker:", error);
  }

  try {
    const { IngestionWorker } = await import("./listeners/ingestion.listener");
    const ingestionWorker = new IngestionWorker();
    await ingestionWorker.start();
    stoppables.push(ingestionWorker);
    logger.info("[Worker] IngestionWorker started");
  } catch (error) {
    logger.error("[Worker] Failed to start IngestionWorker:", error);
  }

  try {
    const { SchedulingService } =
      await import("./services/net-communities/ingestion/scheduling.service");
    await SchedulingService.start();
    logger.info("[Worker] SchedulingService started");
  } catch (error) {
    logger.error("[Worker] Failed to start SchedulingService:", error);
  }

  // Sports fixtures and live scores. Non-fatal like the workers above: an ESPN
  // outage or an empty SportLeague table must not stop the rest of the worker.
  try {
    const { default: SportPollingService } =
      await import("./services/sport-polling.service");
    await SportPollingService.start();
    logger.info("[Worker] SportPollingService started");
  } catch (error) {
    logger.error("[Worker] Failed to start SportPollingService:", error);
  }

  SportReminderWorker.start();
  stoppables.push({ stop: () => SportReminderWorker.stop() });

  isHealthy = true;
  healthServer.listen(WORKER_PORT, () => {
    logger.info(`[Worker] Health endpoint listening on :${WORKER_PORT}/health`);
  });

  workerMetrics.startPeriodicLogging();
  logger.info("[Worker] All workers initialized successfully ✓");
}

function shutdown(signal: string) {
  logger.info(`[Worker] Received ${signal}. Shutting down gracefully...`);
  isHealthy = false;
  healthServer.close();
  Promise.allSettled(stoppables.map((s) => s.stop())).then(() =>
    process.exit(0),
  );
  setTimeout(() => process.exit(1), 10_000);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

main().catch((err) => {
  logger.error("[Worker] Fatal startup error:", err);
  process.exit(1);
});
