export type VideoEffect = "off" | "blur" | "background";
export type ProcessedCamera = { track: MediaStreamTrack; close: () => void };

export async function processCamera(raw: MediaStreamTrack, effect: Exclude<VideoEffect, "off">, onFailure: () => void): Promise<ProcessedCamera> {
  const { FilesetResolver, ImageSegmenter } = await import("@mediapipe/tasks-vision");
  const base = "/call-effects";
  const runtime = await FilesetResolver.forVisionTasks(base + "/runtime-0.10.21");
  const segmenter = await ImageSegmenter.createFromOptions(runtime, {
    baseOptions: { modelAssetPath: base + "/selfie_segmenter_landscape.tflite", delegate: "CPU" },
    runningMode: "VIDEO", outputCategoryMask: false, outputConfidenceMasks: true
  });
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([raw]);

  const output = document.createElement("canvas");
  const source = document.createElement("canvas");
  const maskCanvas = document.createElement("canvas");
  const cutout = document.createElement("canvas");
  const background = output.getContext("2d", { alpha: false });
  const frame = source.getContext("2d", { alpha: false });
  const mask = maskCanvas.getContext("2d");
  const person = cutout.getContext("2d");
  let loop = 0;
  let stopped = false;
  let track: MediaStreamTrack | undefined;

  function close() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(loop);
    track?.stop();
    segmenter.close();
    video.pause();
    video.srcObject = null;
  }

  try {
    await video.play();
    if (!background || !frame || !mask || !person || !output.captureStream || !video.videoWidth ||
      raw.readyState !== "live" || (effect === "blur" && !("filter" in background))) {
      throw Error("This camera or browser does not support background effects.");
    }
    const ratio = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    output.width = source.width = cutout.width = Math.max(2, Math.round(video.videoWidth * ratio));
    output.height = source.height = cutout.height = Math.max(2, Math.round(video.videoHeight * ratio));
    const { width, height } = output;
    const gradient = background.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#29264b");
    gradient.addColorStop(0.55, "#40536f");
    gradient.addColorStop(1, "#28706a");
    let maskImage: ImageData | undefined;

    function draw(now: number) {
      frame!.drawImage(video, 0, 0, width, height);
      segmenter.segmentForVideo(source, now, ({ confidenceMasks }) => {
        const foreground = confidenceMasks?.length === 1 ? confidenceMasks[0] : confidenceMasks?.[1];
        if (!foreground) throw Error("Person segmentation could not produce a mask.");
        if (!maskImage || maskImage.width !== foreground.width || maskImage.height !== foreground.height) {
          maskCanvas.width = foreground.width;
          maskCanvas.height = foreground.height;
          maskImage = mask!.createImageData(foreground.width, foreground.height);
        }
        const confidence = foreground.getAsFloat32Array();
        for (let pixel = 0; pixel < confidence.length; pixel++) {
          maskImage.data[pixel * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, (confidence[pixel] - 0.33) / 0.35)));
        }
        mask!.putImageData(maskImage, 0, 0);
        person!.globalCompositeOperation = "source-over";
        person!.clearRect(0, 0, width, height);
        person!.drawImage(source, 0, 0);
        person!.globalCompositeOperation = "destination-in";
        person!.drawImage(maskCanvas, 0, 0, width, height);
        if (effect === "blur") {
          background!.filter = "blur(16px)";
          background!.drawImage(source, -28, -28, width + 56, height + 56);
          background!.filter = "none";
        } else {
          background!.fillStyle = gradient;
          background!.fillRect(0, 0, width, height);
        }
        background!.drawImage(cutout, 0, 0);
      });
    }

    let last = performance.now();
    draw(last);
    track = output.captureStream(15).getVideoTracks()[0];
    if (!track) throw Error("The browser did not create a processed camera track.");
    const tick = (now: number) => {
      if (stopped) return;
      try {
        if (raw.readyState !== "live") throw Error("Camera closed");
        if (now - last >= 64 && video.readyState >= 2) {
          draw(now);
          last = now;
        }
        loop = requestAnimationFrame(tick);
      } catch {
        close();
        onFailure();
      }
    };
    loop = requestAnimationFrame(tick);
    return { track, close };
  } catch (cause) {
    close();
    throw cause;
  }
}
