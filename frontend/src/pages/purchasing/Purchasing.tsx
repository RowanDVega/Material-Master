import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { keepPreviousData, replaceEqualDeep, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, ExternalLink, FileSpreadsheet, ImagePlus, Image as ImageIcon, Link2, Package, Plus, Search, ShoppingCart, Upload } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { dateText, qty } from "@/lib/format";
import { useDebounced, usePlaceIcons } from "@/lib/hooks";
import type { MaterialSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, Checkbox, cx, Empty, Input, Segmented, Skeleton, Textarea, Tip } from "@/ui/core";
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
  const [photo, setPhoto] = useState<{ material: Item; file: File; intent: PhotoIntent } | null>(null);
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
      updateStatus.mutate({ m, changes: { ordering: true, reusable: false, reusable_note: "", unsuitable: false, unsuitable_reason: "" } });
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
      return api.post("/api/materials/photo-registrations", form);
    },
    onSuccess: (_, vars) => {
      setPhoto(null);
      toast.success(
        vars.mode === "supplement" ? "已补充照片"
          : vars.mode === "overwrite" ? "已覆盖图片和链接"
          : "已追加一组"
      );
      void refresh();
    },
  });
  const choosePhoto = (m: Item, intent: PhotoIntent) => { photoTarget.current = { material: m, intent }; photoInput.current?.click(); };
  const actions = { onBuy: buyRow, onHistory: setHistory, onStatus: changeStatus, onPhoto: choosePhoto };

  return (
    <>
      <PageHeader title="采购" subtitle="根据已发布的任务自动算出要买什么：同一区的用量相加，各区共用物料，按用量最多的区备货。"
        actions={<>
          <Link className="rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] font-medium hover:border-line-strong" to="/material-photos">物料拍照</Link>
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

function Row({ m, area, onBuy, onHistory, onStatus, onPhoto, tail }: {
  m: Item; area: string; tail?: boolean; onBuy: (m: Item) => void; onHistory: (m: Item) => void;
  onStatus: (m: Item, status: "ordering" | "normal" | "reuse" | "unsuitable") => void; onPhoto: (m: Item, intent: PhotoIntent) => void;
}) {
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
          <QuickFields material={m} />
          <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
            {(() => { const href = m.link?.match(/https?:\/\/\S+/)?.[0]; return href ? <Tip text={m.link_spec || m.link}><a href={href} target="_blank" rel="noreferrer" aria-label="打开购买链接"
              className="grid size-7 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-accent"><ExternalLink className="size-3.5" /></a></Tip> : null; })()}
            <Button size="sm" variant="ghost" icon={<ImagePlus className="size-3.5" />} onClick={() => onPhoto(m, "supplement")}>补照片</Button>
            <Button size="sm" variant="ghost" onClick={() => onPhoto(m, "pair")}>追加/覆盖</Button>
            <Button size="sm" variant={m.purchase.outstanding > 0 ? "secondary" : "ghost"} icon={<ShoppingCart className="size-3.5" />}
              onClick={() => onBuy(m)}>记录采购</Button>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-end gap-1">
            {m.purchase.status !== "ordering" && m.purchase.status !== "covered" && (
              <Button size="sm" variant="ghost" onClick={() => onStatus(m, "ordering")}>采购中</Button>
            )}
            {(!m.reusable || m.unsuitable) && (
              <Button size="sm" variant="ghost" onClick={() => onStatus(m, "reuse")}>复用已有</Button>
            )}
            {!m.unsuitable && (
              <Button size="sm" variant="ghost" className="text-rose-700 hover:bg-rose-50 hover:text-rose-800" onClick={() => onStatus(m, "unsuitable")}>不适用</Button>
            )}
            {(m.ordering || m.reusable || m.unsuitable) && (
              <Button size="sm" variant="ghost" onClick={() => onStatus(m, "normal")}>恢复正常</Button>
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

function QuickFields({ material: m }: { material: Item }) {
  const [link, setLink] = useState<{ value: string; original: string } | null>(null);
  const [notes, setNotes] = useState<{ value: string; version: number } | null>(null);
  const client = useQueryClient();
  const confirm = useConfirm();
  const url = m.link ?? "";
  const note = m.notes ?? "";
  const patchCache = (patch: Partial<Item>) => {
    const apply = (list: Item[]) => list.map((item) => (item.id === m.id ? { ...item, ...patch } : item));
    client.setQueriesData<PurchaseOverview>({ queryKey: ["purchasing", "overview"] }, (old) =>
      old ? { ...old, items: apply(old.items), others: apply(old.others) } : old);
  };
  const save = useMutation({
    mutationFn: async (field: "link" | "notes"): Promise<Partial<Item>> => {
      const path = `/api/materials/${m.id}`;
      if (field === "notes" && notes) {
        const updated = await api.patch<{ notes?: string; version?: number }>(path, { notes: notes.value, expected_version: notes.version });
        return { notes: updated.notes ?? notes.value, version: updated.version ?? (notes.version + 1) };
      } else if (field === "link" && link) {
        const detail = await api.get<{ id: string; archived: boolean; links: MaterialLink[] }>(path);
        const active = detail.links.filter((v) => !v.archived && v.url);
        const current = active[0];
        if (detail.id !== m.id || detail.archived) {
          throw new Error("物料状态已变化，请刷新后再试。");
        }
        const value = link.value.trim();
        if (current) {
          const { kind, shop, spec, notes: lnotes } = current;
          await api.put(`${path}/links/${current.id}`, { kind, shop, spec, notes: lnotes, url: value || current.url, archived: !value });
          return { link: value || active[1]?.url || null };
        } else if (value) {
          await api.post(`${path}/links`, { kind: "online", url: value });
          return { link: value };
        }
      }
      return {};
    },
    onSuccess: (patch, field) => {
      patchCache(patch);
      if (field === "link") setLink(null); else setNotes(null);
      toast.success(field === "link" ? "购买链接已保存" : "物料备注已保存");
    },
    onError: (e) => { toast.error(errorMessage(e)); },
  });
  const saveLink = async () => {
    if (!link?.value.trim() && link?.original) {
      const result = await confirm({ title: "移除当前购买链接？", confirmText: "移除",
        body: "只移除当前显示的这条链接。同一物料的其他购买链接会保留。", danger: true });
      if (!result.ok) return;
    }
    save.mutate("link");
  };
  return (
    <div className="space-y-1">
      <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (!save.isPending && link && link.value.trim() !== link.original) void saveLink(); }}>
        <Input aria-label={`购买链接：${m.name}`} type="text" value={link?.value ?? url} maxLength={4000}
          className="h-7 min-w-0 !text-[12.5px]" placeholder="粘贴购买链接" disabled={save.isPending}
          onChange={(e) => setLink({ value: e.target.value, original: link?.original ?? url })}
          onKeyDown={(e) => { if (e.key === "Escape") setLink(null); }} />
        <Button type="submit" size="sm" aria-label={`保存购买链接：${m.name}`} loading={save.isPending && save.variables === "link"}
          disabled={save.isPending || !link || link.value.trim() === link.original}>保存</Button>
      </form>
      <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (!save.isPending && notes && notes.value !== note) save.mutate("notes"); }}>
        <Textarea aria-label={`物料备注：${m.name}`} rows={1} value={notes?.value ?? note} maxLength={20000}
          className="min-h-7 min-w-0 resize-none !py-1 !text-[12.5px]" placeholder="填写物料备注" disabled={save.isPending}
          onChange={(e) => setNotes({ value: e.target.value, version: notes?.version ?? m.version })}
          onKeyDown={(e) => { if (e.key === "Escape") setNotes(null); }} />
        <Button type="submit" size="sm" aria-label={`保存物料备注：${m.name}`} loading={save.isPending && save.variables === "notes"}
          disabled={save.isPending || !notes || notes.value === note}>保存</Button>
      </form>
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
