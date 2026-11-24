import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Check, Clock3, Coffee, ExternalLink, Pause, RefreshCw, X } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { qty } from "@/lib/format";
import { useAccount, useMeta } from "@/lib/hooks";
import type { TaskMaterialLine } from "@/lib/types";
import { Badge, Button, cx, Empty, Kbd, Spinner, Stars, Textarea } from "@/ui/core";
import { useConfirm } from "@/ui/overlay";
import { PurchaseBadge } from "@/ui/status";
import type { ReviewItem } from "./ReviewQueue";
import { AiReviewPanel } from "@/ui/AiReview";
import type { AiReview } from "@/lib/types";

interface ReviewFull extends ReviewItem {
  snapshot: { code: string; name_zh: string; name_en: string; notes: string; submitter: string;
    area: { name: string } | null; scene: { name: string } | null;
    steps: { text_zh: string; text_en: string; member_code?: string }[]; materials: TaskMaterialLine[];
    members: { id: string; code: string; name_zh: string }[] };
  pose_current: Record<string, boolean | null>;
  ai_review: AiReview | null;
}

function useCountdown(until: string | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);
  if (!until) return null;
  const left = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  return { left, text: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` };
}

export function ReviewSessionPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const confirm = useConfirm();
  const { data: account, isLoading: accountLoading } = useAccount();
  const { data: meta } = useMeta();
  const submitter = params.get("submitter") || undefined;
  const [review, setReview] = useState<ReviewFull | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "empty" | "lost">("loading");
  const [poses, setPoses] = useState<Record<string, boolean>>({});
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState(0);
  const skip = useRef<string[]>([]);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const { data: stats } = useQuery({ queryKey: ["review-stats"], queryFn: () => api.get<Record<string, number>>("/api/reviews/stats") });
  const countdown = useCountdown(review?.claim?.expires_at);

  const load = useCallback(async (id?: string | null) => {
    setState("loading");
    try {
      const r = id ? await api.post<{ review: ReviewFull }>(`/api/reviews/${id}/claim`)
        : await api.post<{ review: ReviewFull | null }>("/api/reviews/next", { submitter, skip: skip.current });
      if (!r.review) { setReview(null); setState("empty"); return; }
      setReview(r.review);
      // Prefill only what the catalogue already knows; unknown materials need an explicit choice.
      setPoses(Object.fromEntries(r.review.snapshot.materials
        .map((m) => [m.material_id, r.review!.pose_current[m.material_id] ?? m.requires_pose] as const)
        .filter(([, v]) => v !== null && v !== undefined)) as Record<string, boolean>);
      // Start from the AI pre-review (when it matches this version); the reviewer edits or overrides it.
      const ai = r.review.ai_review && !r.review.ai_review.stale ? r.review.ai_review : null;
      setScore(ai?.score ?? null);
      setComment(ai?.comment ?? "");
      setState("ready");
    } catch (e) {
      toast.error(errorMessage(e));
      setState("lost");
    }
  }, [submitter]);

  useEffect(() => { if (account) load(params.get("id")); }, [account]); // eslint-disable-line
  useEffect(() => () => { if (review) navigator.sendBeacon?.(`/api/reviews/${review.id}/release`); }, [review]);

  const decide = useMutation({
    mutationFn: ({ decision, override }: { decision: "approve" | "reject" | "hold"; override?: boolean }) =>
      api.post(`/api/reviews/${review!.id}/decision`, { decision, score: decision === "approve" ? score : null, comment, poses,
        confirm_pose_override: override }),
    onSuccess: (_, { decision }) => {
      toast.success(decision === "approve" ? `已通过 ${review!.task_code}` : decision === "reject" ? `已退回 ${review!.task_code}` : `已设为待定 ${review!.task_code}`);
      skip.current.push(review!.id);
      setDone((d) => d + 1);
      client.invalidateQueries({ queryKey: ["review-stats"] });
      load();
    },
    onError: async (e, vars) => {
      if (e instanceof ApiError && e.code === "pose_conflict") {
        const conflicts = (e.details.conflicts as { name: string; current: boolean; chosen: boolean }[]) ?? [];
        const r = await confirm({ title: "pose 设置与物料库不一致", confirmText: "覆盖并提交",
          body: <div className="space-y-1.5"><p>以下物料在物料库中已有不同的设置，确认后将以本次选择覆盖：</p>
            {conflicts.map((c) => <div key={c.name} className="rounded-lg bg-sunken px-3 py-1.5 text-[12.5px]">{c.name}：{c.current ? "需要" : "不需要"} → <b>{c.chosen ? "需要" : "不需要"}</b></div>)}</div> });
        if (r.ok) decide.mutate({ ...vars, override: true });
      } else if (e instanceof ApiError && (e.code === "claim_required" || e.code === "version_conflict")) {
        toast.error(e.message);
        setState("lost");
      } else toast.error(errorMessage(e));
    },
  });

  const submit = useCallback((decision: "approve" | "reject" | "hold") => {
    if (decision === "reject" && !comment.trim()) { toast.error("退回时请填写原因"); commentRef.current?.focus(); return; }
    const unset = (review?.snapshot.materials ?? []).filter((m) => poses[m.material_id] === undefined).length;
    if (decision === "approve" && unset) { toast.error(`还有 ${unset} 个物料没有选择是否需要 pose`); return; }
    decide.mutate({ decision });
  }, [comment, decide, poses, review]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
      if (state !== "ready" || decide.isPending) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submit("approve"); return; }
      if (typing) return;
      if (e.key === "a") submit("approve");
      if (e.key === "r") submit("reject");
      if (e.key === "h") submit("hold");
      if (/^[1-5]$/.test(e.key)) setScore(Number(e.key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, submit, decide.isPending]);

  if (!accountLoading && !account) {
    return <Empty title="请先登录审核员账号" action={<Button onClick={() => navigate("/review")}>返回审核</Button>} />;
  }
  const snap = review?.snapshot;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center gap-4 border-b border-line px-6 py-3">
        <Button variant="ghost" size="sm" icon={<ArrowLeft className="size-4" />} onClick={() => navigate("/review")}>结束审核</Button>
        <div className="h-5 w-px bg-line" />
        <div className="flex items-center gap-4 text-[12.5px] text-ink-3">
          <span>本轮已处理 <b className="num text-ink">{done}</b></span>
          <span>队列剩余 <b className="num text-ink">{stats?.pending ?? "–"}</b></span>
          {submitter && <Badge>提交者：{submitter}</Badge>}
        </div>
        <div className="ml-auto flex items-center gap-3">
          {countdown && state === "ready" && (
            <span className={cx("num flex items-center gap-1.5 text-[12.5px]", countdown.left < 300 ? "text-rose-600" : "text-ink-3")}>
              <Clock3 className="size-3.5" />领取剩余 {countdown.text}
            </span>
          )}
          <span className="hidden items-center gap-1.5 text-[12px] text-ink-3 lg:flex"><Kbd>A</Kbd>通过 <Kbd>R</Kbd>退回 <Kbd>H</Kbd>待定 <Kbd>1-5</Kbd>评分</span>
        </div>
      </header>

      {state === "loading" && <div className="grid flex-1 place-items-center"><Spinner className="size-6" /></div>}
      {state === "empty" && (
        <div className="grid flex-1 place-items-center">
          <Empty icon={<Coffee className="size-5" />} title="队列已清空" action={<Button onClick={() => navigate("/review")}>返回审核列表</Button>}>
            本轮共处理 {done} 项。新提交的任务会进入队列。
          </Empty>
        </div>
      )}
      {state === "lost" && (
        <div className="grid flex-1 place-items-center">
          <Empty icon={<RefreshCw className="size-5" />} title="这条审核已失效" action={<Button variant="primary" onClick={() => load()}>领取下一条</Button>}>
            可能是领取已过期、任务在审核期间被修改，或已被他人处理。
          </Empty>
        </div>
      )}

      {state === "ready" && snap && review && (<>
        <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_440px]">
          <section className="scroll-thin min-h-0 overflow-y-auto px-8 py-6">
            <div className="mx-auto max-w-3xl">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
                <span className="font-mono">{snap.code}</span>·<span>{snap.area?.name}{snap.scene ? ` / ${snap.scene.name}` : ""}</span>
                ·<span>提交者 {snap.submitter || "—"}</span>
                {review.status === "on_hold" && <Badge tone="violet">待定中</Badge>}
                <Link to={`/tasks/${review.task_id}`} target="_blank" className="inline-flex items-center gap-1 hover:text-accent">任务详情<ExternalLink className="size-3" /></Link>
              </div>
              <h1 className="mt-2 text-[24px] leading-snug font-semibold tracking-tight">{snap.name_zh}</h1>
              {snap.name_en && <p className="mt-1 text-[14.5px] text-ink-3">{snap.name_en}</p>}
              {snap.notes && <p className="mt-3 rounded-xl bg-sunken px-4 py-2.5 text-[13px] whitespace-pre-wrap text-ink-2">{snap.notes}</p>}
              <ol className="mt-6 space-y-1">
                {snap.steps.map((s, i) => (
                  <li key={i}>
                    {s.member_code && (i === 0 || snap.steps[i - 1].member_code !== s.member_code) && (
                      <div className="mt-4 mb-1 text-[12px] font-semibold tracking-wide text-ink-3">{s.member_code} · {snap.members.find((m) => m.code === s.member_code)?.name_zh}</div>
                    )}
                    <div className="flex gap-4 rounded-xl px-3 py-3 hover:bg-[#f8f6ef]">
                      <span className="num mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-[13px] font-semibold text-accent-ink">{i + 1}</span>
                      <div className="grid flex-1 gap-1 md:grid-cols-2 md:gap-6">
                        <p className="text-[15px] leading-relaxed">{s.text_zh}</p>
                        <p className="text-[14px] leading-relaxed text-ink-3">{s.text_en || <span className="italic">（无英文）</span>}</p>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </section>
          <aside className="scroll-thin min-h-0 overflow-y-auto border-l border-line bg-[#f8f6ef] px-5 py-6">
            {review.kind === "single" && (
              <AiReviewPanel key={review.id} taskId={review.task_id} value={review.ai_review} className="mb-5 bg-surface"
                onUse={(r) => { setScore(r.score); setComment(r.comment); commentRef.current?.focus(); }} />
            )}
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[13px] font-semibold text-ink-2">物料 · 是否需要估计 pose</h2>
              <span className="text-[12px] text-ink-3">{snap.materials.filter((m) => poses[m.material_id] === undefined).length
                ? <span className="text-amber-700">{snap.materials.filter((m) => poses[m.material_id] === undefined).length} 个待选择</span>
                : `${snap.materials.length} 种`}</span>
            </div>
            <div className="space-y-2">
              {snap.materials.map((m) => {
                const current = review.pose_current[m.material_id];
                const chosen = poses[m.material_id];
                return (
                  <div key={m.material_id} className={cx("rounded-xl border bg-surface p-3", chosen === undefined ? "border-amber-300" : "border-line")}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link to={`/materials/${m.material_id}`} target="_blank" className="block truncate text-[13.5px] font-medium hover:text-accent">{m.name}</Link>
                        <div className="truncate text-[12px] text-ink-3">{m.code} · {qty(m.quantity)} {m.unit} · {meta?.structures.find((s) => s.code === m.structure)?.name}</div>
                      </div>
                      {m.reuse ? <Badge tone="accent">复用</Badge> : <PurchaseBadge status={m.purchase_status} />}
                    </div>
                    <div className="mt-2.5 flex items-center gap-2">
                      <div className="inline-flex rounded-lg bg-sunken p-0.5">
                        {[true, false].map((value) => (
                          <button key={String(value)} type="button" onClick={() => setPoses({ ...poses, [m.material_id]: value })}
                            className={cx("h-7 rounded-md px-3 text-[12.5px] font-medium transition-all",
                              chosen === value ? (value ? "bg-violet-600 text-white shadow-sm" : "bg-surface text-ink shadow-sm") : "text-ink-3 hover:text-ink")}>
                            {value ? "需要 pose" : "不需要"}
                          </button>
                        ))}
                      </div>
                      {current !== null && current !== undefined && current !== chosen && (
                        <span className="text-[11.5px] text-amber-700">物料库为“{current ? "需要" : "不需要"}”</span>
                      )}
                    </div>
                  </div>
                );
              })}
              {snap.materials.length === 0 && <div className="py-8 text-center text-[13px] text-ink-3">没有物料</div>}
            </div>
          </aside>
        </div>
        <footer className="border-t border-line bg-surface px-6 py-3.5 shadow-[0_-4px_16px_rgb(0_0_0/0.03)]">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2.5">
              <span className="text-[12.5px] text-ink-3">评分</span>
              <Stars value={score} onChange={setScore} size={20} />
              {review.ai_review && !review.ai_review.stale && score === review.ai_review.score && comment === review.ai_review.comment && (
                <span className="text-[11.5px] text-violet-700">已按 AI 预审预填</span>
              )}
            </div>
            <Textarea ref={commentRef} rows={1} value={comment} onChange={(e) => setComment(e.target.value)}
              placeholder="审核意见（退回时必填）" className="min-h-9 flex-1 resize-none py-1.5" />
            <Button variant="danger" icon={<X className="size-4" />} loading={decide.isPending && decide.variables?.decision === "reject"} onClick={() => submit("reject")}>退回</Button>
            <Button icon={<Pause className="size-4" />} loading={decide.isPending && decide.variables?.decision === "hold"} onClick={() => submit("hold")}>待定</Button>
            <Button variant="primary" size="lg" icon={<Check className="size-4" />} loading={decide.isPending && decide.variables?.decision === "approve"} onClick={() => submit("approve")}>通过</Button>
          </div>
        </footer>
      </>)}
    </div>
  );
}
