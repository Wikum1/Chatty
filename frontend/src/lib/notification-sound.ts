export type SoundChoice = "default" | "chime" | "tap" | "custom";
export type SoundPreference = { choice: SoundChoice; audio?: string };
const storageKey = (userId: number) => "chatty:notification-sound:" + userId;
const tones = {
  default: [[660, 0, .26]],
  chime: [[523, 0, .2], [784, .13, .32]],
  tap: [[432, 0, .14]]
} as const;

function validSound(audio: unknown): audio is string {
  return typeof audio === "string" && audio.length <= 349_600 &&
    /^data:audio\/(?:mpeg|wav|ogg);base64,[A-Za-z0-9+/]+={0,2}$/.test(audio);
}

export function readNotificationSound(userId: number): SoundPreference {
  try {
    const { choice, audio } = JSON.parse(localStorage.getItem(storageKey(userId)) || "{}");
    const saved = validSound(audio) ? audio : undefined;
    return {
      choice: choice === "chime" || choice === "tap" || (choice === "custom" && saved) ? choice : "default",
      audio: saved
    };
  } catch { return { choice: "default" }; }
}

export function storeNotificationSound(userId: number, sound: SoundPreference) {
  localStorage.setItem(storageKey(userId), JSON.stringify(sound));
}

export function readSoundFile(file: File) {
  const accepted: Record<string, string> = { "audio/mpeg": "audio/mpeg", "audio/wav": "audio/wav", "audio/x-wav": "audio/wav",
    "audio/wave": "audio/wav", "audio/ogg": "audio/ogg" };
  const canonical = accepted[file.type];
  if (!canonical || !file.size || file.size > 256 * 1024) return Promise.reject(new Error("INVALID_AUDIO"));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("INVALID_AUDIO"));
    reader.onload = () => {
      const value = String(reader.result);
      const audio = "data:" + canonical + ";base64," + value.slice(value.indexOf(",") + 1);
      if (validSound(audio)) resolve(audio);
      else reject(new Error("INVALID_AUDIO"));
    };
    reader.readAsDataURL(file);
  });
}

export async function playNotificationSound(context: AudioContext, sound: SoundPreference, signal?: AbortSignal) {
  if (context.state !== "running" || signal?.aborted) return;
  if (sound.choice === "custom" && sound.audio) {
    const player = new Audio(sound.audio);
    player.volume = .42;
    const timeout = setTimeout(stop, 3500);
    function stop() {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", stop);
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    player.addEventListener("ended", stop, { once: true });
    signal?.addEventListener("abort", stop, { once: true });
    try { await player.play(); }
    catch (cause) { stop(); throw cause; }
    return;
  }
  const now = context.currentTime;
  for (const [frequency, offset, duration] of tones[sound.choice === "custom" ? "default" : sound.choice]) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = now + offset;
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(.09, start);
    gain.gain.exponentialRampToValueAtTime(.001, start + duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(start);
    oscillator.stop(start + duration + .01);
  }
}
