import { createHash, createHmac } from "node:crypto";

function clientOrigin() {
  return new URL(process.env.CLIENT_URL || "http://localhost:3000").origin;
}

function cookieName() {
  return clientOrigin().startsWith("https:") ? "__Host-chatty_session" : "chatty_session_dev";
}

export function fixtureHeaders(token) {
  const Origin = clientOrigin();
  if (!token) return { Origin };
  const hash = createHash("sha256").update(token).digest("hex");
  const csrf = createHmac("sha256", process.env.JWT_SECRET).update("chatty/http-csrf/v1:").update(hash).digest("hex");
  return { Origin, Cookie: cookieName() + "=" + token, "X-Chatty-CSRF": csrf };
}

export async function fixtureJson(response) {
  const data = await response.json();
  const prefix = cookieName() + "=";
  const value = response.headers.getSetCookie().find((cookie) => cookie.startsWith(prefix))?.split(";")[0].slice(prefix.length);
  // Tests retain the cookie value for separate devices and for database revocation assertions.
  return value ? { ...data, token: value } : data;
}

export function fixtureSocket(token, origin) {
  const { Cookie, Origin, "X-Chatty-CSRF": csrfToken } = fixtureHeaders(token);
  return { auth: { csrfToken }, extraHeaders: { Cookie, Origin: origin ?? Origin } };
}

export function mediaCookieHeader(response, token) {
  const { Cookie } = fixtureHeaders(token);
  const media = response.headers.getSetCookie().find((value) => value.startsWith("chatty_media="))?.split(";")[0];
  if (!media) throw new Error("Media cookie missing");
  return Cookie + "; " + media;
}
