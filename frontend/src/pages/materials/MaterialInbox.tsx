import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, CheckCheck, GitMerge, Inbox, Loader2, Plus, X } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { dateText } from "@/lib/format";
import { useMeta } from "@/lib/hooks";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, Empty, Segmented, Skeleton, Tip } from "@/ui/core";
import { ChipGroup } from "@/ui/facets";
import { CategoryGlyph } from "@/ui/glyphs";
import { Menu } from "@/ui/overlay";
import { MergeDialog } from "./MaterialDetail";

interface Draft {
  id: string; note: string; created_at: string;
  data: { name: string; brand?: string; specification?: string; notes?: string; structure_type?: string;
    source?: { kind: string; url: string; shop?: string } };
  candidates: { id: string; name: string; code: string; reason: string }[];
  suggestion?: { category: string | null; reason: string } | null;
}
interface Pair { score: number; a: { id: string; name: string; code: string }; b: { id: string; name: string; code: string } }

export function MaterialInboxPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "duplicates" ? "duplicates" : "drafts";
  const { data: drafts } = useQuery({ queryKey: ["materials", "drafts"], queryFn: () => api.get<Draft[]>("/api/materials/drafts") });
  const { data: pairs } = useQuery({ queryKey: ["materials", "duplicates"], queryFn: () => api.get<Pair[]>("/api/materials/duplicates") });
  return (
    <>
      <PageHeader title="物料待处理" subtitle="系统拿不准的物料都在这里，由你来判断；系统不会自动合并。">
        <Segmented value={tab} onChange={(v) => setParams(v === "drafts" ? {} : { tab: v })} options={[
          { value: "drafts", label: "新提交待确认", count: drafts?.length },
          { value: "duplicates", label: "已登记·疑似重复", count: pairs?.length },
        ]} />
      </PageHeader>
      <Page>
        <p className="mb-4 max-w-3xl text-[13px] text-ink-2">
          {tab === "drafts"
            ? "别人提交上来、还没登记的物料。系统在库里找到了相似的物料，但拿不准是不是同一款：是其中之一就点「就是它」，都不是就登记为新物料（分类已由模型预填）。"
            : "两个都已经登记、名字很像的物料。确认是同一款就合并，不是就点「不是同一款」，以后不再提示。"}
        </p>
        {tab === "drafts" ? <Drafts drafts={drafts} /> : <Pairs pairs={pairs} />}
      </Page>
    </>
  );
}

function Drafts({ drafts }: { drafts?: Draft[] }) {
  const client = useQueryClient();
  const { data: meta } = useMeta();
  const resolve = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => api.post(`/api/materials/drafts/${id}`, body),
    onSuccess: () => { client.invalidateQueries({ queryKey: ["materials"] }); toast.success("已处理"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  // drafts the model hasn't classified yet get classified once, two at a time, and the answer is stored
  const asked = useRef(new Set<string>());
  const [thinking, setThinking] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!drafts || !meta?.ai_enabled) return;
    const queue = drafts.filter((d) => !d.suggestion && !asked.current.has(d.id));
    queue.forEach((d) => asked.current.add(d.id));
    if (!queue.length) return;
    let cancelled = false;
    const work = async () => {
      for (let d = queue.shift(); d && !cancelled; d = queue.shift()) {
        const id = d.id;
        setThinking((t) => new Set(t).add(id));
        try { await api.post(`/api/materials/drafts/${id}/suggest`, {}); } catch { /* leave it for manual choice */ }
        setThinking((t) => { const n = new Set(t); n.delete(id); return n; });
      }
      if (!cancelled) client.invalidateQueries({ queryKey: ["materials", "drafts"] });
    };
    void Promise.all([work(), work()]);
    return () => { cancelled = true; };
  }, [drafts, meta?.ai_enabled, client]);

  if (!drafts) return <Skeleton className="h-64" />;
  if (!drafts.length) return <Empty icon={<CheckCheck className="size-5" />} title="没有待确认的新物料" />;
  return (
    <div className="space-y-3">
      {drafts.map((d) => <DraftCard key={d.id} d={d} thinking={thinking.has(d.id)} busy={resolve.isPending}
        onResolve={(body) => resolve.mutate({ id: d.id, body })} />)}
    </div>
  );
}

