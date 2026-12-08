import { useEffect, useImperativeHandle, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type Ref } from "react";
import { Link, useSearchParams } from "react-router";
import { keepPreviousData, replaceEqualDeep, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ClipboardPaste, Download, ExternalLink, FileSpreadsheet, ImagePlus, Image as ImageIcon, Link2, Package, Plus, Search, ShoppingCart, Upload } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { dateText, qty } from "@/lib/format";
import { useDebounced, usePlaceIcons } from "@/lib/hooks";
import type { MaterialSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, Checkbox, cx, Empty, Field, Input, Segmented, Select, Skeleton, Textarea, Tip } from "@/ui/core";
import { Dialog, useConfirm } from "@/ui/overlay";
import { DuplicateBadge, PurchaseBadge, TaskLinkBadge } from "@/ui/status";
import { PlaceGlyph } from "@/ui/glyphs";
import { RecordPurchaseDialog, type PurchaseTarget } from "./RecordPurchaseDialog";
import { AddToListDialog } from "./AddToListDialog";
import { PurchaseRecordActions } from "./PurchaseRecord";
import { OwnerAreaButton } from "./OwnerArea";
import { PhotoConfirmation, readPhoto, type PhotoIntent, type PhotoUploadOptions } from "./MaterialPhotos";

interface AreaRow { id: string; name: string; materials: number; pending: number; partial: number; covered: number; unsuitable: number }
interface Item extends MaterialSummary { link: string | null; link_spec: string; photo: string | null; notes: string; unit: string; task_count: number;
  areas: { id: string; name: string; required: number }[]; area_required: number | null; extra: number;
  /** The area this material is bought for; other areas using it reuse it and leave it off their lists. */
  owner_area: { id: string; name: string } | null }
interface PurchaseOverview { items: Item[]; counts: Record<string, number>; others: Item[] }
interface PurchaseRow { id: string; material_id: string; material_name: string; material_code: string; quantity: number; unit: string;
  purchased_on: string; note: string; source: string; voided: boolean; area: { id?: string; name: string } | null; edits?: number; photos: { id: string; thumb: string; url: string }[] }

function keepDisplayedOrder(previous: Item[], incoming: Item[]) {
  const byId = new Map(incoming.map((item) => [item.id, item]));
  const result: Item[] = [];
  for (const old of previous) {
    const item = byId.get(old.id);
    if (item) {
      result.push(item);
      byId.delete(old.id);
    }
  }
  return result.concat([...byId.values()]);
}

function shareOverview(previous: unknown, incoming: unknown): PurchaseOverview {
  const old = previous as PurchaseOverview | undefined;
  const next = incoming as PurchaseOverview;
  if (!old) return next;
  // Keep the order of rows already displayed; still accept every new field and changes in membership.
  return replaceEqualDeep(old, {
    ...next, items: keepDisplayedOrder(old.items, next.items), others: keepDisplayedOrder(old.others, next.others),
  });
}

