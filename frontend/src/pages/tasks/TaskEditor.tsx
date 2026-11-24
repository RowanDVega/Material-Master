import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowLeft, ArrowUp, Info, Plus, Recycle, Trash2 } from "lucide-react";
import { api, ApiError, errorMessage, getIdentity, newRequestId } from "@/lib/api";
import { useAreas, useMeta } from "@/lib/hooks";
import { ChipGroup } from "@/ui/facets";
import { CategoryGlyph, PlaceGlyph } from "@/ui/glyphs";
import type { MaterialSummary, TaskDetail } from "@/lib/types";
import { Badge, Button, Card, Field, IconButton, Input, Skeleton, Textarea, Tip, cx } from "@/ui/core";
import { PurchaseBadge } from "@/ui/status";
import { MaterialPicker } from "../materials/MaterialPicker";
import { NewMaterialDialog } from "../materials/NewMaterialDialog";
import { SceneQuickCreate } from "../areas/SceneQuickCreate";

interface Step { key: string; text_zh: string; text_en: string }
interface Line { material_id: string; code: string; name: string; spec: string; category: string;
  status: MaterialSummary["purchase"]["status"]; quantity: number; unit: string; note: string; reuse: boolean }

let seq = 0;
const key = () => `s${++seq}`;

export function TaskEditorPage() {
  const { taskId } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { data: meta } = useMeta();
  const { data: areas } = useAreas();
  const { data: task, isLoading } = useQuery({
    queryKey: ["task", taskId], enabled: !!taskId, queryFn: () => api.get<TaskDetail>(`/api/tasks/${taskId}`),
  });
  const { data: submitters } = useQuery({ queryKey: ["tasks", "submitters"], queryFn: () => api.get<string[]>("/api/tasks/submitters") });

  const [form, setForm] = useState({ area_id: search.get("area") ?? "", scene_id: search.get("scene") ?? "", name_zh: "", name_en: "",
    submitter: getIdentity(), notes: "" });
  const [steps, setSteps] = useState<Step[]>([{ key: key(), text_zh: "", text_en: "" }]);
  const [lines, setLines] = useState<Line[]>([]);
  const [newMaterial, setNewMaterial] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const loaded = useRef(false);

  useEffect(() => {
    if (!task || loaded.current) return;
    loaded.current = true;
    setForm({ area_id: task.area?.id ?? "", scene_id: task.scene?.id ?? "", name_zh: task.name_zh, name_en: task.name_en,
      submitter: task.submitter, notes: task.notes });
    setSteps(task.steps.length ? task.steps.map((s) => ({ key: key(), text_zh: s.text_zh, text_en: s.text_en })) : [{ key: key(), text_zh: "", text_en: "" }]);
    setLines(task.materials.map((m) => ({ material_id: m.material_id, code: m.code, name: m.name, spec: m.spec, category: m.category,
      status: m.purchase_status, quantity: m.quantity, unit: m.unit, note: m.note, reuse: m.reuse })));
  }, [task]);
  useEffect(() => { if (!form.area_id && areas?.length && !taskId) setForm((f) => ({ ...f, area_id: areas[0].id })); }, [areas, taskId, form.area_id]);

  const scenes = useMemo(() => areas?.find((a) => a.id === form.area_id)?.scenes ?? [], [areas, form.area_id]);
  const areaIcon = areas?.find((a) => a.id === form.area_id)?.icon;
  const keepsApproval = task && (task.status === "approved" || task.status === "published");
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const save = useMutation({
    mutationFn: (action: "save" | "submit") => {
      const body = { ...form, scene_id: form.scene_id || null, action, request_id: requestId.current,
        expected_version: task?.version,
        steps: steps.map(({ text_zh, text_en }) => ({ text_zh, text_en })),
        materials: lines.map(({ material_id, quantity, unit, note, reuse }) => ({ material_id, quantity, unit, note, reuse })) };
      return taskId ? api.put<TaskDetail>(`/api/tasks/${taskId}`, body) : api.post<TaskDetail>("/api/tasks", body);
    },
    onSuccess: (t, action) => {
      client.invalidateQueries();
      toast.success(keepsApproval ? "已保存修改" : action === "submit" ? `已提交审核：${t.code}` : `草稿已保存：${t.code}`);
      navigate(`/tasks/${t.id}`, { replace: true });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "version_conflict") toast.error("任务已被他人修改。请复制你的改动后刷新页面再编辑。", { duration: 8000 });
      else toast.error(errorMessage(e));
    },
  });

  const addMaterial = (m: MaterialSummary) => {
    if (lines.some((l) => l.material_id === m.id)) {
      setLines(lines.map((l) => l.material_id === m.id ? { ...l, quantity: l.quantity + 1 } : l));
      toast(`「${m.name}」已在清单中，数量 +1`);
      return;
    }
    setLines([...lines, { material_id: m.id, code: m.code, name: m.name, spec: m.spec, category: m.category_label,
      status: m.purchase.status, quantity: 1, unit: "件", note: "", reuse: false }]);
  };
  const moveStep = (i: number, d: number) => {
    const next = [...steps];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setSteps(next);
  };

  if (taskId && isLoading) return <div className="mx-auto max-w-4xl space-y-4 p-8"><Skeleton className="h-10 w-64" /><Skeleton className="h-64" /></div>;
  if (task?.kind === "combo") { navigate(`/tasks/${task.id}/combo`, { replace: true }); return null; }

  return (
    <div className="pb-24">
      <header className="sticky top-0 z-20 border-b border-line/70 bg-canvas/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-3.5">
          <IconButton label="返回" icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[17px] font-semibold">{task ? `编辑 ${task.code}` : "新建任务"}</h1>
          </div>
          {!keepsApproval && <Button loading={save.isPending && save.variables === "save"} onClick={() => save.mutate("save")}>保存草稿</Button>}
          <Button variant="primary" loading={save.isPending && save.variables === "submit"} onClick={() => save.mutate("submit")}>
            {keepsApproval ? "保存修改" : "提交审核"}
          </Button>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-5 px-6 pt-6">
        {keepsApproval && (
          <div className="flex gap-2.5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-[13px] text-sky-900">
            <Info className="mt-0.5 size-4 shrink-0" />
            <div>此任务已审核通过，修改后仍保持通过和原评分。{task?.status === "published" && <b>已发布的任务修改内容后会退回“待发布”，需要重新发布。</b>}</div>
          </div>
        )}
        {task?.status === "rejected" && task.review_comment && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-900"><b>退回原因：</b>{task.review_comment}</div>
        )}

        <Card className="space-y-4 p-5">
          <h2 className="text-[14px] font-semibold">基本信息</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="场景区" required className="sm:col-span-2">
              <ChipGroup required value={form.area_id} onChange={(v) => set({ area_id: v, scene_id: "" })}
                options={(areas ?? []).filter((a) => !a.archived).map((a) => ({ value: a.id, label: a.name, icon: <PlaceGlyph icon={a.icon} size="xs" /> }))} />
            </Field>
            <Field label="场景" className="sm:col-span-2" hint="可不选；再点一次取消">
              <div className="flex flex-wrap items-center gap-1.5">
                <ChipGroup value={form.scene_id} onChange={(v) => set({ scene_id: v })}
                  options={scenes.map((sc) => ({ value: sc.id, label: sc.name, icon: <PlaceGlyph icon={sc.icon || areaIcon} size="xs" /> }))} />
                <SceneQuickCreate areaId={form.area_id} onCreated={(id) => set({ scene_id: id })} />
              </div>
            </Field>
            <Field label="中文名称" required className="sm:col-span-2">
              <Input value={form.name_zh} onChange={(e) => set({ name_zh: e.target.value })} placeholder="例如：用汤勺把米饭盛到碗里" />
            </Field>
            <Field label="英文名称" className="sm:col-span-2" hint={meta?.ai_enabled ? "留空则提交时由 AI 自动翻译；手动填写的英文会保留" : "AI 翻译未配置，请手动填写"}>
              <Input value={form.name_en} onChange={(e) => set({ name_en: e.target.value })} placeholder="Scoop rice into a bowl with a spoon" />
            </Field>
            <Field label="提交者">
              <Input list="submitters" value={form.submitter} onChange={(e) => set({ submitter: e.target.value })} />
              <datalist id="submitters">{submitters?.map((s) => <option key={s} value={s} />)}</datalist>
            </Field>
          </div>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[14px] font-semibold">步骤 <span className="num ml-1 text-ink-3">{steps.length}</span></h2>
            <span className="text-[12px] text-ink-3">中文必填，英文可留空自动翻译</span>
          </div>
          <ol className="space-y-2">
            {steps.map((step, i) => (
              <li key={step.key} className="group flex gap-3 rounded-xl border border-transparent p-1 transition-colors focus-within:border-line hover:border-line">
                <span className="num mt-2 grid size-6 shrink-0 place-items-center rounded-full bg-sunken text-[12px] font-semibold text-ink-2">{i + 1}</span>
                <div className="grid flex-1 gap-2 md:grid-cols-2">
                  <Textarea rows={2} value={step.text_zh} placeholder="中文步骤" className="min-h-[60px]"
                    onChange={(e) => setSteps(steps.map((s) => s.key === step.key ? { ...s, text_zh: e.target.value } : s))} />
                  <Textarea rows={2} value={step.text_en} placeholder="English (optional)" className="min-h-[60px] text-ink-2"
                    onChange={(e) => setSteps(steps.map((s) => s.key === step.key ? { ...s, text_en: e.target.value } : s))} />
                </div>
                <div className="flex flex-col opacity-40 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                  <IconButton label="上移" disabled={i === 0} onClick={() => moveStep(i, -1)} icon={<ArrowUp className="size-3.5" />} />
                  <IconButton label="下移" disabled={i === steps.length - 1} onClick={() => moveStep(i, 1)} icon={<ArrowDown className="size-3.5" />} />
                  <IconButton label="删除" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((s) => s.key !== step.key))} icon={<Trash2 className="size-3.5" />} />
                </div>
              </li>
            ))}
          </ol>
          <Button size="sm" variant="ghost" className="mt-2 ml-9" icon={<Plus className="size-3.5" />}
            onClick={() => setSteps([...steps, { key: key(), text_zh: "", text_en: "" }])}>添加步骤</Button>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[14px] font-semibold">物料 <span className="num ml-1 text-ink-3">{lines.length}</span></h2>
            <span className="text-[12px] text-ink-3">物料和数量属于整个任务</span>
          </div>
          <MaterialPicker onPick={addMaterial} onCreate={(name) => setNewMaterial(name)} exclude={lines.map((l) => l.material_id)} />
          {lines.length > 0 && (
            <div className="mt-3 divide-y divide-line rounded-xl border border-line">
              {lines.map((line) => (
                <div key={line.material_id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <CategoryGlyph code={line.category} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium">{line.name}</span>
                      {line.reuse ? <Badge tone="accent"><Recycle className="size-3" />复用已有</Badge> : <PurchaseBadge status={line.status} />}
                    </div>
                    <div className="truncate text-[12px] text-ink-3">{line.code} · {meta?.categories.find((c) => c.code === line.category)?.name ?? line.category}{line.spec ? ` · ${line.spec}` : ""}</div>
                  </div>
                  <Input type="number" min={0.001} step="any" value={line.quantity} className="h-8 w-20 text-right"
                    onChange={(e) => setLines(lines.map((l) => l.material_id === line.material_id ? { ...l, quantity: Number(e.target.value) } : l))} />
                  <Input value={line.unit} className="h-8 w-14 text-center"
                    onChange={(e) => setLines(lines.map((l) => l.material_id === line.material_id ? { ...l, unit: e.target.value } : l))} />
                  <Tip text="勾选表示复用已有物品，不产生采购需求">
                    <button type="button" onClick={() => setLines(lines.map((l) => l.material_id === line.material_id ? { ...l, reuse: !l.reuse } : l))}
                      className={cx("grid size-8 place-items-center rounded-lg border transition-colors",
                        line.reuse ? "border-accent/30 bg-accent-soft text-accent" : "border-line text-ink-3 hover:text-ink")}>
                      <Recycle className="size-4" />
                    </button>
                  </Tip>
                  <IconButton label="移除" icon={<Trash2 className="size-4" />} onClick={() => setLines(lines.filter((l) => l.material_id !== line.material_id))} />
                  {(line.reuse || line.note) && (
                    <Input value={line.note} placeholder="复用说明，例如：用已有的宜家叉子" className="h-8 basis-full text-[13px]"
                      onChange={(e) => setLines(lines.map((l) => l.material_id === line.material_id ? { ...l, note: e.target.value } : l))} />
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <Field label="备注"><Textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} rows={3} placeholder="采集注意事项、来源说明等" /></Field>
        </Card>
      </div>
      <NewMaterialDialog open={newMaterial !== null} onOpenChange={(o) => !o && setNewMaterial(null)} initialName={newMaterial ?? ""}
        onPicked={addMaterial} />
    </div>
  );
}
