import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowLeft, ArrowUp, Info, Plus, Search, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useAreas, useDebounced } from "@/lib/hooks";
import type { Page, TaskDetail, TaskSummary } from "@/lib/types";
import { Button, Card, Field, IconButton, Input, Select, Skeleton, Textarea } from "@/ui/core";
import { TaskStatusBadge } from "@/ui/status";

export function ComboEditorPage() {
  const { taskId } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { data: areas } = useAreas();
  const { data: combo, isLoading } = useQuery({ queryKey: ["task", taskId], enabled: !!taskId, queryFn: () => api.get<TaskDetail>(`/api/tasks/${taskId}`) });
  const [form, setForm] = useState({ name_zh: "", name_en: "", area_id: "", scene_id: "", notes: "" });
  const [members, setMembers] = useState<TaskSummary[]>([]);
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim());
  const loaded = useRef(false);
  useEffect(() => {
    if (!combo || loaded.current) return;
    loaded.current = true;
    setForm({ name_zh: combo.name_zh, name_en: combo.name_en, area_id: combo.area?.id ?? "", scene_id: combo.scene?.id ?? "", notes: combo.notes });
    setMembers(combo.members);
  }, [combo]);
  useEffect(() => { if (!form.area_id && areas?.length && !taskId) setForm((f) => ({ ...f, area_id: areas[0].id })); }, [areas, taskId, form.area_id]);
  const scenes = useMemo(() => areas?.find((a) => a.id === form.area_id)?.scenes ?? [], [areas, form.area_id]);

  const { data: candidates } = useQuery({
    queryKey: ["tasks", "combo-candidates", query, form.area_id],
    queryFn: () => api.get<Page<TaskSummary>>("/api/tasks", { q: query, status: ["approved", "published"], kind: "single",
      area_id: query ? undefined : form.area_id, page_size: 20, sort: "updated" }),
  });
  const available = (candidates?.items ?? []).filter((t) => !t.combo && !members.some((m) => m.id === t.id));

  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, scene_id: form.scene_id || null, expected_version: combo?.version,
        members: members.map((m) => ({ task_id: m.id, expected_version: m.version })) };
      return taskId ? api.put<TaskDetail>(`/api/tasks/combos/${taskId}`, body) : api.post<TaskDetail>("/api/tasks/combos", body);
    },
    onSuccess: (t) => { client.invalidateQueries(); toast.success(taskId ? "组合已保存" : `已创建组合 ${t.code}`); navigate(`/tasks/${t.id}`, { replace: true }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const move = (i: number, d: number) => { const next = [...members]; [next[i], next[i + d]] = [next[i + d], next[i]]; setMembers(next); };

  if (taskId && isLoading) return <div className="mx-auto max-w-4xl p-8"><Skeleton className="h-64" /></div>;
  const minimum = taskId ? 1 : 2;

  return (
    <div className="pb-24">
      <header className="sticky top-0 z-20 border-b border-line/70 bg-canvas/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-6 py-3.5">
          <IconButton label="返回" icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)} />
          <h1 className="flex-1 truncate text-[17px] font-semibold">{combo ? `编辑组合 ${combo.code}` : "新建组合任务"}</h1>
          <Button variant="primary" disabled={!form.name_zh.trim() || members.length < minimum} loading={save.isPending} onClick={() => save.mutate()}>
            {taskId ? "保存组合" : "创建组合"}
          </Button>
        </div>
      </header>
      <div className="mx-auto grid max-w-5xl gap-5 px-6 pt-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-5">
          <div className="flex gap-2.5 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-[13px] text-violet-900">
            <Info className="mt-0.5 size-4 shrink-0" />
            <div>组合把多个已通过的任务按顺序串起来，步骤依次拼接、相同物料数量相加。原任务直接归入组合（不复制），保留原 ID、评分和审核历史。组合作为一个整体发布和领取。</div>
          </div>
          <Card className="space-y-4 p-5">
            <Field label="组合名称" required><Input value={form.name_zh} onChange={(e) => setForm({ ...form, name_zh: e.target.value })} placeholder="例如：完整的早餐准备流程" /></Field>
            <Field label="英文名称" hint="留空由 AI 翻译"><Input value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="场景区"><Select value={form.area_id} onChange={(e) => setForm({ ...form, area_id: e.target.value, scene_id: "" })}>
                {areas?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
              <Field label="场景"><Select value={form.scene_id} onChange={(e) => setForm({ ...form, scene_id: e.target.value })}>
                <option value="">（不指定）</option>{scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            </div>
            <Field label="备注"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} /></Field>
          </Card>
          <Card className="p-5">
            <h2 className="mb-3 text-[14px] font-semibold">成员顺序 <span className="num text-ink-3">{members.length}</span></h2>
            {members.length === 0 && <div className="rounded-xl border border-dashed border-line py-8 text-center text-[13px] text-ink-3">从右侧选择至少 {minimum} 个已通过的任务</div>}
            <ol className="space-y-1.5">
              {members.map((m, i) => (
                <li key={m.id} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2">
                  <span className="num grid size-6 place-items-center rounded-full bg-sunken text-[12px] font-semibold">{i + 1}</span>
                  <span className="font-mono text-[12px] text-ink-3">{m.code}</span>
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{m.name_zh}</span>
                  <IconButton label="上移" disabled={i === 0} onClick={() => move(i, -1)} icon={<ArrowUp className="size-3.5" />} />
                  <IconButton label="下移" disabled={i === members.length - 1} onClick={() => move(i, 1)} icon={<ArrowDown className="size-3.5" />} />
                  <IconButton label="移出" onClick={() => setMembers(members.filter((x) => x.id !== m.id))} icon={<X className="size-3.5" />} />
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <Card className="flex max-h-[calc(100dvh-120px)] flex-col self-start p-4 lg:sticky lg:top-20">
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索已通过的任务" className="pl-9" />
          </div>
          <div className="scroll-thin -mx-1 min-h-0 flex-1 space-y-1 overflow-y-auto px-1">
            {available.map((t) => (
              <button key={t.id} onClick={() => setMembers([...members, t])}
                className="group flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-sunken">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{t.name_zh}</div>
                  <div className="flex items-center gap-2 text-[12px] text-ink-3"><span className="font-mono">{t.code}</span>{t.scene?.name ?? t.area?.name}</div>
                </div>
                <TaskStatusBadge status={t.status} />
                <Plus className="mt-1 size-4 text-ink-3 group-hover:text-accent" />
              </button>
            ))}
            {candidates && available.length === 0 && <div className="py-6 text-center text-[12.5px] text-ink-3">没有可加入的已通过任务</div>}
          </div>
        </Card>
      </div>
    </div>
  );
}