export function PurchasingPage() {
  const [params, setParams] = useSearchParams();
  const area = params.get("area") ?? "";
  const view = params.get("view") ?? "todo";
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim());
  const [buy, setBuy] = useState<PurchaseTarget | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [history, setHistory] = useState<Item | null>(null);
  const [orderFor, setOrderFor] = useState<Item | null>(null);
  const [photo, setPhoto] = useState<{ material: Item; file: File; intent: PhotoIntent } | null>(null);
  const [pasteTarget, setPasteTarget] = useState<Item | null>(null);
  const [stationSyncOpen, setStationSyncOpen] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const photoTarget = useRef<{ material: Item; intent: PhotoIntent } | null>(null);
  const client = useQueryClient();
  const confirm = useConfirm();
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };
  const { data: areas } = useQuery({ queryKey: ["purchasing", "areas"], queryFn: () => api.get<AreaRow[]>("/api/purchasing/areas") });
  const placeIcon = usePlaceIcons();
  const status = view === "todo" || view === "unlinked" || view === "records" ? undefined : view;
  // Everything not needed by a published task (and duplicates) follows at the end of 需要采购, and has its own tab.
  const withOthers = (view === "todo" || view === "unlinked") && !area;
  const { data, isLoading } = useQuery({
    queryKey: ["purchasing", "overview", area, status, query, withOthers], enabled: view !== "records", placeholderData: keepPreviousData,
    structuralSharing: shareOverview,
    queryFn: () => api.get<PurchaseOverview>("/api/purchasing/overview",
      { area_id: area, status, q: query, include_others: withOthers || undefined }),
  });
  const items = view === "unlinked" ? [] : (data?.items ?? []).filter((i) => view !== "todo" || i.purchase.status === "pending" || i.purchase.status === "partial");
  const others = withOthers ? data?.others ?? [] : [];
  const unlinked = others.filter((o) => !o.duplicate_of);
  const duplicates = others.filter((o) => o.duplicate_of);
  const counts = data?.counts ?? {};
  const buyRow = (m: Item) => setBuy({ id: m.id, name: m.name, code: m.code, outstanding: m.purchase.outstanding, unit: m.unit, areaId: area || undefined });
  const refresh = () => client.invalidateQueries({ queryKey: ["purchasing"] });
  const updateStatus = useMutation({
    mutationFn: ({ m, changes }: { m: Item; changes: object }) =>
      api.patch(`/api/materials/${m.id}`, { ...changes, expected_version: m.version }),
    onSuccess: () => { toast.success("采购状态已更新"); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  async function changeStatus(m: Item, status: "ordering" | "normal" | "reuse" | "unsuitable") {
    if (status === "ordering") {
      setOrderFor(m);
      return;
    }
    if (status === "normal") {
      updateStatus.mutate({ m, changes: { ordering: false, reusable: false, reusable_note: "", unsuitable: false, unsuitable_reason: "" } });
      return;
    }
    const unsuitable = status === "unsuitable";
    const result = await confirm({
      title: unsuitable ? "标记为不适用" : "标记为复用已有",
      body: unsuitable ? "使用该物料的已发布任务将无法领取，直到更换物料。" : "该物料将不再计入待采购数量。",
      danger: unsuitable,
      reason: { label: unsuitable ? "原因" : "复用说明（选填）", required: unsuitable },
    });
    if (!result.ok) return;
    updateStatus.mutate({ m, changes: unsuitable
      ? { ordering: false, unsuitable: true, unsuitable_reason: result.reason }
      : { ordering: false, reusable: true, reusable_note: result.reason, unsuitable: false, unsuitable_reason: "" } });
  }
  const upload = useMutation({
    mutationFn: ({ material, file, link, linkId, mode }: { material: Item; file: File } & PhotoUploadOptions) => {
      const form = new FormData();
      form.append("file", file);
      form.append("overwrite_material_id", material.id);
      form.append("mode", mode);
      if (link?.trim()) form.append("link", link.trim());
      if (linkId) form.append("link_id", linkId);
      return api.post<{ order_completed?: boolean }>("/api/materials/photo-registrations", form);
    },
    onSuccess: (result, vars) => {
      setPhoto(null);
      toast.success(
        result.order_completed ? "照片已上传，已登记采购" : vars.mode === "supplement" ? "已补充照片"
          : vars.mode === "overwrite" ? "已覆盖图片和链接"
          : "已追加一组"
      );
      void refresh();
    },
  });
  const choosePhoto = (m: Item, intent: PhotoIntent) => { photoTarget.current = { material: m, intent }; photoInput.current?.click(); };
  const actions = { onBuy: buyRow, onHistory: setHistory, onStatus: changeStatus, onPhoto: choosePhoto, onPasteDemo: setPasteTarget };

  return (
    <>
      <PageHeader title="采购" subtitle="根据已发布的任务自动算出要买什么：同一区的用量相加，各区共用物料，按用量最多的区备货。"
        actions={<>
          <Link className="rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] font-medium hover:border-line-strong" to="/material-photos">物料拍照</Link>
          <Button icon={<ImageIcon className="size-4" />} onClick={() => setStationSyncOpen(true)}>自动抓商品图</Button>
          <Button icon={<Plus className="size-4" />} onClick={() => setAddOpen(true)}>加入物料</Button>
          <Button icon={<Upload className="size-4" />} onClick={() => setImportOpen(true)}>上传采购表</Button>
          <Button variant="primary" icon={<Download className="size-4" />} onClick={() => setExportOpen(true)}>导出采购表</Button>
        </>}>
        <div className="flex flex-wrap gap-1.5">
          <AreaChip active={!area} onClick={() => set({ area: null })} label="全部场景区" count={areas?.reduce((s, a) => s + a.pending + a.partial, 0)} />
          {areas?.map((a) => <AreaChip key={a.id} active={a.id === area} onClick={() => set({ area: a.id })} label={a.name} icon={placeIcon(a.id)} count={a.pending + a.partial} />)}
        </div>
      </PageHeader>
      <Page className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented value={view} onChange={(v) => set({ view: v === "todo" ? null : v })} options={[
            { value: "todo", label: "需要采购", count: (counts.pending ?? 0) + (counts.partial ?? 0) },
            { value: "ordering", label: "采购中", count: counts.ordering ?? 0 },
            { value: "covered", label: "已备齐", count: counts.covered ?? 0 },
            { value: "reuse", label: "复用已有", count: counts.reuse ?? 0 },
            { value: "unsuitable", label: "不适用", count: counts.unsuitable ?? 0 },
            { value: "unlinked", label: "无已发布任务", count: counts.unlinked !== undefined ? counts.unlinked + (counts.duplicate ?? 0) : undefined },
            { value: "records", label: "采购记录" },
          ]} />
          {view !== "records" && (
            <div className="relative ml-auto w-60">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="物料名称、编号、规格" className="pl-9" />
            </div>
          )}
        </div>
        {view === "records" ? <Records /> : (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[1130px] table-fixed text-left">
              <thead><tr className="border-b border-line bg-[#f8f6ef] text-[12px] text-ink-3">
                <th className="py-2.5 pl-4 font-medium">物料</th>
                <th className="w-24 text-right font-medium">需要</th>
                <th className="w-20 text-right font-medium">已购</th><th className="w-20 text-right font-medium">还缺</th>
                <th className="w-44 pl-4 font-medium">状态</th><th className="w-32 pl-2 font-medium">用于</th><th className="w-[325px] pr-4 text-right font-medium">快捷编辑</th>
              </tr></thead>
              <tbody>
                {isLoading && Array.from({ length: 8 }, (_, i) => <tr key={i}><td colSpan={7} className="px-4 py-2"><Skeleton className="h-10" /></td></tr>)}
                {items.map((m) => <Row key={m.id} m={m} area={area} {...actions} />)}
                {withOthers && !isLoading && others.length > 0 && <>
                  {unlinked.length > 0 && <TailHeader title={`没有已发布任务的物料 · ${unlinked.length} 个`}
                    hint="不计入上面的采购数量，也不会导出到采购表。之前买过的可以直接“记录采购”；排序：未发布任务的物料在前，无任何任务的在后。" />}
                  {unlinked.map((m) => <Row key={m.id} m={m} area={area} {...actions} tail />)}
                  {duplicates.length > 0 && <TailHeader title={`重复物料 · ${duplicates.length} 个`}
                    hint="和另一款物料是同一款，采购和任务都记在被复用的那款上。点“复用 Mxxxx”查看；如果判断错了，可在被复用物料的详情页拆分恢复。" />}
                  {duplicates.map((m) => <Row key={m.id} m={m} area={area} {...actions} tail />)}
                </>}
              </tbody>
            </table>
            {data && items.length === 0 && others.length === 0 && <Empty icon={<ShoppingCart className="size-5" />} title={view === "todo" ? "这里的物料都备齐了" : "没有物料"} />}
            {area && view === "unlinked" && <Empty icon={<ShoppingCart className="size-5" />} title="选择“全部场景区”查看没有已发布任务的物料" />}
          </div>
        )}
      </Page>
      <RecordPurchaseDialog target={buy} onOpenChange={(o) => !o && setBuy(null)} />
      {history && <PurchaseHistory material={history} onClose={() => setHistory(null)} />}
      <input ref={photoInput} type="file" accept="image/*,.heic,.heif" hidden onChange={(e) => {
        const file = readPhoto(e);
        if (file && photoTarget.current) { upload.reset(); setPhoto({ material: photoTarget.current.material, intent: photoTarget.current.intent, file }); }
      }} />
      {photo && <PhotoConfirmation draft={photo} pending={upload.isPending} pendingMode={upload.variables?.mode}
        error={upload.isError ? errorMessage(upload.error) : undefined}
        onCancel={() => { if (!upload.isPending) { upload.reset(); setPhoto(null); } }}
        onRetake={(e) => { const file = readPhoto(e); if (file) { upload.reset(); setPhoto({ ...photo, file }); } }}
        onConfirm={(opts) => upload.mutate({ ...photo, ...opts })} />}
      {orderFor && <OrderingDialog material={orderFor} onClose={() => setOrderFor(null)} />}
      {pasteTarget && <PasteDemoDialog material={pasteTarget} onClose={() => setPasteTarget(null)} onSaved={() => { setPasteTarget(null); void refresh(); }} />}
      {stationSyncOpen && <StationPhotoSyncDialog area={area} onClose={() => { setStationSyncOpen(false); void refresh(); }} />}
      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} areas={areas ?? []} initial={area} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <AddToListDialog open={addOpen} onOpenChange={setAddOpen} />
    </>
  );
}

function TailHeader({ title, hint }: { title: string; hint: string }) {
  return (
    <tr className="border-b border-line bg-sunken/60">
      <td colSpan={7} className="px-4 py-2.5">
        <div className="text-[13px] font-semibold text-ink-2">{title}</div>
        <div className="mt-0.5 text-[12px] text-ink-3">{hint}</div>
      </td>
    </tr>
  );
}

function Row({ m, area, onBuy, onHistory, onStatus, onPhoto, onPasteDemo, tail }: {
  m: Item; area: string; tail?: boolean; onBuy: (m: Item) => void; onHistory: (m: Item) => void;
  onStatus: (m: Item, status: "ordering" | "normal" | "reuse" | "unsuitable") => void; onPhoto: (m: Item, intent: PhotoIntent) => void;
  onPasteDemo: (m: Item) => void;
}) {
  const fields = useRef<QuickFieldsHandle>(null);
  const afterSave = async (action: (item: Item) => void) => {
    const item = fields.current ? await fields.current.flush() : m;
    if (item) action(item);
  };
  const dash = <span className="text-ink-3">—</span>;
  return (
    <tr className={cx("border-b border-line/70 last:border-0 hover:bg-[#f8f6ef]", m.duplicate_of && "opacity-80")}>
      <td className="py-2 pl-4">
        <div className="flex items-center gap-3">
          {m.photo ? <img src={m.photo} alt="" loading="lazy" className="size-10 shrink-0 rounded-lg object-cover ring-1 ring-line" />
            : <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sunken text-ink-3"><Package className="size-4" /></span>}
          <div className="min-w-0">
            <Link to={`/materials/${m.duplicate_of?.id ?? m.id}`} className="block truncate text-[13.5px] font-medium hover:text-accent">{m.name}</Link>
            <div className="truncate text-[12px] text-ink-3"><span className="font-mono">{m.code}</span>{m.spec ? ` · ${m.spec}` : ""}
              {m.unsuitable_reason && <span className="text-rose-700"> · {m.unsuitable_reason}</span>}</div>
          </div>
        </div>
      </td>
      <td className="num text-right text-[13.5px]">{tail ? dash : <>{qty(m.purchase.required)}<span className="ml-0.5 text-[12px] text-ink-3">{m.unit}</span>
        {area && m.area_required !== null && m.area_required !== m.purchase.required &&
          <div className="text-[11.5px] font-normal text-ink-3" title="需求按所有区单个任务的最大用量计算，物料各区共用">本区 {qty(m.area_required)}</div>}</>}</td>
      <td className="num text-right text-[13.5px] text-ink-2">{tail && !m.purchase.bought ? dash : qty(m.purchase.bought)}</td>
      <td className={cx("num text-right text-[13.5px] font-semibold", m.purchase.outstanding > 0 ? "text-amber-700" : "text-ink-3")}>{tail ? dash : qty(m.purchase.outstanding)}</td>
      <td className="py-2 pl-4 pr-2">
        {m.duplicate_of ? <DuplicateBadge of={m.duplicate_of} /> : <>
          <div className="flex flex-wrap gap-1">
            {tail && m.task_link && <TaskLinkBadge link={m.task_link} />}
            {(!tail || m.purchase.status !== "none") && <PurchaseBadge status={m.purchase.status} />}
            {!tail && m.owner_area && m.areas.length > 1 && <OwnerAreaButton m={m} area={area} />}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            <Badge tone={m.link ? "sky" : "neutral"}><Link2 className="size-3" />{m.link ? "有链接" : "无链接"}</Badge>
            <Badge tone={m.photo ? "emerald" : "neutral"}><ImageIcon className="size-3" />{m.photo ? "有照片" : "无照片"}</Badge>
          </div>
        </>}
      </td>
      <td className="pl-2 text-[12px] text-ink-3">
        {tail ? <span className="line-clamp-2">{m.duplicate_of ? `与 ${m.duplicate_of.code} ${m.duplicate_of.name} 是同一款` : m.task_link?.label}</span> : (
          <Tip text={<div>{m.areas.map((a) => <div key={a.id}>{a.name}：{qty(a.required)}{m.areas.length > 1 && m.owner_area?.id === a.id ? "（归属此区购买）" : ""}</div>)}{m.extra ? <div>单独加入：{qty(m.extra)}</div> : null}</div>}>
            <span>{m.task_count ? `${m.task_count} 个任务 · ${m.areas.length} 个区` : ""}
              {m.extra ? <span className={m.task_count ? "ml-1" : ""}>{m.task_count ? "+ " : ""}单独加入 <span className="num">{qty(m.extra)}</span></span> : null}</span>
          </Tip>
        )}
      </td>
      <td className="px-2 py-2 pr-4">
        {!m.duplicate_of && <>
          <QuickFields material={m} ref={fields} />
          {m.ordering && <p className="mt-1 flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
            <span>本次采购</span>
            {m.ordering_link?.url ? (
              <a href={m.ordering_link.url.match(/https?:\/\/\S+/)?.[0]} target="_blank" rel="noreferrer"
                title={m.ordering_link.url} className="min-w-0 truncate text-accent-ink hover:underline">
                {m.ordering_link.inferred ? "历史推定链接" : "打开已选链接"}
              </a>
            ) : <span>{m.ordering_link ? "无链接／线下" : "历史链接待确认"}</span>}
          </p>}
          <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
            {(() => { const href = m.link?.match(/https?:\/\/\S+/)?.[0]; return href ? <Tip text={m.link_spec || m.link}><a href={href} target="_blank" rel="noreferrer" aria-label="打开购买链接"
              className="grid size-7 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-accent"><ExternalLink className="size-3.5" /></a></Tip> : null; })()}
            <Button size="sm" variant="ghost" icon={<ClipboardPaste className="size-3.5" />} onClick={() => onPasteDemo(m)}>贴商品图</Button>
            <Button size="sm" variant="ghost" icon={<ImagePlus className="size-3.5" />} onClick={() => onPhoto(m, "supplement")}>补照片</Button>
            <Button size="sm" variant="ghost" onClick={() => onPhoto(m, "pair")}>追加/覆盖</Button>
            <Button size="sm" variant={m.purchase.outstanding > 0 ? "secondary" : "ghost"} icon={<ShoppingCart className="size-3.5" />}
              onClick={() => void afterSave(onBuy)}>记录采购</Button>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-end gap-1">
            {m.purchase.status !== "covered" && (
              <Button size="sm" variant="ghost" onClick={() => void afterSave((item) => onStatus(item, "ordering"))}>
                {m.ordering ? "修改采购链接" : "采购中"}
              </Button>
            )}
            {(!m.reusable || m.unsuitable) && (
              <Button size="sm" variant="ghost" onClick={() => void afterSave((item) => onStatus(item, "reuse"))}>复用已有</Button>
            )}
            {!m.unsuitable && (
              <Button size="sm" variant="ghost" className="text-rose-700 hover:bg-rose-50 hover:text-rose-800" onClick={() => void afterSave((item) => onStatus(item, "unsuitable"))}>不适用</Button>
            )}
            {(m.ordering || m.reusable || m.unsuitable) && (
              <Button size="sm" variant="ghost" onClick={() => void afterSave((item) => onStatus(item, "normal"))}>恢复正常</Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => onHistory(m)}>记录</Button>
          </div>
        </>}
      </td>
    </tr>
  );
}

interface MaterialLink {
  id: string; url: string; kind: "online" | "offline"; shop: string; spec: string; notes: string; archived: boolean;
}
interface MaterialPhotoItem {
  id: string; url: string; thumb: string; link_id: string | null; role: "demo" | "instance"; name?: string;
}

function OrderingDialog({ material, onClose }: { material: Item; onClose: () => void }) {
  const client = useQueryClient();
  const filePicker = useRef<HTMLInputElement>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const detail = useQuery({
    queryKey: ["material", material.id],
    queryFn: () => api.get<MaterialSummary & { links: MaterialLink[]; photos: MaterialPhotoItem[] }>(`/api/materials/${material.id}`),
    refetchOnMount: "always",
  });
  const links = detail.data?.links.filter((link) => !link.archived && link.url) ?? [];
  const previous = detail.data?.ordering_link;
  const selected = choice ?? (previous?.id && links.some((link) => link.id === previous.id)
    ? previous.id : previous && !previous.id ? "" : links[0]?.id ?? "");
  const selectedLink = links.find((link) => link.id === selected);

  const demoPhotos = (detail.data?.photos ?? []).filter((ph) => ph.role === "demo");
  const existingDemo = selected
    ? (demoPhotos.find((ph) => ph.link_id === selected) ?? null)
    : (demoPhotos.find((ph) => !ph.link_id) ?? demoPhotos[0] ?? null);

  useEffect(() => {
    if (!screenshot) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(screenshot);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [screenshot]);

  function acceptImage(file?: File | null) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("请粘贴或选择图片文件");
      return;
    }
    setScreenshot(file);
  }

  async function readFromClipboard() {
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        toast.info("当前浏览器不支持按钮直读，请直接按 Ctrl+V / ⌘V 粘贴截图");
        return;
      }
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = imgType.split("/")[1]?.replace("jpeg", "jpg") || "png";
          acceptImage(new File([blob], `商品截图.${ext}`, { type: imgType }));
          return;
        }
      }
      toast.error("剪贴板里没有图片，请先截图或复制商品图");
    } catch {
      toast.info("请直接按 Ctrl+V / ⌘V 粘贴截图");
    }
  }

  const save = useMutation({
    mutationFn: async () => {
      if (!screenshot && !existingDemo) {
        throw new Error("请先粘贴或导入购买页面的商品截图");
      }
      let nextVersion = detail.data?.version;
      if (screenshot) {
        const form = new FormData();
        form.append("file", screenshot, screenshot.name || "商品截图.png");
        form.append("link_id", selected || "__none__");
        const uploaded = await api.post<{ version?: number }>(`/api/materials/${material.id}/demo-photos/capture`, form);
        if (typeof uploaded?.version === "number") nextVersion = uploaded.version;
      }
      return api.patch(`/api/materials/${material.id}`, {
        expected_version: nextVersion,
        ordering: true,
        ordering_link_id: selected || null,
        require_demo_photo: true,
        reusable: false,
        reusable_note: "",
        unsuitable: false,
        unsuitable_reason: "",
      });
    },
    onSuccess: () => {
      toast.success(screenshot ? "已标记采购中并保存商品截图" : "采购中及本次购买链接已保存");
      void client.invalidateQueries({ queryKey: ["purchasing"] });
      void client.invalidateQueries({ queryKey: ["materials"] });
      void client.invalidateQueries({ queryKey: ["material", material.id] });
      onClose();
    },
    onError: () => { void detail.refetch(); },
  });

  const hasValidPhoto = Boolean(screenshot || existingDemo);
  const canSave = Boolean(detail.data && !detail.isFetching && !save.isPending && (!selected || selectedLink) && hasValidPhoto);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((it) => it.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file || save.isPending) return;
      e.preventDefault();
      acceptImage(file);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSave) {
        e.preventDefault();
        save.mutate();
      }
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [canSave, save]);

  return (
    <Dialog open title={material.ordering ? "修改采购链接与商品图" : "标记采购中"}
      description={`${material.name} · ${material.code}。请同时提供购买页面截图作为商品图，支持直接 Ctrl+V / ⌘V 粘贴或从文件导入。`}
      onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }} footer={<>
        <Button variant="ghost" disabled={save.isPending} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>
          {screenshot ? "保存截图并标记采购中" : "确认保存"}
        </Button>
      </>}>
      <div className="space-y-3">
        <Field label="本次采购链接">
          <Select aria-label="本次采购链接" value={selected} disabled={detail.isPending || save.isPending}
            onChange={(e) => setChoice(e.target.value)}>
            <option value="">无链接／线下采购</option>
            {links.map((link) => <option key={link.id} value={link.id}>{[link.shop, link.spec, link.url].filter(Boolean).join(" · ")}</option>)}
          </Select>
        </Field>
        {selectedLink && <p className="wrap-break-word text-[12px] text-ink-3">{selectedLink.url}</p>}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="label">购买页面商品截图<span className="ml-0.5 text-rose-600">*</span></span>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="sm" variant="ghost" icon={<ClipboardPaste className="size-3.5" />}
                disabled={save.isPending} onClick={() => void readFromClipboard()}>粘贴剪贴板</Button>
              <Button type="button" size="sm" variant="ghost" icon={<Upload className="size-3.5" />}
                disabled={save.isPending} onClick={() => filePicker.current?.click()}>选择文件</Button>
              {screenshot && (
                <Button type="button" size="sm" variant="ghost" disabled={save.isPending}
                  onClick={() => setScreenshot(null)}>清除重选</Button>
              )}
            </div>
          </div>
          <input ref={filePicker} type="file" accept="image/*" hidden
            onChange={(e) => { acceptImage(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />

          {previewUrl ? (
            <div className="space-y-2 rounded-xl border border-emerald-300 bg-emerald-50/40 p-2.5">
              <img src={previewUrl} alt="待保存商品截图" className="mx-auto max-h-56 rounded-lg border border-line bg-white object-contain" />
              <p className="text-center text-[12px] text-emerald-800">
                已就绪（{screenshot?.name || "剪贴板截图"}）· 可直接按 Ctrl+V / ⌘V 替换，或按 Ctrl+Enter 快捷保存
              </p>
            </div>
          ) : existingDemo ? (
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); acceptImage(e.dataTransfer.files?.[0]); }}
              className={cx(
                "flex items-center gap-3 rounded-xl border-2 border-dashed p-3 transition-colors",
                dragging ? "border-accent bg-accent/5" : "border-line bg-sunken/40",
              )}>
              <img src={existingDemo.thumb} alt="已有商品图" className="size-16 shrink-0 rounded-lg border border-line object-cover bg-white" />
              <div className="min-w-0 flex-1 text-[12.5px]">
                <div className="font-medium text-emerald-800">当前链接已有商品图，可直接保存</div>
                <div className="mt-0.5 text-ink-3">如需替换，直接按 Ctrl+V / ⌘V 粘贴新截图、拖入图片或点上方「选择文件」。</div>
              </div>
            </div>
          ) : (
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); acceptImage(e.dataTransfer.files?.[0]); }}
              onClick={() => filePicker.current?.click()}
              className={cx(
                "flex min-h-36 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-5 text-center transition-colors",
                dragging ? "border-accent bg-accent/5" : "border-amber-300 bg-amber-50/40 hover:border-accent/60",
              )}>
              <ClipboardPaste className="size-7 text-accent" />
              <div className="text-[13.5px] font-medium text-ink">直接按 Ctrl+V / ⌘V 粘贴购买页面截图</div>
              <div className="text-[12px] text-ink-3">也可以把截图拖到这里，或点击从本地文件导入（必填，将保存为物料商品图）</div>
            </div>
          )}
        </div>

        {!hasValidPhoto && !detail.isPending && (
          <p className="text-[12px] text-amber-800">提示：必须先粘贴或导入购买页面截图，才能标记为采购中。</p>
        )}
        {detail.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(detail.error)}</p>}
        {save.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(save.error)}</p>}
      </div>
    </Dialog>
  );
}

