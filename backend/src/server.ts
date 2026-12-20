import { config } from "./config.js";
import http from "http";
import { app } from "./app.js";
import { prisma } from "./prisma.js";
import { initSocket } from "./socket/index.js";
import { startMessageMaintenance } from "./services/scheduled-messages.service.js";
import { startPushDelivery } from "./services/web-push.js";

const server = http.createServer(app);
const io = initSocket(server);

let stopMaintenance: ReturnType<typeof startMessageMaintenance> | undefined;
let stopPushDelivery: ReturnType<typeof startPushDelivery> | undefined;

let isShuttingDown = false;

const SHUTDOWN_TIMEOUT = 15000;

async function shutdown(reason: string, exitCode = 0) {
  if (isShuttingDown) return;

  isShuttingDown = true;

  console.log(`[Chatty] Shutting down: ${reason}`);

  const timeout = setTimeout(() => {
    console.error("[Chatty] Shutdown timed out");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT);

  timeout.unref();

  let failed = false;

  async function cleanup(
    name: string,
    action: () => unknown | Promise<unknown>,
  ) {
    try {
      await action();
    } catch {
      failed = true;
      console.error(`[Chatty] Cleanup failed: ${name}`);
    }
  }

  await Promise.all([
    cleanup("Message maintenance", () => stopMaintenance?.()),
    cleanup("Push worker", () => stopPushDelivery?.())
  ]);

  await cleanup("Active calls", () => io.drainCalls());
  await cleanup("Socket.IO", () => io.close());
  await cleanup("Presence", () => io.drainPresence());
  await cleanup("Database", () => prisma.$disconnect());

  process.exitCode = failed ? 1 : exitCode;

  if (failed) {
    console.error("[Chatty] Shutdown completed with errors");
  } else {
    console.log("[Chatty] Shutdown completed");
  }
}

async function bootstrap() {
  try {
    await prisma.$connect();

    console.log("[Chatty] Database connected");

    if (isShuttingDown) return;

    server.listen(config.port, config.bindHost, () => {
      stopMaintenance = startMessageMaintenance();
      stopPushDelivery = startPushDelivery(io.isPushInviteActive);

      console.log(`[Chatty] API running on port ${config.port}`);

      console.log(
        `[Chatty] Environment: ${
          config.isProduction ? "production" : "development"
        }`,
      );
    });
  } catch {
    console.error("[Chatty] Server startup failed");
    await shutdown("Startup failure", 1);
  }
}

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(`[Chatty] HTTP server error: ${error.code || "UNKNOWN"}`);

  void shutdown("HTTP server failure", 1);
});

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});

process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void bootstrap();
