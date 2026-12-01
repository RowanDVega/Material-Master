import { type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Archive, Boxes, ClipboardCheck, Layers, ListChecks, Plus, Search, Send, Undo2, UserCheck, X, Zap } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { useAreas, useDebounced, usePlaceIcons } from "@/lib/hooks";
import type { Page as PageData, TaskStatus, TaskSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Checkbox, cx, Empty, Input, Pagination, Segmented, Skeleton, Stars, Tip } from "@/ui/core";
import { Dialog } from "@/ui/overlay";
import { PlaceGlyph } from "@/ui/glyphs";
import { CollectionBadge, TaskStatusBadge } from "@/ui/status";

const STATUS_TABS: { value: string; label: string; statuses: TaskStatus[] }[] = [
  { value: "all", label: "全部", statuses: [] },
  { value: "draft", label: "草稿", statuses: ["draft"] },
  { value: "in_review", label: "审核中", statuses: ["in_review", "on_hold"] },
  { value: "approved", label: "待发布", statuses: ["approved"] },
  { value: "published", label: "已发布", statuses: ["published"] },
  { value: "rejected", label: "已退回", statuses: ["rejected"] },
];

export function TasksPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("status") ?? "all";
  const area = params.get("area") ?? "";
  const scene = params.get("scene") ?? "";
  const kind = params.get("kind") ?? "";
  const collection = params.get("collection") ?? "";
  const sort = params.get("sort") ?? "updated";
  const archived = params.get("archived") === "1";
  const page = Number(params.get("page") ?? 1);
  const [q, setQ] = useState(params.get("q") ?? "");
  const query = useDebounced(q.trim());
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    if (!("page" in patch)) next.delete("page");
    setParams(next, { replace: true });
  };
  useEffect(() => { if ((params.get("q") ?? "") !== query) set({ q: query || null }); }, [query]); // eslint-disable-line

  const { data: areas } = useAreas();
  const placeIcon = usePlaceIcons();
  const statuses = STATUS_TABS.find((t) => t.value === tab)?.statuses ?? [];
  const filters = { q: query, status: statuses, area_id: area, scene_id: scene, kind, collection, sort, archived, page, page_size: 50 };
  const { data, isLoading } = useQuery({
    queryKey: ["tasks", filters], queryFn: () => api.get<PageData<TaskSummary>>("/api/tasks", filters),
    placeholderData: keepPreviousData,
  });
  const { data: counts } = useQuery({
    queryKey: ["counts", area], queryFn: () => api.get<Record<TaskStatus, number>>("/api/tasks/counts", { area_id: area }),
  });

  const [selected, setSelected] = useState<Map<string, TaskSummary>>(new Map());
  const toggle = (task: TaskSummary, on: boolean) => {
    const next = new Map(selected);
    on ? next.set(task.id, task) : next.delete(task.id);
    setSelected(next);
  };
  const pageIds = data?.items.map((t) => t.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const navigate = useNavigate();

  return (
    <>
      <PageHeader title="任务" subtitle="任务含中英文步骤和所需物料。审核通过后发布，物料到齐就能领取采集。"
        actions={<>
          <Button icon={<Layers className="size-4" />} onClick={() => navigate("/tasks/new-combo")}>新建组合</Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate("/tasks/new")}>新建任务</Button>
        </>}>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented value={tab} onChange={(v) => set({ status: v === "all" ? null : v, collection: null })}
            options={STATUS_TABS.map((t) => ({
              value: t.value, label: t.label,
              count: counts ? (t.statuses.length ? t.statuses.reduce((s, st) => s + (counts[st] ?? 0), 0)
                : Object.values(counts).reduce((a, b) => a + b, 0)) : undefined,
            }))} />
        </div>
      </PageHeader>
      <Page className="grid items-start gap-6 pb-28 lg:grid-cols-[188px_1fr]">
        <aside className="sticky top-4 hidden max-h-[calc(100vh-2rem)] overflow-y-auto lg:block">
          <div className="label mb-1.5 px-2.5">场景区</div>
          <nav className="space-y-0.5">
            <RailItem active={!area} onClick={() => set({ area: null, scene: null })} label="全部" />
            {areas?.filter((a) => !a.archived).map((a) => (
              <div key={a.id}>
                <RailItem active={area === a.id && !scene} onClick={() => set({ area: area === a.id && !scene ? null : a.id, scene: null })}
                  label={a.name} count={a.stats.total} icon={<PlaceGlyph icon={a.icon} size="xs" />} />
                {area === a.id && a.scenes.length > 0 && (
                  <div className="my-0.5 ml-3 border-l border-line pl-1.5">
                    {a.scenes.map((s) => (
                      <RailItem key={s.id} small active={scene === s.id} onClick={() => set({ scene: scene === s.id ? null : s.id })}
                        label={s.name} count={s.task_count} icon={<PlaceGlyph icon={s.icon || a.icon} size="xs" />} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </nav>
        </aside>
        <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名称、编号、提交者、步骤…" className="pl-9" />
          </div>
          <Segmented size="sm" value={kind} onChange={(v) => set({ kind: v || null })}
            options={[{ value: "", label: "全部" }, { value: "single", label: "普通任务" }, { value: "combo", label: "组合任务" }]} />
          {tab === "published" && (
            <Segmented size="sm" value={collection} onChange={(v) => set({ collection: v || null })}
              options={[{ value: "", label: "全部" }, { value: "ready", label: "可领取" }, { value: "blocked", label: "物料未齐" },
                { value: "claimed", label: "已领取" }, { value: "done", label: "已完成" }]} />
          )}
          <div className="ml-auto flex items-center gap-3">
            <Checkbox checked={archived} onChange={(v) => set({ archived: v ? "1" : null })} label={<span className="text-[13px] text-ink-2">已归档</span>} />
            <Segmented size="sm" value={sort} onChange={(v) => set({ sort: v === "updated" ? null : v })}
              options={[{ value: "updated", label: "最近更新" }, { value: "created", label: "最近创建" }, { value: "code", label: "编号" },
                { value: "score", label: "评分" }, { value: "name", label: "名称" }]} />
          </div>
        </div>

        <div className="flex justify-end empty:hidden">{data && <Pagination top page={data.page} pageSize={data.page_size} total={data.total} onChange={(p) => set({ page: String(p) })} />}</div>
        <div className="card overflow-hidden">
          <table className="w-full table-fixed border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-[#f8f6ef] text-[12px] font-medium text-ink-3">
                <th className="w-10 py-2.5 pl-4"><Checkbox checked={allOnPage} indeterminate={!allOnPage && pageIds.some((id) => selected.has(id))}
                  onChange={(on) => { const next = new Map(selected); data?.items.forEach((t) => on ? next.set(t.id, t) : next.delete(t.id)); setSelected(next); }} /></th>
                <th className="py-2.5 pr-4 font-medium">任务</th>
                <th className="w-44 py-2.5 pr-4 font-medium">场景</th>
                <th className="w-36 py-2.5 pr-4 font-medium">状态</th>
                <th className="w-24 py-2.5 pr-4 font-medium">物料</th>
                <th className="w-24 py-2.5 pr-4 font-medium">采集</th>
                <th className="w-24 py-2.5 pr-4 text-right font-medium">更新</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && Array.from({ length: 8 }, (_, i) => (
                <tr key={i} className="border-b border-line/70"><td colSpan={7} className="px-4 py-3"><Skeleton className="h-9" /></td></tr>
              ))}
              {data?.items.map((task) => (
                <tr key={task.id} onClick={() => navigate(`/tasks/${task.id}`)}
                  className={cx("group cursor-pointer border-b border-line/70 transition-colors last:border-0 hover:bg-[#f8f6ef]",
                    selected.has(task.id) && "bg-accent-soft/40 hover:bg-accent-soft/60")}>
                  <td className="py-3 pl-4 align-top"><Checkbox checked={selected.has(task.id)} onChange={(on) => toggle(task, on)} /></td>
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11.5px] text-ink-3">{task.code}</span>
                      {task.kind === "combo" && <Badge tone="violet"><Boxes className="size-3" />组合 · {task.member_count}</Badge>}
                      {task.archived && <Badge><Archive className="size-3" />已归档</Badge>}
                    </div>
                    <div className="mt-0.5 font-medium text-ink group-hover:text-accent-ink">{task.name_zh || <span className="text-ink-3">（未命名）</span>}</div>
                    {task.name_en && <div className="truncate text-[12.5px] text-ink-3">{task.name_en}</div>}
                    {task.review_comment && (task.status === "rejected" || task.status === "approved" || task.status === "published") && (
                      <div className={cx("mt-1 line-clamp-1 text-[12px] font-medium", task.status === "rejected" ? "text-rose-700" : "text-ink-2")}>
                        审核意见：{task.review_comment}
                      </div>
                    )}
                  </td>
                  <td className="py-3 pr-4 align-top text-[13px]">
                    <div className="flex items-start gap-2">
                      <PlaceGlyph icon={placeIcon(task.scene?.id ?? task.area?.id)} size="sm" className="mt-0.5" />
                      <div className="min-w-0">
                        <div className="truncate text-ink-2">{task.area?.name}</div>
                        {task.scene && <div className="truncate text-[12px] text-ink-3">{task.scene.name}</div>}
                      </div>
                    </div>
                  </td>
                  <td className="py-3 pr-4 align-top">
                    <TaskStatusBadge status={task.status} />
                    {task.score !== null && <div className="mt-1.5"><Stars value={task.score} size={12} /></div>}
                  </td>
                  <td className="py-3 pr-4 align-top text-[13px]">
                    <span className="num text-ink-2">{task.material_count}</span><span className="text-ink-3"> 种</span>
                    {task.issues.length > 0 && (
                      <Tip text={<div className="space-y-0.5">{task.issues.slice(0, 6).map((i) => <div key={i.material_id}>{i.text}</div>)}
                        {task.issues.length > 6 && <div>…共 {task.issues.length} 项</div>}</div>}>
                        <span className={cx("ml-1.5 inline-flex items-center gap-0.5 text-[12px]",
                          task.issues.some((i) => i.level === "error") ? "text-rose-600" : "text-amber-600")}>
                          <AlertTriangle className="size-3" />{task.issues.length}
                        </span>
                      </Tip>
                    )}
                  </td>
                  <td className="py-3 pr-4 align-top"><CollectionBadge value={task.collection} claimedBy={task.claimed_by} /></td>
                  <td className="num py-3 pr-4 text-right align-top text-[12.5px] whitespace-nowrap text-ink-3">{relativeTime(task.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.items.length === 0 && (
            <Empty icon={<ListChecks className="size-5" />} title="没有符合条件的任务"
              action={<Button size="sm" onClick={() => { setQ(""); setParams({}); }}>清除筛选</Button>}>
              试试调整状态、场景或搜索词。
            </Empty>
          )}
        </div>
        {data && <Pagination page={data.page} pageSize={data.page_size} total={data.total} onChange={(p) => set({ page: String(p) })} />}
        </div>
      </Page>
      <SelectionBar selected={selected} onClear={() => setSelected(new Map())} />
    </>
  );
}

function RailItem({ label, count, active, onClick, small, icon }: { label: string; count?: number; active: boolean; onClick: () => void; small?: boolean; icon?: ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className={cx("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left transition-colors",
        small ? "py-1 text-[12.5px]" : "py-1.5 text-[13px]",
        active ? "bg-accent-soft font-medium text-accent-ink" : "text-ink-2 hover:bg-sunken hover:text-ink")}>
      <span className="flex min-w-0 items-center gap-2">{icon}<span className="truncate">{label}</span></span>
      {count !== undefined && <span className={cx("num text-[12px]", active ? "text-accent-ink/70" : "text-ink-3")}>{count}</span>}
    </button>
  );
}

function SelectionBar({ selected, onClear }: { selected: Map<string, TaskSummary>; onClear: () => void }) {
  const client = useQueryClient();
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimer, setClaimer] = useState("");
  const tasks = [...selected.values()];
  const items = tasks.map((t) => ({ task_id: t.id, expected_version: t.version }));
  const publishable = tasks.filter((t) => t.status === "approved" && !t.combo);
  const quickPublishable = tasks.filter((t) => t.status !== "published" && !t.combo);
  const published = tasks.filter((t) => t.status === "published");
  const claimable = tasks.filter((t) => t.collection === "ready");
  const submittable = tasks.filter((t) => t.status === "draft" && t.kind === "single" && !t.archived);
  const done = (message: string) => { toast.success(message); onClear(); client.invalidateQueries(); };
  const publish = useMutation({
    mutationFn: ({ on, force = false }: { on: boolean; force?: boolean }) => api.post<{ count: number }>("/api/tasks/publication", {
      published: on, force,
      tasks: (on ? (force ? quickPublishable : publishable) : published).map((t) => ({ task_id: t.id, expected_version: t.version })),
    }),
    onSuccess: (r, { on }) => done(on ? `已发布 ${r.count} 个任务` : `已撤回 ${r.count} 个任务的发布`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = useMutation({
    mutationFn: () => api.post<{ count: number }>("/api/tasks/submit", {
      tasks: submittable.map((t) => ({ task_id: t.id, expected_version: t.version })) }),
    onSuccess: (r) => done(`已提交审核 ${r.count} 个任务`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const claim = useMutation({
    mutationFn: () => api.post<{ claimed_count: number }>("/api/tasks/collection/claim", {
      claimer, tasks: claimable.map((t) => ({ task_id: t.id, expected_version: t.version })) }),
    onSuccess: (r) => { setClaimOpen(false); done(`${claimer} 已领取 ${r.claimed_count} 个任务`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!selected.size) return null;
  return (
    <div className="anim-pop fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-line bg-surface/95 py-2 pr-2 pl-4 shadow-[var(--shadow-pop)] backdrop-blur md:ml-[114px]">
      <span className="mr-2 text-[13px] text-ink-2">已选 <b className="num text-ink">{selected.size}</b> 项</span>
      <Button size="sm" icon={<ClipboardCheck className="size-3.5" />} disabled={!submittable.length} loading={submit.isPending}
        onClick={() => submit.mutate()}>
        提交审核{submittable.length ? ` ${submittable.length}` : ""}
      </Button>
      <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} disabled={!publishable.length}
        loading={publish.isPending && !!publish.variables?.on && !publish.variables?.force}
        onClick={() => publish.mutate({ on: true })}>
        发布{publishable.length ? ` ${publishable.length}` : ""}
      </Button>
      <Button size="sm" icon={<Zap className="size-3.5" />} disabled={!quickPublishable.length}
        loading={publish.isPending && !!publish.variables?.on && !!publish.variables?.force}
        onClick={() => publish.mutate({ on: true, force: true })}>
        一键发布{quickPublishable.length ? ` ${quickPublishable.length}` : ""}
      </Button>
      <Button size="sm" icon={<Undo2 className="size-3.5" />} disabled={!published.length}
        loading={publish.isPending && !publish.variables?.on}
        onClick={() => publish.mutate({ on: false })}>
        撤回发布{published.length ? ` ${published.length}` : ""}
      </Button>
      <Button size="sm" icon={<UserCheck className="size-3.5" />} disabled={!claimable.length} onClick={() => setClaimOpen(true)}>
        领取{claimable.length ? ` ${claimable.length}` : ""}
      </Button>
      <span className="mx-1 h-5 w-px bg-line" />
      <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={onClear}>清空</Button>
      <Dialog open={claimOpen} onOpenChange={setClaimOpen} title={`领取 ${claimable.length} 个任务`} width={420}
        description="只有已发布且物料备齐的任务可以领取。任一任务冲突时整批不领取。"
        footer={<Button variant="primary" disabled={!claimer.trim()} loading={claim.isPending} onClick={() => claim.mutate()}>确认领取</Button>}>
        <label className="flex flex-col gap-1.5"><span className="label">领取人</span>
          <Input autoFocus value={claimer} onChange={(e) => setClaimer(e.target.value)} placeholder="采集人员或设备名" /></label>
        {items.length !== claimable.length && <p className="mt-3 text-[12.5px] text-ink-3">所选的其他 {items.length - claimable.length} 项不可领取，将被忽略。</p>}
      </Dialog>
    </div>
  );
}

export function TaskLink({ task }: { task: { id: string; code: string; name_zh: string } }) {
  return <Link to={`/tasks/${task.id}`} className="hover:text-accent"><span className="font-mono text-[11.5px] text-ink-3">{task.code}</span> {task.name_zh}</Link>;
}
