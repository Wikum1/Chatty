"use client";

import { useEffect, useRef, useState } from "react";

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  processLocally: boolean;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(track: MediaStreamTrack): void;
  abort(): void;
};
type LanguageOptions = { langs: string[]; processLocally: true };
type LocalSpeech = {
  new(): Recognition;
  prototype: Recognition;
  available(options: LanguageOptions): Promise<"available" | "downloadable" | "downloading" | "unavailable">;
  install(options: LanguageOptions): Promise<boolean>;
};
const names: Record<string, string> = { "en-US": "English", "si-LK": "සිංහල", "ta-IN": "தமிழ்" };

function recognizer() {
  if (typeof window === "undefined") return;
  const candidate = (window as unknown as { SpeechRecognition?: LocalSpeech }).SpeechRecognition;
  if (candidate && typeof candidate.available === "function" && typeof candidate.install === "function" &&
    "processLocally" in candidate.prototype) return candidate;
}

export function CallCaptions({ streams }: { streams: { id: number; name: string; stream: MediaStream }[] }) {
  const [lang, setLang] = useState("en-US");
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [lines, setLines] = useState<Record<number, string>>({});
  const audioSources = useRef(streams);
  audioSources.current = streams;
  const session = useRef(0);

  useEffect(() => {
    if (!active) return;
    const speech = recognizer();
    if (!speech) return;
    const ongoing = new Map<number, { track: MediaStreamTrack; instance: Recognition }>();
    let running = true;

    function dispose(id: number) {
      const slot = ongoing.get(id);
      if (!slot) return;
      ongoing.delete(id);
      slot.instance.onend = null;
      slot.instance.onresult = null;
      slot.instance.onerror = null;
      try { slot.instance.abort(); } catch {}
    }

    function refresh() {
      for (const [id, slot] of ongoing) {
        if (!audioSources.current.some((item) => item.id === id && item.stream.getAudioTracks().includes(slot.track)) ||
          slot.track.readyState !== "live") dispose(id);
      }
      for (const { id, name, stream } of audioSources.current) {
        const track = stream.getAudioTracks().find((item) => item.readyState === "live" && !item.muted);
        if (!track || ongoing.has(id)) continue;
        const recognition = new speech!();
        recognition.processLocally = true;
        recognition.lang = lang;
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.onresult = ({ resultIndex, results }) => {
          if (!running || !results.length) return;
          const text = results[Math.max(resultIndex, results.length - 1)]?.[0]?.transcript?.trim();
          if (text) setLines((value) => ({ ...value, [id]: name + ": " + text.slice(0, 500) }));
        };
        recognition.onerror = ({ error }) => {
          if (!running || ["aborted", "no-speech"].includes(error)) return;
          setActive(false);
          setLines({});
          setStatus("On-device captions stopped. Try again on a compatible browser.");
        };
        recognition.onend = () => ongoing.delete(id);
        try {
          recognition.start(track);
          ongoing.set(id, { track, instance: recognition });
        } catch {
          setActive(false);
          setLines({});
          setStatus("This browser could not caption the selected call audio.");
        }
      }
    }

    refresh();
    const timer = setInterval(refresh, 1300);
    return () => {
      running = false;
      clearInterval(timer);
      for (const id of ongoing.keys()) dispose(id);
    };
  }, [active, lang]);

  useEffect(() => {
    const invalidate = session;
    return () => { invalidate.current++; };
  }, []);

  async function toggle() {
    if (active) {
      setActive(false);
      setStatus("");
      setLines({});
      return;
    }
    const selected = recognizer();
    if (!selected) return;
    const attempt = ++session.current;
    const options: LanguageOptions = { langs: [lang], processLocally: true };
    setBusy(true);
    setStatus("");
    try {
      const availability = await selected.available(options);
      if (attempt !== session.current) return;
      if (availability !== "available") {
        if (availability !== "downloadable") throw Error("On-device captions are unavailable in this language.");
        setStatus("Installing the browser's local language pack…");
        if (!await selected.install(options)) throw Error("The browser could not install this language pack.");
      }
      if (attempt !== session.current) return;
      setStatus("");
      setActive(true);
    } catch (cause) {
      if (attempt === session.current) setStatus(cause instanceof Error ? cause.message : "Live captions are unavailable.");
    } finally { if (attempt === session.current) setBusy(false); }
  }

  return <div className="call-accessibility">
    {recognizer() ? <div className="feature-actions">
      <label className="field-label">Caption language<select className="form-input" value={lang}
        disabled={busy || active} onChange={(event) => setLang(event.target.value)}>
        {Object.entries(names).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <button type="button" className="btn-secondary" aria-pressed={active} disabled={busy} onClick={() => void toggle()}>
        {active ? "Turn off captions" : "Turn on private captions"}
      </button>
    </div> : <p className="muted text-sm">This browser does not offer on-device captions.</p>}
    {status && <p className="muted text-sm" role="status">{status}</p>}
    {active && <div className="call-caption-output" role="log" aria-label="Live captions">
      {streams.map(({ id }) => lines[id] && <p key={id} dir="auto">{lines[id]}</p>)}
      {!Object.keys(lines).length && <p className="muted">Listening for speech…</p>}
    </div>}
  </div>;
}
