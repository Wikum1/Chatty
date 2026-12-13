export async function showMessageNotification(userId: number, chatId: number, messageId: number, body: string, signal: AbortSignal) {
  const tag = `chatty:${userId}:${messageId}`;
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (signal.aborted) return;
  if (!registration?.active || typeof registration.showNotification !== "function") {
    const notification = new Notification("Chatty", { body, tag, silent: true });
    notification.onclick = () => { window.focus(); notification.close(); };
    return;
  }

  const show = async () => {
    const existing = await registration.getNotifications({ tag });
    if (signal.aborted || existing.length) return;
    await registration.showNotification("Chatty", { body, tag, silent: true,
      data: { kind: "message", chatId, socketUserId: userId } });
  };
  if (navigator.locks) await navigator.locks.request(tag, { signal }, show);
  else await show();
}
