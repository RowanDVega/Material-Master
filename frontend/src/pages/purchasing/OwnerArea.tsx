import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { qty } from "@/lib/format";
import { Button, cx, Field, Input } from "@/ui/core";
import { Dialog } from "@/ui/overlay";

interface SharedMaterial {
  id: string; code: string; name: string; unit: string;
  areas: { id: string; name: string; required: number }[];
  owner_area: { id: string; name: string } | null;
}

/** Badge saying which area buys a shared material; click it to hand the purchase to another area. */
export function OwnerAreaButton({ m, area }: { m: SharedMaterial; area: string }) {
  const [open, setOpen] = useState(false);
  if (!m.owner_area) return null;
  const label = area ? (m.owner_area.id === area ? "归属本区购买" : `归属${m.owner_area.name}购买`) : `归属${m.owner_area.name}`;
  return (
    <>
      <button onClick={() => setOpen(true)} title="点击修改归属区"
        className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-1.5 py-0.5 text-[11.5px] font-medium text-sky-800 ring-1 ring-sky-200 hover:bg-sky-100">
        {label}<Pencil className="size-3 opacity-60" />
      </button>
      {open && <OwnerAreaDialog m={m} onClose={() => setOpen(false)} />}
    </>
  );
}

function OwnerAreaDialog({ m, onClose }: { m: SharedMaterial; onClose: () => void }) {
  const client = useQueryClient();
  const [chosen, setChosen] = useState(m.owner_area?.id ?? "");
  const [reason, setReason] = useState("");
  const save = useMutation({
    mutationFn: () => api.post(`/api/purchasing/materials/${m.id}/owner`, { area_id: chosen, reason }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["purchasing"] }); toast.success("归属区已修改"); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const areas = [...m.areas].sort((a, b) => b.required - a.required);
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }} title="修改归属区" width={460}
      description={`${m.code} · ${m.name}：多个区共用，只由归属区购买，其他区的采购清单不含它。`}
      footer={<Button variant="primary" loading={save.isPending} disabled={!chosen || chosen === m.owner_area?.id}
        onClick={() => save.mutate()}>保存</Button>}>
      <div className="space-y-4">
        <div className="space-y-1.5">
          {areas.map((a) => (
            <label key={a.id} className={cx("flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-[13px]",
              chosen === a.id ? "border-accent/50 bg-accent-soft" : "border-line hover:border-line-strong")}>
              <input type="radio" name="owner" checked={chosen === a.id} onChange={() => setChosen(a.id)} />
              <span className="flex-1">{a.name}{m.owner_area?.id === a.id && <span className="ml-1.5 text-[12px] text-ink-3">（当前）</span>}</span>
              <span className="num text-[12px] text-ink-3">单个任务最多 {qty(a.required)} {m.unit}</span>
            </label>
          ))}
        </div>
        <p className="text-[12px] text-ink-3">改完后保持不变，不会因为任务变化自动改回；只有归属区不再使用这个物料时才会重新分配。</p>
        <Field label="原因" hint="选填，记入操作日志"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}
