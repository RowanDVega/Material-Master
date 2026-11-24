import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as RPopover from "@radix-ui/react-popover";
import { Package, Plus, Search } from "lucide-react";
import { api } from "@/lib/api";
import { useDebounced } from "@/lib/hooks";
import type { MaterialSummary, Page } from "@/lib/types";
import { cx, Spinner } from "@/ui/core";
import { PurchaseBadge } from "@/ui/status";

/** Search-as-you-type combobox for adding materials to a task. */
export function MaterialPicker({ onPick, onCreate, exclude = [] }: {
  onPick: (m: MaterialSummary) => void; onCreate: (name: string) => void; exclude?: string[];
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = useDebounced(q.trim(), 200);
  const input = useRef<HTMLInputElement>(null);
  const { data, isFetching } = useQuery({
    queryKey: ["materials", "pick", query], enabled: open,
    queryFn: () => api.get<Page<MaterialSummary>>("/api/materials", { q: query, page_size: 12, sort: query ? "name" : "updated" }),
  });
  const items = (data?.items ?? []).filter((m) => !exclude.includes(m.id));
  const pick = (m: MaterialSummary) => { onPick(m); setQ(""); setActive(0); input.current?.focus(); };

  return (
    <RPopover.Root open={open} onOpenChange={setOpen}>
      <RPopover.Anchor asChild>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
          <input ref={input} value={q} onFocus={() => setOpen(true)}
            onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
              if (e.key === "Enter") { e.preventDefault(); if (items[active]) pick(items[active]); else if (q.trim()) { onCreate(q.trim()); setOpen(false); } }
              if (e.key === "Escape") setOpen(false);
            }}
            placeholder="搜索物料名称、编号或别名，回车添加…" className="field pl-9" />
          {isFetching && <Spinner className="absolute top-1/2 right-3 -translate-y-1/2" />}
        </div>
      </RPopover.Anchor>
      <RPopover.Portal>
        <RPopover.Content align="start" sideOffset={6} onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => { if (e.target === input.current) e.preventDefault(); }}
          className="anim-pop z-50 w-[var(--radix-popover-trigger-width)] min-w-[420px] overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shadow-pop)]">
          <div className="scroll-thin max-h-80 overflow-y-auto p-1">
            {items.map((m, i) => (
              <button key={m.id} type="button" onMouseEnter={() => setActive(i)} onClick={() => pick(m)}
                className={cx("flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left", i === active && "bg-sunken")}>
                {m.photo ? <img src={m.photo} alt="" className="size-9 rounded-md object-cover ring-1 ring-line" />
                  : <span className="grid size-9 place-items-center rounded-md bg-sunken text-ink-3"><Package className="size-4" /></span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium">{m.name}</span>
                  <span className="block truncate text-[12px] text-ink-3">{m.code} · {m.category_label}{m.spec ? ` · ${m.spec}` : ""}</span>
                </span>
                <PurchaseBadge status={m.purchase.status} />
              </button>
            ))}
            {data && items.length === 0 && <div className="px-3 py-4 text-center text-[12.5px] text-ink-3">没有找到“{query}”</div>}
          </div>
          <button type="button" onClick={() => { onCreate(q.trim()); setOpen(false); }}
            className={cx("flex w-full items-center gap-2 border-t border-line px-3.5 py-2.5 text-left text-[13px] font-medium text-accent hover:bg-accent-soft/50",
              active === items.length && "bg-accent-soft/50")}>
            <Plus className="size-4" />新建物料{q.trim() ? `“${q.trim()}”` : ""}
          </button>
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}
