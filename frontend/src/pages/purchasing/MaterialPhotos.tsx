import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Camera, Copy, ExternalLink, Package, Pencil, Plus, Search } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import { toast } from "sonner";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useDebounced } from "@/lib/hooks";
import type { MaterialSummary, Page, Ref } from "@/lib/types";
import { Badge, Button, Card, cx, Empty, Field, Input, Select, Skeleton } from "@/ui/core";
import { Dialog } from "@/ui/overlay";
import { PurchaseBadge } from "@/ui/status";
import { CopyPhotoDialog } from "./CopyPhoto";
import { PhotoArchivePanel, type ArchiveComparison } from "./PhotoArchive";

const PAGE_SIZE = 40;
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const OTHER = "photo-registration";
const REGISTRATIONS = "/api/materials/photo-registrations";
const PURCHASE_URL = /https?:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:[:/?#]|\s|$)/i;
export type PhotoIntent = "supplement" | "pair";
export type PhotoDraft = { material: MaterialSummary; file: File; intent: PhotoIntent };

export function readPhoto(event: ChangeEvent<HTMLInputElement>) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = "";
  if (file && file.size > MAX_PHOTO_BYTES) {
    toast.error("图片不能超过 20 MB，请重新拍摄或选择较小的图片。");
    return;
  }
  return file;
}

