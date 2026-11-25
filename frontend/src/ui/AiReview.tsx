import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RefreshCw, Sparkles } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import type { AiReview } from "@/lib/types";
import { Badge, Button, cx, Stars, type Tone } from "./core";

/** Reset difficulty between the 5 takes of a task. */
const RESET: Record<NonNullable<AiReview["reset_difficulty"]>, { label: string; tone: Tone }> = {
  easy: { label: "易", tone: "emerald" },
  medium: { label: "中", tone: "amber" },
  hard: { label: "难", tone: "rose" },
};

/** Advisory model pre-review. Shown to help reviewers; it never approves, rejects or publishes anything. */
export function AiReviewPanel({ taskId, value, onUse, className }: {
  taskId: string; value: AiReview | null | undefined; onUse?: (r: AiReview) => void; className?: string;
}) {
  const client = useQueryClient();
  const [current, setCurrent] = useState(value ?? null);
  useEffect(() => setCurrent(value ?? null), [value]);
  const run = useMutation({
    mutationFn: () => api.post<AiReview>(`/api/tasks/${taskId}/ai-review`),
    onSuccess: (r) => { setCurrent(r); client.invalidateQueries({ queryKey: ["task", taskId] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className={cx("rounded-2xl border border-violet-200 bg-violet-50/50 px-4 py-3.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-violet-900">
          <Sparkles className="size-3.5" />AI 预审<span className="font-normal text-violet-700/80">· 仅供参考</span>
        </div>
        <Button size="sm" variant="ghost" icon={<RefreshCw className={cx("size-3.5", run.isPending && "animate-spin")} />}
          disabled={run.isPending} onClick={() => run.mutate()}>{current ? "重新预审" : "运行预审"}</Button>
      </div>
      {run.isPending && !current && <div className="mt-2 text-[12.5px] text-ink-3">模型正在阅读任务…</div>}
      {current ? (
        <div className={cx("mt-2 space-y-2", run.isPending && "opacity-50")}>
          <div className="flex flex-wrap items-center gap-2">
            <Stars value={current.score} size={15} />
            <span className="num text-[13px] font-semibold">{current.score} 分</span>
            <Badge tone={current.decision === "approve" ? "accent" : "rose"}>{current.decision === "approve" ? "建议通过" : "建议退回"}</Badge>
            {current.reset_difficulty && <Badge tone={RESET[current.reset_difficulty].tone}>复原{RESET[current.reset_difficulty].label}</Badge>}
            {current.duplicate_of && <Badge tone="amber">疑似重复 {current.duplicate_of}</Badge>}
          </div>
          <p className="text-[13px] leading-relaxed text-ink-2">{current.comment}</p>
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-3">
            <span>{relativeTime(current.at)}</span>
            {current.stale && <span className="text-amber-700">任务内容已修改，这条预审针对旧版本</span>}
            {onUse && <button type="button" onClick={() => onUse(current)} className="ml-auto font-medium text-violet-700 hover:underline">
              填入评分和意见</button>}
          </div>
        </div>
      ) : !run.isPending && (
        <p className="mt-1.5 text-[12.5px] text-ink-3">还没有预审。提交审核后会自动预审，也可以手动运行。</p>
      )}
    </div>
  );
}
