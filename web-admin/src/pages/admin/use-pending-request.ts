import { useState } from 'react';

export function usePendingRequest<T>(storage: string, keyOf: (entry: T) => string) {
  function read(): T | null {
    try { return JSON.parse(sessionStorage.getItem(storage) || 'null'); }
    catch { return null; }
  }
  const [pending, setPending] = useState<T | null>(read);

  function persist(entry: T) {
    sessionStorage.setItem(storage, JSON.stringify(entry));
    setPending(entry);
  }

  function isCurrent(entry: T) {
    const saved = read();
    return saved !== null && keyOf(saved) === keyOf(entry);
  }

  function clearKey(expectedKey: string, synchronize = false) {
    const saved = read();
    const matches = saved !== null && keyOf(saved) === expectedKey;
    if (!matches && !synchronize) return false;
    if (matches) sessionStorage.removeItem(storage);
    // A callback from an earlier mount may finish after the operator has started a new request.
    setPending(current => current && keyOf(current) === expectedKey ? (matches ? null : saved) : current);
    return matches;
  }
  function clear(entry = pending) {
    return entry ? clearKey(keyOf(entry), true) : false;
  }
  return { pending, persist, clear, clearKey, isCurrent };
}
