import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, CheckCheck, GitMerge, Inbox, Plus, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { dateText } from "@/lib/format";
import { useMeta } from "@/lib/hooks";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, Empty, Segmented, Select, Skeleton } from "@/ui/core";
import { Menu } from "@/ui/overlay";
import { MergeDialog } from "./MaterialDetail";

interface Draft {
  id: string; note: string; created_at: string;
  data: { name: string; brand?: string; specification?: string; notes?: string; structure_type?: string;
    source?: { kind: string; url: string; shop?: string } };
  candidates: { id: string; name: string; code: string; reason: string }[];
}
interface Pair { score: number; a: { id: string; name: string; code: string }; b: { id: string; name: string; code: string } }

export function MaterialInboxPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "duplicates" ? "duplicates" : "drafts";
  const { data: drafts } = useQuery({ queryKey: ["materials", "drafts"], queryFn: () => api.get<Draft[]>("/api/materials/drafts") });
  const { data: pairs } = useQuery({ queryKey: ["materials", "duplicates"], queryFn: () => api.get<Pair[]>("/api/materials/duplicates") });
  return (
    <>
      <PageHeader title="物料待处理" subtitle="需要人来判断的物料：是不是同一款，由你决定，系统不会自动合并。">
        <Segmented value={tab} onChange={(v) => setParams(v === "drafts" ? {} : { tab: v })} options={[
          { value: "drafts", label: "待确认的新物料", count: drafts?.length },
          { value: "duplicates", label: "疑似重复", count: pairs?.length },
        ]} />
      </PageHeader>
      <Page>{tab === "drafts" ? <Drafts drafts={drafts} /> : <Pairs pairs={pairs} />}</Page>
    </>
  );
}

function Drafts({ drafts }: { drafts?: Draft[] }) {
  const client = useQueryClient();
  const { data: meta } = useMeta();
  const [category, setCategory] = useState<Record<string, string>>({});
  const resolve = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => api.post(`/api/materials/drafts/${id}`, body),
    onSuccess: () => { client.invalidateQueries({ queryKey: ["materials"] }); toast.success("已处理"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!drafts) return <Skeleton className="h-64" />;
  if (!drafts.length) return <Empty icon={<CheckCheck className="size-5" />} title="没有待确认的新物料" />;
  return (
    <div className="space-y-3">
      {drafts.map((d) => {
        const structure = d.data.structure_type && meta?.structures.some((s) => s.code === d.data.structure_type) ? d.data.structure_type : "other";
        return (
          <Card key={d.id} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[15px] font-semibold">{d.data.name}</div>
                <div className="text-[12.5px] text-ink-3">{[d.data.brand, d.data.specification].filter(Boolean).join(" · ") || "无品牌/规格"} · 提交于 {dateText(d.created_at)}</div>
                {d.data.source?.url && <a href={d.data.source.url} target="_blank" rel="noreferrer" className="mt-1 block max-w-xl truncate text-[12.5px] text-accent-ink hover:underline">{d.data.source.url}</a>}
                {d.note && <div className="mt-2 text-[12.5px] text-amber-800">{d.note}</div>}
              </div>
              <div className="flex items-center gap-2">
                <Select value={category[d.id] ?? ""} onChange={(e) => setCategory({ ...category, [d.id]: e.target.value })} className="h-8 w-36 text-[13px]">
                  <option value="">选择类别…</option>{meta?.categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </Select>
                <Button size="sm" icon={<Plus className="size-3.5" />} disabled={!category[d.id]} loading={resolve.isPending}
                  onClick={() => resolve.mutate({ id: d.id, body: { action: "create", material: { name: d.data.name, brand: d.data.brand ?? "", spec: d.data.specification ?? "",
                    category: category[d.id], structure, notes: d.data.notes ?? "", confirm_distinct: true, distinct_from: d.candidates.map((c) => c.id),
                    links: d.data.source?.url ? [{ kind: d.data.source.kind || "online", url: d.data.source.url, shop: d.data.source.shop ?? "" }] : [] } } })}>
                  作为新物料
                </Button>
                <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => resolve.mutate({ id: d.id, body: { action: "dismiss" } })}>忽略</Button>
              </div>
            </div>
            {d.candidates.length > 0 && (
              <div className="mt-4 space-y-1.5">
                <div className="text-[12px] font-medium text-ink-3">可能是这些已有物料之一：</div>
                {d.candidates.map((c) => (
                  <div key={c.id} className="flex items-start gap-3 rounded-xl bg-[#fbfaf8] px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <Link to={`/materials/${c.id}`} target="_blank" className="text-[13.5px] font-medium hover:text-accent">
                        <span className="font-mono text-[12px] text-ink-3">{c.code}</span> {c.name}</Link>
                      {c.reason && <div className="mt-0.5 line-clamp-2 text-[12px] text-ink-3">{c.reason}</div>}
                    </div>
                    <Button size="sm" variant="primary" icon={<Check className="size-3.5" />}
                      onClick={() => resolve.mutate({ id: d.id, body: { action: "use", material_id: c.id } })}>就是它</Button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}

function Pairs({ pairs }: { pairs?: Pair[] }) {
  const client = useQueryClient();
  const [merge, setMerge] = useState<{ from: Pair["a"]; to: Pair["a"] } | null>(null);
  const distinct = useMutation({
    mutationFn: (p: Pair) => api.post("/api/materials/distinct", { a: p.a.id, b: p.b.id }),
    onSuccess: () => { client.invalidateQueries({ queryKey: ["materials", "duplicates"] }); toast.success("已记录：不是同一款"); },
  });
  if (!pairs) return <Skeleton className="h-64" />;
  if (!pairs.length) return <Empty icon={<Inbox className="size-5" />} title="没有疑似重复的物料" />;
  return (
    <>
      <Card className="divide-y divide-line">
        {pairs.map((p) => (
          <div key={p.a.id + p.b.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <Badge tone={p.score >= 95 ? "amber" : "neutral"}>{p.score}% 相似</Badge>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13.5px]">
              <Link to={`/materials/${p.a.id}`} target="_blank" className="hover:text-accent"><span className="font-mono text-[12px] text-ink-3">{p.a.code}</span> {p.a.name}</Link>
              <span className="text-ink-3">↔</span>
              <Link to={`/materials/${p.b.id}`} target="_blank" className="hover:text-accent"><span className="font-mono text-[12px] text-ink-3">{p.b.code}</span> {p.b.name}</Link>
            </div>
            <Menu trigger={<Button size="sm" icon={<GitMerge className="size-3.5" />}>合并…</Button>} items={[
              { label: `保留 ${p.a.code}，并入 ${p.b.code}`, onSelect: () => setMerge({ from: p.b, to: p.a }) },
              { label: `保留 ${p.b.code}，并入 ${p.a.code}`, onSelect: () => setMerge({ from: p.a, to: p.b }) },
            ]} />
            <Button size="sm" variant="ghost" onClick={() => distinct.mutate(p)}>不是同一款</Button>
          </div>
        ))}
      </Card>
      <MergeDialog material={merge?.from ?? null} target={merge?.to} onClose={() => setMerge(null)} />
    </>
  );
}
