import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, Copy, Inbox, PackageSearch } from "lucide-react";
import { api } from "@/lib/api";
import { useIdentity } from "@/lib/hooks";
import type { Area, TaskStatus } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Card, cx, Meter, SectionTitle, Skeleton, Stat } from "@/ui/core";
import { PlaceGlyph } from "@/ui/glyphs";

interface Dashboard {
  tasks: Record<TaskStatus, number>;
  reviews: { pending: number; on_hold: number };
  collection: { published: number; claimed: number; done: number; ready: number; blocked: number };
  purchasing: Record<string, number> & { outstanding_units: number };
  materials: number;
  material_drafts: number;
  areas: Area[];
}

function greeting() {
  const h = new Date().getHours();
  return h < 6 ? "夜深了" : h < 11 ? "早上好" : h < 14 ? "中午好" : h < 18 ? "下午好" : "晚上好";
}

export function DashboardPage() {
  const navigate = useNavigate();
  const identity = useIdentity();
  const { data } = useQuery({ queryKey: ["dashboard"], queryFn: () => api.get<Dashboard>("/api/dashboard") });
  const { data: dupes } = useQuery({ queryKey: ["materials", "duplicates"], queryFn: () => api.get<unknown[]>("/api/materials/duplicates") });

  const t = data?.tasks;
  const pendingMaterials = (data?.purchasing.pending ?? 0) + (data?.purchasing.partial ?? 0);

  return (
    <>
      <PageHeader title={`${greeting()}${identity ? "，" + identity : ""}`}
        subtitle={new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" }).format(new Date())} />
      <Page className="space-y-8">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {data ? <>
            <Stat label="待审核" value={data.reviews.pending} tone="amber" onClick={() => navigate("/review")}
              hint={data.reviews.on_hold ? `另有 ${data.reviews.on_hold} 项待定` : "审核队列"} />
            <Stat label="待发布" value={t!.approved} tone="sky" onClick={() => navigate("/tasks?status=approved")}
              hint="已通过，等待正式发布" />
            <Stat label="已发布" value={t!.published} tone="emerald" onClick={() => navigate("/tasks?status=published")}
              hint={`可领取 ${data.collection.ready} · 已领取 ${data.collection.claimed} · 已完成 ${data.collection.done}`} />
            <Stat label="待采购物料" value={pendingMaterials} tone={pendingMaterials ? "amber" : "emerald"}
              onClick={() => navigate("/purchasing")} hint={`共缺 ${data.purchasing.outstanding_units} 件`} />
          </> : Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[92px] rounded-[14px]" />)}
        </div>

        {t && data && (
          <section className="space-y-3">
            <SectionTitle>任务流转</SectionTitle>
            <Card className="overflow-x-auto px-2 py-4">
              <div className="flex min-w-[720px] items-stretch">
                {([
                  ["草稿", t.draft, "draft", "bg-ink-3"],
                  ["待审核", t.in_review + t.on_hold, "in_review", "bg-amber-500"],
                  ["待发布", t.approved, "approved", "bg-sky-500"],
                  ["已发布", t.published, "published", "bg-emerald-500"],
                  ["已领取", data.collection.claimed, "claimed", "bg-accent"],
                  ["已完成", data.collection.done, "done", "bg-emerald-700"],
                ] as const).map(([label, value, key, dot], i, all) => (
                  <div key={key} className="flex flex-1 items-center">
                    <button onClick={() => navigate(key === "claimed" || key === "done" ? `/tasks?status=published&collection=${key}` : `/tasks?status=${key}`)}
                      className="group flex flex-1 flex-col items-center gap-1 rounded-xl px-2 py-2 transition-colors hover:bg-sunken">
                      <span className="flex items-center gap-1.5 text-[12.5px] text-ink-3"><span className={cx("size-1.5 rounded-full", dot)} />{label}</span>
                      <span className="num text-[22px] font-semibold tracking-tight">{value}</span>
                    </button>
                    {i < all.length - 1 && <ChevronRight className="size-4 shrink-0 text-line-strong" />}
                  </div>
                ))}
              </div>
              {t.rejected > 0 && (
                <button onClick={() => navigate("/tasks?status=rejected")}
                  className="mx-3 mt-2 flex items-center gap-1.5 text-[12.5px] text-ink-3 hover:text-rose-700">
                  <span className="size-1.5 rounded-full bg-rose-500" />另有 <span className="num font-medium">{t.rejected}</span> 项已退回，等待修改
                </button>
              )}
            </Card>
          </section>
        )}

        <div className="grid gap-8 xl:grid-cols-[1fr_320px]">
          <section className="space-y-3">
            <SectionTitle extra={<button onClick={() => navigate("/areas")} className="flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink">全部场景 <ArrowRight className="size-3.5" /></button>}>
              场景区
            </SectionTitle>
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {data?.areas.map((area) => <AreaCard key={area.id} area={area} onClick={() => navigate(`/areas/${area.id}`)} />)
                ?? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[118px] rounded-[14px]" />)}
            </div>
          </section>
          <section className="space-y-3">
            <SectionTitle>需要处理</SectionTitle>
            <Card className="divide-y divide-line">
              <TodoRow icon={<Inbox className="size-4" />} label="新提交待确认的物料" value={data?.material_drafts}
                hint="提交时疑似与已有物料重复" onClick={() => navigate("/materials/inbox")} />
              <TodoRow icon={<Copy className="size-4" />} label="已登记·疑似重复" value={dupes?.length}
                hint="名称高度相似，尚未人工确认" onClick={() => navigate("/materials/inbox?tab=duplicates")} />
              <TodoRow icon={<PackageSearch className="size-4" />} label="物料未齐的已发布任务" value={data?.collection.blocked}
                hint="发布后需物料备齐才能领取" onClick={() => navigate("/tasks?status=published&collection=blocked")} />
            </Card>
          </section>
        </div>
      </Page>
    </>
  );
}

function AreaCard({ area, onClick }: { area: Area; onClick: () => void }) {
  const s = area.stats;
  const total = s.total ?? 0;
  return (
    <button onClick={onClick} className="card group flex flex-col gap-3 p-4 text-left transition-all hover:-translate-y-px hover:border-line-strong hover:shadow-[var(--shadow-pop)]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <PlaceGlyph icon={area.icon} size="md" />
          <div className="min-w-0">
            <div className="truncate text-[14.5px] font-semibold">{area.name}</div>
            <div className="mt-0.5 text-[12px] text-ink-3">{area.scenes.length} 个场景 · <span className="num">{total}</span> 个任务</div>
          </div>
        </div>
        <ArrowRight className="size-4 text-line-strong transition-transform group-hover:translate-x-0.5 group-hover:text-ink-3" />
      </div>
      <Meter parts={[
        { value: s.published ?? 0, className: "bg-emerald-500", label: "已发布" },
        { value: s.approved ?? 0, className: "bg-sky-400", label: "待发布" },
        { value: (s.in_review ?? 0) + (s.on_hold ?? 0), className: "bg-amber-400", label: "审核中" },
        { value: s.rejected ?? 0, className: "bg-rose-300", label: "已退回" },
        { value: s.draft ?? 0, className: "bg-line-strong", label: "草稿" },
      ]} />
      <div className="flex items-center gap-3 text-[12px] text-ink-3">
        <span><span className="num font-medium text-emerald-700">{s.published ?? 0}</span> 已发布</span>
        <span><span className="num font-medium text-sky-700">{s.approved ?? 0}</span> 待发布</span>
        {(s.materials_outstanding ?? 0) > 0 && <span className="ml-auto text-amber-700"><span className="num font-medium">{s.materials_outstanding}</span> 种物料待采购</span>}
      </div>
    </button>
  );
}

function TodoRow({ icon, label, value, hint, onClick }: { icon: React.ReactNode; label: string; value?: number; hint: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[#f8f6ef]">
      <span className="grid size-8 place-items-center rounded-lg bg-sunken text-ink-2">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium">{label}</span>
        <span className="block text-[12px] text-ink-3">{hint}</span>
      </span>
      {value !== undefined && <span className={cx("num text-[15px] font-semibold", value ? "text-ink" : "text-ink-3")}>{value}</span>}
      <ChevronRight className="size-4 text-line-strong" />
    </button>
  );
}
