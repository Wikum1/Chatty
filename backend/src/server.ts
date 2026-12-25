import { config } from "./config.js";
import http from "http";
import { app } from "./app.js";
import { prisma } from "./prisma.js";
import { initSocket } from "./socket/index.js";
import { startMessageMaintenance } from "./services/scheduled-messages.service.js";
import { startPushDelivery } from "./services/web-push.js";
import { logEvent } from "./utils/logger.js";

const server = http.createServer(app);
const io = initSocket(server);

let stopMaintenance: ReturnType<typeof startMessageMaintenance> | undefined;
let stopPushDelivery: ReturnType<typeof startPushDelivery> | undefined;

let isShuttingDown = false;

const SHUTDOWN_TIMEOUT = 15000;

async function shutdown(reason: string, exitCode = 0) {
  if (isShuttingDown) return;

  isShuttingDown = true;

  logEvent("info", "shutdown", { exitCode, reason });

  const timeout = setTimeout(() => {
    logEvent("error", "shutdown_timeout");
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
      logEvent("error", "cleanup_failed", { component: name });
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
    logEvent("error", "shutdown", { exitCode: 1 });
  } else {
    logEvent("info", "shutdown", { exitCode });
  }
}

async function bootstrap() {
  try {
    await prisma.$connect();

    logEvent("info", "database_connected");

    if (isShuttingDown) return;

    server.listen(config.port, config.bindHost, () => {
      stopMaintenance = startMessageMaintenance();
      stopPushDelivery = startPushDelivery(io.isPushInviteActive);

      logEvent("info", "startup", { port: config.port, environment: config.nodeEnv });
    });
  } catch {
    logEvent("error", "startup_failed");
    await shutdown("Startup failure", 1);
  }
}

server.on("error", () => {
  logEvent("error", "server_error");

  void shutdown("HTTP server failure", 1);
});

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});

process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void bootstrap();
