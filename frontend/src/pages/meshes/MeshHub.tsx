import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Box, ExternalLink, FolderOpen, History, Layers, Play, Search, Star } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useDebounced } from "@/lib/hooks";
import type { MeshCatalogResponse, MeshRunSummary } from "@/lib/types";
import { Page, PageHeader } from "@/shell/Shell";
import { Badge, Button, Card, cx, Empty, Input, SectionTitle, Segmented, Skeleton, Stat } from "@/ui/core";
import { Dialog } from "@/ui/overlay";
import { PoseBadge } from "@/ui/status";

const STATUS_TABS = [
  { value: "all", label: "全部物体" },
  { value: "has_main", label: "已有主资产" },
  { value: "pending_main", label: "待设主资产" },
  { value: "has_backup", label: "有历史备份" },
  { value: "unlinked", label: "未关联物料" },
];

export function MeshHubPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const status = params.get("status") || "all";
  const [q, setQ] = useState(params.get("q") || "");
  const query = useDebounced(q.trim(), 200);
  const [customOpen, setCustomOpen] = useState(false);
  const [customPath, setCustomPath] = useState("");

  const setFilter = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v && v !== "all") next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const { data, isLoading } = useQuery({
    queryKey: ["meshes", "catalog", query, status],
    placeholderData: keepPreviousData,
    queryFn: () => api.get<MeshCatalogResponse>("/api/meshes/catalog", { q: query || undefined, status }),
  });

  const enterRun = async (runId: string) => {
    try {
      const d = await api.get<{ id: string; objects: { id: string }[] }>("/api/meshes/run", { run: runId });
      if (!d.objects.length) {
        toast.error("该轮次下没有已交付的 Mesh");
        return;
      }
      navigate(`/meshes/${encodeURIComponent(d.objects[0].id)}?run=${encodeURIComponent(d.id)}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const openCustom = useMutation({
    mutationFn: () => api.post<MeshRunSummary>("/api/meshes/runs/open", { path: customPath.trim() }),
    onSuccess: (run) => {
      client.invalidateQueries({ queryKey: ["meshes"] });
      setCustomOpen(false);
      setCustomPath("");
      void enterRun(run.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const counts = data?.counts;
  const runs = data?.runs ?? [];
  const items = data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Mesh 资产与精修审核"
        subtitle="统一管理全部采集物体的主资产、历史备份、各轮精修候选与原始扫描重建，并与物料库实时双向联动。"
        actions={
          <Button icon={<FolderOpen className="size-4" />} onClick={() => setCustomOpen(true)}>
            打开自定义轮次目录…
          </Button>
        }
      />

      <Page className="space-y-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat
            label="全部采集物体"
            value={counts?.total ?? "–"}
            hint={counts ? `已关联物料 ${counts.linked} · 未关联 ${counts.unlinked}` : undefined}
            onClick={() => setFilter({ status: "all" })}
          />
          <Stat
            label="已设为主资产"
            value={counts?.has_main ?? "–"}
            tone="emerald"
            hint="已写入 <obj>_asset"
            onClick={() => setFilter({ status: "has_main" })}
          />
          <Stat
            label="待设主资产（仅有候选）"
            value={counts?.pending_main ?? "–"}
            tone="amber"
            hint="存在精修交付或原始重建"
            onClick={() => setFilter({ status: "pending_main" })}
          />
          <Stat
            label="含历史备份物体"
            value={counts?.has_backup ?? "–"}
            tone="sky"
            hint="支持随时回滚切换"
            onClick={() => setFilter({ status: "has_backup" })}
          />
        </div>

        <section className="space-y-3">
          <SectionTitle
            extra={
              <span className="text-[12px] text-ink-3">
                点击任一轮次进入连续审核模式（支持 ← → 翻页、批准、Codex/Gemini 返工与活动关节补充）
              </span>
            }
          >
            精修轮次审核 <span className="num text-ink-3">{runs.length || ""}</span>
          </SectionTitle>
          {isLoading && !data ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Skeleton className="h-28" />
              <Skeleton className="h-28" />
              <Skeleton className="h-28" />
            </div>
          ) : runs.length === 0 ? (
            <Card className="px-4 py-6 text-center text-[13px] text-ink-3">
              未扫描到含交付的 refine_* 轮次目录，可点击右上角“打开自定义轮次目录”指定路径。
            </Card>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {runs.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => void enterRun(r.id)}
                  className="card group flex flex-col justify-between gap-2.5 p-4 text-left transition-all hover:border-accent"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[14px] font-semibold text-ink group-hover:text-accent-ink">
                        {r.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink-3">{r.path}</div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent-soft px-2 py-1 text-[12px] font-medium text-accent-ink">
                      <Play className="size-3" />
                      审核
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
                    <span className="num font-medium">{r.objects} 个物体</span>
                    <span className="text-ink-3">·</span>
                    <span className="num text-emerald-700">已批准 {r.approved}</span>
                    {r.reworking > 0 && (
                      <>
                        <span className="text-ink-3">·</span>
                        <Badge tone="amber">返工中 {r.reworking}</Badge>
                      </>
                    )}
                    <span className="ml-auto text-[11.5px] text-ink-3">{r.modified}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <SectionTitle>
            全部物体与物料映射 <span className="num text-ink-3">{items.length}</span>
          </SectionTitle>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[260px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
              <Input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setFilter({ q: e.target.value.trim() || null });
                }}
                placeholder="搜索采集编号 09ttbx0d、物料编号 M0036、名称、箱号…"
                className="pl-9"
              />
            </div>
            <Segmented
              value={status}
              onChange={(v) => setFilter({ status: v })}
              options={STATUS_TABS.map((t) => ({
                value: t.value,
                label: t.label,
                count:
                  t.value === "all"
                    ? counts?.total
                    : t.value === "has_main"
                      ? counts?.has_main
                      : t.value === "pending_main"
                        ? counts?.pending_main
                        : t.value === "has_backup"
                          ? counts?.has_backup
                          : counts?.unlinked,
              }))}
            />
          </div>

          {isLoading && !data ? (
            <Skeleton className="h-64" />
          ) : items.length === 0 ? (
            <Empty icon={<Box className="size-5" />} title="没有匹配的采集物体">
              请尝试清除搜索词或切换上方筛选标签。
            </Empty>
          ) : (
            <Card className="divide-y divide-line overflow-hidden">
              {items.map((it) => {
                const mat = it.materials[0];
                return (
                  <div
                    key={it.id}
                    className="flex flex-wrap items-center gap-3.5 px-4 py-3 transition-colors hover:bg-[#f8f6ef]"
                  >
                    {mat?.thumb ? (
                      <img
                        src={mat.thumb}
                        alt=""
                        loading="lazy"
                        className="size-11 shrink-0 rounded-lg object-cover ring-1 ring-line"
                      />
                    ) : (
                      <div className="grid size-11 shrink-0 place-items-center rounded-lg bg-sunken text-ink-3 ring-1 ring-line">
                        <Box className="size-4" />
                      </div>
                    )}

                    <div className="min-w-[200px] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/meshes/${encodeURIComponent(it.id)}`}
                          className="font-mono text-[13.5px] font-semibold text-ink hover:text-accent-ink hover:underline"
                        >
                          {it.id}
                        </Link>
                        {it.has_main ? (
                          <Badge tone="emerald">
                            <Star className="size-3 fill-current" />
                            已有主资产
                          </Badge>
                        ) : it.runs_count + it.raw_count > 0 ? (
                          <Badge tone="amber">待设主资产</Badge>
                        ) : (
                          <Badge>暂无三维网格</Badge>
                        )}
                        {it.backups_count > 0 && (
                          <Badge tone="sky">
                            <History className="size-3" />
                            备份 {it.backups_count}
                          </Badge>
                        )}
                        {it.runs_count > 0 && (
                          <Badge>
                            <Layers className="size-3" />
                            精修 {it.runs_count} 轮
                          </Badge>
                        )}
                        {it.raw_count > 0 && <Badge>含原始重建</Badge>}
                        {it.has_joints && <Badge tone="violet">含关节补充</Badge>}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                        {it.materials.length > 0 ? (
                          it.materials.map((m) => (
                            <span key={m.id} className="inline-flex items-center gap-1.5">
                              <Link
                                to={`/materials/${m.id}`}
                                className={cx(
                                  "inline-flex items-center gap-1 font-medium text-accent-ink hover:underline",
                                  m.archived && "line-through opacity-60",
                                )}
                              >
                                <span className="font-mono text-[12px]">{m.code}</span>
                                <span>{m.name}</span>
                                <ExternalLink className="size-3" />
                              </Link>
                              <span className="text-ink-3">
                                {[m.category_label, m.storage_box ? `箱 ${m.storage_box}` : null].filter(Boolean).join(" · ")}
                              </span>
                              <PoseBadge value={m.requires_pose} />
                            </span>
                          ))
                        ) : (
                          <span className="text-ink-3">尚未关联物料（可在工作台一键关联）</span>
                        )}
                      </div>
                    </div>

                    <div className="ml-auto flex items-center gap-2">
                      {it.has_main && (
                        <Button
                          size="sm"
                          variant="subtle"
                          onClick={() => navigate(`/meshes/${encodeURIComponent(it.id)}?ver=main`)}
                        >
                          看主资产
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<ArrowRight className="size-3.5" />}
                        onClick={() => navigate(`/meshes/${encodeURIComponent(it.id)}`)}
                      >
                        全版本工作台
                      </Button>
                    </div>
                  </div>
                );
              })}
            </Card>
          )}
        </section>
      </Page>

      <Dialog
        open={customOpen}
        onOpenChange={setCustomOpen}
        title="打开自定义精修轮次目录"
        description="输入包含 <物体>/deliver/<物体>.obj 的根目录绝对路径，打开后会加入轮次列表。"
        width={500}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCustomOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!customPath.trim()}
              loading={openCustom.isPending}
              onClick={() => openCustom.mutate()}
            >
              打开轮次
            </Button>
          </>
        }
      >
        <Input
          autoFocus
          value={customPath}
          onChange={(e) => setCustomPath(e.target.value)}
          placeholder="/home/ubuntu/dyh/refine_20261203_neon"
          className="font-mono text-[13px]"
          onKeyDown={(e) => {
            if (e.key === "Enter" && customPath.trim()) openCustom.mutate();
          }}
        />
      </Dialog>
    </>
  );
}
