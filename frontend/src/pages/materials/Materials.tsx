import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ExternalLink, Inbox, Package, Plus, Search, SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/api";
import { useAreas, useDebounced, useMeta } from "@/lib/hooks";
import type { MaterialFacets, MaterialSummary, Page as PageData } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Empty, Input, Pagination, Segmented, Select, Skeleton, Tip } from "@/ui/core";
import { AreaFilterRail, ChipGroup, FilterTag } from "@/ui/facets";
import { CategoryGlyph } from "@/ui/glyphs";
import { Popover } from "@/ui/overlay";
import { DuplicateBadge, PoseBadge, PurchaseBadge } from "@/ui/status";
import { NewMaterialDialog } from "./NewMaterialDialog";

const PURCHASE_TABS = [
  { value: "", label: "全部" }, { value: "pending", label: "待采购" }, { value: "partial", label: "部分到货" },
  { value: "covered", label: "已备齐" }, { value: "reuse", label: "复用已有" }, { value: "unsuitable", label: "不适用" },
  { value: "none", label: "无需求" },
];
const POSE = [{ value: "yes", label: "需要" }, { value: "no", label: "不需要" }, { value: "unset", label: "未设置" }];
const SORTS = [{ value: "code", label: "最新" }, { value: "name", label: "名称" }, { value: "updated", label: "最近更新" }];