export function MaterialPhotosPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const area = params.get("area") ?? "";
  const search = params.get("q") ?? "";
  const initialSearch = useRef(search);
  const searchInput = useRef<HTMLInputElement>(null);
  const [draftSearch, setDraftSearch] = useState(search);
  const [composing, setComposing] = useState(false);
  const settledSearch = useDebounced(draftSearch);
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "", 10) || 1);
  const filter = params.get("links");
  const links = filter === "yes" || filter === "no" ? filter : "";
  const purchase = params.get("purchase") === "ordering" ? "ordering" : "";
  const detailState = { materialPhotosBack: location.pathname + location.search };
  const [registering, setRegistering] = useState(false);
  const [editing, setEditing] = useState<MaterialSummary | null>(null);
  const [splitting, setSplitting] = useState<MaterialSummary | null>(null);
  const [groupBoxes, setGroupBoxes] = useState<MaterialSummary | null>(null);
  const other = area === OTHER;
  const query = search.trim();
  const picker = useRef<HTMLInputElement>(null);
  const pickedFor = useRef<{ material: MaterialSummary; intent: PhotoIntent } | null>(null);
  const [draft, setDraft] = useState<PhotoDraft | null>(null);
  const [copyFor, setCopyFor] = useState<MaterialSummary | null>(null);
  const client = useQueryClient();

  const areas = useQuery({ queryKey: ["purchasing", "areas"], queryFn: () => api.get<Ref[]>("/api/purchasing/areas") });
  const activeArea = areas.data?.find((item) => item.id === area);
  const canArchive = Boolean(activeArea && purchase === "ordering");
  const archiveOpen = canArchive && params.get("archive") === "1";
  const list = useQuery({
    queryKey: ["materials", "photo-registrations", area, page, query, links, purchase],
    queryFn: () => api.get<Page<MaterialSummary>>(REGISTRATIONS, {
      area_id: area && !other ? area : undefined, include_all: !area || undefined,
      page, page_size: PAGE_SIZE, q: query, has_link: links ? links === "yes" : undefined,
      purchase: purchase || undefined,
    }),
  });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const upload = useMutation({
    mutationFn: ({ material, file, link, linkId, mode, storageBox, requiresPose }: PhotoDraft & PhotoUploadOptions) => {
      const form = new FormData();
      form.append("file", file);
      form.append("overwrite_material_id", material.id);
      form.append("mode", mode);
      if (link?.trim()) {
        form.append("link", link.trim());
        form.append("require_purchase_link", "true");
      }
      if (linkId) form.append("link_id", linkId);
      if (storageBox) appendStorageChoice(form, storageBox);
      if (requiresPose !== undefined) form.append("requires_pose", String(requiresPose));
      return api.post<MaterialSummary & { order_completed?: boolean }>(REGISTRATIONS, form);
    },
    onSuccess: (result, { material, mode }) => {
      setDraft(null);
      toast.success(
        result.order_completed ? `照片已上传，已登记采购：${material.name}`
          : mode === "supplement" ? `已补充照片：${material.name}`
          : mode === "overwrite" ? `已覆盖：${material.name}`
          : `已追加一组：${material.name}`
      );
      void client.invalidateQueries({ queryKey: ["purchasing"] });
      void client.invalidateQueries({ queryKey: ["materials"] });
      void client.invalidateQueries({ queryKey: ["material", material.id] });
    },
  });

  const updateFilters = useCallback((values: Record<string, string>) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(values)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true, preventScrollReset: true });
  }, [setParams]);

  useEffect(() => {
    if (!composing && settledSearch === draftSearch && settledSearch !== search) {
      updateFilters({ q: settledSearch, page: "" });
    }
  }, [composing, settledSearch, draftSearch, search, updateFilters]);

  function selectArea(areaId: string) {
    if (searchInput.current) searchInput.current.value = "";
    setDraftSearch("");
    updateFilters({ area: areaId, q: "", page: "", archive: "" });
  }

  function selectPhoto(event: ChangeEvent<HTMLInputElement>, target: { material: MaterialSummary; intent: PhotoIntent } | null) {
    const file = readPhoto(event);
    if (!file || !target) return;
    upload.reset();
    setDraft({ material: target.material, intent: target.intent, file });
  }

  function renderCard(m: MaterialSummary, archive?: ArchiveComparison) {
    return <MaterialPhotoCard key={archive?.id ?? m.id} material={m} detailState={detailState} archive={archive}
      onEdit={() => setEditing(m)} onBox={() => m.has_children ? setGroupBoxes(m) : setEditing(m)}
      onSplit={() => setSplitting(m)} onCopy={() => setCopyFor(m)}
      onPhoto={(intent) => { pickedFor.current = { material: m, intent }; picker.current?.click(); }} />;
  }

  return (
    <main className="mx-auto min-h-dvh w-full max-w-3xl px-4 pb-10 sm:px-8">
      <header className="sticky top-0 z-20 space-y-4 border-b border-line bg-canvas/95 pt-5 pb-4 backdrop-blur">
        <div className="flex items-start gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-white"><Camera className="size-5" /></span>
          <div>
            <h1 className="text-[22px] leading-tight font-semibold tracking-tight">物料拍照</h1>
            <p className="mt-1 text-[13px] text-ink-3">到货拍照后确认上传，照片存为「实例照片」。</p>
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-3 gap-2 sm:grid-cols-5">
          <Select aria-label="场景区" value={area} className="min-h-11 min-w-0 truncate !text-base"
            onChange={(e) => selectArea(e.target.value)}>
            <option value="">全场景</option>
            {areas.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            <option value={OTHER}>其他</option>
          </Select>
          <Select aria-label="购买链接筛选" value={links} className="min-h-11 min-w-0 truncate !text-base"
            onChange={(e) => updateFilters({ links: e.target.value, page: "" })}>
            <option value="">不限链接</option>
            <option value="yes">有链接</option>
            <option value="no">无链接</option>
          </Select>
          <Select aria-label="采购状态筛选" value={purchase} className="min-h-11 min-w-0 truncate !text-base"
            onChange={(e) => updateFilters({ purchase: e.target.value, page: "", archive: "" })}>
            <option value="">全部状态</option>
            <option value="ordering">采购中</option>
          </Select>
          <div className="relative col-span-3 sm:col-span-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <Input ref={searchInput} type="search" aria-label="搜索物料" defaultValue={initialSearch.current}
              className="min-h-11 !pl-9 !text-base" placeholder="物料名称、编号或规格"
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(e) => {
                setDraftSearch(e.currentTarget.value);
                setComposing(false);
              }}
              onChange={(e) => {
                if (!composing && !(e.nativeEvent as InputEvent).isComposing) setDraftSearch(e.currentTarget.value);
              }} />
          </div>
        </div>
      </header>

      <input ref={picker} type="file" accept="image/*" capture="environment" hidden
        onChange={(e) => selectPhoto(e, pickedFor.current)} />
      <div className="space-y-2.5 pt-4">
        {archiveOpen && activeArea ? <PhotoArchivePanel area={activeArea.id} name={activeArea.name} backState={detailState}
          onBack={() => updateFilters({ archive: "" })} renderMaterial={renderCard} /> : <>
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
          <h2 className="min-w-0 font-semibold">{activeArea?.name ?? "登记新物料"}</h2>
          <div className="flex flex-wrap gap-2">
            {canArchive && <Button className="min-h-11" icon={<Camera className="size-4" />}
              onClick={() => updateFilters({ archive: "1" })}>自动归档</Button>}
            <Button variant="primary" className="min-h-11" icon={<Plus className="size-4" />} onClick={() => setRegistering(true)}>新增物料</Button>
          </div>
        </Card>
        {areas.isError && <p role="alert" className="text-sm text-rose-700">场景区加载失败，仍可搜索全部物料。<button type="button" className="ml-2 underline" onClick={() => void areas.refetch()}>重试</button></p>}
        {list.isPending && Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[74px]" />)}
        {list.isError && (
          <Card className="space-y-2 p-4"><p role="alert" className="text-sm text-rose-700">{errorMessage(list.error)}</p>
            <Button onClick={() => void list.refetch()}>重新加载</Button></Card>
        )}
        {list.isSuccess && <p role="status" className="text-[12px] text-ink-3">共 {total} 项物料</p>}
        {list.isSuccess && !rows.length && <Empty title={other && !query ? "还没有登记的物料" : "没有找到物料"} />}
        {rows.map((m) => renderCard(m))}
        {list.isSuccess && (page > 1 || page * PAGE_SIZE < total) &&
          <div className="flex justify-center gap-2">
            <Button className="min-h-11" disabled={page === 1} onClick={() => updateFilters({ page: String(page - 1) })}>上一页</Button>
            <Button className="min-h-11" disabled={page * PAGE_SIZE >= total} onClick={() => updateFilters({ page: String(page + 1) })}>下一页</Button>
          </div>}
        </>}
      </div>

      {registering && <RegistrationDialog areas={areas.data} initialArea={activeArea?.id}
        onClose={() => setRegistering(false)} onCreated={(areaId) => {
          setRegistering(false);
          if (areaId !== undefined) selectArea(areaId || OTHER);
        }} />}
      {editing && <EditPhotoMaterialDialog material={editing} areas={areas.data}
        onClose={() => setEditing(null)} onSaved={(areaId) => {
          setEditing(null);
          if (areaId) selectArea(areaId);
        }} />}
      {splitting && <SplitMaterialDialog material={splitting} onClose={() => setSplitting(null)} />}
      {groupBoxes && <GroupBoxDialog material={groupBoxes} onClose={() => setGroupBoxes(null)} />}
      {copyFor && <CopyPhotoDialog material={copyFor} onClose={() => setCopyFor(null)}
        onPick={(file) => { upload.reset(); setDraft({ material: copyFor, intent: "supplement", file }); setCopyFor(null); }} />}
      {draft && (
        <PhotoConfirmation draft={draft} mobileIntake pending={upload.isPending} pendingMode={upload.variables?.mode}
          error={upload.isError ? errorMessage(upload.error) : undefined}
          onCancel={() => { if (!upload.isPending) { upload.reset(); setDraft(null); } }}
          onRetake={(e) => selectPhoto(e, { material: draft.material, intent: draft.intent })}
          onConfirm={(opts) => upload.mutate({ ...draft, ...opts })} />
      )}
    </main>
  );
}

