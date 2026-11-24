import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, MoreHorizontal, Pencil, Plus, Send } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useAreas } from "@/lib/hooks";
import type { Area, Page as PageData, TaskSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, Checkbox, cx, Empty, Field, Input, SectionTitle, Select, Skeleton, Stars, Textarea } from "@/ui/core";
import { Dialog, Menu } from "@/ui/overlay";
import { CollectionBadge, TaskStatusBadge } from "@/ui/status";
import { PlaceGlyph, PlaceIconPicker } from "@/ui/glyphs";

export function AreasPage() {
  const { data: areas } = useAreas();
  const navigate = useNavigate();
  const [create, setCreate] = useState(false);
  return (
    <>
      <PageHeader title="场景" subtitle="场景区下面是具体场景，任务和采购都按场景区汇总。"
        actions={<Button icon={<Plus className="size-4" />} onClick={() => setCreate(true)}>新建场景区</Button>} />
      <Page>
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {areas?.map((area) => (
            <Card key={area.id} className="group flex cursor-pointer flex-col p-5 transition-all hover:-translate-y-px hover:shadow-[var(--shadow-pop)]"
              onClick={() => navigate(`/areas/${area.id}`)}>
              <div className="flex items-start justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <PlaceGlyph icon={area.icon} size="lg" />
                  <div className="min-w-0">
                    <h3 className="text-[16px] font-semibold">{area.name}</h3>
                    {area.description && <p className="mt-0.5 line-clamp-1 text-[12.5px] text-ink-3">{area.description}</p>}
                  </div>
                </div>
                <ArrowRight className="size-4 text-line-strong group-hover:text-ink-3" />
              </div>
              <div className="mt-4 grid grid-cols-4 gap-2 text-center">
                {([["任务", area.stats.total], ["已发布", area.stats.published], ["待发布", area.stats.approved], ["待采购", area.stats.materials_outstanding]] as const).map(([l, n]) => (
                  <div key={l} className="rounded-lg bg-[#f8f6ef] py-2">
                    <div className="num text-[17px] font-semibold">{n ?? 0}</div>
                    <div className="text-[11.5px] text-ink-3">{l}</div>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap gap-1.5">
                {area.scenes.slice(0, 8).map((s) => <span key={s.id} className="inline-flex items-center gap-1.5 rounded-md bg-sunken py-0.5 pr-2 pl-0.5 text-[12px] text-ink-2"><PlaceGlyph icon={s.icon || area.icon} size="xs" />{s.name}<span className="num text-ink-3">{s.task_count}</span></span>)}
                {area.scenes.length > 8 && <span className="px-1 text-[12px] text-ink-3">+{area.scenes.length - 8}</span>}
              </div>
            </Card>
          )) ?? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-48 rounded-[14px]" />)}
        </div>
      </Page>
      <AreaDialog open={create} onOpenChange={setCreate} />
    </>
  );
}

function AreaDialog({ open, onOpenChange, area }: { open: boolean; onOpenChange: (o: boolean) => void; area?: Area }) {
  const client = useQueryClient();
  const [form, setForm] = useState({ name: "", description: "", icon: "" });
  useEffect(() => { if (open) setForm({ name: area?.name ?? "", description: area?.description ?? "", icon: area?.icon ?? "" }); }, [open, area]);
  const save = useMutation({
    mutationFn: () => area ? api.patch(`/api/areas/${area.id}`, form) : api.post("/api/areas", form),
    onSuccess: () => { client.invalidateQueries({ queryKey: ["areas"] }); onOpenChange(false); toast.success("已保存"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={area ? "编辑场景区" : "新建场景区"} width={540}
      footer={<Button variant="primary" disabled={!form.name.trim()} loading={save.isPending} onClick={() => save.mutate()}>保存</Button>}>
      <div className="space-y-3">
        <Field label="名称" required hint="习惯以“区”结尾，例如：餐厨与茶歇区"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="说明"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} /></Field>
        <Field label="图标" hint={form.icon ? undefined : "不选的话按名称自动配一个"}>
          <PlaceIconPicker value={form.icon} onChange={(icon) => setForm({ ...form, icon })} />
        </Field>
      </div>
    </Dialog>
  );
}

function SceneDialog({ open, onOpenChange, areaId, scene, areas }: {
  open: boolean; onOpenChange: (o: boolean) => void; areaId: string; areas: Area[];
  scene?: { id: string; name: string; description: string; icon: string };
}) {
  const client = useQueryClient();
  const [form, setForm] = useState({ name: "", description: "", area_id: areaId, icon: "" });
  useEffect(() => { if (open) setForm({ name: scene?.name ?? "", description: scene?.description ?? "", area_id: areaId, icon: scene?.icon ?? "" }); }, [open, scene, areaId]);
  const save = useMutation({
    mutationFn: () => scene ? api.patch(`/api/scenes/${scene.id}`, form) : api.post("/api/scenes", form),
    onSuccess: () => { client.invalidateQueries(); onOpenChange(false); toast.success("已保存"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const archive = useMutation({
    mutationFn: () => api.patch(`/api/scenes/${scene!.id}`, { archived: true }),
    onSuccess: () => { client.invalidateQueries(); onOpenChange(false); toast.success("场景已归档"); },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={scene ? "编辑场景" : "新建场景"} width={540}
      footer={<>
        {scene && <Button variant="danger" className="mr-auto" loading={archive.isPending} onClick={() => archive.mutate()}>归档场景</Button>}
        <Button variant="primary" disabled={!form.name.trim()} loading={save.isPending} onClick={() => save.mutate()}>保存</Button>
      </>}>
      <div className="space-y-3">
        <Field label="场景名称" required><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        {scene && <Field label="所属场景区" hint="移动后，场景下的任务仍保留原场景区，可在任务中单独调整">
          <Select value={form.area_id} onChange={(e) => setForm({ ...form, area_id: e.target.value })}>
            {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select></Field>}
        <Field label="说明"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} /></Field>
        <Field label="图标" hint={form.icon ? undefined : "不选的话按名称自动配一个"}>
          <PlaceIconPicker value={form.icon} onChange={(icon) => setForm({ ...form, icon })} />
        </Field>
      </div>
    </Dialog>
  );
}

export function AreaDetailPage() {
  const { areaId } = useParams();
  const [params, setParams] = useSearchParams();
  const sceneId = params.get("scene") ?? "";
  const navigate = useNavigate();
  const client = useQueryClient();
  const { data: areas } = useAreas();
  const area = areas?.find((a) => a.id === areaId);
  const scene = area?.scenes.find((s) => s.id === sceneId);
  const [editArea, setEditArea] = useState(false);
  const [sceneDialog, setSceneDialog] = useState<{ open: boolean; scene?: Area["scenes"][number] }>({ open: false });
  const { data: approved } = useQuery({
    queryKey: ["tasks", "area-approved", areaId, sceneId],
    queryFn: () => api.get<PageData<TaskSummary>>("/api/tasks", { area_id: areaId, scene_id: sceneId, status: ["approved"], page_size: 200, sort: "code" }),
  });
  const { data: recent } = useQuery({
    queryKey: ["tasks", "area-recent", areaId, sceneId],
    queryFn: () => api.get<PageData<TaskSummary>>("/api/tasks", { area_id: areaId, scene_id: sceneId, page_size: 12 }),
  });
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  useEffect(() => setChosen(new Set(approved?.items.map((t) => t.id))), [approved]);
  const publish = useMutation({
    mutationFn: () => api.post<{ count: number }>("/api/tasks/publication", { published: true,
      tasks: approved!.items.filter((t) => chosen.has(t.id)).map((t) => ({ task_id: t.id, expected_version: t.version })) }),
    onSuccess: (r) => { client.invalidateQueries(); toast.success(`已发布 ${r.count} 个任务`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = area?.stats ?? {};
  const publishable = useMemo(() => approved?.items ?? [], [approved]);

  if (!areas) return <div className="p-8"><Skeleton className="h-64" /></div>;
  if (!area) return <Empty title="场景区不存在" action={<Button onClick={() => navigate("/areas")}>返回</Button>} />;

  return (
    <>
      <PageHeader title={<span className="flex items-center gap-2.5"><PlaceGlyph icon={scene ? scene.icon || area.icon : area.icon} size="md" />{area.name}{scene && <><span className="text-ink-3">/</span>{scene.name}</>}</span>}
        subtitle={(scene?.description || area.description) || `${area.scenes.length} 个场景`}
        actions={<>
          <Button icon={<ArrowLeft className="size-4" />} variant="ghost" onClick={() => navigate("/areas")}>全部场景</Button>
          <Button icon={<Pencil className="size-4" />} onClick={() => setEditArea(true)}>编辑场景区</Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate(`/tasks/new?area=${area.id}${sceneId ? `&scene=${sceneId}` : ""}`)}>新建任务</Button>
        </>} />
      <Page className="space-y-8">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {([["全部任务", s.total, "/tasks?area=" + area.id], ["待审核", (s.in_review ?? 0) + (s.on_hold ?? 0), "/tasks?status=in_review&area=" + area.id],
            ["待发布", s.approved, "/tasks?status=approved&area=" + area.id], ["已发布", s.published, "/tasks?status=published&area=" + area.id],
            ["已领取", s.claimed, "/tasks?status=published&collection=claimed&area=" + area.id], ["待采购物料", s.materials_outstanding, "/purchasing?area=" + area.id]] as const).map(([label, n, to]) => (
            <Link key={label} to={to} className="card px-4 py-3 transition-colors hover:border-line-strong">
              <div className="text-[12px] text-ink-3">{label}</div>
              <div className="num mt-0.5 text-[22px] font-semibold">{n ?? 0}</div>
            </Link>
          ))}
        </div>

        <section className="space-y-3">
          <SectionTitle extra={<Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => setSceneDialog({ open: true })}>新建场景</Button>}>
            场景 <span className="num text-ink-3">{area.scenes.length}</span>
          </SectionTitle>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setParams({})} className={cx("rounded-lg border px-3 py-1.5 text-[13px] transition-colors",
              !sceneId ? "border-accent/40 bg-accent-soft text-accent-ink" : "border-line bg-surface hover:border-line-strong")}>全部</button>
            {area.scenes.map((sc) => (
              <div key={sc.id} className={cx("group flex items-center rounded-lg border transition-colors",
                sc.id === sceneId ? "border-accent/40 bg-accent-soft text-accent-ink" : "border-line bg-surface hover:border-line-strong")}>
                <button onClick={() => setParams({ scene: sc.id })} className="flex items-center gap-1.5 py-1.5 pl-3 text-[13px]">
                  <PlaceGlyph icon={sc.icon || area.icon} size="xs" />{sc.name}<span className="num text-[12px] opacity-60">{sc.task_count}</span>
                </button>
                <Menu trigger={<button className="px-1.5 py-1.5 opacity-0 group-hover:opacity-60 hover:!opacity-100"><MoreHorizontal className="size-3.5" /></button>}
                  items={[{ label: "编辑 / 移动 / 归档", icon: <Pencil />, onSelect: () => setSceneDialog({ open: true, scene: sc }) }]} />
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <SectionTitle extra={publishable.length > 0 && (
            <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} disabled={!chosen.size} loading={publish.isPending}
              onClick={() => publish.mutate()}>发布所选 {chosen.size} 项</Button>
          )}>
            待发布 <span className="num text-ink-3">{publishable.length}</span>
          </SectionTitle>
          {publishable.length === 0 ? (
            <Card className="px-5 py-6 text-center text-[13px] text-ink-3">{scene ? "该场景" : "该区"}没有等待发布的任务</Card>
          ) : (
            <Card className="divide-y divide-line">
              <div className="flex items-center gap-3 bg-[#f8f6ef] px-5 py-2 text-[12px] text-ink-3">
                <Checkbox checked={chosen.size === publishable.length} indeterminate={chosen.size > 0 && chosen.size < publishable.length}
                  onChange={(on) => setChosen(on ? new Set(publishable.map((t) => t.id)) : new Set())} />
                已审核通过、尚未发布的任务。发布后其物料进入采购清单。
              </div>
              {publishable.map((t) => (
                <div key={t.id} className="flex items-center gap-3 px-5 py-2.5">
                  <Checkbox checked={chosen.has(t.id)} onChange={(on) => { const n = new Set(chosen); on ? n.add(t.id) : n.delete(t.id); setChosen(n); }} />
                  <span className="font-mono text-[11.5px] text-ink-3">{t.code}</span>
                  <Link to={`/tasks/${t.id}`} className="min-w-0 flex-1 truncate text-[13.5px] font-medium hover:text-accent">{t.name_zh}</Link>
                  {t.kind === "combo" && <Badge tone="violet">组合</Badge>}
                  {t.scene && !sceneId && <span className="text-[12px] text-ink-3">{t.scene.name}</span>}
                  {t.score !== null && <Stars value={t.score} size={11} />}
                </div>
              ))}
            </Card>
          )}
        </section>

        <section className="space-y-3">
          <SectionTitle extra={<Link to={`/tasks?area=${area.id}${sceneId ? `&scene=${sceneId}` : ""}`} className="flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink">查看全部 <ArrowRight className="size-3.5" /></Link>}>
            最近更新
          </SectionTitle>
          <Card className="divide-y divide-line">
            {recent?.items.map((t) => (
              <Link key={t.id} to={`/tasks/${t.id}`} className="flex items-center gap-3 px-5 py-2.5 hover:bg-[#f8f6ef]">
                <span className="font-mono text-[11.5px] text-ink-3">{t.code}</span>
                <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.name_zh}</span>
                <CollectionBadge value={t.collection} claimedBy={t.claimed_by} />
                <TaskStatusBadge status={t.status} />
              </Link>
            ))}
            {recent && recent.items.length === 0 && <div className="px-5 py-6 text-center text-[13px] text-ink-3">暂无任务</div>}
          </Card>
        </section>
      </Page>
      <AreaDialog open={editArea} onOpenChange={setEditArea} area={area} />
      <SceneDialog open={sceneDialog.open} onOpenChange={(open) => setSceneDialog({ open })} areaId={area.id} scene={sceneDialog.scene} areas={areas} />
    </>
  );
}