export function MaterialsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { data: meta } = useMeta();
  const { data: areas } = useAreas();
  const get = (k: string) => params.get(k) ?? "";
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    if (!("page" in patch)) next.delete("page");
    setParams(next, { replace: true });
  };
  const [q, setQ] = useState(get("q"));
  const query = useDebounced(q.trim());
  useEffect(() => { if (get("q") !== query) set({ q: query || null }); }, [query]); // eslint-disable-line
  const [creating, setCreating] = useState(false);

  const active = { category: get("category"), purchase: get("purchase"), structure: get("structure"), pose: get("pose"),
    manager: get("manager"), review: get("review") };
  const scene = get("scene");
  const area = get("area") || areas?.find((item) => item.scenes.some((child) => child.id === scene))?.id || "";
  const currentArea = areas?.find((item) => item.id === area);
  const currentScene = currentArea?.scenes.find((item) => item.id === scene);
  const setPlace = (nextArea: string, nextScene: string) => set({ area: nextArea, scene: nextScene });
  const archived = get("archived") === "1";
  // Duplicates (merged into another material) stay listed, marked with the material they reuse.
  const duplicates = get("dup") === "only" ? "only" : archived ? "" : "include";
  const base = { q: query, archived, duplicates, area_id: area, scene_id: scene,
    ...Object.fromEntries(Object.entries(active).filter(([, v]) => v)) };
  const filters = { ...base, sort: get("sort") || "code", page: Number(get("page") || 1), page_size: 50 };
  const { data, isLoading } = useQuery({ queryKey: ["materials", filters], placeholderData: keepPreviousData,
    queryFn: () => api.get<PageData<MaterialSummary>>("/api/materials", filters) });
  const { data: facets } = useQuery({ queryKey: ["materials", "facets", base], placeholderData: keepPreviousData,
    queryFn: () => api.get<MaterialFacets>("/api/materials/facets", base) });
  const { data: drafts } = useQuery({ queryKey: ["materials", "drafts"], queryFn: () => api.get<unknown[]>("/api/materials/drafts") });

  type Counted = "category" | "purchase" | "structure" | "pose" | "manager";
  const count = (facet: Counted, v: string) => facets?.[facet][v] ?? 0;
  const sum = (facet: Counted) => Object.values(facets?.[facet] ?? {}).reduce((a, b) => a + b, 0);
  const structureName = (c: string) => meta?.structures.find((s) => s.code === c)?.name ?? c;
  const managers = Object.entries(facets?.manager ?? {}).filter(([m]) => m).sort((a, b) => b[1] - a[1]);
  const panelActive = [active.category, active.review, active.structure, active.pose, active.manager,
    archived ? "1" : "", duplicates === "only" ? "1" : ""].filter(Boolean).length;

  return (
    <>
      <PageHeader title="物料" subtitle="每款物料一条记录，可挂多个购买链接。"
        actions={<>
          <Button icon={<Inbox className="size-4" />} onClick={() => navigate("/materials/inbox")}>
            待处理{drafts?.length ? <Badge tone="amber" className="ml-0.5">{drafts.length}</Badge> : null}
          </Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>新建物料</Button>
        </>}>
        <Segmented value={active.purchase} onChange={(v) => set({ purchase: v || null })}
          options={PURCHASE_TABS.map((t) => ({ ...t, count: facets ? (t.value ? count("purchase", t.value) : sum("purchase")) : undefined }))} />
      </PageHeader>
      <Page className="grid items-start gap-6 lg:grid-cols-[188px_1fr]">
        <aside className="sticky top-4 hidden max-h-[calc(100vh-2rem)] overflow-y-auto pb-2 lg:block">
          <AreaFilterRail areas={areas} area={area} scene={scene} onChange={setPlace} />
        </aside>

        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="场景区" value={area} className="!w-auto max-w-full lg:hidden"
              onChange={(e) => setPlace(e.target.value, "")}>
              <option value="">全部场景区</option>
              {areas?.filter((item) => !item.archived).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>
            {!!currentArea?.scenes.length && <Select aria-label="子场景" value={scene} className="!w-auto max-w-full lg:hidden"
              onChange={(e) => setPlace(area, e.target.value)}>
              <option value="">全部子场景</option>
              {currentArea.scenes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>}
            <div className="relative w-72">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名称、编号、别名、规格…" className="pl-9" />
            </div>
            <Popover align="start" className="max-h-[var(--radix-popover-content-available-height)] w-[440px] max-w-[calc(100vw-1.5rem)] space-y-4 overflow-y-auto"
              trigger={<Button icon={<SlidersHorizontal className="size-4" />}>
                筛选{panelActive ? <Badge tone="accent" className="ml-0.5">{panelActive}</Badge> : null}</Button>}>
              <ChipGroup title="物料品类" value={active.category} onChange={(v) => set({ category: v || null, review: null })}
                options={(meta?.categories ?? []).map((c) => ({ value: c.code, label: c.name, hint: c.definition,
                  icon: <CategoryGlyph code={c.code} size="xs" />, count: facets ? count("category", c.code) : undefined }))} />
              {(!!facets?.review || !!active.review) && <ChipGroup value={active.review} onChange={(v) => set({ review: v || null })}
                options={[{ value: "1", label: "分类待确认", count: facets?.review }]} />}
              <ChipGroup title="结构" value={active.structure} onChange={(v) => set({ structure: v || null })}
                options={(meta?.structures ?? []).map((s) => ({ value: s.code, label: s.name, count: facets ? count("structure", s.code) : undefined }))} />
              <ChipGroup title="pose" value={active.pose} onChange={(v) => set({ pose: v || null })}
                options={POSE.map((p) => ({ ...p, count: facets ? count("pose", p.value) : undefined }))} />
              {managers.length > 0 && <ChipGroup title="管理人" value={active.manager} onChange={(v) => set({ manager: v || null })}
                options={managers.map(([m, n]) => ({ value: m, label: m, count: n }))} />}
              <ChipGroup title="范围" value={archived ? "archived" : duplicates === "only" ? "dup" : ""}
                onChange={(v) => set({ archived: v === "archived" ? "1" : null, dup: v === "dup" ? "only" : null })}
                options={[{ value: "archived", label: "只看已归档" }, { value: "dup", label: "只看重复物料", count: facets?.duplicates }]} />
            </Popover>
            {area && <FilterTag onRemove={() => setPlace("", "")}>{currentArea?.name ?? "场景区"}</FilterTag>}
            {scene && <FilterTag onRemove={() => setPlace(area, "")}>{currentScene?.name ?? "子场景"}</FilterTag>}
            {active.category && meta && <FilterTag onRemove={() => set({ category: null })}><CategoryGlyph code={active.category} size="xs" className="-ml-1.5 mr-0.5" />{meta.categories.find((c) => c.code === active.category)?.name}</FilterTag>}
            {active.review && <FilterTag onRemove={() => set({ review: null })}>分类待确认</FilterTag>}
            {active.structure && <FilterTag onRemove={() => set({ structure: null })}>{structureName(active.structure)}</FilterTag>}
            {active.pose && <FilterTag onRemove={() => set({ pose: null })}>pose {POSE.find((p) => p.value === active.pose)?.label}</FilterTag>}
            {active.manager && <FilterTag onRemove={() => set({ manager: null })}>管理人 {active.manager}</FilterTag>}
            {archived && <FilterTag onRemove={() => set({ archived: null })}>已归档</FilterTag>}
            {duplicates === "only" && <FilterTag onRemove={() => set({ dup: null })}>重复物料</FilterTag>}
            <div className="ml-auto flex items-center gap-2">
              <span className="text-[12px] text-ink-3">排序</span>
              <Segmented size="sm" value={get("sort") || "code"} onChange={(v) => set({ sort: v === "code" ? null : v })} options={SORTS} />
            </div>
          </div>

          <div className="flex justify-end empty:hidden">{data && <Pagination top page={data.page} pageSize={data.page_size} total={data.total} onChange={(p) => set({ page: String(p) })} />}</div>
          <div className="card overflow-hidden">
            <table className="w-full table-fixed text-left">
              <thead><tr className="border-b border-line bg-[#f8f6ef] text-[12px] text-ink-3">
                <th className="py-2.5 pl-4 font-medium">物料<span className="num ml-2 font-normal">{data ? `${data.total} 条` : ""}</span></th>
                <th className="w-32 font-medium">分类 / 结构</th>
                <th className="w-28 font-medium">pose</th><th className="w-28 font-medium">采购</th>
                <th className="w-14 text-right font-medium">任务</th><th className="w-24 pl-6 font-medium">管理人</th><th className="w-10" />
              </tr></thead>
              <tbody>
                {isLoading && Array.from({ length: 10 }, (_, i) => <tr key={i}><td colSpan={7} className="px-4 py-2"><Skeleton className="h-10" /></td></tr>)}
                {data?.items.map((m) => (
                  <tr key={m.id} onClick={() => navigate(`/materials/${m.duplicate_of?.id ?? m.id}`)}
                    className={`group cursor-pointer border-b border-line/70 last:border-0 hover:bg-[#f8f6ef] ${m.duplicate_of ? "bg-sunken/30" : ""}`}>
                    <td className="py-2 pl-4">
                      <div className="flex items-center gap-3">
                        {m.photo ? <img src={m.photo} alt="" loading="lazy" className="size-10 shrink-0 rounded-lg object-cover ring-1 ring-line" />
                          : <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sunken text-ink-3"><Package className="size-4" /></span>}
                        <div className="min-w-0">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className={`truncate text-[13.5px] font-medium group-hover:text-accent-ink ${m.duplicate_of ? "text-ink-2" : ""}`}>{m.name}</span>
                            {m.unsuitable && <Badge tone="rose">不适用</Badge>}
                            {m.duplicate_of && <span className="min-w-0 shrink"><DuplicateBadge of={m.duplicate_of} /></span>}</div>
                          <div className="truncate text-[12px] text-ink-3"><span className="font-mono">{m.code}</span>{m.spec ? ` · ${m.spec}` : ""}{m.memo ? ` · ${m.memo}` : ""}</div>
                        </div>
                      </div>
                    </td>
                    <td className="text-[12.5px]"><div className="flex items-center gap-1.5 text-ink-2"><CategoryGlyph code={m.category} size="xs" /><span className="truncate">{m.category_label}</span></div>
                      <div className="truncate pl-[24px] text-ink-3">{m.structure_label}</div></td>
                    <td><PoseBadge value={m.requires_pose} /></td>
                    <td>{m.duplicate_of ? <span className="text-[12px] text-ink-3">见 {m.duplicate_of.code}</span> : <PurchaseBadge status={m.purchase.status} />}</td>
                    <td className="num text-right text-[13px] text-ink-2">{m.task_count}</td>
                    <td className="truncate pl-6 text-[12.5px] text-ink-2">{m.manager || <span className="text-ink-3">—</span>}</td>
                    <td className="pr-3">{m.link && <Tip text={m.link}><a href={m.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
                      className="grid size-7 place-items-center rounded-md text-ink-3 hover:bg-sunken hover:text-accent"><ExternalLink className="size-3.5" /></a></Tip>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data && data.items.length === 0 && <Empty icon={<Package className="size-5" />} title="没有找到物料"
              action={<Button size="sm" onClick={() => setCreating(true)}>新建物料</Button>} />}
          </div>
          {data && <Pagination page={data.page} pageSize={data.page_size} total={data.total} onChange={(p) => set({ page: String(p) })} />}
        </div>
      </Page>
      <NewMaterialDialog open={creating} onOpenChange={setCreating} onPicked={(m) => navigate(`/materials/${m.id}`)} />
    </>
  );
}