function MaterialPhotoCard({ material: m, detailState, archive, onEdit, onBox, onSplit, onCopy, onPhoto }: {
  material: MaterialSummary; detailState: { materialPhotosBack: string }; archive?: ArchiveComparison;
  onEdit: () => void; onBox: () => void; onSplit: () => void; onCopy: () => void; onPhoto: (intent: PhotoIntent) => void;
}) {
  return (
    <Card className={cx("flex flex-wrap items-center gap-2.5 px-3 py-2.5 sm:gap-3.5 sm:px-4",
      !archive && !m.child_photos?.length && "sm:flex-nowrap")}>
      {archive ? (
        <a href={archive.captured.url} target="_blank" rel="noreferrer" className="shrink-0 text-center">
          <img src={archive.captured.thumb} alt="手机实拍" className="size-16 rounded-lg object-contain ring-1 ring-line" />
          <span className="mt-1 block text-[11px] text-ink-3">手机实拍</span>
        </a>
      ) : m.child_photos?.length ? (
        <Link to={`/materials/${m.id}`} state={detailState} aria-label={`查看物料详情：${m.name}（${m.child_photos.length} 个子物料）`}
          className="order-last flex w-full flex-wrap gap-1.5">
          {m.child_photos.map((child) => (
            <span key={child.id} title={child.name} className="grid size-16 place-items-center overflow-hidden rounded-lg bg-sunken text-ink-3 ring-1 ring-line sm:size-[4.5rem]">
              {child.thumb ? <img src={child.thumb} alt={child.name} loading="lazy" className="size-full object-contain" /> :
                <Package className="size-5" aria-label={child.name} />}
            </span>
          ))}
        </Link>
      ) : (
        <Link to={`/materials/${m.id}`} state={detailState} aria-label={`查看物料详情：${m.name}`} className="shrink-0">
          {m.photo ? <img src={m.photo} alt="" loading="lazy" className="size-11 rounded-lg object-cover ring-1 ring-line" /> :
            <span className="grid size-11 place-items-center rounded-lg bg-sunken text-ink-3"><Package className="size-5" /></span>}
        </Link>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 className="text-[15px] leading-snug font-semibold wrap-break-word"><Link to={`/materials/${m.id}`} state={detailState} className="hover:underline">{m.name}</Link></h2>
          <Button type="button" variant="ghost" aria-label={`编辑物料：${m.name}`} title="编辑名称、归属场景区和存放箱号"
            className="!size-9 !p-0" icon={<Pencil className="size-4" />} onClick={onEdit} />
          {m.purchase?.status === "ordering" && <PurchaseBadge status="ordering" />}
          {archive?.archived && <Badge tone="emerald">已归档</Badge>}
          {m.link && !m.has_instance_photo && <Badge tone="amber">有链接·缺实例照片</Badge>}
          {m.link && m.has_instance_photo && <Badge tone="emerald">有图有链接</Badge>}
        </div>
        <p className="mt-0.5 text-[12px] text-ink-3 wrap-break-word"><span className="font-mono">{m.code}</span>{m.spec && ` · ${m.spec}`}</p>
        <div className="flex flex-wrap items-center gap-x-3">
          <button type="button" className="min-h-9 text-[13px] font-medium text-accent hover:underline"
            aria-label={`登记箱号：${m.name}`} onClick={onBox}>
            {m.has_children ? "为子条目分箱" : storageLabel(m) || "登记箱号"}
          </button>
          {!m.parent_material_id && <button type="button"
            className="min-h-9 text-[13px] font-medium text-ink-3 hover:text-ink hover:underline"
            aria-label={`${m.has_children ? "追加子物料" : "拆分组合物料"}：${m.name}`}
            onClick={onSplit}>{m.has_children ? "追加子物料" : "拆分组合"}</button>}
        </div>
      </div>
      {archive?.product && <a href={archive.product.url} target="_blank" rel="noreferrer" className="shrink-0 text-center">
        <img src={archive.product.thumb} alt="商品图" className="size-16 rounded-lg object-contain ring-1 ring-line" />
        <span className="mt-1 block text-[11px] text-ink-3">商品图</span>
      </a>}
      <div className={cx("flex w-full shrink-0 items-center justify-end gap-1.5",
        archive ? "flex-wrap" : "sm:w-auto")}>
        {archive && !archive.archived && archive.product && <Button variant="primary" className="min-h-10 flex-1 !px-2.5 sm:flex-none"
          loading={archive.saving} onClick={archive.confirm}>一键归档</Button>}
        <Button type="button" aria-label={`补充照片：${m.name}`}
          variant={m.link && !m.has_instance_photo ? "primary" : "secondary"}
          className="min-h-10 flex-1 !px-2.5 sm:min-h-11 sm:flex-none sm:!px-3"
          icon={<Camera className="size-4" />}
          onClick={() => onPhoto("supplement")}>
          补充照片
        </Button>
        <Button type="button" aria-label={`追加或覆盖：${m.name}`}
          className="min-h-10 flex-1 !px-2.5 sm:min-h-11 sm:flex-none sm:!px-3"
          icon={<Plus className="size-4 text-accent" />}
          onClick={() => onPhoto("pair")}>
          追加/覆盖
        </Button>
        {m.photo && <Button type="button" aria-label={`复制已有照片：${m.name}`}
          className="min-h-10 flex-1 !px-2.5 sm:min-h-11 sm:flex-none sm:!px-3"
          icon={<Copy className="size-4 text-accent" />}
          onClick={onCopy}>
          复制照片
        </Button>}
      </div>
    </Card>
  );
}

function EditPhotoMaterialDialog({ material, areas, onClose, onSaved }: {
  material: MaterialSummary; areas?: Ref[];
  onClose: () => void; onSaved: (areaId?: string | null) => void;
}) {
  const originalArea = material.photo_area_id ?? "";
  const [name, setName] = useState(material.name);
  const [areaId, setAreaId] = useState(originalArea);
  const originalBox = material.storage_box ? boxValue(material.storage_week ?? 0, material.storage_box) : "";
  const [box, setBox] = useState(originalBox);
  const boxChanged = box !== originalBox;
  const nameChanged = name.trim() !== material.name;
  const areaChanged = areaId !== originalArea;
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.patch<MaterialSummary>(`/api/materials/${material.id}`, {
      expected_version: material.version,
      ...(nameChanged ? { name: name.trim() } : {}),
      ...(areaChanged ? { photo_area_id: areaId || null } : {}),
      ...(boxChanged ? storageChoice(box) : {}),
    }),
    onSuccess: (updated) => {
      toast.success(boxChanged ? (updated.storage_box ? `已登记 ${storageLabel(updated)}` : "已清除箱号") : `已更新物料：${updated.name}`);
      void client.invalidateQueries({ queryKey: ["materials"] });
      void client.invalidateQueries({ queryKey: ["purchasing"] });
      void client.invalidateQueries({ queryKey: ["material", material.id] });
      onSaved(areaChanged ? updated.photo_area_id : undefined);
    },
  });
  const canSave = Boolean(name.trim()) && !save.isPending;
  const close = () => { if (!save.isPending) onClose(); };
  return (
    <Dialog open title="编辑物料" description={material.code} onOpenChange={(open) => { if (!open) close(); }}
      footer={<>
        <Button type="button" variant="ghost" className="min-h-11" disabled={save.isPending} onClick={close}>取消</Button>
        <Button type="submit" form="photo-material-edit" variant="primary" className="min-h-11"
          loading={save.isPending} disabled={!canSave}>保存</Button>
      </>}>
      <form id="photo-material-edit" className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSave) return;
          if (nameChanged || areaChanged || boxChanged) save.mutate();
          else onClose();
        }}>
        <Field label="物料名称" required>
          <Input required maxLength={300} value={name} disabled={save.isPending} className="min-h-11 !text-base"
            onChange={(e) => { setName(e.target.value); save.reset(); }} />
        </Field>
        <Field label="归属场景区" hint={areas ? undefined : "场景区尚未加载，请返回列表重试。"}>
          <PhotoAreaSelect areas={areas} value={areaId} disabled={save.isPending || !areas}
            unassignedLabel="未指定（按关联任务所在区显示）"
            onChange={(value) => { setAreaId(value); save.reset(); }} />
        </Field>
        {!material.has_children && <StorageBoxField value={box} disabled={save.isPending} onChange={(value) => { setBox(value); save.reset(); }} />}
        {save.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(save.error)}</p>}
      </form>
    </Dialog>
  );
}

