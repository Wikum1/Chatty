import type { Socket } from "socket.io-client";

export function readNotificationLink(search: string) {
  const input = new URLSearchParams(search);
  const open = input.get("open");
  const via = input.get("via");
  if (!open || !/^\d{1,10}$/.test(open) || (via !== "message" && via !== "call")) return null;
  const chatId = Number(open);
  return chatId > 0 && chatId <= 2147483647 ? { chatId, via } : null;
}

export function notificationQuery(search: string) {
  const link = readNotificationLink(search);
  return link ? "?open=" + link.chatId + "&via=" + link.via : "";
}

export function lookupCallWhenConnected<T>(socket: Pick<Socket, "connected" | "on" | "off">,
  lookup: () => Promise<T | null>, complete: (call: T | null) => void) {
  let attempt = 0;
  const invalidate = () => { attempt++; };
  const connect = () => {
    if (!socket.connected) return;
    const request = ++attempt;
    void lookup().catch(() => null).then((call) => {
      if (socket.connected && attempt === request) complete(call);
    });
  };
  socket.on("connect", connect);
  socket.on("disconnect", invalidate);
  connect();
  return () => {
    invalidate();
    socket.off("connect", connect);
    socket.off("disconnect", invalidate);
  };
}
