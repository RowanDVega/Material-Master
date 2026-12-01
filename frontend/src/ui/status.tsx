import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock3, Copy, Link2, Link2Off, Package } from "lucide-react";
import { Link } from "react-router";
import type { Collection, MaterialRef, PurchaseStatus, TaskLink, TaskStatus } from "@/lib/types";
import { Badge, Tip, type Tone } from "./core";

export const TASK_STATUS: Record<TaskStatus, { label: string; tone: Tone }> = {
  draft: { label: "草稿", tone: "neutral" },
  in_review: { label: "待审核", tone: "amber" },
  on_hold: { label: "待定", tone: "violet" },
  rejected: { label: "已退回", tone: "rose" },
  approved: { label: "待发布", tone: "sky" },
  published: { label: "已发布", tone: "emerald" },
};

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const s = TASK_STATUS[status];
  return <Badge tone={s.tone} dot>{s.label}</Badge>;
}

export const COLLECTION: Record<Collection, { label: string; tone: Tone }> = {
  none: { label: "—", tone: "neutral" },
  ready: { label: "可领取", tone: "accent" },
  blocked: { label: "物料未齐", tone: "amber" },
  claimed: { label: "已领取", tone: "sky" },
  done: { label: "已完成", tone: "emerald" },
};

export function CollectionBadge({ value, claimedBy }: { value: Collection; claimedBy?: string }) {
  if (value === "none") return <span className="text-ink-3">—</span>;
  const c = COLLECTION[value];
  return (
    <Tip text={claimedBy ? `领取人：${claimedBy}` : undefined}>
      <span><Badge tone={c.tone}>{c.label}</Badge></span>
    </Tip>
  );
}

export const PURCHASE: Record<PurchaseStatus, { label: string; tone: Tone }> = {
  none: { label: "无需求", tone: "neutral" },
  pending: { label: "待采购", tone: "amber" },
  partial: { label: "部分到货", tone: "sky" },
  ordering: { label: "采购中", tone: "violet" },
  covered: { label: "已备齐", tone: "emerald" },
  reuse: { label: "复用已有", tone: "accent" },
  unsuitable: { label: "不适用", tone: "rose" },
};

export function PurchaseBadge({ status }: { status: PurchaseStatus }) {
  const p = PURCHASE[status];
  const icon = status === "covered" || status === "reuse" ? <CheckCircle2 className="size-3" />
    : status === "pending" ? <Clock3 className="size-3" />
    : status === "unsuitable" ? <AlertTriangle className="size-3" /> : <Package className="size-3" />;
  return <Badge tone={p.tone}>{icon}{p.label}</Badge>;
}

/** A duplicate material: says which material it reuses; one click opens that material. */
export function DuplicateBadge({ of }: { of: MaterialRef }) {
  return (
    <Tip text={`与 ${of.code} ${of.name} 是同一款，已合并，采购和任务都记在 ${of.code} 上。点击查看`}>
      <Link to={`/materials/${of.id}`} onClick={(e) => e.stopPropagation()}
        className="inline-flex h-[22px] max-w-full items-center gap-1 rounded-full bg-accent-soft px-2 text-[12px] font-medium whitespace-nowrap text-accent-ink ring-1 ring-accent/25 ring-inset hover:bg-accent hover:text-white">
        <Copy className="size-3 shrink-0" />重复 · 复用 <span className="font-mono">{of.code}</span>
        <span className="truncate">{of.name}</span><ArrowUpRight className="size-3 shrink-0" />
      </Link>
    </Tip>
  );
}

/** Whether any task uses a material. */
export function TaskLinkBadge({ link }: { link: TaskLink }) {
  const tone: Tone = link.state === "published" ? "emerald" : link.state === "reuse" ? "sky" : link.state === "unpublished" ? "amber" : "neutral";
  const short = link.state === "published" ? `${link.tasks} 个已发布任务` : link.state === "reuse" ? "已发布·复用"
    : link.state === "unpublished" ? `仅未发布任务 ${link.tasks}` : "无关联任务";
  return <Tip text={link.label}><span><Badge tone={tone}>{link.state === "none" ? <Link2Off className="size-3" /> : <Link2 className="size-3" />}{short}</Badge></span></Tip>;
}

export function PoseBadge({ value }: { value: boolean | null }) {
  if (value === null) return <Badge>pose 未设置</Badge>;
  return value ? <Badge tone="violet">需估计 pose</Badge> : <Badge>无需 pose</Badge>;
}