function PhotoAreaSelect({ areas, value, disabled, unassignedLabel, onChange }: {
  areas?: Ref[]; value: string; disabled: boolean; unassignedLabel: string; onChange: (value: string) => void;
}) {
  const missing = value && !areas?.some((item) => item.id === value);
  return (
    <Select value={value} disabled={disabled} className="min-h-11 !text-base" onChange={(e) => onChange(e.target.value)}>
      <option value="">{unassignedLabel}</option>
      {missing && <option value={value} disabled>{areas ? "当前场景区已不可用" : "当前场景区"}</option>}
      {areas?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </Select>
  );
}

type BoxOccupants = { code: string; materials: { id: string; code: string; name: string }[] };
type BoxSchedule = { week: number; boxes: BoxOccupants[] };

function boxValue(week: number, box: string) {
  return `${week}:${box}`;
}

function storageChoice(value: string) {
  const delimiter = value.indexOf(":");
  return value ? { storage_box: value.slice(delimiter + 1), storage_week: Number(value.slice(0, delimiter)) }
    : { storage_box: null, storage_week: null };
}

function storageLabel(material: Pick<MaterialSummary, "storage_box" | "storage_week">) {
  return material.storage_box ? `第${material.storage_week ?? 0}周 · ${material.storage_box}` : "";
}

function appendStorageChoice(form: FormData, value: string) {
  const choice = storageChoice(value);
  if (choice.storage_box !== null) {
    form.append("storage_box", choice.storage_box);
    form.append("storage_week", String(choice.storage_week));
  }
}

function useStorageBoxes() {
  return useQuery({
    queryKey: ["materials", "storage-boxes"],
    queryFn: () => api.get<BoxSchedule>("/api/materials/storage-boxes", { with_materials: true }),
    refetchInterval: 60_000,
  });
}

function StorageBoxField({ value, disabled, onChange, emptyLabel = "未登记", label = "存放箱号" }: {
  value: string; disabled: boolean; onChange: (value: string) => void; emptyLabel?: string; label?: string;
}) {
  const boxes = useStorageBoxes();
  const schedule = boxes.data;
  const selected = schedule?.boxes.find((item) => boxValue(schedule.week, item.code) === value);
  return (
    <Field label={label}>
      <Select aria-label={label} value={value} disabled={disabled || !schedule} className="min-h-11 !text-base"
        onChange={(e) => onChange(e.target.value)}>
        <option value="">{emptyLabel}</option>
        {value && !selected && <option value={value} disabled>{storageLabel(storageChoice(value))}（已登记）</option>}
        {schedule?.boxes.map((item) => <option key={item.code} value={boxValue(schedule.week, item.code)}>
          第{schedule.week}周 · {item.code}（{item.materials.length} 项）
        </option>)}
      </Select>
      {selected && <div className="mt-2 rounded-lg border border-line bg-sunken/50 px-3 py-2 text-[13px]">
        <p className="font-medium">本箱已有物料</p>
        {selected.materials.length ? <ul className="mt-1 max-h-32 space-y-1 overflow-y-auto">
          {selected.materials.map((item) => <li key={item.id}><span className="mr-2 font-mono text-ink-3">{item.code}</span>{item.name}</li>)}
        </ul> : <p className="mt-1 text-ink-3">还没有物料</p>}
      </div>}
      {boxes.isError && <button type="button" className="mt-1 text-sm text-rose-700 underline"
        onClick={() => void boxes.refetch()}>箱号加载失败，点击重试</button>}
    </Field>
  );
}

type SplitPart = { id: number; name: string; photo?: File };

function SplitMaterialDialog({ material, onClose }: { material: MaterialSummary; onClose: () => void }) {
  const minimumParts = material.has_children ? 1 : 2;
  const [parts, setParts] = useState<SplitPart[]>(() =>
    Array.from({ length: minimumParts }, (_, id) => ({ id, name: "" })));
  const nextId = useRef(minimumParts);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.append("expected_version", String(material.version));
      for (const part of parts) {
        form.append("names", part.name.trim());
        form.append("files", part.photo!);
      }
      return api.post<{ order_completed?: boolean }>(`/api/materials/${material.id}/split`, form);
    },
    onSuccess: async (result) => {
      await client.invalidateQueries();
      toast.success(result.order_completed ? "子物料照片已保存，已登记组合物料采购"
        : material.has_children ? "已追加子物料" : "已保存拆分后的子条目");
      onClose();
    },
  });
  const canSave = !save.isPending && parts.length >= minimumParts && parts.every((p) => p.name.trim() && p.photo);
  const update = (id: number, values: Partial<SplitPart>) =>
    setParts((current) => current.map((part) => part.id === id ? { ...part, ...values } : part));
  return (
    <Dialog open title={material.has_children ? "追加子物料" : "拆分组合物料"}
      description={material.name} onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}
      footer={<>
        <Button variant="ghost" disabled={save.isPending} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>保存子条目</Button>
      </>}>
      <div className="space-y-3">
        {parts.map((part, index) => <Card key={part.id} className="space-y-2 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">子条目 {index + 1}</span>
            {parts.length > minimumParts && <Button size="sm" variant="ghost" disabled={save.isPending}
              onClick={() => setParts((current) => current.filter((row) => row.id !== part.id))}>移除</Button>}
          </div>
          <Field label="名称" required>
            <Input aria-label={`子条目 ${index + 1} 名称`} maxLength={300} value={part.name} disabled={save.isPending}
              onChange={(e) => update(part.id, { name: e.target.value })} />
          </Field>
          <Field label="照片" required>
            <Input type="file" aria-label={`子条目 ${index + 1} 照片`} accept="image/*" capture="environment" disabled={save.isPending}
              onChange={(e) => { const photo = readPhoto(e); if (photo) update(part.id, { photo }); }} />
          </Field>
          {part.photo && <PhotoPreview file={part.photo} />}
        </Card>)}
        <Button className="min-h-11 w-full" disabled={save.isPending} icon={<Plus className="size-4" />}
          onClick={() => { const id = nextId.current++; setParts((current) => [...current, { id, name: "" }]); }}>添加子条目</Button>
        {save.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(save.error)}</p>}
      </div>
    </Dialog>
  );
}

