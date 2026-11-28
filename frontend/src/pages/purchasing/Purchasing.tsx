import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, ExternalLink, FileSpreadsheet, Package, Plus, Search, ShoppingCart, Upload } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { dateText, qty } from "@/lib/format";
import { useDebounced, usePlaceIcons } from "@/lib/hooks";
import type { MaterialSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, Checkbox, cx, Empty, Input, Segmented, Skeleton, Tip } from "@/ui/core";
import { Dialog } from "@/ui/overlay";
import { DuplicateBadge, PurchaseBadge, TaskLinkBadge } from "@/ui/status";
import { PlaceGlyph } from "@/ui/glyphs";
import { RecordPurchaseDialog, type PurchaseTarget } from "./RecordPurchaseDialog";
import { AddToListDialog } from "./AddToListDialog";

interface AreaRow { id: string; name: string; materials: number; pending: number; partial: number; covered: number; unsuitable: number }
interface Item extends MaterialSummary { link: string | null; link_spec: string; photo: string | null; unit: string; task_count: number;
  areas: { id: string; name: string; required: number }[]; area_required: number | null; extra: number }
interface PurchaseRow { id: string; material_id: string; material_name: string; material_code: string; quantity: number; unit: string;
  purchased_on: string; note: string; source: string; voided: boolean; area: { name: string } | null; photos: { id: string; thumb: string; url: string }[] }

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
    queryFn: () => api.get<{ items: Item[]; counts: Record<string, number>; others: Item[] }>("/api/purchasing/overview",
      { area_id: area, status, q: query, include_others: withOthers || undefined }),
  });
  const items = view === "unlinked" ? [] : (data?.items ?? []).filter((i) => view !== "todo" || i.purchase.status === "pending" || i.purchase.status === "partial");
  const others = withOthers ? data?.others ?? [] : [];
  const unlinked = others.filter((o) => !o.duplicate_of);
  const duplicates = others.filter((o) => o.duplicate_of);
  const counts = data?.counts ?? {};
  const buyRow = (m: Item) => setBuy({ id: m.id, name: m.name, code: m.code, outstanding: m.purchase.outstanding, unit: m.unit, areaId: area || undefined });

  return (
    <>
      <PageHeader title="采购" subtitle="根据已发布的任务自动算出要买什么：同一区的用量相加，各区共用物料，按用量最多的区备货。"
        actions={<>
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
          <div className="card overflow-hidden">
            <table className="w-full table-fixed text-left">
              <thead><tr className="border-b border-line bg-[#f8f6ef] text-[12px] text-ink-3">
                <th className="py-2.5 pl-4 font-medium">物料</th>
                <th className="w-24 text-right font-medium">需要</th>
                <th className="w-20 text-right font-medium">已购</th><th className="w-20 text-right font-medium">还缺</th>
                <th className="w-48 pl-5 font-medium">状态</th><th className="w-48 font-medium">用于</th><th className="w-36" />
              </tr></thead>
              <tbody>
                {isLoading && Array.from({ length: 8 }, (_, i) => <tr key={i}><td colSpan={7} className="px-4 py-2"><Skeleton className="h-10" /></td></tr>)}
                {items.map((m) => <Row key={m.id} m={m} area={area} onBuy={buyRow} />)}
                {withOthers && !isLoading && others.length > 0 && <>
                  {unlinked.length > 0 && <TailHeader title={`没有已发布任务的物料 · ${unlinked.length} 个`}
                    hint="不计入上面的采购数量，也不会导出到采购表。之前买过的可以直接“记录采购”；排序：未发布任务的物料在前，无任何任务的在后。" />}
                  {unlinked.map((m) => <Row key={m.id} m={m} area={area} onBuy={buyRow} tail />)}
                  {duplicates.length > 0 && <TailHeader title={`重复物料 · ${duplicates.length} 个`}
                    hint="和另一款物料是同一款，采购和任务都记在被复用的那款上。点“复用 Mxxxx”查看；如果判断错了，可在被复用物料的详情页拆分恢复。" />}
                  {duplicates.map((m) => <Row key={m.id} m={m} area={area} onBuy={buyRow} tail />)}
                </>}
              </tbody>
            </table>
            {data && items.length === 0 && others.length === 0 && <Empty icon={<ShoppingCart className="size-5" />} title={view === "todo" ? "这里的物料都备齐了" : "没有物料"} />}
            {area && view === "unlinked" && <Empty icon={<ShoppingCart className="size-5" />} title="选择“全部场景区”查看没有已发布任务的物料" />}
          </div>
        )}
      </Page>
      <RecordPurchaseDialog target={buy} onOpenChange={(o) => !o && setBuy(null)} />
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

function Row({ m, area, onBuy, tail }: { m: Item; area: string; onBuy: (m: Item) => void; tail?: boolean }) {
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
      <td className="pl-5">{m.duplicate_of ? <DuplicateBadge of={m.duplicate_of} /> : tail && m.task_link ? <TaskLinkBadge link={m.task_link} /> : <PurchaseBadge status={m.purchase.status} />}</td>
      <td className="text-[12px] text-ink-3">
        {tail ? <span className="line-clamp-2">{m.duplicate_of ? `与 ${m.duplicate_of.code} ${m.duplicate_of.name} 是同一款` : m.task_link?.label}</span> : (
          <Tip text={<div>{m.areas.map((a) => <div key={a.id}>{a.name}：{qty(a.required)}</div>)}{m.extra ? <div>单独加入：{qty(m.extra)}</div> : null}</div>}>
            <span>{m.task_count ? `${m.task_count} 个任务 · ${m.areas.length} 个区` : ""}
              {m.extra ? <span className={m.task_count ? "ml-1" : ""}>{m.task_count ? "+ " : ""}单独加入 <span className="num">{qty(m.extra)}</span></span> : null}</span>
          </Tip>
        )}
      </td>
      <td className="pr-4 text-right">
        <div className="flex items-center justify-end gap-1">
          {m.link && <Tip text={m.link_spec || m.link}><a href={m.link} target="_blank" rel="noreferrer"
            className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-accent"><ExternalLink className="size-4" /></a></Tip>}
          {!m.duplicate_of && <Button size="sm" variant={m.purchase.outstanding > 0 ? "secondary" : "ghost"} icon={<ShoppingCart className="size-3.5" />}
            onClick={() => onBuy(m)}>记录采购</Button>}
        </div>
      </td>
    </tr>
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
      description="每个场景区一张工作表，多个区共用的物料单独放在“共享物料”表。填写后上传即可入账。"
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
