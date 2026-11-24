import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useDebounced, useMeta, useStoredState } from "@/lib/hooks";
import type { MaterialSummary } from "@/lib/types";
import { Badge, Button, Checkbox, cx, Field, Input, Segmented, Spinner, Textarea } from "@/ui/core";
import { Dialog } from "@/ui/overlay";
import { ChipGroup } from "@/ui/facets";
import { CategoryGlyph } from "@/ui/glyphs";
import { PurchaseBadge } from "@/ui/status";

const EMPTY = { name: "", category: "", structure: "rigid", brand: "", spec: "", manager: "", notes: "",
  link: { kind: "online" as "online" | "offline", url: "", shop: "" } };

/** Create a material, steering people to an existing one when it looks like the same item. */
export function NewMaterialDialog({ open, onOpenChange, initialName = "", onPicked, offerList = true }: {
  open: boolean; onOpenChange: (o: boolean) => void; initialName?: string;
  onPicked?: (m: MaterialSummary) => void;
  /** show the "注册后加入采购清单" option (off where the caller already puts it on the list) */
  offerList?: boolean;
}) {
  const { data: meta } = useMeta();
  const [toList, setToList] = useStoredState("newMaterial.addToList", false);
  const [listQty, setListQty] = useState({ quantity: "1", unit: "件" });
  const addToList = offerList && toList;
  const [form, setForm] = useState(EMPTY);
  const [aiReason, setAiReason] = useState("");
  const [duplicates, setDuplicates] = useState<MaterialSummary[] | null>(null);
  useEffect(() => {
    if (open) { setForm({ ...EMPTY, name: initialName }); setAiReason(""); setDuplicates(null); setListQty({ quantity: "1", unit: "件" }); }
  }, [open, initialName]);
  const name = useDebounced(form.name.trim(), 300);
  const { data: similar, isFetching } = useQuery({
    queryKey: ["materials", "similar", name], enabled: open && name.length > 0,
    queryFn: () => api.get<MaterialSummary[]>("/api/materials/similar", { name }),
  });
  const suggest = useMutation({
    mutationFn: () => api.post<{ category: string | null; reason: string }>("/api/materials/suggest-category",
      { name: form.name, spec: form.spec, brand: form.brand }),
    onSuccess: (r) => {
      if (r.category) setForm((f) => ({ ...f, category: r.category! }));
      setAiReason(r.reason);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const create = useMutation({
    mutationFn: (confirm: boolean) => api.post<MaterialSummary>("/api/materials", {
      name: form.name, category: form.category, structure: form.structure, brand: form.brand, spec: form.spec,
      manager: form.manager, notes: form.notes, links: form.link.url || form.link.kind === "offline" && form.link.shop ? [form.link] : [],
      confirm_distinct: confirm, distinct_from: confirm ? (duplicates ?? []).map((d) => d.id) : [],
      add_to_list: addToList ? { quantity: Number(listQty.quantity), unit: listQty.unit } : undefined,
    }),
    onSuccess: (m) => {
      toast.success(addToList ? `已创建物料 ${m.code}，并加入采购清单` : `已创建物料 ${m.code}`);
      onPicked?.(m); onOpenChange(false);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "possible_duplicate") setDuplicates((e.details.candidates as MaterialSummary[]) ?? []);
      else toast.error(errorMessage(e));
    },
  });
  const valid = form.name.trim() && form.category && form.structure && (form.link.kind === "offline" || !form.link.url || /^https?:\/\//.test(form.link.url))
    && (!addToList || Number(listQty.quantity) > 0);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="新建物料" width={880}
      description="同一款物料只建一条，其他店铺的链接加到已有物料上就行。"
      footer={duplicates ? <>
        <span className="mr-auto text-[12.5px] text-amber-700">物料库中有同名物料，确定不是同一款吗？</span>
        <Button variant="ghost" onClick={() => setDuplicates(null)}>返回修改</Button>
        <Button variant="primary" loading={create.isPending} onClick={() => create.mutate(true)}>确认不同，继续创建</Button>
      </> : <>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
        <Button variant="primary" disabled={!valid} loading={create.isPending} onClick={() => create.mutate(false)}>创建物料</Button>
      </>}>
      <div className="grid gap-6 md:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          <Field label="物料名称" required hint="写具体的物品名，如“尖嘴钳”，规格写在下面">
            <Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="例如：不锈钢汤勺" />
          </Field>
          <Field label={<span className="flex items-center gap-2">分类<span className="text-rose-600">*</span>
            {meta?.ai_enabled && <button type="button" disabled={!form.name.trim() || suggest.isPending} onClick={() => suggest.mutate()}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline disabled:opacity-40">
              {suggest.isPending ? <Spinner className="size-3" /> : <Sparkles className="size-3" />}AI 建议</button>}</span>}
            hint={aiReason || undefined}>
            <ChipGroup required value={form.category} onChange={(v) => set({ category: v })}
              options={(meta?.categories ?? []).map((c) => ({ value: c.code, label: c.name, hint: c.definition, icon: <CategoryGlyph code={c.code} size="xs" /> }))} />
          </Field>
          <Field label="结构" required>
            <ChipGroup required value={form.structure} onChange={(v) => set({ structure: v })}
              options={(meta?.structures ?? []).map((st) => ({ value: st.code, label: st.name }))} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="品牌"><Input value={form.brand} onChange={(e) => set({ brand: e.target.value })} /></Field>
            <Field label="规格"><Input value={form.spec} onChange={(e) => set({ spec: e.target.value })} placeholder="尺寸、型号、颜色…" /></Field>
          </div>
          <div className="space-y-2 rounded-xl border border-line bg-[#f8f6ef] p-3">
            <div className="flex items-center justify-between">
              <span className="label">购买方式</span>
              <Segmented size="sm" value={form.link.kind} onChange={(kind) => set({ link: { ...form.link, kind } })}
                options={[{ value: "online", label: "网购" }, { value: "offline", label: "线下" }]} />
            </div>
            <Input value={form.link.url} onChange={(e) => set({ link: { ...form.link, url: e.target.value } })}
              placeholder={form.link.kind === "online" ? "https://… 商品链接" : "链接（可选）"} />
            <Input value={form.link.shop} onChange={(e) => set({ link: { ...form.link, shop: e.target.value } })} placeholder="店铺 / 购买地点（可选）" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="管理人"><Input value={form.manager} onChange={(e) => set({ manager: e.target.value })} /></Field>
          </div>
          <Field label="备注"><Textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} /></Field>
          {offerList && (
            <div className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-3 py-2.5 transition-colors",
              toList ? "border-accent/40 bg-accent-soft/40" : "border-line")}>
              <Checkbox checked={toList} onChange={setToList}
                label={<span className="text-[13px] font-medium">注册后加入采购清单</span>} />
              {toList && (
                <div className="flex items-center gap-2 text-[13px] text-ink-2">
                  要买
                  <Input type="number" min={0.001} step="any" value={listQty.quantity} className="h-8 w-20"
                    onChange={(e) => setListQty({ ...listQty, quantity: e.target.value })} />
                  <Input value={listQty.unit} className="h-8 w-14" onChange={(e) => setListQty({ ...listQty, unit: e.target.value })} />
                </div>
              )}
            </div>
          )}
        </div>
        <aside className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="label">{duplicates ? "同名物料" : "相似的已有物料"}</span>
            {isFetching && <Spinner className="size-3.5" />}
          </div>
          <div className="space-y-1.5">
            {(duplicates ?? similar ?? []).map((m) => (
              <div key={m.id} className="rounded-xl border border-line p-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium">{m.name}</div>
                    <div className="truncate text-[12px] text-ink-3">{m.code} · {m.category_label}{m.spec ? ` · ${m.spec}` : ""}</div>
                  </div>
                  {m.exact && <Badge tone="amber">同名</Badge>}
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <PurchaseBadge status={m.purchase.status} />
                  {onPicked && <Button size="sm" variant="subtle" onClick={() => { onPicked(m); onOpenChange(false); }}>就是这个</Button>}
                </div>
              </div>
            ))}
            {name && similar && similar.length === 0 && !duplicates && (
              <div className="rounded-xl border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-3">没有相似物料，可以放心新建</div>
            )}
            {!name && <div className="rounded-xl border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-3">输入名称后，这里会列出可能重复的物料</div>}
          </div>
        </aside>
      </div>
    </Dialog>
  );
}