function GroupBoxDialog({ material, onClose }: { material: MaterialSummary; onClose: () => void }) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const client = useQueryClient();
  const details = useQuery({
    queryKey: ["material", material.id],
    queryFn: () => api.get<{ children: MaterialSummary[] }>(`/api/materials/${material.id}`),
  });
  const schedule = useStorageBoxes();
  const children = details.data?.children ?? [];
  const assignments = children.map((child) => ({ child, ...storageChoice(selected[child.id] ?? "") }))
    .filter((item) => item.storage_box !== null);
  const canSave = assignments.every((item) => item.storage_week === schedule.data?.week);
  const save = useMutation({
    mutationFn: () => api.patch(`/api/materials/${material.id}/child-boxes`, {
      storage_week: schedule.data?.week,
      boxes: assignments.map(({ child, storage_box }) => ({ id: child.id, storage_box, expected_version: child.version })),
    }),
    onSuccess: async () => {
      await client.invalidateQueries();
      toast.success("已为所选子条目登记箱号");
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void details.refetch();
        void schedule.refetch();
      }
    },
  });
  return (
    <Dialog open title="为子条目分箱" description={material.name} onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}
      footer={<>
        <Button variant="ghost" disabled={save.isPending} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!canSave || save.isPending} loading={save.isPending}
          onClick={() => assignments.length ? save.mutate() : onClose()}>
          {assignments.length ? "保存箱号" : "不分箱，完成"}
        </Button>
      </>}>
      <div className="space-y-3">
        {details.isPending && <Skeleton className="h-16" />}
        {details.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(details.error)}</p>}
        {details.isSuccess && !children.length && <Empty title="没有可分箱的子条目" />}
        {children.map((child) => <StorageBoxField key={child.id} label={`${child.code} ${child.name}`} value={selected[child.id] ?? ""}
          emptyLabel={storageLabel(child) ? `保持 ${storageLabel(child)}` : "暂不分箱"}
          disabled={save.isPending} onChange={(value) => setSelected((current) => ({ ...current, [child.id]: value }))} />)}
        {save.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(save.error)}</p>}
      </div>
    </Dialog>
  );
}

function PhotoIntakeFields({ box, currentBox, requiresPose, disabled, onBoxChange, onPoseChange, hideBox }: {
  box: string; currentBox?: string | null; requiresPose: boolean; disabled: boolean; hideBox?: boolean;
  onBoxChange: (value: string) => void; onPoseChange: (value: boolean) => void;
}) {
  const boxed = Boolean(box || currentBox);
  return (
    <>
      {!hideBox && <StorageBoxField value={box} disabled={disabled} onChange={onBoxChange}
        emptyLabel={currentBox ? "保持 " + currentBox : "未分箱（选填）"} />}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-accent" checked={boxed || requiresPose}
          disabled={disabled || boxed} onChange={(e) => onPoseChange(e.target.checked)} />
        需要估计 pose
      </label>
    </>
  );
}

export type PhotoUploadOptions = {
  link?: string; linkId?: string; mode: "supplement" | "overwrite" | "append";
  storageBox?: string; requiresPose?: boolean;
};

interface MaterialDetailLink {
  id: string;
  url: string;
  spec?: string;
  archived: boolean;
  photos?: { id: string; url: string; thumb: string; role?: "demo" | "instance" }[];
}

