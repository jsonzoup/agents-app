"use client";
import { useSyncExternalStore } from "react";

export const translate = (dictionary: Record<string, string>) => (key: string, values?: Record<string, unknown>) => (dictionary[key] ?? key).replace(/\{([^}]+)\}/g, (_, name) => String(values?.[name] ?? `{${name}}`));

export function useSource(source: { subscribe: (listener: () => void) => () => void; getSnapshot: () => any }, select: (value: any) => any = value => value) {
  return select(useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot));
}
