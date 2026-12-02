export function startConversationPolling(
  refresh: () => void | Promise<void>,
  scheduler: Pick<Window, "setInterval" | "clearInterval"> = window,
): () => void {
  void refresh();
  const timer = scheduler.setInterval(() => void refresh(), 10_000);
  return () => scheduler.clearInterval(timer);
}
