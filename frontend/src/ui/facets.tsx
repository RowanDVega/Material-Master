import type { ReactNode } from "react";
import { X } from "lucide-react";
import type { Area } from "@/lib/types";
import { cx, Tip } from "./core";
import { PlaceGlyph } from "./glyphs";

/** How long the pointer rests on an option before its description shows. */
const HINT_DELAY = 450;

export interface FacetOption { value: string; label: ReactNode; count?: number; hint?: string; icon?: ReactNode }

/** Vertical one-click list (left rail). Options with 0 hits stay visible but dimmed. */
export function FacetList({ title, value, onChange, options, allLabel = "全部", allCount }: {
  title: string; value: string; onChange: (v: string) => void; options: FacetOption[]; allLabel?: string; allCount?: number;
}) {
  const item = (v: string, label: ReactNode, count: number | undefined, hint?: string, icon?: ReactNode) => (
    <Tip key={v || "__all"} text={hint} side="right" delay={HINT_DELAY}>
    <button type="button" onClick={() => onChange(v === value ? "" : v)}
      className={cx("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors",
        v === value ? "bg-accent-soft font-medium text-accent-ink" : "text-ink-2 hover:bg-sunken hover:text-ink",
        count === 0 && v !== value && "opacity-45")}>
      <span className="flex min-w-0 items-center gap-2">{icon}<span className="truncate">{label}</span></span>
      {count !== undefined && <span className={cx("num text-[12px]", v === value ? "text-accent-ink/70" : "text-ink-3")}>{count}</span>}
    </button>
    </Tip>
  );
  return (
    <nav className="space-y-0.5">
      <div className="label mb-1.5 px-2.5">{title}</div>
      {item("", allLabel, allCount)}
      {options.map((o) => item(o.value, o.label, o.count, o.hint, o.icon))}
    </nav>
  );
}

function RailItem({ label, count, active, onClick, small, icon }: { label: string; count?: number; active: boolean; onClick: () => void; small?: boolean; icon?: ReactNode }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={cx("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left transition-colors",
        small ? "py-1 text-[12.5px]" : "py-1.5 text-[13px]",
        active ? "bg-accent-soft font-medium text-accent-ink" : "text-ink-2 hover:bg-sunken hover:text-ink")}>
      <span className="flex min-w-0 items-center gap-2">{icon}<span className="truncate">{label}</span></span>
      {count !== undefined && <span className={cx("num text-[12px]", active ? "text-accent-ink/70" : "text-ink-3")}>{count}</span>}
    </button>
  );
}

export function AreaFilterRail({ areas, area, scene, onChange, showTaskCounts }: {
  areas?: Area[]; area: string; scene: string; onChange: (area: string, scene: string) => void; showTaskCounts?: boolean;
}) {
  return (
    <>
      <div className="label mb-1.5 px-2.5">场景区</div>
      <nav className="space-y-0.5">
        <RailItem active={!area} onClick={() => onChange("", "")} label="全部" />
        {areas?.filter((a) => !a.archived).map((a) => (
          <div key={a.id}>
            <RailItem active={area === a.id && !scene} onClick={() => onChange(area === a.id && !scene ? "" : a.id, "")}
              label={a.name} count={showTaskCounts ? a.stats.total : undefined} icon={<PlaceGlyph icon={a.icon} size="xs" />} />
            {area === a.id && a.scenes.length > 0 && (
              <div className="my-0.5 ml-3 border-l border-line pl-1.5">
                {a.scenes.map((s) => (
                  <RailItem key={s.id} small active={scene === s.id} onClick={() => onChange(a.id, scene === s.id ? "" : s.id)}
                    label={s.name} count={showTaskCounts ? s.task_count : undefined} icon={<PlaceGlyph icon={s.icon || a.icon} size="xs" />} />
                ))}
              </div>
            )}
          </div>
        ))}
      </nav>
    </>
  );
}

/** Horizontal set of toggle chips, every option visible — used inside the filter panel. */
export function ChipGroup({ title, value, onChange, options, required }: {
  title?: string; value: string; onChange: (v: string) => void; options: FacetOption[]; required?: boolean;
}) {
  return (
    <div>
      {title && <div className="label mb-2">{title}</div>}
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <Tip key={o.value} text={o.hint} delay={HINT_DELAY}>
          <button type="button" onClick={() => onChange(o.value === value && !required ? "" : o.value)}
            className={cx("inline-flex h-7 items-center gap-1.5 rounded-full border text-[12.5px] transition-colors", o.icon ? "pr-3 pl-1" : "px-3",
              o.value === value ? "border-accent bg-accent-soft font-medium text-accent-ink"
                : "border-line text-ink-2 hover:border-line-strong hover:text-ink",
              o.count === 0 && o.value !== value && "opacity-45")}>
            {o.icon}{o.label}
            {o.count !== undefined && <span className="num text-[11.5px] text-ink-3">{o.count}</span>}
          </button>
          </Tip>
        ))}
      </div>
    </div>
  );
}

/** A removable tag showing an active filter. */
export function FilterTag({ children, onRemove }: { children: ReactNode; onRemove: () => void }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-full bg-accent-soft pr-1 pl-3 text-[12.5px] font-medium text-accent-ink">
      {children}
      <button type="button" onClick={onRemove} aria-label="移除筛选"
        className="grid size-5 place-items-center rounded-full hover:bg-accent/15"><X className="size-3" /></button>
    </span>
  );
}
