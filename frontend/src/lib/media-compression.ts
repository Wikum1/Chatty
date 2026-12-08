const mib = 1024 * 1024;

function smallerFile(source: File, compressed: Blob, extension: string) {
  if (!compressed.size || compressed.size >= source.size * 0.9) return source;
  return new File([compressed], source.name.replace(/\.[^.]+$/, "") + extension, { type: compressed.type, lastModified: source.lastModified });
}

async function pngCanResize(file: File) {
  const head = new DataView(await file.slice(0, 128 * 1024).arrayBuffer());
  // An animation control chunk must precede the first image data chunk.
  for (let offset = 8; offset + 8 <= head.byteLength;) {
    const size = head.getUint32(offset);
    const kind = head.getUint32(offset + 4);
    if (kind === 0x6163544c) return false;
    if (kind === 0x49444154) return true;
    offset += 12 + size;
  }
  return false;
}

async function resizeImage(file: File) {
  const png = file.type === "image/png";
  if (file.size < mib || (png && !await pngCanResize(file))) return file;
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = png ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.8));
    return blob?.type === type ? smallerFile(file, blob, png ? ".webp" : ".jpg") : file;
  } finally {
    bitmap.close();
  }
}

function waitForMedia(video: HTMLVideoElement, event: "loadedmetadata" | "seeked", signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    video.addEventListener(event, () => resolve(), { once: true, signal });
    video.addEventListener("error", () => reject(Error("Could not decode the selected video")), { once: true, signal });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

async function videoDuration(video: HTMLVideoElement, signal: AbortSignal) {
  if (Number.isFinite(video.duration)) return video.duration;
  // WebM recorded in a browser can lack a duration index until the end is read.
  const end = waitForMedia(video, "seeked", signal);
  video.currentTime = 24 * 60 * 60;
  await end;
  const duration = Number.isFinite(video.duration) ? video.duration : video.currentTime;
  const start = waitForMedia(video, "seeked", signal);
  video.currentTime = 0;
  await start;
  return duration;
}

function recordPlayback(video: HTMLVideoElement, recorder: MediaRecorder, signal: AbortSignal) {
  return new Promise<Blob>((resolve, reject) => {
    const parts: Blob[] = [];
    recorder.addEventListener("dataavailable", ({ data }) => { if (data.size) parts.push(data); }, { signal });
    recorder.addEventListener("error", () => reject(Error("Could not compress the selected video")), { once: true, signal });
    recorder.addEventListener("stop", () => {
      if (video.ended) resolve(new Blob(parts, { type: "video/webm" }));
      else reject(Error("Video compression stopped before the end"));
    }, { once: true, signal });
    video.addEventListener("ended", () => { if (recorder.state !== "inactive") recorder.stop(); }, { once: true, signal });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    recorder.start();
    void video.play().catch(reject);
  });
}

async function reduceVideo(file: File) {
  const mime = "video/webm;codecs=vp8,opus";
  if (file.size < 3 * mib || typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported(mime)) return file;
  const video = document.createElement("video") as HTMLVideoElement & { captureStream?: () => MediaStream };
  if (!video.captureStream) return file;
  const source = URL.createObjectURL(file);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(22000)]);
  let stream: MediaStream | undefined;
  let canvasStream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let frameTimer: ReturnType<typeof setInterval> | undefined;
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    const ready = waitForMedia(video, "loadedmetadata", signal);
    video.src = source;
    await ready;
    const duration = await videoDuration(video, signal);
    if (!(duration > 0 && duration <= 15)) return file;
    stream = video.captureStream();
    if (!stream.getVideoTracks().length) return file;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context || !canvas.captureStream || !video.videoWidth || !video.videoHeight) return file;
    const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(2, 2 * Math.round(video.videoWidth * scale / 2));
    canvas.height = Math.max(2, 2 * Math.round(video.videoHeight * scale / 2));
    function paintFrame(target: CanvasRenderingContext2D) {
      if (video.readyState >= 2) target.drawImage(video, 0, 0, canvas.width, canvas.height);
    }
    paintFrame(context);
    canvasStream = canvas.captureStream(24);
    frameTimer = setInterval(() => paintFrame(context), 1000 / 24);
    const resized = new MediaStream([...canvasStream.getVideoTracks(), ...stream.getAudioTracks()]);
    recorder = new MediaRecorder(resized, {
      mimeType: mime, videoBitsPerSecond: Math.max(250000, Math.min(1500000, Math.floor(file.size * 4 / duration))),
      audioBitsPerSecond: 96000
    });
    const blob = await recordPlayback(video, recorder, signal);
    return smallerFile(file, blob, ".webm");
  } finally {
    if (recorder && recorder.state !== "inactive") recorder.stop();
    controller.abort();
    clearInterval(frameTimer);
    canvasStream?.getTracks().forEach((track) => track.stop());
    stream?.getTracks().forEach((track) => track.stop());
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(source);
  }
}

export async function optimizeChatMedia(file: File) {
  try {
    if ((file.type === "image/jpeg" || file.type === "image/png") && typeof createImageBitmap === "function") {
      return await resizeImage(file);
    }
    if (file.type.startsWith("video/")) return await reduceVideo(file);
  } catch {
    // Preserve the original if browser decoding or encoding is unavailable.
  }
  return file;
}
