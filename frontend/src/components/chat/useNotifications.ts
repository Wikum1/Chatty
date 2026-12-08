"use client";

import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import { apiFetch } from "@/lib/api";
import type { AccountPreferences, Chat, Message } from "@/lib/types";

export function useNotifications(userId: number | undefined, socket: Socket | null, chats: Chat[], selectedChatId?: number) {
  const [preferences, setPreferences] = useState<AccountPreferences | null>(null);
  const [unread, setUnread] = useState(0);
  const latest = useRef({ selectedChatId, chats, preferences });
  latest.current = { selectedChatId, chats, preferences };
  const audio = useRef<AudioContext | null>(null);

  useEffect(() => {
    setUnread(0);
    setPreferences(null);
    if (!userId) return;
    const controller = new AbortController();
    const heard = new Set<number>();
    let timer: ReturnType<typeof setTimeout>;
    let countRequest = 0;
    const refresh = () => {
      const id = ++countRequest;
      void apiFetch<{ unread: number }>("/users/notifications?countOnly=1", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      }).then((result) => {
        if (!controller.signal.aborted && id === countRequest) setUnread(result.unread);
      }).catch(() => {});
    };
    const queue = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 260);
    };
    const load = () => {
      void apiFetch<AccountPreferences>("/users/preferences", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      }).then((value) => { if (!controller.signal.aborted) setPreferences(value); }).catch(() => {});
      queue();
    };
    const unlockAudio = () => {
      if (!latest.current.preferences?.notificationSounds || typeof AudioContext === "undefined") return;
      try {
        const context = audio.current ??= new AudioContext();
        if (context.state === "suspended") void context.resume().catch(() => {});
      } catch {}
    };
    const receive = (message: Message) => {
      if (message.senderId === userId || message.deletedForEveryone || heard.has(message.id)) return;
      heard.add(message.id);
      if (heard.size > 300) heard.delete(heard.values().next().value!);
      queue();
      const { chats, preferences, selectedChatId } = latest.current;
      const membership = chats.find((item) => item.id === message.chatId)?.members.find((member) => member.userId === userId);
      if (!membership || membership.isMuted || !preferences ||
        (document.visibilityState === "visible" && document.hasFocus() && selectedChatId === message.chatId)) return;
      const tag = "chatty:" + userId + ":" + message.id;
      if (preferences.browserNotifications && typeof Notification !== "undefined" &&
        Notification.permission === "granted" && (document.hidden || !document.hasFocus())) {
        try {
          const body = message.mentions?.some((mention) => mention.userId === userId) ? "You were mentioned in a group" : "You received a message";
          const notice = new Notification("Chatty", { body, tag, silent: true });
          notice.onclick = () => { window.focus(); notice.close(); };
        } catch {}
      }
      const context = audio.current;
      if (preferences.notificationSounds && context?.state === "running") {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.setValueAtTime(660, context.currentTime);
        gain.gain.setValueAtTime(0.09, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + .26);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + .27);
      }
    };
    load();
    socket?.on("receive_message", receive);
    socket?.on("message_deleted", queue);
    socket?.on("chat_removed", queue);
    socket?.on("notifications_changed", queue);
    socket?.on("account_preferences", setPreferences);
    socket?.on("connect", load);
    window.addEventListener("focus", load);
    window.addEventListener("pointerdown", unlockAudio);
    window.addEventListener("keydown", unlockAudio);
    return () => {
      controller.abort();
      clearTimeout(timer);
      socket?.off("receive_message", receive);
      socket?.off("message_deleted", queue);
      socket?.off("chat_removed", queue);
      socket?.off("notifications_changed", queue);
      socket?.off("account_preferences", setPreferences);
      socket?.off("connect", load);
      window.removeEventListener("focus", load);
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
      const context = audio.current;
      audio.current = null;
      if (context) void context.close().catch(() => {});
    };
  }, [socket, userId]);

  async function save(changes: Partial<AccountPreferences>) {
    const value = await apiFetch<AccountPreferences>("/users/preferences", {
      method: "PATCH", body: JSON.stringify(changes)
    });
    setPreferences(value);
  }

  return { unread, setUnread, preferences, save };
}
