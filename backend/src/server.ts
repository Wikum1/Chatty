import http from "http";
import { app } from "./app.js";
import { config } from "./config.js";
import { prisma } from "./prisma.js";
import { initSocket } from "./socket/index.js";

const server = http.createServer(app);
initSocket(server);

server.listen(config.port, () => {
  console.log(`Chatty API running on http://localhost:${config.port}`);
});

process.on("SIGINT", async () => {
  await prisma.$disconnect();
  process.exit(0);
});
