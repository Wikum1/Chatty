import { useCallback, useEffect, useRef, useState } from "react";

const mimeTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg", "audio/mp4"];
type Preview = { chatId: number; file: File; url: string; seconds: number };

export function useVoiceDraft(chatId: number | undefined, onError: (text: string) => void) {
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [draft, setDraft] = useState<Preview | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const startingRef = useRef(false);

  const release = useCallback(() => {
    generation.current++;
    const existing = recorder.current;
    recorder.current = null;
    if (existing && existing.state !== "inactive") existing.stop();
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    startingRef.current = false;
  }, []);

  useEffect(() => {
    setRecording(false);
    setStarting(false);
    setDraft(null);
    return release;
  }, [chatId, release]);

  useEffect(() => {
    if (!draft) return;
    return () => URL.revokeObjectURL(draft.url);
  }, [draft]);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  async function start() {
    if (!chatId || startingRef.current || recorder.current || draft) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onError("Voice recording is not supported in this browser.");
      return;
    }
    const ticket = ++generation.current;
    startingRef.current = true;
    setStarting(true);
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (generation.current !== ticket) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = input;
      const mimeType = mimeTypes.find((mime) => MediaRecorder.isTypeSupported(mime));
      const capture = new MediaRecorder(input, mimeType ? { mimeType } : undefined);
      recorder.current = capture;
      const startedAt = performance.now();
      const chunks: Blob[] = [];
      let bytes = 0;
      capture.ondataavailable = (event) => {
        if (generation.current !== ticket || !event.data.size) return;
        bytes += event.data.size;
        if (bytes > 50 * 1024 * 1024) {
          release();
          setRecording(false);
          onError("Voice recording exceeded the 50MB limit.");
          return;
        }
        chunks.push(event.data);
      };
      capture.onerror = () => {
        if (generation.current !== ticket) return;
        release();
        setRecording(false);
        onError("Voice recording failed. Please try again.");
      };
      capture.onstop = () => {
        input.getTracks().forEach((track) => track.stop());
        if (generation.current !== ticket) return;
        stream.current = null;
        recorder.current = null;
        setRecording(false);
        const type = capture.mimeType || mimeType || "audio/webm";
        const audio = new Blob(chunks, { type });
        if (!audio.size) {
          onError("No voice audio was captured. Try recording a little longer.");
          return;
        }
        const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        const file = new File([audio], `voice-message-${Date.now()}.${extension}`, { type });
        setDraft({ chatId, file, url: URL.createObjectURL(file),
          seconds: Math.max(1, Math.round((performance.now() - startedAt) / 1000)) });
      };
      capture.start(500);
      setSeconds(0);
      setRecording(true);
    } catch {
      if (generation.current === ticket) {
        stream.current?.getTracks().forEach((track) => track.stop());
        stream.current = null;
        recorder.current = null;
        onError("Microphone access is needed to record a voice message.");
      }
    } finally {
      if (generation.current === ticket) {
        startingRef.current = false;
        setStarting(false);
      }
    }
  }

  function stop() {
    const current = recorder.current;
    if (current && current.state !== "inactive") current.stop();
  }

  function discard() {
    release();
    setRecording(false);
    setStarting(false);
    setDraft(null);
  }

  return { recording, starting, seconds, preview: draft?.chatId === chatId ? draft : null, start, stop, discard,
    clearPreview: (file: File) => setDraft((current) => current?.file === file ? null : current) };
}
