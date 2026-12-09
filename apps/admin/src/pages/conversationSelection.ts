/** Show the latest requested chat and ignore a detail response that is already stale. */
export function selectConversation<T extends { id: string }>(
  current: T | null,
  detail: T,
  requestedId: string | null = detail.id,
): T | null {
  return detail.id === requestedId ? detail : current;
}