function DraftCard({ d, thinking, busy, onResolve }: { d: Draft; thinking: boolean; busy: boolean; onResolve: (body: object) => void }) {
  const { data: meta } = useMeta();
  const suggested = d.suggestion?.category ?? "";
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const category = picked ?? suggested;
  const info = meta?.categories.find((c) => c.code === category);
  const structure = d.data.structure_type && meta?.structures.some((s) => s.code === d.data.structure_type) ? d.data.structure_type : "other";
  const showGrid = editing || (!category && !thinking);
  const create = () => onResolve({ action: "create", material: { name: d.data.name, brand: d.data.brand ?? "", spec: d.data.specification ?? "",
    category, structure, notes: d.data.notes ?? "", confirm_distinct: true, distinct_from: d.candidates.map((c) => c.id),
    links: d.data.source?.url ? [{ kind: d.data.source.kind || "online", url: d.data.source.url, shop: d.data.source.shop ?? "" }] : [] } });
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold">{d.data.name}</div>
          <div className="text-[12.5px] text-ink-3">{[d.data.brand, d.data.specification].filter(Boolean).join(" · ") || "无品牌/规格"} · 提交于 {dateText(d.created_at)}</div>
          {d.data.source?.url && <a href={d.data.source.url} target="_blank" rel="noreferrer" className="mt-1 block max-w-xl truncate text-[12.5px] text-accent-ink hover:underline">{d.data.source.url}</a>}
        </div>
        <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => onResolve({ action: "dismiss" })}>忽略</Button>
      </div>

      {d.candidates.length > 0 && (
        <div className="mt-4 space-y-1.5">
          <div className="text-[12px] font-medium text-ink-3">库里已有相似的物料，是其中之一吗？</div>
          {d.candidates.map((c) => (
            <div key={c.id} className="flex items-start gap-3 rounded-xl bg-[#f8f6ef] px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <Link to={`/materials/${c.id}`} target="_blank" className="text-[13.5px] font-medium hover:text-accent">
                  <span className="font-mono text-[12px] text-ink-3">{c.code}</span> {c.name}</Link>
                {c.reason && <div className="mt-0.5 line-clamp-2 text-[12px] text-ink-3">{c.reason}</div>}
              </div>
              <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} disabled={busy}
                onClick={() => onResolve({ action: "use", material_id: c.id })}>就是它</Button>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 rounded-xl border border-line px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-medium text-ink-3">都不是，登记为新物料</span>
          <span className="text-line-strong">·</span>
          {thinking && !category ? (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3"><Loader2 className="size-3.5 animate-spin" />模型正在分类…</span>
          ) : info ? (
            <Tip text={picked === null && d.suggestion?.reason ? `模型理由：${d.suggestion.reason}` : info.definition} delay={450}>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-medium">
                <CategoryGlyph code={info.code} size="xs" />{info.name}
                <span className="text-[11.5px] font-normal text-ink-3">{picked === null ? "模型建议" : "已修改"}</span>
              </span>
            </Tip>
          ) : (
            <span className="text-[12.5px] text-amber-800">{d.suggestion?.reason ? `模型没分出来：${d.suggestion.reason}` : "请选一个分类"}</span>
          )}
          {info && <button type="button" onClick={() => setEditing(!editing)} className="text-[12.5px] text-accent-ink hover:underline">{editing ? "收起" : "改"}</button>}
          <div className="flex-1" />
          <Button size="sm" icon={<Plus className="size-3.5" />} disabled={!category || busy} onClick={create}>作为新物料</Button>
        </div>
        {showGrid && (
          <div className="mt-3">
            <ChipGroup required value={category} onChange={(v) => { setPicked(v); setEditing(false); }}
              options={(meta?.categories ?? []).map((c) => ({ value: c.code, label: c.name, hint: c.definition, icon: <CategoryGlyph code={c.code} size="xs" /> }))} />
          </div>
        )}
      </div>
    </Card>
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
