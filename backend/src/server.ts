import http from "http";
import { app } from "./app.js";
import { config } from "./config.js";
import { prisma } from "./prisma.js";
import { initSocket } from "./socket/index.js";
import { startMessageMaintenance } from "./services/scheduled-messages.service.js";

const server = http.createServer(app);
const io = initSocket(server);
const stopMaintenance = startMessageMaintenance();

server.listen(config.port, () => {
  console.log(`Chatty API running on http://localhost:${config.port}`);
});

async function shutdown() {
  await stopMaintenance();
  await io.drainCalls();
  await io.close();
  await io.drainPresence();
  await prisma.$disconnect();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
