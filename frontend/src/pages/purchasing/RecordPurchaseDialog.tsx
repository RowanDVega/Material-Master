import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { todayISO } from "@/lib/format";
import { useAreas } from "@/lib/hooks";
import { Button, Field, Input, Select, Textarea } from "@/ui/core";
import { Dialog } from "@/ui/overlay";

export interface PurchaseTarget { id: string; name: string; code: string; outstanding?: number; unit?: string; areaId?: string }

/** Record that a material was obtained, optionally with photos of the real item. */
export function RecordPurchaseDialog({ target, onOpenChange }: { target: PurchaseTarget | null; onOpenChange: (o: boolean) => void }) {
  const client = useQueryClient();
  const { data: areas } = useAreas();
  const [form, setForm] = useState({ quantity: "1", unit: "件", purchased_on: todayISO(), area_id: "", note: "" });
  const [files, setFiles] = useState<File[]>([]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (target) {
      setForm({ quantity: String(target.outstanding || 1), unit: target.unit || "件", purchased_on: todayISO(), area_id: target.areaId ?? "", note: "" });
      setFiles([]);
    }
  }, [target]);
  const save = useMutation({
    mutationFn: async () => {
      const p = await api.post<{ id: string }>("/api/purchasing/purchases", { material_id: target!.id, ...form, quantity: Number(form.quantity),
        area_id: form.area_id || null });
      if (files.length) {
        const data = new FormData();
        files.forEach((f) => data.append("files", f));
        await api.post(`/api/materials/${target!.id}/photos?purchase_id=${p.id}`, data);
      }
    },
    onSuccess: () => { client.invalidateQueries(); toast.success(`已记录采购：${target!.name}`); onOpenChange(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={!!target} onOpenChange={onOpenChange} title="记录采购" width={500}
      description={target ? `${target.code} · ${target.name}` : undefined}
      footer={<Button variant="primary" loading={save.isPending} disabled={!(Number(form.quantity) > 0) || !form.purchased_on} onClick={() => save.mutate()}>保存记录</Button>}>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <Field label="数量" required><Input type="number" min={0.001} step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
          <Field label="单位"><Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
          <Field label="采购日期" required><Input type="date" value={form.purchased_on} onChange={(e) => setForm({ ...form, purchased_on: e.target.value })} /></Field>
        </div>
        <Field label="为哪个场景区采购" hint="可不选；不影响是否备齐（物料在各区间共用）">
          <Select value={form.area_id} onChange={(e) => setForm({ ...form, area_id: e.target.value })}>
            <option value="">不指定</option>
            {areas?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Field label="备注"><Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="店铺、订单号、实际规格…" /></Field>
        <div className="space-y-2">
          <span className="label">实物照片</span>
          <div className="flex flex-wrap gap-2">
            {files.map((f, i) => (
              <div key={i} className="group relative size-20 overflow-hidden rounded-lg ring-1 ring-line">
                <img src={URL.createObjectURL(f)} alt="" className="size-full object-cover" />
                <button onClick={() => setFiles(files.filter((_, j) => j !== i))}
                  className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100"><X className="size-3" /></button>
              </div>
            ))}
            <button onClick={() => input.current?.click()} className="grid size-20 place-items-center rounded-lg border border-dashed border-line-strong text-ink-3 hover:border-accent hover:text-accent">
              <ImagePlus className="size-5" />
            </button>
            <input ref={input} type="file" accept="image/*,.heic,.heif" multiple className="hidden"
              onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])]); e.target.value = ""; }} />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
