import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { History, Pencil } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { dateText, dateTimeText, qty } from "@/lib/format";
import { useAreas } from "@/lib/hooks";
import { Badge, Button, Field, Input, Select, Skeleton, Textarea } from "@/ui/core";
import { Dialog } from "@/ui/overlay";

/** The fields of a purchase record these dialogs need (every purchases listing returns them). */
export interface PurchaseRecordRow {
  id: string; quantity: number; unit: string; purchased_on: string; note: string; source: string; voided: boolean;
  area: { id?: string; name?: string | null } | null; edits?: number;
}

interface HistoryEvent {
  action: "created" | "edited" | "voided"; actor: string; at: string; source?: string; reason?: string;
  changes?: { field: string; label: string; before: string; after: string }[];
}

const SOURCE: Record<string, string> = { manual: "手动记录", workbook: "采购表导入", legacy: "旧系统导入" };

/** 修改 + 详情 buttons for one purchase record. Edits keep a history that 详情 shows. */
export function PurchaseRecordActions({ p, title }: { p: PurchaseRecordRow; title?: string }) {
  const [editing, setEditing] = useState(false);
  const [showing, setShowing] = useState(false);
  return (
    <div className="flex shrink-0 items-center gap-1">
      {!p.voided && <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)}>修改</Button>}
      <Button size="sm" variant="ghost" icon={<History className="size-3.5" />} onClick={() => setShowing(true)}>
        详情{p.edits ? <span className="num ml-1 rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800">改{p.edits}次</span> : null}
      </Button>
      {editing && <EditPurchaseDialog p={p} title={title} onClose={() => setEditing(false)} />}
      {showing && <PurchaseDetailDialog p={p} title={title} onClose={() => setShowing(false)} />}
    </div>
  );
}

function EditPurchaseDialog({ p, title, onClose }: { p: PurchaseRecordRow; title?: string; onClose: () => void }) {
  const client = useQueryClient();
  const { data: areas } = useAreas();
  const initial = { quantity: String(p.quantity), unit: p.unit, purchased_on: p.purchased_on.slice(0, 10), area_id: p.area?.id ?? "", note: p.note };
  const [form, setForm] = useState(initial);
  const [reason, setReason] = useState("");
  useEffect(() => { setForm(initial); }, [p.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = (Object.keys(initial) as (keyof typeof initial)[]).some((k) => form[k] !== initial[k]);
  const save = useMutation({
    mutationFn: () => api.patch(`/api/purchasing/purchases/${p.id}`, { ...form, quantity: Number(form.quantity), area_id: form.area_id || null, reason }),
    onSuccess: () => { void client.invalidateQueries(); toast.success("采购记录已修改，修改历史已保留"); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }} title="修改采购记录" width={500}
      description={title ?? "改动会记入这条记录的修改历史"}
      footer={<Button variant="primary" loading={save.isPending} disabled={!changed || !(Number(form.quantity) > 0) || !form.purchased_on}
        onClick={() => save.mutate()}>保存修改</Button>}>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <Field label="数量" required><Input type="number" min={0.001} step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
          <Field label="单位"><Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
          <Field label="采购日期" required><Input type="date" value={form.purchased_on} onChange={(e) => setForm({ ...form, purchased_on: e.target.value })} /></Field>
        </div>
        <Field label="为哪个场景区采购">
          <Select value={form.area_id} onChange={(e) => setForm({ ...form, area_id: e.target.value })}>
            <option value="">不指定</option>
            {areas?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Field label="备注"><Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        <Field label="修改原因" hint="选填，会显示在修改历史里"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例如：实际到货 3 件" /></Field>
      </div>
    </Dialog>
  );
}

function PurchaseDetailDialog({ p, title, onClose }: { p: PurchaseRecordRow; title?: string; onClose: () => void }) {
  const query = useQuery({ queryKey: ["purchasing", "purchase-history", p.id],
    queryFn: () => api.get<{ events: HistoryEvent[] }>(`/api/purchasing/purchases/${p.id}/history`) });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title="采购记录详情" width={540} description={title}>
      <div className="space-y-4 text-[13px]">
        <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 rounded-xl bg-sunken px-4 py-3">
          <dt className="text-ink-3">数量</dt><dd className="num font-medium">{qty(p.quantity)} {p.unit}</dd>
          <dt className="text-ink-3">采购日期</dt><dd>{dateText(p.purchased_on)}</dd>
          <dt className="text-ink-3">场景区</dt><dd>{p.area?.name ?? "不指定"}</dd>
          <dt className="text-ink-3">备注</dt><dd className="whitespace-pre-wrap">{p.note || "—"}</dd>
          <dt className="text-ink-3">状态</dt><dd>{p.voided ? <Badge tone="rose">已作废</Badge> : "有效"}</dd>
        </dl>
        <div>
          <div className="label mb-2">修改历史</div>
          {query.isPending && <Skeleton className="h-16" />}
          {query.isError && <p role="alert" className="text-rose-700">{errorMessage(query.error)}</p>}
          <ol className="space-y-3 border-l border-line pl-4">
            {query.data?.events.map((e, i) => (
              <li key={i} className="relative">
                <span className={"absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-2 ring-surface " +
                  (e.action === "edited" ? "bg-amber-500" : e.action === "voided" ? "bg-rose-500" : "bg-emerald-500")} />
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{e.action === "created" ? "创建记录" : e.action === "edited" ? "修改" : "作废"}</span>
                  <span className="text-[12px] text-ink-3">{dateTimeText(e.at)}{e.actor ? ` · ${e.actor}` : ""}
                    {e.action === "created" && e.source ? ` · ${SOURCE[e.source] ?? e.source}` : ""}</span>
                </div>
                {e.changes?.map((c) => (
                  <div key={c.field} className="text-[12.5px]"><span className="text-ink-3">{c.label}：</span>
                    <span className="text-ink-3 line-through">{c.before || "空"}</span> → <span className="font-medium">{c.after || "空"}</span></div>
                ))}
                {e.reason && <div className="text-[12.5px] text-ink-2">原因：{e.reason}</div>}
              </li>
            ))}
          </ol>
          {query.data && query.data.events.length === 1 && <p className="mt-2 text-[12px] text-ink-3">这条记录还没有被修改过。</p>}
        </div>
      </div>
    </Dialog>
  );
}
