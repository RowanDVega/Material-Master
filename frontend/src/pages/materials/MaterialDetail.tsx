import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Archive, ArchiveRestore, ArrowLeft, Ban, ExternalLink, GitMerge, ImagePlus, Link2, MoreHorizontal, Pencil, Plus,
  ListPlus, Recycle, ShoppingCart, Split } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { dateText, qty } from "@/lib/format";
import { useMeta } from "@/lib/hooks";
import { ChipGroup } from "@/ui/facets";
import { CategoryGlyph } from "@/ui/glyphs";
import type { MaterialRef, MaterialSummary, Page, TaskSummary } from "@/lib/types";
import { Badge, Button, Card, cx, Empty, Field, Input, Segmented, SectionTitle, Select, Skeleton, Textarea } from "@/ui/core";
import { Dialog, Drawer, Menu, useConfirm } from "@/ui/overlay";
import { PoseBadge, PurchaseBadge, TaskStatusBadge } from "@/ui/status";
import { PurchaseRecordActions } from "../purchasing/PurchaseRecord";
import { RecordPurchaseDialog, type PurchaseTarget } from "../purchasing/RecordPurchaseDialog";
import { AddToListDialog } from "../purchasing/AddToListDialog";
import { PhotoSections, type PhotoRole } from "./PhotoSections";

interface LinkRow { id: string; kind: "online" | "offline"; url: string; shop: string; spec: string; notes: string; archived: boolean; photos?: { id: string; url: string; thumb: string }[] }
interface MaterialFull extends MaterialSummary {
  notes: string; provenance: string; aliases: string[]; links: LinkRow[]; merged: { id: string; code: string; name: string; spec?: string }[];
  photos: { id: string; url: string; thumb: string; purchase_id: string | null; created_at: string; name: string; role?: PhotoRole; link_id?: string | null }[];
  mesh_path: string; reusable_note: string; food_notice: string; requested_id: string;
  children?: MaterialSummary[];
  /** Quantity each task uses (a combo: its members added up). */
  usage_by_task: Record<string, { quantity: number; unit: string; reuse: boolean }>;
  /** Set when the page was opened through a duplicate that was merged into this material. */
  requested?: MaterialRef | null;
}
interface PurchaseRow { id: string; quantity: number; unit: string; purchased_on: string; note: string; source: string; actor: string; edits?: number;
  voided: boolean; void_reason: string; area: { id: string; name: string } | null; photos: { id: string; thumb: string; url: string }[] }

