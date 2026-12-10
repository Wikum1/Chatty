"use client";

import { useEffect, useRef, useState } from "react";
import { useSocket } from "@/contexts/SocketContext";
import { aiTool, canShareText, type AiProvider, type aiLanguages } from "@/lib/ai";
import type { Message } from "@/lib/types";

export type TranslationSetup = { chatId: number; provider: AiProvider; language: keyof typeof aiLanguages };
type Translation = { source: string; text: string };

export function useLiveTranslation(setup: TranslationSetup | null, chatId: number | undefined, userId: number) {
  const { socket } = useSocket();
  const [result, setResult] = useState<{ setup: TranslationSetup; translations: Map<number, Translation> }>();
  const [failure, setFailure] = useState<{ setup: TranslationSetup; text: string }>();
  const reload = useRef(0);

  useEffect(() => {
    if (!setup || !socket || chatId !== setup.chatId) return;
    const stage = ++reload.current;
    const controller = new AbortController();
    const pending = new Map<number, Message>();
    const completed = new Set<number>();
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    let lastStart = 0;

    function advance() {
      if (controller.signal.aborted || running || !pending.size) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void translate(); }, Math.max(0, lastStart + 6500 - Date.now()));
    }

    async function translate() {
      if (!setup || controller.signal.aborted || running) return;
      const next = pending.values().next().value;
      if (!next) return;
      pending.delete(next.id);
      if (!canShareText(next)) { advance(); return; }
      running = true;
      lastStart = Date.now();
      try {
        const translated = await aiTool<{ text: string }>({
          task: "translate", live: true, chatId: setup.chatId, messageId: next.id, expectedText: next.content, language: setup.language
        }, setup.provider, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
        if (controller.signal.aborted || stage !== reload.current) return;
        completed.add(next.id);
        if (completed.size > 100) completed.delete(completed.values().next().value!);
        setResult((previous) => {
          const values = previous?.setup === setup ? new Map(previous.translations) : new Map<number, Translation>();
          values.set(next.id, { source: next.content, text: translated.text });
          if (values.size > 100) values.delete(values.keys().next().value!);
          return { setup, translations: values };
        });
        setFailure(undefined);
      } catch {
        if (!controller.signal.aborted && stage === reload.current) {
          setFailure({ setup, text: "A live translation was unavailable. You can still translate that message manually." });
        }
      } finally { running = false; advance(); }
    }

    function receive(message: Message) {
      if (message.chatId !== chatId || message.senderId === userId || completed.has(message.id) ||
        !canShareText(message) || message.expiresAt) return;
      if (pending.size >= 6) return;
      pending.set(message.id, message);
      advance();
    }

    function remove(message: Message) {
      pending.delete(message.id);
      setResult((previous) => {
        if (!previous || previous.setup !== setup || !previous.translations.has(message.id)) return previous;
        const values = new Map(previous.translations);
        values.delete(message.id);
        return { ...previous, translations: values };
      });
    }

    socket.on("receive_message", receive);
    socket.on("message_edited", remove);
    socket.on("message_deleted", remove);
    return () => {
      controller.abort();
      clearTimeout(timer);
      socket.off("receive_message", receive);
      socket.off("message_edited", remove);
      socket.off("message_deleted", remove);
    };
  }, [chatId, setup, socket, userId]);

  const active = !!setup && setup.chatId === chatId;
  return { active, translations: active && result?.setup === setup ? result?.translations : undefined,
    error: active && failure?.setup === setup ? failure?.text : undefined };
}
