import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, getIdentity } from "./api";
import type { Account, Area, Meta } from "./types";

export function useMeta() {
  return useQuery({ queryKey: ["meta"], queryFn: () => api.get<Meta>("/api/meta"), staleTime: 5 * 60_000 });
}

export function useAreas() {
  return useQuery({ queryKey: ["areas"], queryFn: () => api.get<Area[]>("/api/areas"), staleTime: 30_000 });
}

/** id → icon key for every area and scene (scenes without their own icon use their area's). */
export function usePlaceIcons() {
  const { data: areas } = useAreas();
  return useMemo(() => {
    const map = new Map<string, string>();
    for (const a of areas ?? []) {
      map.set(a.id, a.icon);
      for (const s of a.scenes) map.set(s.id, s.icon || a.icon);
    }
    return (id?: string | null) => (id ? map.get(id) : undefined);
  }, [areas]);
}

export function useAccount() {
  return useQuery({
    queryKey: ["account"],
    queryFn: () => api.get<{ account: Account | null }>("/api/auth/me").then((r) => r.account),
    staleTime: 60_000,
  });
}

export function useIdentity(): string {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener("taskhub-identity", notify);
      window.addEventListener("storage", notify);
      return () => {
        window.removeEventListener("taskhub-identity", notify);
        window.removeEventListener("storage", notify);
      };
    },
    getIdentity,
  );
}

/** One SSE connection per tab; server pushes topics, we invalidate matching queries. */
export function useLiveUpdates() {
  const client = useQueryClient();
  const [online, setOnline] = useState(true);
  useEffect(() => {
    let source: EventSource | null = null;
    let retry: number | undefined;
    const topicKeys: Record<string, string[][]> = {
      tasks: [["tasks"], ["task"], ["dashboard"], ["areas"], ["counts"], ["search"], ["materials"]],
      reviews: [["reviews"], ["review-stats"], ["dashboard"]],
      materials: [["materials"], ["material"], ["dashboard"], ["meshes"]],
      meshes: [["meshes"], ["material"], ["materials"]],
      purchasing: [["purchasing"], ["material"], ["materials"], ["dashboard"], ["areas"]],
      areas: [["areas"], ["dashboard"], ["materials"]],
    };
    const connect = () => {
      source = new EventSource("/api/events");
      source.onopen = () => setOnline(true);
      source.onmessage = (event) => {
        const { topics } = JSON.parse(event.data) as { topics: string[] };
        const keys = new Set(topics.flatMap((t) => topicKeys[t] ?? []).map((k) => JSON.stringify(k)));
        keys.forEach((k) => client.invalidateQueries({ queryKey: JSON.parse(k) }));
      };
      source.onerror = () => {
        setOnline(false);
        source?.close();
        retry = window.setTimeout(connect, 3000);
      };
    };
    connect();
    const refocus = () => document.visibilityState === "visible" && client.invalidateQueries();
    document.addEventListener("visibilitychange", refocus);
    return () => {
      source?.close();
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", refocus);
    };
  }, [client]);
  return online;
}

export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

/** Persist simple UI state (filters) per page in localStorage. */
export function useStoredState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem("taskhub." + key);
      return raw ? { ...initial, ...JSON.parse(raw) } : initial;
    } catch {
      return initial;
    }
  });
  const update = (next: T) => {
    setValue(next);
    localStorage.setItem("taskhub." + key, JSON.stringify(next));
  };
  return [value, update];
}
