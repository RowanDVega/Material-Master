import { useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Archive, ArchiveRestore, ArrowLeft, Boxes, CheckCircle2, Copy, Film, MoreHorizontal, Pencil, Recycle,
  RotateCcw, Send, ShieldAlert, Star, Undo2, Upload, UserCheck, UserX, Zap } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { dateTimeText, qty, relativeTime } from "@/lib/format";
import { useAccount, useMeta, usePlaceIcons } from "@/lib/hooks";
import { AiReviewPanel } from "@/ui/AiReview";
import { CategoryGlyph, PlaceGlyph } from "@/ui/glyphs";
import type { TaskDetail } from "@/lib/types";
import { Badge, Button, Card, cx, Empty, IconButton, SectionTitle, Skeleton, Stars, Tip } from "@/ui/core";
import { Dialog, Menu, useConfirm } from "@/ui/overlay";
import { CollectionBadge, PoseBadge, PurchaseBadge, TaskStatusBadge } from "@/ui/status";

interface HistoryItem { type: "review" | "event"; at: string; kind?: string; actor?: string; status?: string; reviewer?: string;
  score?: number | null; comment?: string; data?: Record<string, unknown> }

const EVENT_TEXT: Record<string, string> = {
  created: "创建了任务", submitted: "提交审核", withdrawn: "撤回为草稿", approved: "审核通过", rejected: "审核退回",
  on_hold: "设为待定", published: "正式发布", unpublished: "撤回发布", edited_after_approval: "修改了已通过的任务",
  score_changed: "修改评分", rejected_after_approval: "改为退回", archived: "归档", restored: "恢复",
  claimed: "领取采集", released: "取消领取", completed: "标记采集完成", reopened: "重新打开采集",
  video_uploaded: "上传演示视频", left_combo: "移出组合",
};

