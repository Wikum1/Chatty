const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";
export const sessionEndedEvent = "chatty:session-ended";

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly retryAfter?: number) {
    super(message);
  }
}

export function getToken() {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("chatty_token");
}

function notifyInvalidSession(token: string | null) {
  if (token && typeof window !== "undefined" && getToken() === token) {
    window.dispatchEvent(new Event(sessionEndedEvent));
  }
}

export async function apiResponse(path: string, options: RequestInit = {}): Promise<Response> {
  const token = getToken();

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && data.code === "INVALID_SESSION") notifyInvalidSession(token);
    throw new ApiRequestError(data.message || "Request failed", response.status, data.code,
      Number(response.headers.get("Retry-After")) || undefined);
  }

  return response;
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
  const response = await fetch("/api/media/session", {
    method,
    headers: { Authorization: `Bearer ${token}`, "X-Chatty-Media": "1" },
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
  const dataUrl = await fileToDataUrl(file);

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
