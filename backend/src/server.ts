import http from "http";
import { app } from "./app.js";
import { config } from "./config.js";
import { prisma } from "./prisma.js";
import { initSocket } from "./socket/index.js";

const server = http.createServer(app);
const io = initSocket(server);

server.listen(config.port, () => {
  console.log(`Chatty API running on http://localhost:${config.port}`);
});

async function shutdown() {
  await io.close();
  await io.drainPresence();
  await prisma.$disconnect();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