export function TaskDetailPage() {
  const { taskId } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const confirm = useConfirm();
  const { data: account } = useAccount();
  const { data: meta } = useMeta();
  const placeIcon = usePlaceIcons();
  const { data: task, isLoading, error } = useQuery({ queryKey: ["task", taskId], queryFn: () => api.get<TaskDetail>(`/api/tasks/${taskId}`) });
  const { data: history } = useQuery({ queryKey: ["task", taskId, "history"], queryFn: () => api.get<HistoryItem[]>(`/api/tasks/${taskId}/history`) });
  const video = useRef<HTMLInputElement>(null);
  const [scoreOpen, setScoreOpen] = useState(false);
  const [score, setScore] = useState<number | null>(null);

  const act = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => client.invalidateQueries(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const run = (fn: () => Promise<unknown>, message: string) => act.mutate(fn, { onSuccess: () => toast.success(message) });

  if (isLoading) return <div className="space-y-4 p-8"><Skeleton className="h-8 w-80" /><Skeleton className="h-72" /></div>;
  if (error || !task) return <Empty title="任务不存在" action={<Button onClick={() => navigate("/tasks")}>返回任务列表</Button>} />;

  const v = { expected_version: task.version };
  const item = [{ task_id: task.id, expected_version: task.version }];
  const publish = (on: boolean) => run(() => api.post("/api/tasks/publication", { published: on, tasks: item }), on ? "已正式发布" : "已撤回发布");
  const STATUS_ZH: Record<string, string> = { draft: "草稿", in_review: "待审核", on_hold: "暂缓", rejected: "已退回", approved: "已通过" };
  // 一键发布: any status (draft, in review, rejected, archived...) goes straight to published once a person is happy with it.
  const canQuickPublish = task.status !== "published" && !task.combo && !(task.status === "approved" && !task.archived);
  const quickPublish = async () => {
    const r = await confirm({ title: `一键发布 ${task.code}？`, confirmText: "直接发布",
      body: `当前状态是「${STATUS_ZH[task.status] ?? task.status}」${task.archived ? "（已归档）" : ""}。发布后进入采集和采购，跳过审核；审核中的记录会撤回${task.kind === "combo" ? "，成员任务一并改为已通过" : ""}。` });
    if (r.ok) run(() => api.post("/api/tasks/publication", { published: true, force: true, tasks: item }), "已一键发布");
  };
  const editPath = task.kind === "combo" ? `/tasks/${task.id}/combo` : `/tasks/${task.id}/edit`;

  const primary: ReactNode = task.archived ? null
    : task.status === "approved" && !task.combo ? <Button variant="primary" icon={<Send className="size-4" />} onClick={() => publish(true)}>正式发布</Button>
    : task.status === "draft" || task.status === "rejected" ? <Button variant="primary" icon={<Pencil className="size-4" />} onClick={() => navigate(editPath)}>{task.status === "rejected" ? "修改并重新提交" : "继续编辑"}</Button>
    : task.collection === "ready" ? <Button variant="primary" icon={<UserCheck className="size-4" />} onClick={async () => {
      const r = await confirm({ title: "领取采集任务", reason: { label: "领取人", required: true, placeholder: "采集人员或设备" }, confirmText: "领取" });
      if (r.ok) run(() => api.post("/api/tasks/collection/claim", { claimer: r.reason, tasks: item }), `${r.reason} 已领取`);
    }}>领取采集</Button>
    : task.collection === "claimed" ? <Button variant="primary" icon={<CheckCircle2 className="size-4" />}
      onClick={() => run(() => api.post(`/api/tasks/${task.id}/collection/complete`, { done: true }), "已标记完成")}>标记采集完成</Button>
    : null;

  return (
    <div className="pb-16">
      <header className="border-b border-line/70 bg-canvas px-8 pt-5 pb-5">
        <button onClick={() => navigate(-1)} className="mb-3 inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink">
          <ArrowLeft className="size-3.5" />返回
        </button>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[12px] text-ink-3">{task.code}</span>
              <TaskStatusBadge status={task.status} />
              {task.kind === "combo" && <Badge tone="violet"><Boxes className="size-3" />组合任务 · {task.member_count} 个成员</Badge>}
              {task.combo && <Link to={`/tasks/${task.combo.id}`}><Badge tone="violet">属于组合 {task.combo.code}</Badge></Link>}
              {task.archived && <Badge><Archive className="size-3" />已归档</Badge>}
              {task.score !== null && <Stars value={task.score} />}
            </div>
            <h1 className="text-[22px] leading-snug font-semibold tracking-tight">{task.name_zh || "（未命名任务）"}</h1>
            {task.name_en && <p className="text-[14px] text-ink-3">{task.name_en}</p>}
          </div>
          <div className="flex items-center gap-2">
            {!task.archived && <Button icon={<Pencil className="size-4" />} onClick={() => navigate(editPath)}>编辑</Button>}
            {canQuickPublish && <Button variant={task.status === "rejected" || task.archived ? "primary" : undefined} icon={<Zap className="size-4" />} onClick={quickPublish}>一键发布</Button>}
            {primary}
            <Menu trigger={<Button variant="ghost" className="w-9 px-0" aria-label="更多"><MoreHorizontal className="size-4" /></Button>} items={[
              ...(task.status === "published" ? [{ label: "撤回发布", icon: <Undo2 />, onSelect: () => publish(false) }] : []),
              ...(task.status === "in_review" || task.status === "on_hold" ? [{ label: "撤回审核（改回草稿）", icon: <RotateCcw />,
                onSelect: () => run(() => api.post(`/api/tasks/${task.id}/withdraw`, v), "已撤回为草稿") }] : []),
              ...(task.collection === "claimed" || task.collection === "done" ? [{ label: "取消领取", icon: <UserX />,
                onSelect: () => run(() => api.post(`/api/tasks/${task.id}/collection/release`), "已取消领取") }] : []),
              ...(task.collection === "done" ? [{ label: "重新打开采集", icon: <RotateCcw />,
                onSelect: () => run(() => api.post(`/api/tasks/${task.id}/collection/complete`, { done: false }), "已重新打开") }] : []),
              ...((task.status === "approved" || task.status === "published") ? [
                { label: account ? "修改评分" : "修改评分（需审核员登录）", icon: <Star />, disabled: !account, onSelect: () => { setScore(task.score); setScoreOpen(true); } },
                { label: account ? "改为退回" : "改为退回（需审核员登录）", icon: <ShieldAlert />, danger: true, disabled: !account, onSelect: async () => {
                  const r = await confirm({ title: "将已通过的任务改为退回", danger: true, confirmText: "改为退回",
                    body: "任务会退出发布和采集，评分清除；原通过记录保留在历史中。", reason: { label: "退回原因", required: true } });
                  if (r.ok) run(() => api.post(`/api/tasks/${task.id}/verdict`, { ...v, reject_reason: r.reason }), "已改为退回");
                } },
              ] : []),
              ...(task.kind === "single" && !task.archived ? [{ label: "上传演示视频", icon: <Upload />, onSelect: () => video.current?.click() }] : []),
              { label: "复制任务 ID", icon: <Copy />, onSelect: () => { navigator.clipboard?.writeText(task.id); toast.success("已复制 " + task.id); } },
              "sep",
              task.archived
                ? { label: "恢复任务", icon: <ArchiveRestore />, onSelect: () => run(() => api.post(`/api/tasks/${task.id}/archive`, { ...v, archived: false }), "已恢复") }
                : { label: "归档任务", icon: <Archive />, danger: true, disabled: !!task.combo, onSelect: async () => {
                  const r = await confirm({ title: "归档任务？", body: "归档后不出现在列表和统计中，可随时恢复。已发布的任务会先撤回发布。", danger: true, confirmText: "归档" });
                  if (r.ok) run(() => api.post(`/api/tasks/${task.id}/archive`, { ...v, archived: true }), "已归档");
                } },
            ]} />
            <Dialog open={scoreOpen} onOpenChange={setScoreOpen} title="修改评分" width={380}
              footer={<Button variant="primary" onClick={() => { setScoreOpen(false); run(() => api.post(`/api/tasks/${task.id}/verdict`, { ...v, score }), "评分已更新"); }}>保存</Button>}>
              <div className="flex items-center gap-3 py-2"><Stars value={score} onChange={setScore} size={26} />
                <span className="text-[13px] text-ink-3">{score ? `${score} 分` : "未评分"}</span></div>
            </Dialog>
            <input ref={video} type="file" accept="video/*" className="hidden" onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const form = new FormData();
              form.append("file", file);
              const id = toast.loading(`正在上传 ${file.name}…`);
              api.post(`/api/tasks/${task.id}/video`, form).then(() => { toast.success("视频已上传", { id }); client.invalidateQueries(); })
                .catch((err) => toast.error(errorMessage(err), { id }));
              e.target.value = "";
            }} />
          </div>
        </div>
        {task.review_comment && (
          <div className={cx("mt-4 rounded-xl px-4 py-2.5 text-[13px]", task.status === "rejected" ? "bg-rose-50 text-rose-900" : "bg-sunken text-ink-2")}>
            <b>{task.status === "rejected" ? "退回原因" : "审核意见"}：</b>{task.review_comment}
          </div>
        )}
      </header>

      <div className="grid gap-6 px-8 pt-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          <section className="space-y-3">
            <SectionTitle>步骤 <span className="num text-ink-3">{task.steps.length}</span></SectionTitle>
            <Card className="divide-y divide-line">
              {task.steps.length === 0 && <div className="px-5 py-8 text-center text-[13px] text-ink-3">还没有步骤</div>}
              {task.steps.map((step, i) => {
                const header = step.member_code && (i === 0 || task.steps[i - 1].member_code !== step.member_code);
                const member = task.members.find((m) => m.id === step.member_id);
                return (
                  <div key={i}>
                    {header && member && (
                      <Link to={`/tasks/${member.id}`} className="flex items-center gap-2 bg-[#f8f6ef] px-5 py-2 text-[12.5px] font-medium text-ink-2 hover:text-accent">
                        <span className="font-mono text-ink-3">{member.code}</span>{member.name_zh}
                      </Link>
                    )}
                    <div className="flex gap-4 px-5 py-3.5">
                      <span className="num mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-sunken text-[12px] font-semibold text-ink-2">{i + 1}</span>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-[14px]">{step.text_zh}</p>
                        {step.text_en && <p className="text-[13px] text-ink-3">{step.text_en}</p>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </Card>
          </section>

          <section className="space-y-3">
            <SectionTitle>物料 <span className="num text-ink-3">{task.materials.length}</span></SectionTitle>
            <Card className="overflow-hidden">
              <table className="w-full table-fixed text-left text-[13px]">
                <thead><tr className="border-b border-line bg-[#f8f6ef] text-[12px] text-ink-3">
                  <th className="py-2 pl-5 font-medium">物料</th><th className="w-20 py-2 font-medium">数量</th>
                  <th className="w-28 py-2 font-medium">pose</th><th className="w-28 py-2 pr-5 font-medium">采购</th>
                </tr></thead>
                <tbody>
                  {task.materials.map((m) => (
                    <tr key={m.material_id + m.unit} className="border-b border-line/70 last:border-0">
                      <td className="py-2.5 pl-5"><div className="flex items-start gap-3"><CategoryGlyph code={m.category} size="md" className="mt-0.5" /><div className="min-w-0">
                        <Link to={`/materials/${m.material_id}`} className="font-medium hover:text-accent">{m.name}</Link>
                        <div className="text-[12px] text-ink-3">{m.code} · {meta?.categories.find((c) => c.code === m.category)?.name}{m.spec ? ` · ${m.spec}` : ""}</div>
                        {m.note && <div className="mt-0.5 text-[12px] text-accent-ink">{m.note}</div>}
                      </div></div></td>
                      <td className="num py-2.5">{qty(m.quantity)} {m.unit}</td>
                      <td className="py-2.5"><PoseBadge value={m.requires_pose} /></td>
                      <td className="py-2.5 pr-5">
                        {m.archived ? <Badge tone="rose">已归档</Badge> : m.reuse ? <Badge tone="accent"><Recycle className="size-3" />复用</Badge>
                          : <PurchaseBadge status={m.purchase_status} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {task.materials.length === 0 && <div className="px-5 py-8 text-center text-[13px] text-ink-3">没有关联物料</div>}
            </Card>
          </section>

          {task.kind === "combo" && (
            <section className="space-y-3">
              <SectionTitle>组合成员</SectionTitle>
              <Card className="divide-y divide-line">
                {task.members.map((m, i) => (
                  <Link key={m.id} to={`/tasks/${m.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-[#f8f6ef]">
                    <span className="num text-[12px] text-ink-3">{i + 1}</span>
                    <span className="font-mono text-[12px] text-ink-3">{m.code}</span>
                    <span className="min-w-0 flex-1 truncate font-medium">{m.name_zh}</span>
                    <TaskStatusBadge status={m.status} />
                  </Link>
                ))}
              </Card>
            </section>
          )}

          {task.notes && (
            <section className="space-y-3">
              <SectionTitle>备注</SectionTitle>
              <Card className="px-5 py-4 text-[13.5px] whitespace-pre-wrap text-ink-2">{task.notes}</Card>
            </section>
          )}
        </div>

        <aside className="space-y-4">
          {task.kind === "single" && <AiReviewPanel taskId={task.id} value={task.ai_review} />}
          <Card className="divide-y divide-line text-[13px]">
            <Info label="场景"><span className="inline-flex items-center gap-2"><PlaceGlyph icon={placeIcon(task.scene?.id ?? task.area?.id)} size="sm" /><span>{task.area?.name}{task.scene && <span className="text-ink-3"> / {task.scene.name}</span>}</span></span></Info>
            <Info label="提交者">{task.submitter || "—"}</Info>
            <Info label="采集"><CollectionBadge value={task.collection} claimedBy={task.claimed_by} />
              {task.claimed_by && <span className="ml-2 text-ink-3">{task.claimed_by}</span>}</Info>
            <Info label="内容版本"><span className="num">v{task.content_version}</span></Info>
            <Info label="创建">{dateTimeText(task.created_at)}</Info>
            <Info label="更新">{relativeTime(task.updated_at)}</Info>
            <Info label="任务 ID">
              <Tip text="点击复制"><button className="truncate font-mono text-[11.5px] text-ink-3 hover:text-ink"
                onClick={() => { navigator.clipboard?.writeText(task.id); toast.success("已复制"); }}>{task.id}</button></Tip>
            </Info>
          </Card>

          {task.issues.length > 0 && (
            <Card className="space-y-2 border-amber-200 bg-amber-50/60 px-4 py-3">
              <div className="text-[12.5px] font-semibold text-amber-900">采集前需要处理</div>
              {task.issues.map((i) => (
                <Link key={i.material_id} to={`/materials/${i.material_id}`}
                  className={cx("block text-[12.5px] hover:underline", i.level === "error" ? "text-rose-700" : "text-amber-800")}>{i.text}</Link>
              ))}
            </Card>
          )}

          {(task.video || task.video_path) && (
            <Card className="overflow-hidden">
              {task.video ? <video controls preload="metadata" src={task.video.url} className="aspect-video w-full bg-black" />
                : <div className="flex items-center gap-2 px-4 py-3 text-[12.5px] text-ink-3"><Film className="size-4" />{task.video_path}</div>}
            </Card>
          )}

          <section className="space-y-2">
            <SectionTitle>历史</SectionTitle>
            <ol className="relative space-y-3 border-l border-line pl-4">
              {history?.slice(0, 30).map((h, i) => (
                <li key={i} className="relative">
                  <span className={cx("absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-4 ring-canvas",
                    h.type === "review" ? (h.status === "approved" ? "bg-emerald-500" : h.status === "rejected" ? "bg-rose-500" : "bg-amber-400") : "bg-line-strong")} />
                  <div className="text-[12.5px]">
                    {h.type === "review"
                      ? <><b className="font-medium">{h.reviewer || "审核"}</b> {h.status === "approved" ? "通过" : h.status === "rejected" ? "退回" : h.status === "on_hold" ? "待定" : h.status === "pending" ? "等待审核" : "（" + h.status + "）"}
                        {h.score ? <span className="ml-1"><Stars value={h.score} size={11} /></span> : null}</>
                      : <><b className="font-medium">{h.actor || "系统"}</b> {EVENT_TEXT[h.kind ?? ""] ?? h.kind}</>}
                  </div>
                  {h.comment && <div className="text-[12px] text-ink-2">{h.comment}</div>}
                  {typeof h.data?.reason === "string" && <div className="text-[12px] text-ink-3">{h.data.reason}</div>}
                  <div className="text-[11.5px] text-ink-3">{dateTimeText(h.at)}</div>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <span className="w-16 shrink-0 text-ink-3">{label}</span>
      <span className="flex min-w-0 flex-1 items-center">{children}</span>
    </div>
  );
}

export function IconLink({ to, label, icon }: { to: string; label: string; icon: ReactNode }) {
  const navigate = useNavigate();
  return <IconButton label={label} icon={icon} onClick={() => navigate(to)} />;
}