type QuickField = "link" | "notes";
type QuickDraft = Partial<Record<QuickField, string>>;
type QuickFieldsHandle = { flush: () => Promise<Item | null> };
type QuickFieldUpdate = { expected_version: number; purchase_link_url?: string; notes?: string };
type QuickFieldDetail = MaterialSummary & { links: MaterialLink[]; notes: string };

function QuickFields({ material: m, ref }: { material: Item; ref: Ref<QuickFieldsHandle> }) {
  const [draft, setDraft] = useState<QuickDraft>({});
  const [error, setError] = useState<string | null>(null);
  const edits = useRef<QuickDraft>({});
  const saved = useRef(m);
  const inFlight = useRef<Promise<Item | null> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const composing = useRef(false);
  const failed = useRef(false);
  const client = useQueryClient();
  const confirm = useConfirm();
  const path = `/api/materials/${m.id}`;
  const save = useMutation({ mutationFn: (payload: QuickFieldUpdate) => api.patch<QuickFieldDetail>(path, payload) });

  useEffect(() => {
    if (!inFlight.current && !Object.keys(edits.current).length && m.version >= saved.current.version) saved.current = m;
  }, [m]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function replaceDraft(next: QuickDraft) {
    edits.current = next;
    setDraft(next);
  }

  function discardSubmitted(submitted: QuickDraft) {
    const next = { ...edits.current };
    for (const field of ["link", "notes"] as const) {
      if (submitted[field] !== undefined && submitted[field] === next[field]) delete next[field];
    }
    replaceDraft(next);
  }

  function receive(updated: QuickFieldDetail) {
    const latest = updated.links.find((link) => !link.archived && link.url);
    const patch = { link: latest?.url ?? null, link_spec: latest?.spec ?? "", notes: updated.notes, version: updated.version };
    saved.current = { ...saved.current, ...patch };
    const apply = (list: Item[]) => list.map((item) => item.id === m.id && item.version <= patch.version ? { ...item, ...patch } : item);
    client.setQueriesData<PurchaseOverview>({ queryKey: ["purchasing", "overview"] }, (old) =>
      old ? { ...old, items: apply(old.items), others: apply(old.others) } : old);
    client.setQueryData<QuickFieldDetail>(["material", m.id], (old) => old && old.version > updated.version ? old : updated);
    return saved.current;
  }

  async function flush(allowRemoval: boolean): Promise<Item | null> {
    window.clearTimeout(timer.current);
    if (composing.current || failed.current) return null;
    if (inFlight.current) return (await inFlight.current) ? flush(allowRemoval) : null;

    const original = saved.current;
    const submitted = { ...edits.current };
    const link = submitted.link?.trim();
    const removing = link === "" && Boolean(original.link);
    const payload: QuickFieldUpdate = { expected_version: original.version };
    if (link !== undefined && link !== (original.link ?? "") && (!removing || allowRemoval)) payload.purchase_link_url = link;
    else if (removing) delete submitted.link;
    if (submitted.notes !== undefined && submitted.notes !== (original.notes ?? "")) payload.notes = submitted.notes;
    if (payload.purchase_link_url === undefined && payload.notes === undefined) {
      if (Object.keys(submitted).length) discardSubmitted(submitted);
      return original;
    }

    inFlight.current = (async () => {
      try {
        if (removing && payload.purchase_link_url !== undefined) {
          const result = await confirm({ title: "移除当前购买链接？", confirmText: "移除",
            body: "同一物料的其他购买链接会保留。", danger: true });
          if (!result.ok) {
            delete payload.purchase_link_url;
            discardSubmitted({ link: submitted.link });
          }
        }
        if (payload.purchase_link_url === undefined && payload.notes === undefined) return saved.current;
        const item = receive(await save.mutateAsync(payload));
        discardSubmitted(submitted);
        setError(null);
        return item;
      } catch (e) {
        failed.current = true;
        setError(errorMessage(e));
        if (e instanceof ApiError && e.status === 409) {
          try {
            receive(await api.get<QuickFieldDetail>(path));
          } catch {
            void client.invalidateQueries({ queryKey: ["purchasing"] });
          }
        }
        return null;
      }
    })().finally(() => { inFlight.current = null; });
    return inFlight.current;
  }

  useImperativeHandle(ref, () => ({ flush: () => flush(true) }));

  function change(field: QuickField, value: string, isComposing = false) {
    if (!inFlight.current && !Object.keys(edits.current).length && m.version >= saved.current.version) saved.current = m;
    replaceDraft({ ...edits.current, [field]: value });
    failed.current = false;
    setError(null);
    window.clearTimeout(timer.current);
    if (!composing.current && !isComposing) timer.current = window.setTimeout(() => void flush(false), 650);
  }

  function beginComposition() {
    composing.current = true;
    window.clearTimeout(timer.current);
  }

  function finishComposition(field: QuickField, value: string) {
    composing.current = false;
    change(field, value);
  }

  const pasteDemo = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file, file.name || "商品图.png");
      if (m.ordering_link?.id) form.append("link_id", m.ordering_link.id);
      return api.post(`/api/materials/${m.id}/demo-photos/capture`, form);
    },
    onSuccess: () => {
      toast.success(`已粘贴商品图：${m.name}`);
      void client.invalidateQueries({ queryKey: ["purchasing"] });
      void client.invalidateQueries({ queryKey: ["material", m.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  function handlePasteImage(e: ReactClipboardEvent) {
    const item = Array.from(e.clipboardData?.items ?? []).find((it) => it.type.startsWith("image/"));
    if (!item) return;
    const file = item.getAsFile();
    if (!file) return;
    e.preventDefault();
    pasteDemo.mutate(file);
  }

  return (
    <div className="space-y-1">
      <Input aria-label={`购买链接：${m.name}`} type="text" value={draft.link ?? m.link ?? ""} maxLength={4000}
        className="h-7 min-w-0 !text-[12.5px]" placeholder="粘贴购买链接（也支持 Ctrl+V 直接贴商品图）"
        onPaste={handlePasteImage}
        onChange={(e) => change("link", e.target.value, (e.nativeEvent as InputEvent).isComposing)}
        onCompositionStart={beginComposition} onCompositionEnd={(e) => finishComposition("link", e.currentTarget.value)}
        onBlur={() => void flush(true)}
        onKeyDown={(e) => { if (e.key === "Escape" && !composing.current) discardSubmitted({ link: edits.current.link }); }} />
      <Textarea aria-label={`物料备注：${m.name}`} rows={1} value={draft.notes ?? m.notes ?? ""} maxLength={20000}
        className="min-h-7 min-w-0 resize-none !py-1 !text-[12.5px]" placeholder="填写物料备注"
        onChange={(e) => change("notes", e.target.value, (e.nativeEvent as InputEvent).isComposing)}
        onCompositionStart={beginComposition} onCompositionEnd={(e) => finishComposition("notes", e.currentTarget.value)}
        onBlur={() => void flush(true)}
        onKeyDown={(e) => { if (e.key === "Escape" && !composing.current) discardSubmitted({ notes: edits.current.notes }); }} />
      {error ? <p role="alert" className="text-[11px] text-rose-700">自动保存失败。{error}
        <button type="button" className="ml-1 underline" onClick={() => { failed.current = false; void flush(true); }}>重试</button>
      </p> : (save.isPending || (save.isSuccess && !Object.keys(draft).length)) &&
        <p role="status" className="text-[11px] text-ink-3">{save.isPending ? "正在保存…" : "已自动保存"}</p>}
    </div>
  );
}

function PurchaseHistory({ material, onClose }: { material: Item; onClose: () => void }) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const query = useQuery({ queryKey: ["purchasing", "purchases", material.id],
    queryFn: () => api.get<PurchaseRow[]>("/api/purchasing/purchases", { material_id: material.id }) });
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/api/purchasing/purchases/${id}/void`, { reason }),
    onSuccess: () => { toast.success("记录已作废，采购状态已重新计算"); void client.invalidateQueries({ queryKey: ["purchasing"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !cancel.isPending) onClose(); }}
      title="采购记录" description={`${material.code} · ${material.name}`}>
      {query.isPending && <Skeleton className="h-16" />}
      {query.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(query.error)}</p>}
      {query.data?.length === 0 && <Empty title="还没有采购记录" />}
      <div className="divide-y divide-line">
        {query.data?.map((p) => <div key={p.id} className="flex items-center justify-between gap-2 py-2.5 text-[13px]">
          <div><span className="font-medium">{qty(p.quantity)} {p.unit}</span><span className="ml-2 text-ink-3">{dateText(p.purchased_on)}</span>
            {p.note && <p className="text-ink-3">{p.note}</p>}</div>
          <div className="flex shrink-0 items-center gap-1"><PurchaseRecordActions p={p} title={`${material.code} · ${material.name}`} />
          {p.voided ? <Badge tone="rose">已作废</Badge> :
            <Button variant="danger" size="sm" disabled={cancel.isPending} onClick={async () => {
              const result = await confirm({ title: "作废这笔采购？", confirmText: "作废记录", danger: true,
                body: "作废后会重新计算已购数量。原记录和实物照片会保留。", reason: { label: "作废原因", required: true } });
              if (result.ok) cancel.mutate({ id: p.id, reason: result.reason });
            }}>作废</Button>}</div>
        </div>)}
      </div>
    </Dialog>
  );
}

function AreaChip({ active, label, count, onClick, icon }: { active: boolean; label: string; count?: number; onClick: () => void; icon?: string }) {
  return (
    <button onClick={onClick} className={cx("flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[13px] transition-colors",
      active ? "border-accent/40 bg-accent-soft text-accent-ink" : "border-line bg-surface text-ink-2 hover:border-line-strong")}>
      {icon !== undefined && <PlaceGlyph icon={icon} size="xs" className="-ml-1" />}{label}{count !== undefined && <span className={cx("num rounded-full px-1.5 text-[11px] font-semibold", count ? "bg-amber-100 text-amber-800" : "text-ink-3")}>{count}</span>}
    </button>
  );
}

function Records() {
  const { data } = useQuery({ queryKey: ["purchasing", "purchases"], queryFn: () => api.get<PurchaseRow[]>("/api/purchasing/purchases") });
  if (!data) return <Skeleton className="h-64" />;
  if (!data.length) return <Empty title="还没有采购记录" />;
  return (
    <Card className="divide-y divide-line">
      {data.map((p) => (
        <div key={p.id} className={cx("flex items-center gap-4 px-4 py-2.5", p.voided && "opacity-50")}>
          <span className="num w-24 text-[12.5px] text-ink-3">{dateText(p.purchased_on)}</span>
          <Link to={`/materials/${p.material_id}`} className="min-w-0 flex-1 truncate text-[13.5px] hover:text-accent">
            <span className="font-mono text-[12px] text-ink-3">{p.material_code}</span> {p.material_name}</Link>
          <span className="num text-[13px]">{qty(p.quantity)} {p.unit}</span>
          <span className="w-28 truncate text-[12px] text-ink-3">{p.area?.name ?? "未指定区"}</span>
          <div className="flex w-24 justify-end gap-1">{p.photos.slice(0, 3).map((ph) => <img key={ph.id} src={ph.thumb} alt="" className="size-7 rounded object-cover ring-1 ring-line" />)}</div>
          {p.source === "workbook" && <Badge>采购表</Badge>}
          {p.source === "photo" && <Badge tone="emerald">照片确认</Badge>}
          {p.voided && <Badge tone="rose">已作废</Badge>}
          <PurchaseRecordActions p={p} title={`${p.material_code} · ${p.material_name}`} />
        </div>
      ))}
    </Card>
  );
}

function ExportDialog({ open, onOpenChange, areas, initial }: { open: boolean; onOpenChange: (o: boolean) => void; areas: AreaRow[]; initial: string }) {
  const placeIcon = usePlaceIcons();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  useEffect(() => { if (open) setChosen(new Set(initial ? [initial] : areas.filter((a) => a.pending + a.partial > 0).map((a) => a.id))); }, [open, initial, areas]);
  const download = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/purchasing/workbook/export", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ area_ids: [...chosen] }) });
      if (!response.ok) throw new Error((await response.json()).error?.message ?? "导出失败");
      const blob = await response.blob();
      const name = decodeURIComponent(response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? "采购清单.xlsx");
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement("a"), { href: url, download: name }).click();
      URL.revokeObjectURL(url);
    },
    onSuccess: () => { toast.success("采购表已下载"); onOpenChange(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="导出采购表" width={520}
      description="每个场景区一张工作表。多个区共用的物料只放在它归属的区（首次分配时单个任务用量最大的区，并列随机；分配后不再变动，别的区需要更多时由归属区多买），其他区的表里不再出现。填写后上传即可入账。"
      footer={<Button variant="primary" icon={<FileSpreadsheet className="size-4" />} disabled={!chosen.size} loading={download.isPending} onClick={() => download.mutate()}>下载 Excel</Button>}>
      <div className="mb-2 flex items-center justify-between text-[12.5px] text-ink-3">
        <span>选择场景区</span>
        <button className="hover:text-ink" onClick={() => setChosen(chosen.size === areas.length ? new Set() : new Set(areas.map((a) => a.id)))}>
          {chosen.size === areas.length ? "全不选" : "全选"}</button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {areas.map((a) => (
          <label key={a.id} className={cx("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[13px]", chosen.has(a.id) ? "border-accent/40 bg-accent-soft/40" : "border-line")}>
            <Checkbox checked={chosen.has(a.id)} onChange={(on) => { const n = new Set(chosen); on ? n.add(a.id) : n.delete(a.id); setChosen(n); }} />
            <PlaceGlyph icon={placeIcon(a.id)} size="xs" /><span className="flex-1 truncate">{a.name}</span><span className="num text-[12px] text-ink-3">{a.pending + a.partial}</span>
          </label>
        ))}
      </div>
      <div className="mt-4 rounded-xl bg-[#f8f6ef] px-4 py-3 text-[12.5px] leading-relaxed text-ink-2">
        <b>填写方法：</b>“状态”列选择 已采购 / 不适用 / 复用已有；已采购需填采购日期，并把实物照片插入“实物照片”单元格（Excel 插入图片或“置于单元格内”均可，支持 HEIC）；不适用和复用已有请在备注中说明。
      </div>
    </Dialog>
  );
}

interface PreviewRow { row_key: string; sheet: string; row: number; material_id: string; code: string; name: string;
  action: "purchase" | "unsuitable" | "reuse" | "skip" | "already" | "error"; quantity: number | null; purchased_on: string | null;
  note: string; photo_count: number; message: string }

function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const client = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ rows: PreviewRow[]; counts: Record<string, number>; preview_hash: string } | null>(null);
  useEffect(() => { if (!open) { setFile(null); setPreview(null); } }, [open]);
  const check = useMutation({
    mutationFn: (f: File) => { const d = new FormData(); d.append("file", f); return api.post<typeof preview>("/api/purchasing/workbook/preview", d); },
    onSuccess: (p) => setPreview(p),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const commit = useMutation({
    mutationFn: () => { const d = new FormData(); d.append("file", file!); d.append("preview_hash", preview!.preview_hash);
      return api.post<{ counts: Record<string, number> }>("/api/purchasing/workbook/import", d); },
    onSuccess: (r) => { client.invalidateQueries(); toast.success(`已入账：采购 ${r.counts.purchase ?? 0} 行，不适用 ${r.counts.unsuitable ?? 0} 行，复用 ${r.counts.reuse ?? 0} 行`); onOpenChange(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const actionable = preview ? (preview.counts.purchase ?? 0) + (preview.counts.unsuitable ?? 0) + (preview.counts.reuse ?? 0) : 0;
  const errors = preview?.counts.error ?? 0;
  const label: Record<PreviewRow["action"], [string, "emerald" | "rose" | "accent" | "neutral" | "amber"]> = {
    purchase: ["采购入账", "emerald"], unsuitable: ["标记不适用", "rose"], reuse: ["复用已有", "accent"], skip: ["跳过", "neutral"],
    already: ["已入账过", "neutral"], error: ["有错误", "amber"] };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="上传采购表" width={preview ? 980 : 520}
      description="先检查每一行的处理结果，确认无误后再入账。重复上传已入账的行会自动跳过。"
      footer={preview ? <>
        <span className="mr-auto text-[12.5px] text-ink-3">{errors ? `有 ${errors} 行需要修正后重新上传` : `将处理 ${actionable} 行`}</span>
        <Button variant="ghost" onClick={() => { setPreview(null); setFile(null); }}>重新选择文件</Button>
        <Button variant="primary" disabled={!!errors || !actionable} loading={commit.isPending} onClick={() => commit.mutate()}>确认入账</Button>
      </> : undefined}>
      {!preview ? (
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-line-strong px-6 py-12 text-center transition-colors hover:border-accent hover:bg-accent-soft/30">
          <FileSpreadsheet className="size-8 text-ink-3" />
          <span className="text-[14px] font-medium">{check.isPending ? "正在检查…" : "选择填好的采购表（.xlsx）"}</span>
          <span className="text-[12.5px] text-ink-3">只接受从本系统导出的表格</span>
          <input type="file" accept=".xlsx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); check.mutate(f); } }} />
        </label>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">{Object.entries(preview.counts).map(([k, n]) => n ? <Badge key={k} tone={label[k as PreviewRow["action"]]?.[1]}>{label[k as PreviewRow["action"]]?.[0] ?? k} {n}</Badge> : null)}</div>
          <div className="overflow-hidden rounded-xl border border-line">
            <table className="w-full text-left text-[12.5px]">
              <thead><tr className="border-b border-line bg-[#f8f6ef] text-ink-3"><th className="py-2 pl-3 font-medium">位置</th><th className="font-medium">物料</th>
                <th className="font-medium">处理</th><th className="font-medium">数量</th><th className="font-medium">日期</th><th className="font-medium">照片</th><th className="pr-3 font-medium">说明</th></tr></thead>
              <tbody>{preview.rows.filter((r) => r.action !== "skip").map((r) => (
                <tr key={r.row_key} className={cx("border-b border-line/70 last:border-0", r.action === "error" && "bg-amber-50/60")}>
                  <td className="py-1.5 pl-3 text-ink-3">{r.sheet} #{r.row}</td>
                  <td><span className="font-mono text-ink-3">{r.code}</span> {r.name}</td>
                  <td><Badge tone={label[r.action][1]}>{label[r.action][0]}</Badge></td>
                  <td className="num">{r.quantity ?? ""}</td><td className="num">{r.purchased_on ?? ""}</td><td className="num">{r.photo_count || ""}</td>
                  <td className="pr-3 text-ink-2">{r.message || r.note}</td>
                </tr>
              ))}</tbody>
            </table>
            {preview.rows.every((r) => r.action === "skip") && <div className="py-8 text-center text-ink-3">表格里没有填写状态的行</div>}
          </div>
        </div>
      )}
    </Dialog>
  );
}


function PasteDemoDialog({ material, onClose, onSaved }: { material: Item; onClose: () => void; onSaved: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file, file.name || "商品图.png");
      if (material.ordering_link?.id) form.append("link_id", material.ordering_link.id);
      return api.post(`/api/materials/${material.id}/demo-photos/capture`, form);
    },
    onSuccess: () => {
      toast.success(`已保存商品图（示范照片）：${material.name}`);
      onSaved();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((it) => it.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file || upload.isPending) return;
      e.preventDefault();
      upload.mutate(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [upload]);

  const submitFile = (file?: File | null) => {
    if (!file || !file.type.startsWith("image/") || upload.isPending) return;
    upload.mutate(file);
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !upload.isPending) onClose(); }}
      title="粘贴商品图（示范照片）"
      description={`${material.name} · ${material.code}。在淘宝/天猫/1688 商品页右键「复制图片」或截图后，直接按 Ctrl+V / ⌘V。`}
      footer={<Button variant="ghost" disabled={upload.isPending} onClick={onClose}>关闭</Button>}>
      <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => { submitFile(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); submitFile(e.dataTransfer.files?.[0]); }}
        onClick={() => picker.current?.click()}
        className={cx(
          "flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition-colors",
          dragging ? "border-accent bg-accent/5" : "border-line bg-sunken/40 hover:border-accent/60",
        )}>
        <ClipboardPaste className="size-8 text-accent" />
        <div className="text-[14px] font-medium text-ink">
          {upload.isPending ? "正在保存商品图…" : "直接按 Ctrl+V / ⌘V 粘贴图片"}
        </div>
        <div className="text-[12px] text-ink-3">
          也可以把网页图片拖到这里，或点击选择本地截图文件（自动存为示范照片并绑定当前采购链接）
        </div>
      </div>
      {upload.isError && <p role="alert" className="mt-2 text-sm text-rose-700">{errorMessage(upload.error)}</p>}
    </Dialog>
  );
}


interface StationStatus {
  pending_count: number;
  login: {
    status: string;
    site: string;
    message: string;
    has_qr: boolean;
    updated_at: number;
    available: boolean;
    saved: { logged_in: boolean; sites: Record<string, string> };
  };
  sweep: {
    running: boolean;
    scope: string;
    total: number;
    done: number;
    succeeded: number;
    failed: number;
    current: { code: string; name: string; url: string } | null;
    needs_login: boolean;
    blocked_reason: string;
    logs: string[];
  };
}

function StationPhotoSyncDialog({ area, onClose }: { area: string; onClose: () => void }) {
  const [scopeAll, setScopeAll] = useState(false);
  const scope = scopeAll ? "all" : "ordering";
  const statusQuery = useQuery({
    queryKey: ["demo-photos", "station", "status", scope],
    queryFn: () => api.get<StationStatus>("/api/demo-photos/station/status", { scope }),
    refetchInterval: 1500,
  });

  const startLogin = useMutation({
    mutationFn: (site: "taobao" | "1688") => api.post("/api/demo-photos/station/login/start", { site, auto_sweep: true }),
    onSuccess: () => void statusQuery.refetch(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const stopLogin = useMutation({
    mutationFn: () => api.post("/api/demo-photos/station/login/stop", {}),
    onSuccess: () => void statusQuery.refetch(),
  });
  const startSweep = useMutation({
    mutationFn: () => api.post("/api/demo-photos/station/sweep/start", { scope, area_id: area || null }),
    onSuccess: () => void statusQuery.refetch(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const stopSweep = useMutation({
    mutationFn: () => api.post("/api/demo-photos/station/sweep/stop", {}),
    onSuccess: () => void statusQuery.refetch(),
  });

  const st = statusQuery.data;
  const login = st?.login;
  const sweep = st?.sweep;
  const waitingScan = login?.status === "waiting_scan" || login?.status === "starting";
  const pct = sweep && sweep.total > 0 ? Math.min(100, Math.round((sweep.done / sweep.total) * 100)) : 0;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}
      title="station0 自动抓商品图"
      description="全程在 station0 服务器本机 Chrome 上执行，扫码登录一次后自动保存登录态，后续新增采购链接也会在后台自动抓图。"
      footer={<Button variant="ghost" onClick={onClose}>关闭</Button>}>
      <div className="space-y-4">
        <div className="rounded-xl border border-line bg-sunken/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13.5px] font-semibold text-ink">
                {scopeAll ? "全部缺商品图链接" : "当前「采购中」缺商品图链接"}：{st ? `${st.pending_count} 条` : "查询中…"}
              </div>
              <div className="mt-0.5 text-[12px] text-ink-3">
                station0 登录态：
                {login?.saved?.sites?.taobao ? " 淘宝/天猫已登录" : " 淘宝/天猫未登录"}
                {" · "}
                {login?.saved?.sites?.["1688"] ? "1688 已登录" : "1688 未登录"}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {!sweep?.running ? (
                <Button variant="primary" size="sm" loading={startSweep.isPending} disabled={waitingScan}
                  onClick={() => startSweep.mutate()}>
                  立即在 station0 抓取
                </Button>
              ) : (
                <Button variant="danger" size="sm" loading={stopSweep.isPending} onClick={() => stopSweep.mutate()}>
                  停止抓取
                </Button>
              )}
            </div>
          </div>
          <label className="mt-2.5 flex items-center gap-2 text-[12px] text-ink-2">
            <Checkbox checked={scopeAll} onChange={setScopeAll} />
            <span>包含全部缺图物料（默认只抓「采购中」）</span>
          </label>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px] font-semibold">步骤 1：在 station0 扫码登录（首次或过期时）</div>
            <div className="flex gap-1.5">
              <Button size="sm" disabled={sweep?.running || waitingScan} loading={startLogin.isPending && startLogin.variables === "taobao"}
                onClick={() => startLogin.mutate("taobao")}>扫码登录淘宝/天猫</Button>
              <Button size="sm" disabled={sweep?.running || waitingScan} loading={startLogin.isPending && startLogin.variables === "1688"}
                onClick={() => startLogin.mutate("1688")}>扫码登录 1688</Button>
              {waitingScan && <Button size="sm" variant="ghost" onClick={() => stopLogin.mutate()}>取消</Button>}
            </div>
          </div>
          {login?.message && (
            <p className={cx("text-[12.5px]", login.status === "logged_in" ? "text-emerald-700 font-medium"
              : login.status === "error" || login.status === "expired" ? "text-rose-700" : "text-ink-2")}>
              {login.message}
            </p>
          )}
          {waitingScan && login?.has_qr && (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-line bg-white p-3">
              <img src={`/api/demo-photos/station/login/qr.png?t=${Math.floor((login.updated_at || 0) * 10)}`}
                alt="station0 扫码登录二维码" className="max-h-72 rounded-lg border border-line object-contain" />
              <span className="text-[12px] text-ink-3">用手机淘宝 / 1688 App 扫码并确认，成功后将自动开始抓取商品图</span>
            </div>
          )}
        </div>

        {(sweep && (sweep.running || sweep.total > 0 || sweep.blocked_reason || sweep.logs.length > 0)) && (
          <div className="rounded-xl border border-line bg-surface p-3 space-y-2">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="font-semibold">station0 抓取进度</span>
              <span className="text-ink-2">
                {sweep.done} / {sweep.total}（成功 {sweep.succeeded} · 失败 {sweep.failed}）
              </span>
            </div>
            {sweep.total > 0 && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-sunken">
                <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
              </div>
            )}
            {sweep.current && (
              <p className="truncate text-[12px] text-ink-3">正在抓取：{sweep.current.code} {sweep.current.name}</p>
            )}
            {sweep.blocked_reason && (
              <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900">
                {sweep.blocked_reason}
              </div>
            )}
            {sweep.logs.length > 0 && (
              <div className="max-h-40 space-y-0.5 overflow-y-auto border-t border-line pt-2 font-mono text-[11.5px] text-ink-2">
                {sweep.logs.map((line, i) => <div key={i}>{line}</div>)}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