export function MaterialDetailPage() {
  const { materialId } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const confirm = useConfirm();
  const { data: meta } = useMeta();
  const { data: m, isLoading, error, refetch } = useQuery({
    queryKey: ["material", materialId],
    queryFn: () => api.get<MaterialFull>(`/api/materials/${materialId}`),
  });
  const { data: tasks } = useQuery({ queryKey: ["tasks", "by-material", m?.id], enabled: !!m,
    queryFn: () => api.get<Page<TaskSummary>>("/api/tasks", { material_id: m!.id, members: true, page_size: 100 }) });
  const { data: purchases } = useQuery({ queryKey: ["purchasing", "purchases", m?.id], enabled: !!m,
    queryFn: () => api.get<PurchaseRow[]>("/api/purchasing/purchases", { material_id: m!.id }) });
  const [editing, setEditing] = useState(false);
  const [linkEdit, setLinkEdit] = useState<LinkRow | "new" | null>(null);
  const [buy, setBuy] = useState<PurchaseTarget | null>(null);
  const [addToList, setAddToList] = useState(false);
  const { data: requests } = useQuery({ queryKey: ["purchasing", "requests", m?.id], enabled: !!m,
    queryFn: () => api.get<{ id: string; quantity: number; unit: string; note: string; actor: string; created_at: string; closed: boolean }[]>(
      "/api/purchasing/requests", { material_id: m!.id }) });
  const openRequests = requests?.filter((r) => !r.closed) ?? [];
  const [merging, setMerging] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);

  const location = useLocation();
  const via = (location.state as { via?: MaterialRef } | null)?.via;
  const candidateBack = (location.state as { materialPhotosBack?: string } | null)?.materialPhotosBack;
  const photoBack = candidateBack && /^\/material-photos(?:\?|$)/.test(candidateBack) ? candidateBack : undefined;
  const photoState = { materialPhotosBack: photoBack };
  useEffect(() => { if (m && m.id !== materialId) navigate(`/materials/${m.id}`, { replace: true, state: m.requested ? { via: m.requested } : null }); }, [m, materialId, navigate]);
  const unmerge = async (x: { id: string; code: string; name: string }) => {
    const r = await confirm({ title: `拆分 ${x.code} ${x.name}？`, confirmText: "拆分恢复",
      body: `${x.code} 会恢复成一款独立物料，以后不再被当作 ${m!.code} 的重复。合并时有记录的任务用量会还给它；没有记录的需要在任务里重新选物料。` });
    if (r.ok) mutate.mutate(() => api.post(`/api/materials/${x.id}/unmerge`, {}), { onSuccess: () => toast.success(`已拆分 ${x.code}`) });
  };
  const mutate = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => client.invalidateQueries(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const patch = (body: object, message: string) => mutate.mutate(() => api.patch(`/api/materials/${m!.id}`, { ...body, expected_version: m!.version }),
    { onSuccess: () => toast.success(message) });

  if (isLoading) return <div className="space-y-4 p-8"><Skeleton className="h-8 w-72" /><Skeleton className="h-64" /></div>;
  if (!m) {
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <Empty
        title={notFound ? "物料不存在" : "物料详情加载失败"}
        action={<div className="flex gap-2">
          {!notFound && <Button variant="primary" onClick={() => void refetch()}>重试</Button>}
          <Button onClick={() => navigate("/materials")}>返回物料列表</Button>
        </div>}
      >
        {!notFound && (error ? errorMessage(error) : "请检查网络连接后重试。")}
      </Empty>
    );
  }

  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    const data = new FormData();
    Array.from(files).forEach((f) => data.append("files", f));
    const id = toast.loading("正在上传照片…");
    api.post(`/api/materials/${m.id}/photos`, data).then(() => { toast.success("照片已上传", { id }); client.invalidateQueries(); })
      .catch((e) => toast.error(errorMessage(e), { id }));
  };

  return (
    <div className="pb-16">
      <header className="border-b border-line/70 px-8 pt-5 pb-5">
        {photoBack ? <Link to={photoBack} className="mb-3 inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft className="size-3.5" />返回物料拍照</Link>
          : <button onClick={() => navigate(-1)} className="mb-3 inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft className="size-3.5" />返回</button>}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 gap-4">
            {m.photos[0] ? <img src={m.photos[0].thumb} alt="" className="size-16 shrink-0 rounded-xl object-cover ring-1 ring-line" /> : null}
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[12px] text-ink-3">{m.code}</span>
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2"><CategoryGlyph code={m.category} size="sm" />{m.category_label}</span>
                <Badge>{m.structure_label}</Badge>
                <PoseBadge value={m.requires_pose} />
                {m.archived && <Badge><Archive className="size-3" />已归档</Badge>}
              </div>
              <h1 className="text-[22px] leading-snug font-semibold tracking-tight">{m.name}</h1>
              <p className="text-[13px] text-ink-3">{[m.brand, m.spec].filter(Boolean).join(" · ") || "未填写品牌和规格"}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button icon={<Pencil className="size-4" />} onClick={() => setEditing(true)}>编辑</Button>
            <Button icon={<ListPlus className="size-4" />} onClick={() => setAddToList(true)}>加入采购清单</Button>
            <Button variant="primary" icon={<ShoppingCart className="size-4" />}
              onClick={() => setBuy({ id: m.id, name: m.name, code: m.code, outstanding: m.purchase.outstanding })}>记录采购</Button>
            <Menu trigger={<Button variant="ghost" className="w-9 px-0" aria-label="更多"><MoreHorizontal className="size-4" /></Button>} items={[
              { label: m.reusable ? "取消“复用已有”" : "标记为复用已有（无需采购）", icon: <Recycle />, onSelect: async () => {
                if (m.reusable) return patch({ reusable: false, reusable_note: "" }, "已取消复用标记");
                const r = await confirm({ title: "复用已有物品", body: "该物料将不再计入采购需求。", reason: { label: "说明（例如：用实验室已有的那把）" } });
                if (r.ok) patch({ reusable: true, reusable_note: r.reason }, "已标记为复用已有");
              } },
              { label: m.unsuitable ? "取消“不适用”" : "标记为不适用（需更换）", icon: <Ban />, danger: !m.unsuitable, onSelect: async () => {
                if (m.unsuitable) return patch({ unsuitable: false, unsuitable_reason: "" }, "已取消不适用");
                const r = await confirm({ title: "标记为不适用", danger: true, body: "使用该物料的已发布任务将无法领取，直到更换物料。", reason: { label: "原因", required: true } });
                if (r.ok) patch({ unsuitable: true, unsuitable_reason: r.reason }, "已标记为不适用");
              } },
              { label: "合并到另一个物料…", icon: <GitMerge />, onSelect: () => setMerging(true) },
              { label: "上传实例照片", icon: <ImagePlus />, onSelect: () => photoInput.current?.click() },
              "sep",
              m.archived ? { label: "恢复物料", icon: <ArchiveRestore />, onSelect: () => mutate.mutate(() => api.post(`/api/materials/${m.id}/archive`, { archived: false })) }
                : { label: "归档物料", icon: <Archive />, danger: true, onSelect: async () => {
                  const r = await confirm({ title: "归档物料？", danger: true, confirmText: "归档", body: "归档后不能加入新任务；已有任务和采购记录保留，使用它的任务将无法领取。" });
                  if (r.ok) mutate.mutate(() => api.post(`/api/materials/${m.id}/archive`, { archived: true }));
                } },
            ]} />
            <input ref={photoInput} type="file" accept="image/*,.heic,.heif" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
          </div>
        </div>
        {(m.unsuitable || m.reusable || m.food_notice || m.category_review || via) && (
          <div className="mt-4 space-y-2">
            {via && <Notice tone="accent">你打开的 <span className="font-mono">{via.code}</span> {via.name} 是重复物料，复用的就是这一款（{m.code}）。如果其实不是同一款，可以在右侧“已合并进来的物料”里拆分恢复。</Notice>}
            {m.category_review && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2 text-[13px] text-amber-900">
                <span>分类「{m.category_label}」是自动归的，看一眼对不对：</span>
                <Button size="sm" variant="subtle" loading={mutate.isPending} onClick={() => patch({ confirm_category: true }, "分类已确认")}>没问题</Button>
                <span className="text-amber-800/70">或改成</span>
                <Select className="h-7 w-32 text-[12.5px]" value="" onChange={(e) => e.target.value && patch({ category: e.target.value }, "分类已更新")}>
                  <option value="">选择分类…</option>
                  {meta?.categories.filter((c) => c.code !== m.category).map((c) => <option key={c.code} value={c.code} title={c.definition}>{c.name}</option>)}
                </Select>
              </div>
            )}
            {m.unsuitable && <Notice tone="rose">不适用：{m.unsuitable_reason || "需更换"}</Notice>}
            {m.reusable && <Notice tone="accent">复用已有，不计入采购{m.reusable_note ? `：${m.reusable_note}` : ""}</Notice>}
            {m.food_notice && <Notice tone="amber">{m.food_notice}</Notice>}
          </div>
        )}
      </header>

      <div className="grid gap-6 px-8 pt-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          <section className="space-y-3">
            <SectionTitle extra={<Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => setLinkEdit("new")}>添加链接</Button>}>购买链接</SectionTitle>
            <Card className="divide-y divide-line">
              {m.links.filter((l) => !l.archived).map((l) => (
                <div key={l.id} className="flex items-center gap-3 px-4 py-3">
                  {l.photos && l.photos.length > 0 ? (
                    <div className="flex shrink-0 gap-1">
                      {l.photos.slice(0, 2).map((ph) => (
                        <a key={ph.id} href={ph.url} target="_blank" rel="noreferrer" title="查看配对照片">
                          <img src={ph.thumb} alt="" className="size-10 rounded-lg object-cover ring-1 ring-line" />
                        </a>
                      ))}
                    </div>
                  ) : (
                    <span className={cx("grid size-8 place-items-center rounded-lg", l.kind === "online" ? "bg-sky-50 text-sky-700" : "bg-sunken text-ink-2")}><Link2 className="size-4" /></span>
                  )}
                  {(() => {
                    const href = l.url ? l.url.match(/https?:\/\/\S+/)?.[0] : undefined;
                    return <>
                      <div className="min-w-0 flex-1">
                        {l.url ? (href
                          ? <a href={href} target="_blank" rel="noreferrer" className="block truncate text-[13px] text-accent-ink hover:underline">{l.url}</a>
                          : <span className="block truncate text-[13px]">{l.url}</span>)
                          : <span className="text-[13px]">线下购买</span>}
                        <div className="truncate text-[12px] text-ink-3">{[l.kind === "online" ? "网购" : "线下", l.shop, l.spec, l.notes].filter(Boolean).join(" · ")}</div>
                      </div>
                      {href && <a href={href} target="_blank" rel="noreferrer" className="text-ink-3 hover:text-accent"><ExternalLink className="size-4" /></a>}
                    </>;
                  })()}
                  <Button size="sm" variant="ghost" onClick={() => setLinkEdit(l)}>编辑</Button>
                </div>
              ))}
              {!m.links.some((l) => !l.archived) && <div className="px-4 py-6 text-center text-[13px] text-ink-3">还没有购买链接</div>}
            </Card>
          </section>

          <section className="space-y-3">
            <SectionTitle>采购记录</SectionTitle>
            <Card className="divide-y divide-line">
              {purchases?.map((p) => (
                <div key={p.id} className={cx("flex items-start gap-4 px-4 py-3", p.voided && "opacity-50")}>
                  <div className="w-24 shrink-0 text-[12.5px] text-ink-2">{dateText(p.purchased_on)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px]"><b className="num">{qty(p.quantity)}</b> {p.unit}
                      {p.area && <span className="ml-2 text-[12px] text-ink-3">{p.area.name}</span>}
                      {p.source === "workbook" && <Badge className="ml-2">采购表</Badge>}
                      {p.voided && <Badge tone="rose" className="ml-2">已作废</Badge>}</div>
                    {p.note && <div className="text-[12.5px] text-ink-3">{p.note}</div>}
                    {p.photos.length > 0 && <div className="mt-2 flex gap-1.5">{p.photos.map((ph) => (
                      <a key={ph.id} href={ph.url} target="_blank" rel="noreferrer"><img src={ph.thumb} alt="" className="size-12 rounded-md object-cover ring-1 ring-line" /></a>))}</div>}
                  </div>
                  <PurchaseRecordActions p={p} title={`${m.code} · ${m.name}`} />
                  {!p.voided && <Button size="sm" variant="ghost" onClick={async () => {
                    const r = await confirm({ title: "作废这条采购记录？", danger: true, confirmText: "作废", reason: { label: "原因" } });
                    if (r.ok) mutate.mutate(() => api.post(`/api/purchasing/purchases/${p.id}/void`, { reason: r.reason }));
                  }}>作废</Button>}
                </div>
              ))}
              {purchases?.length === 0 && <div className="px-4 py-6 text-center text-[13px] text-ink-3">暂无采购记录</div>}
            </Card>
          </section>

          <section className="space-y-3">
            <SectionTitle>使用此物料的任务 <span className="num text-ink-3">{tasks?.total ?? ""}</span></SectionTitle>
            <Card className="divide-y divide-line">
              {tasks?.items.map((t) => (
                <Link key={t.id} to={`/tasks/${t.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-[#f8f6ef]">
                  <span className="font-mono text-[11.5px] text-ink-3">{t.code}</span>
                  <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.name_zh}</span>
                  {t.combo && <Badge tone="violet">{t.combo.code}</Badge>}
                  {m.usage_by_task?.[t.id] && <span className="num shrink-0 text-[13px] font-medium">
                    ×{m.usage_by_task[t.id].quantity}<span className="ml-0.5 text-[12px] font-normal text-ink-3">{m.usage_by_task[t.id].unit}</span>
                    {m.usage_by_task[t.id].reuse && <span className="ml-1 text-[11.5px] font-normal text-ink-3">复用</span>}</span>}
                  <span className="text-[12px] text-ink-3">{t.area?.name}</span>
                  <TaskStatusBadge status={t.status} />
                </Link>
              ))}
              {tasks?.items.length === 0 && <div className="px-4 py-6 text-center text-[13px] text-ink-3">没有任务使用此物料</div>}
            </Card>
          </section>

          <PhotoSections materialId={m.id} photos={m.photos} hasLinks={m.links.some((l) => !l.archived && /https?:\/\//.test(l.url))} />
        </div>

        <aside className="space-y-4">
          <Card className="space-y-3 px-4 py-4">
            <div className="flex items-center justify-between"><span className="text-[12.5px] text-ink-3">采购状态</span><PurchaseBadge status={m.purchase.status} /></div>
            <div className="grid grid-cols-3 gap-2 text-center">
              {([["需要", m.purchase.required], ["已购", m.purchase.bought], ["还缺", m.purchase.outstanding]] as const).map(([l, n]) => (
                <div key={l} className="rounded-lg bg-[#f8f6ef] py-2"><div className="num text-[18px] font-semibold">{qty(n)}</div><div className="text-[11.5px] text-ink-3">{l}</div></div>
              ))}
            </div>
            {openRequests.length > 0 && (
              <div className="space-y-1 border-t border-line pt-3">
                <div className="text-[12px] font-medium text-ink-2">单独加入的数量</div>
                {openRequests.map((r) => (
                  <div key={r.id} className="flex items-center gap-2 text-[12.5px]">
                    <span className="num font-medium">{qty(r.quantity)}</span><span className="text-ink-3">{r.unit}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-3">{r.note || (r.actor ? `${r.actor} 加入` : "")}</span>
                    <button type="button" className="text-[12px] text-ink-3 hover:text-rose-700"
                      onClick={() => mutate.mutate(() => api.post(`/api/purchasing/requests/${r.id}/close`, {}))}>移除</button>
                  </div>
                ))}
              </div>
            )}
            <p className="text-[11.5px] leading-relaxed text-ink-3">需要量 = 已发布任务中单个任务一次用到的最大数量（物料在各任务、各区之间复用）+ 单独加入的数量。没有任务的物料也可以直接加入采购清单。</p>
          </Card>
          <Card className="divide-y divide-line text-[13px]">
            <Row label="管理人">{m.manager || "—"}</Row>
            <Row label="存放/备忘">{m.memo || "—"}</Row>
            <Row label="别名">{m.aliases.length ? m.aliases.join("、") : "—"}</Row>
            {m.mesh_path && <Row label="mesh"><span className="truncate font-mono text-[11.5px]">{m.mesh_path}</span></Row>}
          </Card>
          {m.notes && <Card className="px-4 py-3 text-[13px] whitespace-pre-wrap text-ink-2">{m.notes}</Card>}
          {(m.has_children || m.parent_material_id) && <section className="space-y-2">
            <SectionTitle>组合物料</SectionTitle>
            {m.parent_material_id && <Link className="text-accent hover:underline" to={`/materials/${m.parent_material_id}`} state={photoState}>查看组合原条目</Link>}
            {m.children?.map((child) => <Card key={child.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <Link className="font-medium text-accent hover:underline" to={`/materials/${child.id}`} state={photoState}>{child.code} {child.name}</Link>
              <span className="text-[13px] text-ink-3">{child.storage_box ? `第${child.storage_week ?? 0}周 · ${child.storage_box}` : "未登记箱号"}</span>
            </Card>)}
          </section>}
          {m.merged.length > 0 && (
            <Card className="px-4 py-3 text-[12.5px]">
              <div className="mb-1 font-medium text-ink-2">已合并进来的物料（重复，复用本物料）</div>
              <div className="mb-1.5 text-[11.5px] text-ink-3">判断错了、其实不是同一款的，点“拆分”恢复成独立物料。</div>
              {m.merged.map((x) => (
                <div key={x.id} className={cx("-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1", via?.id === x.id && "bg-accent-soft/60")}>
                  <span className="font-mono text-ink-3">{x.code}</span><span className="min-w-0 flex-1 truncate text-ink-2" title={x.spec || x.name}>{x.name}</span>
                  <Button size="sm" variant="ghost" icon={<Split className="size-3.5" />} onClick={() => unmerge(x)}>拆分</Button>
                </div>
              ))}
            </Card>
          )}
          {m.provenance && (
            <details className="card px-4 py-3 text-[12px] text-ink-3">
              <summary className="cursor-pointer font-medium text-ink-2">导入来源记录</summary>
              <pre className="mt-2 font-sans whitespace-pre-wrap">{m.provenance}</pre>
            </details>
          )}
        </aside>
      </div>
      <EditMaterialDrawer material={editing ? m : null} onClose={() => setEditing(false)} />
      <LinkDialog material={m} link={linkEdit} onClose={() => setLinkEdit(null)} />
      <MergeDialog material={merging ? m : null} onClose={() => setMerging(false)} />
      <RecordPurchaseDialog target={buy} onOpenChange={(o) => !o && setBuy(null)} />
      <AddToListDialog open={addToList} onOpenChange={setAddToList} material={m} />
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex gap-3 px-4 py-2.5"><span className="w-16 shrink-0 text-ink-3">{label}</span><span className="min-w-0 flex-1 break-words">{children}</span></div>;
}

function Notice({ tone, children }: { tone: "rose" | "accent" | "amber"; children: ReactNode }) {
  const cls = { rose: "bg-rose-50 text-rose-900", accent: "bg-accent-soft text-accent-ink", amber: "bg-amber-50 text-amber-900" }[tone];
  return <div className={cx("rounded-xl px-4 py-2.5 text-[13px]", cls)}>{children}</div>;
}

function EditMaterialDrawer({ material, onClose }: { material: MaterialFull | null; onClose: () => void }) {
  const client = useQueryClient();
  const { data: meta } = useMeta();
  const [form, setForm] = useState<Record<string, string | boolean | null>>({});
  useEffect(() => {
    if (material) setForm({ name: material.name, category: material.category, structure: material.structure, brand: material.brand,
      spec: material.spec, manager: material.manager, memo: material.memo, notes: material.notes, mesh_path: material.mesh_path,
      aliases: material.aliases.join("、"), requires_pose: material.requires_pose });
  }, [material]);
  const save = useMutation({
    mutationFn: () => api.patch(`/api/materials/${material!.id}`, { ...form, expected_version: material!.version,
      aliases: String(form.aliases ?? "").split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean) }),
    onSuccess: () => { client.invalidateQueries(); toast.success("已保存"); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const text = (k: string) => ({ value: String(form[k] ?? ""), onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <Drawer open={!!material} onOpenChange={(o) => !o && onClose()} title={`编辑 ${material?.code ?? ""}`}
      footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>保存</Button></>}>
      <div className="space-y-4 p-5">
        <Field label="名称" required><Input {...text("name")} /></Field>
        <Field label="分类"><ChipGroup required value={String(form.category ?? "")} onChange={(v) => setForm({ ...form, category: v })}
          options={(meta?.categories ?? []).map((c) => ({ value: c.code, label: c.name, hint: c.definition, icon: <CategoryGlyph code={c.code} size="xs" /> }))} /></Field>
        <Field label="结构"><ChipGroup required value={String(form.structure ?? "")} onChange={(v) => setForm({ ...form, structure: v })}
          options={(meta?.structures ?? []).map((st) => ({ value: st.code, label: st.name }))} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="品牌"><Input {...text("brand")} /></Field>
          <Field label="规格"><Input {...text("spec")} /></Field>
          <Field label="管理人"><Input {...text("manager")} /></Field>
          <Field label="存放/备忘"><Input {...text("memo")} /></Field>
        </div>
        <Field label="是否需要估计 pose">
          <Segmented value={form.requires_pose === null ? "unset" : form.requires_pose ? "yes" : "no"}
            onChange={(v) => setForm({ ...form, requires_pose: v === "unset" ? null : v === "yes" })}
            options={[{ value: "yes", label: "需要" }, { value: "no", label: "不需要" }, { value: "unset", label: "未设置" }]} />
        </Field>
        <Field label="别名" hint="用顿号或逗号分隔"><Input {...text("aliases")} /></Field>
        <Field label="mesh 路径"><Input {...text("mesh_path")} placeholder="/mnt/nas/… 或 https://…" /></Field>
        <Field label="备注"><Textarea rows={4} {...text("notes")} /></Field>
      </div>
    </Drawer>
  );
}

function LinkDialog({ material, link, onClose }: { material: MaterialFull; link: LinkRow | "new" | null; onClose: () => void }) {
  const client = useQueryClient();
  const [form, setForm] = useState({ kind: "online" as "online" | "offline", url: "", shop: "", spec: "", notes: "" });
  useEffect(() => {
    if (link === "new") setForm({ kind: "online", url: "", shop: "", spec: "", notes: "" });
    else if (link) setForm({ kind: link.kind, url: link.url, shop: link.shop, spec: link.spec, notes: link.notes });
  }, [link]);
  const save = useMutation({
    mutationFn: (archived?: boolean) => link === "new" ? api.post(`/api/materials/${material.id}/links`, form)
      : api.put(`/api/materials/${material.id}/links/${(link as LinkRow).id}`, { ...form, ...(archived ? { archived: true } : {}) }),
    onSuccess: () => { client.invalidateQueries(); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={!!link} onOpenChange={(o) => !o && onClose()} title={link === "new" ? "添加购买链接" : "编辑购买链接"} width={480}
      footer={<>
        {link !== "new" && <Button variant="danger" className="mr-auto" onClick={() => save.mutate(true)}>移除</Button>}
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(false)}>保存</Button>
      </>}>
      <div className="space-y-3">
        <Segmented value={form.kind} onChange={(kind) => setForm({ ...form, kind })} options={[{ value: "online", label: "网购" }, { value: "offline", label: "线下" }]} />
        <Field label="链接" required={form.kind === "online"}><Input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="店铺"><Input value={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.value })} /></Field>
          <Field label="对应规格"><Input value={form.spec} onChange={(e) => setForm({ ...form, spec: e.target.value })} /></Field>
        </div>
        <Field label="备注"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}

export function MergeDialog({ material, onClose, target }: { material: { id: string; name: string; code: string } | null; onClose: () => void;
  target?: { id: string; name: string; code: string } }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<{ id: string; name: string; code: string } | null>(null);
  useEffect(() => { setChosen(target ?? null); setQ(""); }, [material, target]);
  const { data } = useQuery({ queryKey: ["materials", "merge-search", q], enabled: !!material && !target,
    queryFn: () => api.get<Page<MaterialSummary>>("/api/materials", { q, page_size: 8 }) });
  const merge = useMutation({
    mutationFn: () => api.post<MaterialSummary>(`/api/materials/${material!.id}/merge`, { target_id: chosen!.id }),
    onSuccess: (m) => { client.invalidateQueries(); toast.success(`已合并到 ${m.code}`); onClose(); navigate(`/materials/${m.id}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={!!material} onOpenChange={(o) => !o && onClose()} title="合并物料" width={520}
      description={material ? `把 ${material.code}「${material.name}」并入另一个物料：链接、任务用量、采购记录和照片都会转移，旧编号仍可访问。` : undefined}
      footer={<Button variant="primary" disabled={!chosen} loading={merge.isPending} onClick={() => merge.mutate()}>合并到 {chosen?.code ?? "…"}</Button>}>
      {!target && <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索目标物料" className="mb-3" />}
      <div className="space-y-1">
        {(target ? [target] : (data?.items ?? []).filter((x) => x.id !== material?.id)).map((x) => (
          <button key={x.id} onClick={() => setChosen(x)} className={cx("flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left",
            chosen?.id === x.id ? "border-accent bg-accent-soft/50" : "border-transparent hover:bg-sunken")}>
            <span className="font-mono text-[12px] text-ink-3">{x.code}</span><span className="text-[13.5px]">{x.name}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
