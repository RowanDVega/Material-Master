import { useState } from "react";
import { useNavigate } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ClipboardCheck, Lock, Play, Search } from "lucide-react";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { useAccount, useDebounced, usePlaceIcons, useStoredState } from "@/lib/hooks";
import { PlaceGlyph } from "@/ui/glyphs";
import type { AiReview, Page as PageData } from "@/lib/types";
import { AiReviewSummary } from "@/ui/AiReview";
import { Page, PageHeader } from "@/shell/Shell";
import { ReviewerDialog } from "@/shell/Identity";
import { Badge, Button, Card, cx, Empty, Input, Pagination, Segmented, Select, Skeleton, Stars, Stat } from "@/ui/core";

export interface ReviewItem {
  id: string; task_id: string; task_code: string; task_status: string; name_zh: string;
  area: { id: string; name: string } | null; scene: { id: string; name: string } | null;
  submitter: string; kind: string; status: string; submitted_at: string; decided_at: string | null; decided_by: string;
  score: number | null; comment: string; stale: boolean; step_count: number; material_count: number;
  claim: { by: string; mine: boolean; expires_at: string } | null;
  ai_review: AiReview | null;
}

export function ReviewQueuePage() {
  const placeIcon = usePlaceIcons();
  const navigate = useNavigate();
  const { data: account } = useAccount();
  const [login, setLogin] = useState(false);
  const [filters, setFilters] = useStoredState("review-filters", { status: "pending", submitter: "" });
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const query = useDebounced(q.trim());
  const { data: stats } = useQuery({ queryKey: ["review-stats"], queryFn: () => api.get<Record<string, number>>("/api/reviews/stats") });
  const { data: submitters } = useQuery({ queryKey: ["tasks", "submitters"], queryFn: () => api.get<string[]>("/api/tasks/submitters") });
  const { data, isLoading } = useQuery({
    queryKey: ["reviews", filters, query, page], placeholderData: keepPreviousData,
    queryFn: () => api.get<PageData<ReviewItem>>("/api/reviews", { status: filters.status, submitter: filters.submitter || undefined, q: query, page }),
  });
  const start = (reviewId?: string) => {
    if (!account) { setLogin(true); return; }
    const params = new URLSearchParams();
    if (reviewId) params.set("id", reviewId);
    if (filters.submitter) params.set("submitter", filters.submitter);
    navigate(`/review/session?${params}`);
  };

  return (
    <>
      <PageHeader title="审核" subtitle="领取后 1 小时内归你处理。通过时逐个确认物料是否需要 pose，评分可选。"
        actions={<Button variant="primary" size="lg" icon={account ? <Play className="size-4" /> : <Lock className="size-4" />} onClick={() => start()}
          disabled={!!account && !stats?.pending}>
          {account ? "开始连续审核" : "登录后开始审核"}
        </Button>} />
      <Page className="space-y-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="待审核" value={stats?.pending ?? "–"} tone="amber" onClick={() => setFilters({ ...filters, status: "pending" })} />
          <Stat label="待定" value={stats?.on_hold ?? "–"} tone="violet" onClick={() => setFilters({ ...filters, status: "on_hold" })} />
          <Stat label="已通过（任务）" value={stats?.approved ?? "–"} tone="emerald" />
          <Stat label="已退回（任务）" value={stats?.rejected ?? "–"} tone="rose" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented value={filters.status} onChange={(status) => { setFilters({ ...filters, status }); setPage(1); }}
            options={[{ value: "pending", label: "待审核" }, { value: "on_hold", label: "待定" }, { value: "decided", label: "已处理" }]} />
          <Select value={filters.submitter} onChange={(e) => { setFilters({ ...filters, submitter: e.target.value }); setPage(1); }} className="w-40">
            <option value="">全部提交者</option>
            {submitters?.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <div className="relative ml-auto w-60">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="任务名称或编号" className="pl-9" />
          </div>
        </div>
        <div className="flex justify-end empty:hidden">{data && <Pagination top page={data.page} pageSize={data.page_size} total={data.total} onChange={setPage} />}</div>
        <Card className="divide-y divide-line">
          {isLoading && Array.from({ length: 5 }, (_, i) => <div key={i} className="p-4"><Skeleton className="h-10" /></div>)}
          {data?.items.map((r) => (
            <div key={r.id} className="flex items-center gap-4 px-5 py-3.5">
              <div className="min-w-0 flex-1 cursor-pointer" onClick={() => navigate(`/tasks/${r.task_id}`)}>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11.5px] text-ink-3">{r.task_code}</span>
                  {r.kind === "combo" && <Badge tone="violet">组合</Badge>}
                  {r.stale && <Badge tone="amber">任务已修改</Badge>}
                </div>
                <div className="truncate font-medium hover:text-accent">{r.name_zh}</div>
                <div className="text-[12px] text-ink-3">
                  <PlaceGlyph icon={placeIcon(r.scene?.id ?? r.area?.id)} size="xs" className="mr-1.5 align-[-4px]" />{r.area?.name}{r.scene ? ` / ${r.scene.name}` : ""} · {r.submitter || "未知提交者"} · {r.step_count} 步 · {r.material_count} 种物料
                </div>
                {r.ai_review && (r.status === "pending" || r.status === "on_hold") && <AiReviewSummary value={r.ai_review} />}
                {r.comment && <div className={cx("mt-1 text-[12.5px]", r.status === "rejected" ? "text-rose-700" : "text-ink-2")}>{r.comment}</div>}
              </div>
              <div className="w-40 text-right text-[12px] text-ink-3">
                {r.decided_at ? <>
                  <div className="flex items-center justify-end gap-1.5">
                    <Badge tone={r.status === "approved" ? "emerald" : r.status === "rejected" ? "rose" : "neutral"}>
                      {r.status === "approved" ? "通过" : r.status === "rejected" ? "退回" : r.status === "superseded" ? "已更新" : r.status}
                    </Badge>
                  </div>
                  {r.score ? <div className="mt-1"><Stars value={r.score} size={11} /></div> : null}
                  <div className="mt-0.5">{r.decided_by} · {relativeTime(r.decided_at)}</div>
                </> : <>提交于 {relativeTime(r.submitted_at)}</>}
              </div>
              {(r.status === "pending" || r.status === "on_hold") && (
                r.claim && !r.claim.mine
                  ? <Badge tone="sky"><Lock className="size-3" />{r.claim.by} 审核中</Badge>
                  : <Button size="sm" variant={r.claim?.mine ? "primary" : "secondary"} onClick={() => start(r.id)}>{r.claim?.mine ? "继续审核" : "审核"}</Button>
              )}
            </div>
          ))}
          {data && data.items.length === 0 && (
            <Empty icon={<ClipboardCheck className="size-5" />} title={filters.status === "pending" ? "审核队列已清空" : "没有记录"}>
              {filters.status === "pending" ? "新提交的任务会自动出现在这里。" : undefined}
            </Empty>
          )}
        </Card>
        {data && <Pagination page={data.page} pageSize={data.page_size} total={data.total} onChange={setPage} />}
      </Page>
      <ReviewerDialog open={login} onOpenChange={setLogin} />
    </>
  );
}