export function PhotoConfirmation({ draft, pending, pendingMode, error, onCancel, onRetake, onConfirm, mobileIntake = false }: {
  draft: PhotoDraft; pending: boolean; pendingMode?: "supplement" | "overwrite" | "append"; error?: string; onCancel: () => void;
  mobileIntake?: boolean;
  onRetake: (event: ChangeEvent<HTMLInputElement>) => void; onConfirm: (opts: PhotoUploadOptions) => void;
}) {
  const retake = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [selectedLinkId, setSelectedLinkId] = useState<string>("");
  const [box, setBox] = useState("");
  const [requiresPose, setRequiresPose] = useState<boolean>();
  const intakeOptions = { storageBox: box || undefined, requiresPose };
  const intake = mobileIntake && <PhotoIntakeFields box={box} currentBox={storageLabel(draft.material)} hideBox={draft.material.has_children}
    requiresPose={requiresPose ?? draft.material.requires_pose ?? false} disabled={pending}
    onBoxChange={setBox} onPoseChange={setRequiresPose} />;
  const isSupplement = draft.intent === "supplement";

  const detail = useQuery({
    queryKey: ["material", draft.material.id, "links-for-photo"],
    queryFn: () => api.get<{ links: MaterialDetailLink[] }>(`/api/materials/${draft.material.id}`),
    enabled: isSupplement,
  });
  // pairing is about 实例照片; a link's 示范照片 (the shop's picture) does not count as having one
  const activeLinks = (detail.data?.links ?? []).filter((l) => !l.archived && (!mobileIntake || PURCHASE_URL.test(l.url)))
    .map((l) => ({ ...l, photos: l.photos?.filter((p) => p.role !== "demo") }));

  useEffect(() => {
    if (!isSupplement) return;
    if (selectedLinkId) return;
    if (activeLinks.length > 0) {
      const missingPhoto = activeLinks.find((l) => !l.photos || l.photos.length === 0);
      const ordered = draft.material.ordering ? draft.material.ordering_link : null;
      const orderLink = activeLinks.find((l) => l.id === ordered?.id && l.url === ordered.url);
      setSelectedLinkId(ordered && !orderLink ? "__none__" : (orderLink ?? missingPhoto ?? activeLinks[0]).id);
    }
  }, [isSupplement, activeLinks, selectedLinkId, draft.material.ordering, draft.material.ordering_link]);

  const hasExisting = Boolean(draft.material.photo || draft.material.link);
  const invalidLink = mobileIntake && Boolean(link.trim()) && !PURCHASE_URL.test(link);
  const canSubmit = !pending && !invalidLink;
  const supplementLinkId = selectedLinkId || (mobileIntake && activeLinks.length === 0 ? "__none__" : undefined);

  if (isSupplement) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }} title="补充照片"
        description={`${draft.material.name} · ${draft.material.code}。保留已有链接和照片，为该物料或已有链接补充照片。`}
        footer={<>
          <Button type="button" variant="ghost" className="min-h-11 !px-3" disabled={pending} onClick={onCancel}>取消</Button>
          <Button type="button" className="min-h-11 !px-3" disabled={pending} onClick={() => retake.current?.click()}>重拍</Button>
          <Button type="button" variant="primary" className="min-h-11 !px-3" loading={pending} disabled={!canSubmit}
            onClick={() => onConfirm({ ...intakeOptions, mode: "supplement", linkId: supplementLinkId })}>
            {pending ? "上传中" : "确认补充照片"}
          </Button>
        </>}>
        <input ref={retake} type="file" accept="image/*" capture="environment" hidden onChange={onRetake} />
        <div className="space-y-3">
          <PhotoPreview file={draft.file} />
          {intake}
          {detail.isPending ? (
            <p className="text-[12.5px] text-ink-3">正在读取该物料已有购买链接…</p>
          ) : activeLinks.length > 0 ? (
            <div className="space-y-1.5">
              <p className="label">配对到已有购买链接</p>
              <div className="space-y-1.5">
                {activeLinks.map((l) => {
                  const hasPhoto = Boolean(l.photos && l.photos.length > 0);
                  const active = selectedLinkId === l.id;
                  return (
                    <label key={l.id}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-xl border p-2.5 text-[12.5px] transition-colors ${active ? "border-accent bg-accent/5" : "border-line bg-surface hover:bg-sunken/50"}`}>
                      <input type="radio" name="supplement-link" className="accent-accent" checked={active}
                        onChange={() => setSelectedLinkId(l.id)} />
                      {hasPhoto ? (
                        <img src={l.photos![0].thumb} alt="" className="size-9 shrink-0 rounded object-cover ring-1 ring-line" />
                      ) : (
                        <span className="grid size-9 shrink-0 place-items-center rounded bg-amber-50 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200">缺图</span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink">{l.url}</div>
                        <div className="text-[11px] text-ink-3">{hasPhoto ? `已有 ${l.photos!.length} 张配对照片（补充后一起保留）` : "暂无配对照片，补充后自动绑定到此链接"}</div>
                      </div>
                    </label>
                  );
                })}
                <label
                  className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-2.5 py-2 text-[12.5px] transition-colors ${selectedLinkId === "__none__" ? "border-accent bg-accent/5" : "border-line bg-surface hover:bg-sunken/50"}`}>
                  <input type="radio" name="supplement-link" className="accent-accent" checked={selectedLinkId === "__none__"}
                    onChange={() => setSelectedLinkId("__none__")} />
                  <span className="text-ink-2">仅补充实例照片（不绑定到某条链接）</span>
                </label>
              </div>
            </div>
          ) : (
            <p className="rounded-xl border border-line bg-sunken/50 px-3 py-2 text-[12.5px] text-ink-3">
              {detail.isError && mobileIntake
                ? "暂时无法读取购买链接，照片可直接保存为「实例照片」。"
                : "该物料暂无可用购买链接，将直接补充到「实例照片」。"}
            </p>
          )}
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error} 照片仍在，可重试。</p>}
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }} title="追加或覆盖"
      description={`${draft.material.name} · ${draft.material.code}。填写购买链接与本次照片配对，选择追加一组或直接覆盖。`}
      footer={<>
        <Button type="button" variant="ghost" className="min-h-11 !px-3" disabled={pending} onClick={onCancel}>取消</Button>
        <Button type="button" className="min-h-11 !px-3" disabled={pending} onClick={() => retake.current?.click()}>重拍</Button>
        <Button type="button" variant="danger" className="min-h-11 !px-3" loading={pending && pendingMode === "overwrite"} disabled={!canSubmit}
          onClick={() => onConfirm({ ...intakeOptions, link: link.trim() || undefined, mode: "overwrite" })}>直接覆盖</Button>
        <Button type="button" variant="primary" className="min-h-11 !px-3" loading={pending && pendingMode === "append"} disabled={!canSubmit}
          onClick={() => onConfirm({ ...intakeOptions, link: link.trim() || undefined, mode: "append" })}>追加一组</Button>
      </>}>
      <input ref={retake} type="file" accept="image/*" capture="environment" hidden onChange={onRetake} />
      <div className="space-y-3">
        {hasExisting && (
          <div className="flex items-center gap-3 rounded-xl border border-line bg-sunken/60 p-2.5 text-[12.5px] text-ink-2">
            {draft.material.photo ? (
              <img src={draft.material.photo} alt="" className="size-12 shrink-0 rounded-lg object-cover ring-1 ring-line" />
            ) : (
              <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-surface text-ink-3 ring-1 ring-line"><Package className="size-4" /></span>
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium text-ink">该物料已有{draft.material.photo && draft.material.link ? "照片和购买链接" : draft.material.photo ? "照片" : "购买链接"}</div>
              <div className="truncate text-ink-3">{draft.material.link || "暂无购买链接"}</div>
              <div className="text-[11.5px] text-ink-3">「追加一组」保留原组并新增配对；「直接覆盖」替换原有内容。</div>
            </div>
          </div>
        )}
        <PhotoPreview file={draft.file} />
        {intake}
        <Field label="购买链接（选填，与本次照片配对）" error={invalidLink ? "请输入有效的购买链接。" : undefined}>
          <Input type="text" maxLength={4000} value={link} disabled={pending} className="min-h-11 !text-base"
            onChange={(e) => setLink(e.target.value)} placeholder="粘贴购买链接或购买说明（留空则仅上传照片）" />
        </Field>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error} 照片仍在，可重试。</p>}
    </Dialog>
  );
}

