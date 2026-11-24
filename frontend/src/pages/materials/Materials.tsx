import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ExternalLink, Inbox, Package, Plus, Search } from "lucide-react";
import { api } from "@/lib/api";
import { useDebounced, useMeta } from "@/lib/hooks";
import type { MaterialSummary, Page as PageData } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Checkbox, Empty, Input, Pagination, Select, Skeleton, Tip } from "@/ui/core";
import { PoseBadge, PurchaseBadge } from "@/ui/status";
import { NewMaterialDialog } from "./NewMaterialDialog";

export function MaterialsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { data: meta } = useMeta();
  const get = (k: string) => params.get(k) ?? "";
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    if (!("page" in patch)) next.delete("page");
    setParams(next, { replace: true });
  };
  const [q, setQ] = useState(get("q"));
  const query = useDebounced(q.trim());
  useEffect(() => { if (get("q") !== query) set({ q: query || null }); }, [query]); // eslint-disable-line
  const [creating, setCreating] = useState(false);
  const filters = { q: query, category: get("category"), structure: get("structure"), purchase: get("purchase"), pose: get("pose"),
    manager: get("manager") || undefined, archived: get("archived") === "1", sort: get("sort") || "code", page: Number(get("page") || 1), page_size: 50 };
  const { data, isLoading } = useQuery({ queryKey: ["materials", filters], placeholderData: keepPreviousData,
    queryFn: () => api.get<PageData<MaterialSummary>>("/api/materials", filters) });
  const { data: managers } = useQuery({ queryKey: ["materials", "managers"], queryFn: () => api.get<string[]>("/api/materials/managers") });
  const { data: drafts } = useQuery({ queryKey: ["materials", "drafts"], queryFn: () => api.get<unknown[]>("/api/materials/drafts") });

  return (
    <>
      <PageHeader title="物料" subtitle="同一款物料只保留一条，可挂多个购买链接；类别固定为 12 类。"
        actions={<>
          <Button icon={<Inbox className="size-4" />} onClick={() => navigate("/materials/inbox")}>
            待处理{drafts?.length ? <Badge tone="amber" className="ml-0.5">{drafts.length}</Badge> : null}
          </Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>新建物料</Button>
        </>} />
      <Page className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名称、编号、别名、规格…" className="pl-9" />
          </div>
          <Select value={get("category")} onChange={(e) => set({ category: e.target.value || null })} className="w-36">
            <option value="">全部类别</option>{meta?.categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </Select>
          <Select value={get("structure")} onChange={(e) => set({ structure: e.target.value || null })} className="w-32">
            <option value="">全部结构</option>{meta?.structures.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </Select>
          <Select value={get("purchase")} onChange={(e) => set({ purchase: e.target.value || null })} className="w-32">
            <option value="">采购状态</option><option value="pending">待采购</option><option value="partial">部分到货</option>
            <option value="covered">已备齐</option><option value="reuse">复用已有</option><option value="unsuitable">不适用</option><option value="none">无需求</option>
          </Select>
          <Select value={get("pose")} onChange={(e) => set({ pose: e.target.value || null })} className="w-28">
            <option value="">pose</option><option value="yes">需要</option><option value="no">不需要</option><option value="unset">未设置</option>
          </Select>
          <Select value={get("manager")} onChange={(e) => set({ manager: e.target.value || null })} className="w-28">
            <option value="">管理人</option>{managers?.map((m) => <option key={m} value={m}>{m}</option>)}
          </Select>
          <div className="ml-auto flex items-center gap-2">
            <Checkbox checked={get("archived") === "1"} onChange={(v) => set({ archived: v ? "1" : null })} label={<span className="text-[13px] text-ink-2">已归档</span>} />
            <Select value={get("sort") || "code"} onChange={(e) => set({ sort: e.target.value })} className="w-28">
              <option value="code">最新建档</option><option value="name">名称</option><option value="updated">最近更新</option>
            </Select>
          </div>
        </div>
        <div className="card overflow-hidden">
          <table className="w-full table-fixed text-left">
            <thead><tr className="border-b border-line bg-[#f8f6ef] text-[12px] text-ink-3">
              <th className="py-2.5 pl-4 font-medium">物料</th><th className="w-32 font-medium">类别 / 结构</th>
              <th className="w-28 font-medium">pose</th><th className="w-28 font-medium">采购</th>
              <th className="w-16 text-right font-medium">任务</th><th className="w-24 pl-6 font-medium">管理人</th><th className="w-10" />
            </tr></thead>
            <tbody>
              {isLoading && Array.from({ length: 10 }, (_, i) => <tr key={i}><td colSpan={7} className="px-4 py-2"><Skeleton className="h-10" /></td></tr>)}
              {data?.items.map((m) => (
                <tr key={m.id} onClick={() => navigate(`/materials/${m.id}`)} className="group cursor-pointer border-b border-line/70 last:border-0 hover:bg-[#f8f6ef]">
                  <td className="py-2 pl-4">
                    <div className="flex items-center gap-3">
                      {m.photo ? <img src={m.photo} alt="" loading="lazy" className="size-10 shrink-0 rounded-lg object-cover ring-1 ring-line" />
                        : <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sunken text-ink-3"><Package className="size-4" /></span>}
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium group-hover:text-accent-ink">{m.name}
                          {m.unsuitable && <Badge tone="rose" className="ml-2">不适用</Badge>}</div>
                        <div className="truncate text-[12px] text-ink-3"><span className="font-mono">{m.code}</span>{m.spec ? ` · ${m.spec}` : ""}{m.memo ? ` · ${m.memo}` : ""}</div>
                      </div>
                    </div>
                  </td>
                  <td className="text-[12.5px]"><div className="text-ink-2">{m.category_label}</div><div className="text-ink-3">{m.structure_label}</div></td>
                  <td><PoseBadge value={m.requires_pose} /></td>
                  <td><PurchaseBadge status={m.purchase.status} /></td>
                  <td className="num text-right text-[13px] text-ink-2">{m.task_count}</td>
                  <td className="pl-6 text-[12.5px] text-ink-2">{m.manager || <span className="text-ink-3">—</span>}</td>
                  <td className="pr-3">{m.link && <Tip text={m.link}><a href={m.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
                    className="grid size-7 place-items-center rounded-md text-ink-3 hover:bg-sunken hover:text-accent"><ExternalLink className="size-3.5" /></a></Tip>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.items.length === 0 && <Empty icon={<Package className="size-5" />} title="没有找到物料"
            action={<Button size="sm" onClick={() => setCreating(true)}>新建物料</Button>} />}
        </div>
        {data && <Pagination page={data.page} pageSize={data.page_size} total={data.total} onChange={(p) => set({ page: String(p) })} />}
      </Page>
      <NewMaterialDialog open={creating} onOpenChange={setCreating} onPicked={(m) => navigate(`/materials/${m.id}`)} />
    </>
  );
}
