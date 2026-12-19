import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { transformSync } from "../../backend/node_modules/esbuild/lib/main.js";

const root = new URL("../", import.meta.url);
const server = createServer((request, response) => {
  if (request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html" }).end('<script type="module" src="/test/offline-vault-scenario"></script>');
    return;
  }
  if (!/^\/(?:test\/offline-vault-scenario|src\/lib\/(?:api|offline-store|offline-vault|messageQueue))$/.test(request.url)) {
    response.writeHead(404).end();
    return;
  }
  const code = readFileSync(new URL(request.url.slice(1) + ".ts", root), "utf8");
  response.writeHead(200, { "Content-Type": "text/javascript" }).end(transformSync(code, { loader: "ts", format: "esm" }).code);
});
await once(server.listen(0, "127.0.0.1"), "listening");
const profile = await mkdtemp(join(tmpdir(), "chatty-a3-browser-"));
const browserPath = process.env.CHATTY_TEST_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const browser = spawn(browserPath, [
  "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--no-proxy-server",
  "--disable-gpu", "--no-sandbox", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"
], { windowsHide: true, stdio: "ignore" });
let browserError;
browser.on("error", (error) => { browserError = error; });
let websocket;
try {
  let port;
  for (let i = 0; i < 80 && !port; i++) {
    if (browserError) throw browserError;
    port = (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split(/\r?\n/)[0];
    if (!port) await delay(150);
  }
  assert.ok(port, "Headless browser did not start");
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = pages.find(({ type, url }) => type === "page" && url === "about:blank");
  assert.ok(page, "Headless browser did not open a test page");
  websocket = new WebSocket(page.webSocketDebuggerUrl);
  await once(websocket, "open", { signal: AbortSignal.timeout(5000) });
  let id = 0;
  async function call(method, params) {
    const request = ++id;
    const response = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Browser test timed out")), 10000);
      function receive(event) {
        const data = JSON.parse(event.data);
        if (data.id !== request) return;
        websocket.removeEventListener("message", receive);
        clearTimeout(timeout);
        if (data.error) reject(new Error(data.error.message));
        else resolve(data.result);
      }
      websocket.addEventListener("message", receive);
    });
    websocket.send(JSON.stringify({ id: request, method, params }));
    return response;
  }
  const navigation = await call("Page.navigate", { url: "http://127.0.0.1:" + server.address().port });
  assert.equal(navigation.errorText, undefined);
  let loaded;
  for (let i = 0; i < 60; i++) {
    loaded = await call("Runtime.evaluate", { expression: 'typeof window.runOfflineVaultScenario === "function"' });
    if (loaded.result?.value) break;
    await delay(100);
  }
  if (!loaded?.result?.value) {
    const state = await call("Runtime.evaluate", { expression: "location.href + ' ' + document.readyState" });
    throw new Error("Offline fixture did not load: " + state.result.value);
  }
  const result = await call("Runtime.evaluate", {
    expression: "window.runOfflineVaultScenario()", awaitPromise: true, returnByValue: true
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  assert.equal(result.result.value, "verified");
  console.log("Edge verified offline encryption, migration, passphrase unlock, file recovery and account isolation.");
} finally {
  websocket?.close();
  if (browser.exitCode === null && browser.pid) {
    const closed = once(browser, "exit", { signal: AbortSignal.timeout(3000) });
    browser.kill();
    await closed.catch(() => {});
  }
  await new Promise((done) => server.close(done));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
