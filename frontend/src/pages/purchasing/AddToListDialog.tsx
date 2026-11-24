import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import type { MaterialSummary } from "@/lib/types";
import { Button, Field, Input, Textarea } from "@/ui/core";
import { CategoryGlyph } from "@/ui/glyphs";
import { Dialog } from "@/ui/overlay";
import { MaterialPicker } from "../materials/MaterialPicker";
import { NewMaterialDialog } from "../materials/NewMaterialDialog";

type Target = Pick<MaterialSummary, "id" | "name" | "code"> & { category?: string };

/** Put any registered material on the purchase list, whether or not a task needs it. */
export function AddToListDialog({ open, onOpenChange, material }: {
  open: boolean; onOpenChange: (o: boolean) => void; material?: Target | null;
}) {
  const client = useQueryClient();
  const [chosen, setChosen] = useState<Target | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [form, setForm] = useState({ quantity: "1", unit: "件", note: "" });
  useEffect(() => {
    if (open) { setChosen(material ?? null); setForm({ quantity: "1", unit: "件", note: "" }); }
  }, [open, material]);
  const save = useMutation({
    mutationFn: () => api.post("/api/purchasing/requests", { material_id: chosen!.id, quantity: Number(form.quantity),
      unit: form.unit, note: form.note }),
    onSuccess: () => { client.invalidateQueries(); toast.success(`已加入采购清单：${chosen!.name}`); onOpenChange(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <Dialog open={open && creating === null} onOpenChange={onOpenChange} title="加入采购清单" width={500}
        description="任何已登记的物料都可以直接加入，不需要先有任务。"
        footer={<Button variant="primary" disabled={!chosen || !(Number(form.quantity) > 0)} loading={save.isPending}
          onClick={() => save.mutate()}>加入清单</Button>}>
        <div className="space-y-4">
          <Field label="物料" required>
            {chosen ? (
              <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2">
                {chosen.category && <CategoryGlyph code={chosen.category} size="sm" />}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">{chosen.name}</div>
                  <div className="font-mono text-[12px] text-ink-3">{chosen.code}</div>
                </div>
                {!material && <button type="button" onClick={() => setChosen(null)} aria-label="换一个"
                  className="grid size-7 place-items-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink"><X className="size-4" /></button>}
              </div>
            ) : (
              <MaterialPicker onPick={(m) => setChosen(m)} onCreate={(name) => setCreating(name)} />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="要买多少" required><Input type="number" min={0.001} step="any" value={form.quantity}
              onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
            <Field label="单位"><Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
          </div>
          <Field label="备注"><Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })}
            placeholder="为什么要买、给谁用…" /></Field>
        </div>
      </Dialog>
      <NewMaterialDialog open={creating !== null} initialName={creating ?? ""} offerList={false}
        onOpenChange={(o) => { if (!o) setCreating(null); }}
        onPicked={(m) => { setChosen(m); setCreating(null); }} />
    </>
  );
}
