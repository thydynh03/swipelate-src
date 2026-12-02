/** Serialize whole-settings writes and reject reads started before a newer edit. */
export function createSettingsSync<T extends object, R>(
  read: () => Promise<T>,
  write: (value: T, patch: Partial<T>) => Promise<R>,
  publish: (value: T) => void,
) {
  let current: T | null = null;
  let revision = 0;
  let readSequence = 0;
  let pending = 0;
  let tail: Promise<unknown> = Promise.resolve();
  const refresh = async () => {
    if (pending) return;
    const version = revision;
    const sequence = ++readSequence;
    const value = await read();
    if (pending || version !== revision || sequence !== readSequence) return;
    current = value;
    publish(value);
  };
  const update = (patch: Partial<T>): Promise<R> => {
    if (!current) return Promise.reject(new Error("Settings are not loaded"));
    const next = { ...current, ...patch };
    current = next;
    revision++;
    pending++;
    publish(next);
    const saved = tail.then(() => write(next, patch));
    tail = saved.catch(() => {});
    return saved.finally(() => {
      pending--;
      if (!pending) void refresh().catch(() => {});
    });
  };
  return { refresh, update };
}
