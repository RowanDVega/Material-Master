import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import * as RDialog from "@radix-ui/react-dialog";
import { Box, ListChecks, MapPin, Search } from "lucide-react";
import { api } from "@/lib/api";
import { useDebounced } from "@/lib/hooks";
import type { TaskSummary } from "@/lib/types";
import { cx, Kbd, Spinner } from "@/ui/core";
import { TaskStatusBadge } from "@/ui/status";

interface Results {
  tasks: TaskSummary[];
  materials: { id: string; code: string; name: string; spec: string; archived: boolean; capture_id?: string | null }[];
  scenes: { id: string; name: string; area: { id: string; name: string } }[];
}

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const query = useDebounced(q.trim(), 180);
  const navigate = useNavigate();
  const { data, isFetching } = useQuery({
    queryKey: ["search", query], queryFn: () => api.get<Results>("/api/search", { q: query }), enabled: open && !!query,
  });
  const items = useMemo(() => {
    if (!data) return [];
    return [
      ...data.tasks.map((t) => ({ key: "t" + t.id, to: `/tasks/${t.id}`, icon: <ListChecks className="size-4" />,
        title: t.name_zh || t.name_en, meta: `${t.code} · ${t.area?.name ?? ""}`, extra: <TaskStatusBadge status={t.status} /> })),
      ...data.materials.flatMap((m) => [
        { key: "m" + m.id, to: `/materials/${m.id}`, icon: <Box className="size-4" />,
          title: m.name, meta: `${m.code}${m.spec ? " · " + m.spec : ""}${m.capture_id ? " · Mesh " + m.capture_id : ""}`,
          extra: m.archived ? <span className="text-[12px] text-ink-3">已归档</span> : null },
        ...(m.capture_id ? [{ key: "mesh" + m.id, to: `/meshes/${encodeURIComponent(m.capture_id)}`, icon: <Box className="size-4 text-accent" />,
          title: `查看 3D Mesh · ${m.name}`, meta: `${m.code} · 采集编号 ${m.capture_id}`, extra: null }] : []),
      ]),
      ...data.scenes.map((s) => ({ key: "s" + s.id, to: `/areas/${s.area.id}?scene=${s.id}`, icon: <MapPin className="size-4" />,
        title: s.name, meta: s.area.name, extra: null })),
    ];
  }, [data]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => { if (!open) setQ(""); }, [open]);
  const go = (to: string) => { onOpenChange(false); navigate(to); };

  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="anim-fade fixed inset-0 z-40 bg-[#1d1c1a]/25 backdrop-blur-[2px]" />
        <RDialog.Content className="anim-pop fixed top-[14vh] left-1/2 z-50 w-[min(640px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-pop)]">
          <RDialog.Title className="sr-only">全局搜索</RDialog.Title>
          <div className="flex items-center gap-3 border-b border-line px-4">
            {isFetching ? <Spinner /> : <Search className="size-4 text-ink-3" />}
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索任务名称、编号 T0123、物料、场景…"
              className="h-13 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-3"
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
                if (e.key === "Enter" && items[active]) go(items[active].to);
              }} />
            <Kbd>Esc</Kbd>
          </div>
          <div className="scroll-thin max-h-[52vh] overflow-y-auto p-1.5">
            {!query && <div className="px-3 py-8 text-center text-[13px] text-ink-3">输入关键词，在任务、物料和场景中查找</div>}
            {query && data && items.length === 0 && <div className="px-3 py-8 text-center text-[13px] text-ink-3">没有找到匹配的结果</div>}
            {items.map((item, i) => (
              <button key={item.key} onMouseEnter={() => setActive(i)} onClick={() => go(item.to)}
                className={cx("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left", i === active ? "bg-sunken" : "")}>
                <span className="text-ink-3">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium">{item.title}</span>
                  <span className="block truncate text-[12px] text-ink-3">{item.meta}</span>
                </span>
                {item.extra}
              </button>
            ))}
          </div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
