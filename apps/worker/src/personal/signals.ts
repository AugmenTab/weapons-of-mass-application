/**
 * Being asked to end (`docker compose down`, Ctrl-C) is the stop flag for this process: nothing new
 * is read, typed or sent, what is under way is put on record, and then it ends by itself.
 */
export function stopWhenAsked(): void {
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
    process.on(s, () => {
      process.env.WMA_STOP = '1';
    });
}