interface MediaPair {
  link_id: string | null;
  url: string | null;
  photo: string | null;
  photo_full: string | null;
}

interface DuplicateCandidate extends MaterialSummary {
  photo?: string | null;
  photo_full?: string | null;
  link?: string | null;
  pairs?: MediaPair[];
  bought_qty?: number;
  has_purchased?: boolean;
}

function RegistrationDialog({ areas, initialArea, onClose, onCreated }: {
  areas?: Ref[]; initialArea?: string;
  onClose: () => void; onCreated: (areaId?: string | null) => void;
}) {
  const [name, setName] = useState("");
  const [areaId, setAreaId] = useState(initialArea ?? "");
  const [box, setBox] = useState("");
  const [requiresPose, setRequiresPose] = useState<boolean>();
  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const register = useMutation({
    mutationFn: ({ photo, targetId, mode }: { photo: File; targetId?: string; mode?: "overwrite" | "append" }) => {
      const form = new FormData();
      form.append("name", name.trim());
      form.append("file", photo);
      if (link.trim()) form.append("link", link.trim());
      if (box) appendStorageChoice(form, box);
      if (requiresPose !== undefined) form.append("requires_pose", String(requiresPose));
      if (targetId) {
        if (link.trim()) form.append("require_purchase_link", "true");
        form.append("overwrite_material_id", targetId);
        form.append("mode", mode ?? "overwrite");
      } else if (areaId) {
        form.append("area_id", areaId);
      }
      return api.post<MaterialSummary>(REGISTRATIONS, form);
    },
    onSuccess: (material, vars) => {
      toast.success(vars.targetId
        ? (vars.mode === "append" ? `已追加一组到：${material.name}（${material.code}）` : `已强制覆盖：${material.name}（${material.code}）`)
        : `已注册：${material.name}（${material.code}）`);
      void client.invalidateQueries({ queryKey: ["materials"] });
      void client.invalidateQueries({ queryKey: ["purchasing"] });
      void client.invalidateQueries({ queryKey: ["material", material.id] });
      onCreated(vars.targetId ? undefined : material.photo_area_id ?? null);
    },
  });
  const invalidLink = Boolean(link.trim()) && !PURCHASE_URL.test(link);
  const canRegister = Boolean(name.trim()) && !invalidLink && Boolean(file) && !register.isPending;
  const close = () => { if (!register.isPending) onClose(); };
  const duplicateCandidates: DuplicateCandidate[] =
    register.error instanceof ApiError && register.error.code === "possible_duplicate" && Array.isArray(register.error.details?.candidates)
      ? (register.error.details.candidates as DuplicateCandidate[])
      : [];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }} title="注册新物料"
      description="填写物料名称，拍摄照片后确认归档。"
      footer={<>
        <Button type="button" variant="ghost" className="min-h-11" disabled={register.isPending} onClick={close}>取消</Button>
        <Button type="submit" form="photo-registration-form" variant="primary" className="min-h-11" loading={register.isPending && !register.variables?.targetId}
          disabled={!canRegister}>
          {register.isPending ? "提交中…" : "确认注册"}
        </Button>
      </>}>
      <form id="photo-registration-form" className="space-y-3"
        onSubmit={(e) => { e.preventDefault(); if (canRegister && file) register.mutate({ photo: file }); }}>
        <Field label="物料名称" required>
          <Input required maxLength={300} value={name} disabled={register.isPending} className="min-h-11 !text-base"
            onChange={(e) => { setName(e.target.value); register.reset(); }} placeholder="例如：不锈钢汤勺" />
        </Field>
        <Field label="归属场景区">
          <PhotoAreaSelect areas={areas} value={areaId} disabled={register.isPending || !areas}
            unassignedLabel="未指定场景区（其他）" onChange={(value) => { setAreaId(value); register.reset(); }} />
        </Field>
        <PhotoIntakeFields box={box} requiresPose={requiresPose ?? false} disabled={register.isPending}
          onBoxChange={(value) => { setBox(value); register.reset(); }}
          onPoseChange={(value) => { setRequiresPose(value); register.reset(); }} />
        <Field label="购买链接（选填）" error={invalidLink ? "请输入有效的购买链接。" : undefined}>
          <Input type="text" maxLength={4000} value={link} disabled={register.isPending} className="min-h-11 !text-base"
            onChange={(e) => { setLink(e.target.value); register.reset(); }} placeholder="粘贴购买链接或带链接的分享文字" />
        </Field>
        <div className="space-y-2">
          <p className="label">物料照片<span className="ml-0.5 text-rose-600">*</span></p>
          <input ref={picker} type="file" accept="image/*" capture="environment" hidden
            onChange={(e) => { const photo = readPhoto(e); if (photo) { setFile(photo); register.reset(); } }} />
          {file && <PhotoPreview file={file} />}
          <Button type="button" className="min-h-11 w-full" icon={<Camera className="size-4 text-accent" />}
            disabled={register.isPending} onClick={() => picker.current?.click()}>{file ? "重新拍照" : "拍摄物料照片"}</Button>
        </div>
        {register.isError && duplicateCandidates.length > 0 && (
          <div role="alert" className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50/70 p-3">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-amber-900">
              <AlertTriangle className="size-4 shrink-0 text-amber-600" />
              <span>物料库中已有同名物料，可「追加一组」或「强制覆盖」：</span>
            </div>
            <div className="space-y-2">
              {duplicateCandidates.map((c) => {
                const boughtText = c.has_purchased
                  ? `已购买${c.bought_qty ? `（${c.bought_qty}）` : ""}`
                  : c.reusable ? "复用已有"
                  : c.ordering || c.purchase?.status === "ordering" ? "采购中"
                  : "未购买";
                const boughtTone = c.has_purchased ? "emerald" : c.reusable ? "accent" : (c.ordering || c.purchase?.status === "ordering") ? "violet" : "amber";
                const pairs = c.pairs && c.pairs.length > 0 ? c.pairs : (c.photo || c.link ? [{ link_id: null, url: c.link ?? null, photo: c.photo ?? null, photo_full: c.photo_full ?? null }] : []);
                return (
                  <div key={c.id} className="space-y-2 rounded-lg border border-line bg-surface p-2.5">
                    <div className="flex items-start gap-3">
                      {c.photo ? (
                        <a href={c.photo_full || c.photo} target="_blank" rel="noreferrer" className="shrink-0" title="点击查看大图">
                          <img src={c.photo} alt={c.name} className="size-16 rounded-lg object-cover ring-1 ring-line" />
                        </a>
                      ) : (
                        <span className="grid size-16 shrink-0 place-items-center rounded-lg bg-sunken text-[11px] text-ink-3">
                          <span className="flex flex-col items-center gap-0.5"><Package className="size-4" />无图片</span>
                        </span>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link to={`/materials/${c.id}`} target="_blank" rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[14px] font-semibold hover:text-accent">
                            <span className="font-mono text-[12.5px] text-ink-3">{c.code}</span>
                            <span>{c.name}</span>
                            <ExternalLink className="size-3 text-ink-3" />
                          </Link>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={boughtTone}>{boughtText}</Badge>
                          {c.purchase && c.purchase.status !== "none" && <PurchaseBadge status={c.purchase.status} />}
                          {c.category_label && <Badge tone="neutral">{c.category_label}</Badge>}
                          {pairs.length > 0 && <Badge tone="sky">已有 {pairs.length} 组</Badge>}
                        </div>
                        {c.spec && <p className="truncate text-[12px] text-ink-3">规格：{c.spec}</p>}
                        {pairs.length > 0 ? (
                          <div className="space-y-1 pt-0.5">
                            {pairs.slice(0, 3).map((pr, idx) => (
                              <div key={idx} className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
                                {pr.photo && (
                                  <a href={pr.photo_full || pr.photo} target="_blank" rel="noreferrer" className="shrink-0">
                                    <img src={pr.photo} alt="" className="size-6 rounded object-cover ring-1 ring-line" />
                                  </a>
                                )}
                                <span className="truncate">{pr.url || "仅图片（无链接）"}</span>
                              </div>
                            ))}
                            {pairs.length > 3 && <div className="text-[11px] text-ink-3">另有 {pairs.length - 3} 组…</div>}
                          </div>
                        ) : (
                          <p className="truncate text-[12px] text-ink-3">链接：无购买链接</p>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Button type="button" variant="primary" className="min-h-10 w-full"
                        disabled={!file || register.isPending}
                        onClick={() => { if (file) register.mutate({ photo: file, targetId: c.id, mode: "append" }); }}>
                        追加一组到 {c.code}
                      </Button>
                      <Button type="button" variant="danger" className="min-h-10 w-full"
                        disabled={!file || register.isPending}
                        onClick={() => { if (file) register.mutate({ photo: file, targetId: c.id, mode: "overwrite" }); }}>
                        {link.trim() ? `强制覆盖 ${c.code}` : `强制覆盖图片`}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {register.isError && duplicateCandidates.length === 0 && (
          <p role="alert" className="text-sm text-rose-700">{errorMessage(register.error)}</p>
        )}
      </form>
    </Dialog>
  );
}

function PhotoPreview({ file }: { file: File }) {
  const [preview, setPreview] = useState<{ url: string; file: File } | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreview({ url, file });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const url = preview?.file === file ? preview.url : "";
  if (!url) return null;
  if (failed === url) return <p role="alert" className="rounded-lg bg-sunken p-4 text-sm text-rose-700">浏览器无法预览这张照片，仍可上传，由服务器校验。</p>;
  return <img key={url} alt="待上传的物料照片" src={url} className="max-h-[40dvh] w-full rounded-xl bg-sunken object-contain"
    onError={() => setFailed(url)} />;
}
