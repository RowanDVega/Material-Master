import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Archive, Boxes, Layers, ListChecks, Plus, Search, Send, Undo2, UserCheck, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { useAreas, useDebounced } from "@/lib/hooks";
import type { Page as PageData, TaskStatus, TaskSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Checkbox, cx, Empty, Input, Pagination, Segmented, Select, Skeleton, Stars, Tip } from "@/ui/core";
import { Dialog } from "@/ui/overlay";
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
  const scenes = useMemo(() => areas?.find((a) => a.id === area)?.scenes ?? [], [areas, area]);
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
      <PageHeader title="任务" subtitle="每个任务包含双语步骤和所需物料；审核通过后正式发布，物料备齐即可领取采集。"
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
      <Page className="space-y-4 pb-28">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名称、编号、提交者、步骤…" className="pl-9" />
          </div>
          <Select value={area} onChange={(e) => set({ area: e.target.value || null, scene: null })} className="w-40">
            <option value="">全部场景区</option>
            {areas?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
          {area && (
            <Select value={scene} onChange={(e) => set({ scene: e.target.value || null })} className="w-36">
              <option value="">全部场景</option>
              {scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          )}
          <Select value={kind} onChange={(e) => set({ kind: e.target.value || null })} className="w-32">
            <option value="">全部类型</option><option value="single">普通任务</option><option value="combo">组合任务</option>
          </Select>
          {tab === "published" && (
            <Select value={collection} onChange={(e) => set({ collection: e.target.value || null })} className="w-32">
              <option value="">全部采集状态</option><option value="ready">可领取</option><option value="blocked">物料未齐</option>
              <option value="claimed">已领取</option><option value="done">已完成</option>
            </Select>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Checkbox checked={archived} onChange={(v) => set({ archived: v ? "1" : null })} label={<span className="text-[13px] text-ink-2">已归档</span>} />
            <Select value={sort} onChange={(e) => set({ sort: e.target.value })} className="w-32">
              <option value="updated">最近更新</option><option value="created">最近创建</option>
              <option value="code">编号</option><option value="score">评分高优先</option><option value="name">名称</option>
            </Select>
          </div>
        </div>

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
                    <div className="truncate text-ink-2">{task.area?.name}</div>
                    {task.scene && <div className="truncate text-[12px] text-ink-3">{task.scene.name}</div>}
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
      </Page>
      <SelectionBar selected={selected} onClear={() => setSelected(new Map())} />
    </>
  );
}

function SelectionBar({ selected, onClear }: { selected: Map<string, TaskSummary>; onClear: () => void }) {
  const client = useQueryClient();
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimer, setClaimer] = useState("");
  const tasks = [...selected.values()];
  const items = tasks.map((t) => ({ task_id: t.id, expected_version: t.version }));
  const publishable = tasks.filter((t) => t.status === "approved" && !t.combo);
  const published = tasks.filter((t) => t.status === "published");
  const claimable = tasks.filter((t) => t.collection === "ready");
  const done = (message: string) => { toast.success(message); onClear(); client.invalidateQueries(); };
  const publish = useMutation({
    mutationFn: (on: boolean) => api.post<{ count: number }>("/api/tasks/publication", {
      published: on, tasks: (on ? publishable : published).map((t) => ({ task_id: t.id, expected_version: t.version })) }),
    onSuccess: (r, on) => done(on ? `已发布 ${r.count} 个任务` : `已撤回 ${r.count} 个任务的发布`),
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
      <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} disabled={!publishable.length}
        loading={publish.isPending && publish.variables} onClick={() => publish.mutate(true)}>
        发布{publishable.length ? ` ${publishable.length}` : ""}
      </Button>
      <Button size="sm" icon={<Undo2 className="size-3.5" />} disabled={!published.length}
        loading={publish.isPending && !publish.variables} onClick={() => publish.mutate(false)}>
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
