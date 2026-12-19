const API_URL = "/api";
export const sessionEndedEvent = "chatty:session-ended";
const publicWrites = new Set(["/auth/login", "/auth/register", "/auth/password/request", "/auth/password/reset", "/auth/email/verify"]);
let sessionId: string | null = null;
let csrf: { sessionId: string; value: string } | undefined;

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly retryAfter?: number) {
    super(message);
  }
}

export function getSessionId() {
  return sessionId;
}

export function setSessionId(id: string | null) {
  if (id !== sessionId) csrf = undefined;
  sessionId = id;
}

function verifyCurrentSession(id: string | null) {
  if (getSessionId() !== id) throw new DOMException("The session changed", "AbortError");
}

function notifyInvalidSession(token: string | null) {
  if (token && typeof window !== "undefined" && getSessionId() === token) {
    window.dispatchEvent(new Event(sessionEndedEvent));
  }
}

export async function apiResponse(path: string, options: RequestInit = {}): Promise<Response> {
  const id = getSessionId();
  const isPublic = publicWrites.has(path) || path === "/service-status";
  if (!id && !isPublic) throw new ApiRequestError("Sign in to continue.", 401, "INVALID_SESSION");
  const response = await sessionRequest(path, options, id);
  if (!isPublic) verifyCurrentSession(id);
  return response;
}

async function sessionRequest(path: string, options: RequestInit, id: string | null) {
  if (id && !/^[a-f0-9]{64}$/.test(id) && !publicWrites.has(path)) {
    throw new TypeError("The account is unlocked for offline use.");
  }
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.delete("Authorization");
  if (id && !publicWrites.has(path)) headers.set("X-Chatty-Session", id);
  const method = (options.method ?? "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && !publicWrites.has(path)) {
    headers.set("X-Chatty-CSRF", await requestCsrf(id, options.signal ?? undefined));
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: "same-origin",
    headers
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && data.code === "INVALID_SESSION") notifyInvalidSession(id);
    throw new ApiRequestError(data.message || "Request failed", response.status, data.code,
      Number(response.headers.get("Retry-After")) || undefined);
  }

  return response;
}

export async function readBrowserSession<T>(signal: AbortSignal): Promise<{ user: T; sessionId: string }> {
  const response = await sessionRequest("/auth/me", { signal, cache: "no-store" }, null);
  return response.json();
}

async function requestCsrf(id: string | null, signal?: AbortSignal) {
  signal?.throwIfAborted();
  verifyCurrentSession(id);
  if (id && csrf?.sessionId === id) return csrf.value;
  const { csrfToken } = await fetchSessionCsrf(id, signal);
  if (id) csrf = { sessionId: id, value: csrfToken };
  return csrfToken;
}

async function fetchSessionCsrf(id: string | null, signal?: AbortSignal) {
  signal?.throwIfAborted();
  verifyCurrentSession(id);
  const result = await apiFetch<{ csrfToken: string; sessionId: string }>("/auth/csrf", { signal, cache: "no-store" });
  verifyCurrentSession(id);
  if (!id || result.sessionId !== id || !/^[a-f0-9]{64}$/.test(result.csrfToken)) {
    throw new Error("Could not verify the session request");
  }
  return result;
}

export async function getSocketCredentials(id: string, signal: AbortSignal) {
  const { csrfToken } = await fetchSessionCsrf(id, signal);
  return { csrfToken };
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await apiResponse(path, options);
  return response.json().catch(() => ({})) as Promise<T>;
}

export type UploadKind = "document" | "media" | "camera" | "audio" | "voice";

export type UploadedFile = {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  kind: UploadKind;
};

export function uploadedMessageInfo(file: UploadedFile, caption?: string) {
  const type: "IMAGE" | "AUDIO" | "FILE" = file.mimeType.startsWith("image/") ? "IMAGE" : file.mimeType.startsWith("audio/") ? "AUDIO" : "FILE";
  const label = caption?.trim() || file.fileName;
  const content = type === "FILE" ? JSON.stringify({
    kind: file.mimeType.startsWith("video/") ? "video" : "document",
    title: label.slice(0, 300), fileName: file.fileName, mimeType: file.mimeType, size: file.size
  }) : label;
  return { content, type, attachmentId: file.id };
}

function fileToDataUrl(file: File | Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

export async function updateMediaSession(token: string, method: "POST" | "DELETE", signal?: AbortSignal) {
  let csrfToken: string;
  try {
    csrfToken = await requestCsrf(token, signal);
  } catch (error) {
    if (method === "DELETE" && error instanceof ApiRequestError && error.status === 401 && error.code === "INVALID_SESSION") return;
    throw error;
  }
  const response = await fetch("/api/media/session", {
    method,
    headers: { "X-Chatty-Session": token, "X-Chatty-Media": "1", "X-Chatty-CSRF": csrfToken },
    credentials: "same-origin",
    cache: "no-store",
    signal
  });
  if (method === "DELETE") {
    if (response.status === 204) return;
    if (response.status === 401) {
      const data = await response.json().catch(() => null);
      if (data?.code === "INVALID_SESSION") return;
    }
    throw new ApiRequestError("Server sign-out could not be confirmed.", response.status);
  }
  if (response.status === 401 && !signal?.aborted) notifyInvalidSession(token);
  if (!response.ok) {
    throw new Error("Could not update the media session");
  }
}

export async function uploadChatFile(file: File, kind: UploadKind, signal?: AbortSignal) {
  if (file.size > 50 * 1024 * 1024) throw new Error("File must be 50MB or smaller");
  const id = getSessionId();
  const dataUrl = await fileToDataUrl(file);
  signal?.throwIfAborted();
  verifyCurrentSession(id);

  return apiFetch<{ file: UploadedFile }>("/uploads", {
    method: "POST",
    signal,
    body: JSON.stringify({
      dataUrl,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      kind
    })
  });
}
