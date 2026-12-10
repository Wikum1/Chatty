"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "@/contexts/ThemeContext";
import { playNotificationSound, readNotificationSound, readSoundFile, storeNotificationSound, type SoundChoice, type SoundPreference } from "@/lib/notification-sound";

export function NotificationSoundSettings({ userId }: { userId: number }) {
  const { t } = useTheme();
  const [sound, setSound] = useState(() => readNotificationSound(userId));
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const preview = useRef<AbortController | null>(null);
  const context = useRef<AudioContext | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      preview.current?.abort();
      const audio = context.current;
      context.current = null;
      if (audio) void audio.close().catch(() => {});
    };
  }, []);

  function choose(value: SoundPreference) {
    try {
      storeNotificationSound(userId, value);
      setSound(value);
      setError("");
    } catch { setError(t("This browser could not save the sound.")); }
  }

  async function add(file: File) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    setLoading(true);
    try {
      const audio = await readSoundFile(file);
      if (!signal.aborted) choose({ choice: "custom", audio });
    } catch {
      if (!signal.aborted) setError(t("Choose an MP3, WAV, or Ogg file up to 256 KiB."));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  async function listen() {
    preview.current?.abort();
    const controller = new AbortController();
    preview.current = controller;
    try {
      const audio = context.current ??= new AudioContext();
      if (audio.state === "suspended") await audio.resume();
      if (!controller.signal.aborted) {
        setError("");
        await playNotificationSound(audio, sound, controller.signal);
      }
    } catch {
      if (!controller.signal.aborted) setError(t("This browser could not play the sound."));
    }
  }

  return <div className="dialog-fields">
    <label className="field-label">{t("Notification sound")}
      <select className="form-input" value={sound.choice} onChange={(event) => choose({ ...sound, choice: event.target.value as SoundChoice })}>
        <option value="default">{t("Default")}</option>
        <option value="chime">{t("Chime")}</option>
        <option value="tap">{t("Soft tap")}</option>
        {sound.audio && <option value="custom">{t("Custom audio")}</option>}
      </select>
    </label>
    <label className="field-label">{t("Custom audio")}
      <input type="file" className="form-input" accept=".mp3,.wav,.ogg,audio/mpeg,audio/wav,audio/ogg" disabled={loading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void add(file);
          event.target.value = "";
        }} />
    </label>
    <div className="dialog-actions">
      <button type="button" className="btn-secondary" onClick={() => void listen()}>{t("Preview sound")}</button>
      {sound.audio && <button type="button" className="btn-secondary" onClick={() => choose({
        choice: sound.choice === "custom" ? "default" : sound.choice
      })}>{t("Clear custom audio")}</button>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
