import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft,
  Box,
  Check,
  ExternalLink,
  FolderOpen,
  History,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, errorMessage, getIdentity } from "@/lib/api";
import {
  checkZeroPose,
  createMeshViewer,
  fetchMesh,
  jointRangeText,
  jointValText,
  loadUrdf,
  type LoadedMesh,
  type LoadedUrdf,
  type MeshViewerInstance,
} from "@/lib/meshViewer";
import type {
  MaterialSummary,
  MeshJointsSummary,
  MeshObjectDetail,
  MeshRunSummary,
  MeshVersion,
  Page as PageData,
} from "@/lib/types";
import { Badge, Button, Card, cx, Empty, Input, Segmented, Spinner, Textarea } from "@/ui/core";
import { Dialog, Drawer, useConfirm } from "@/ui/overlay";
import { PoseBadge } from "@/ui/status";

/* ── Markdown-lite helper for README.md & SCORES.md ── */
function escHtml(s: string): string {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] || c);
}

function mdLiteHtml(raw: string): string {
  const inline = (t: string) =>
    escHtml(t)
      .replace(/`([^`]+)`/g, "<code class='rounded bg-sunken px-1 py-0.5 font-mono text-[12px]'>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b class='font-semibold text-ink'>$1</b>");
  let html = "";
  let table: string[] = [];
  const flush = () => {
    if (!table.length) return;
    const rows = table
      .filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r))
      .map(
        (r, i) =>
          "<tr>" +
          r
            .replace(/^\s*\||\|\s*$/g, "")
            .split("|")
            .map(
              (c) =>
                (i
                  ? "<td class='border-t border-line px-2 py-1.5 text-[12px]'>"
                  : "<th class='bg-sunken/70 px-2 py-1.5 text-left text-[12px] font-semibold'>") +
                inline(c.trim()) +
                (i ? "</td>" : "</th>"),
            )
            .join("") +
          "</tr>",
      )
      .join("");
    html += `<div class='my-2 overflow-x-auto rounded-lg border border-line'><table class='w-full border-collapse'>${rows}</table></div>`;
    table = [];
  };
  for (const l of String(raw || "").split(/\r?\n/)) {
    if (/^\s*\|/.test(l)) {
      table.push(l);
      continue;
    }
    flush();
    if (/^#\s/.test(l)) continue;
    if (/^#{2,}\s/.test(l)) html += `<h4 class='mt-3 mb-1 text-[13px] font-semibold text-ink'>${inline(l.replace(/^#+\s*/, ""))}</h4>`;
    else if (/^\s*[-*]\s/.test(l)) html += `<p class='my-0.5 text-[12.5px] text-ink-2'>• ${inline(l.replace(/^\s*[-*]\s/, ""))}</p>`;
    else if (l.trim()) html += `<p class='my-1 text-[12.5px] text-ink-2'>${inline(l)}</p>`;
  }
  flush();
  return html || "<p class='text-[12.5px] text-ink-3'>（无说明）</p>";
}

const jointsHas = (s: MeshJointsSummary | null | undefined) => !!(s && (s.joints > 0 || s.videos > 0 || s.notes));
const jointsText = (s: MeshJointsSummary | null | undefined) =>
  !s
    ? ""
    : [s.joints > 0 && `${s.joints} 个关节`, s.videos > 0 && `${s.videos} 段视频`, !s.joints && !s.videos && s.notes && "含补充说明"]
        .filter(Boolean)
        .join(" · ");

const JKIND_LABEL: Record<string, string> = { revolute: "转动", prismatic: "滑动", continuous: "连续旋转" };

export function MeshDetailPage() {
  const { captureId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const client = useQueryClient();
  const confirm = useConfirm();

  const verParam = params.get("ver") || undefined;
  const runParam = params.get("run") || undefined;
  const fromMaterial = (location.state as { fromMaterial?: { id: string; code: string; name: string } } | null)?.fromMaterial;

  // Fetch object detail
  const { data: obj, isLoading, error } = useQuery({
    queryKey: ["meshes", "object", captureId, verParam || "", runParam || ""],
    queryFn: () => api.get<MeshObjectDetail>(`/api/meshes/objects/${encodeURIComponent(captureId)}`, { ver: verParam, run: runParam }),
    refetchInterval: (q) => (q.state.data?.run_context?.rework?.status === "running" ? 4000 : false),
  });

  // Fetch active run object list when in batch review mode (?run=...)
  const { data: runData } = useQuery({
    queryKey: ["meshes", "run", runParam],
    enabled: !!runParam,
    queryFn: () =>
      api.get<{
        id: string;
        name: string;
        root: string;
        objects: { id: string; approved: boolean; has_main: boolean; rework: string | null }[];
      }>("/api/meshes/run", { run: runParam }),
  });

  const runIdx = useMemo(() => (runData ? runData.objects.findIndex((o) => o.id === captureId) : -1), [runData, captureId]);

  const goRunStep = useCallback(
    (delta: number) => {
      if (!runData || runIdx < 0) return;
      const nextIdx = runIdx + delta;
      if (nextIdx < 0 || nextIdx >= runData.objects.length) return;
      const nextId = runData.objects[nextIdx].id;
      navigate(`/meshes/${encodeURIComponent(nextId)}?run=${encodeURIComponent(runData.id)}`);
    },
    [runData, runIdx, navigate],
  );

  const selectVersion = (verKey: string, nextRunId?: string | null) => {
    const next = new URLSearchParams(params);
    next.set("ver", verKey);
    if (nextRunId !== undefined) {
      if (nextRunId) next.set("run", nextRunId);
      else next.delete("run");
    }
    setParams(next, { replace: true });
  };

  /* ── WebGL2 viewer & URDF state ── */
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const rigPanelRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<MeshViewerInstance | null>(null);
  const loadedModelRef = useRef<LoadedMesh | null>(null);
  const loadedBoxRef = useRef<{ lo: number[]; hi: number[] } | null>(null);

  const [useTex, setUseTex] = useState(true);
  const [autoRot, setAutoRot] = useState(false);
  const [stageLoading, setStageLoading] = useState<string | null>("正在准备三维画布…");
  const [stageError, setStageError] = useState<string | null>(null);
  const [meshStats, setMeshStats] = useState<{ dims: number[]; faces: number; materials: number; textures: number } | null>(null);

  const [rig, setRig] = useState<LoadedUrdf | null>(null);
  const [rigQ, setRigQ] = useState<Record<string, number>>({});
  const [rigPlaying, setRigPlaying] = useState(false);
  const rigAnimRef = useRef<number>(0);

  // Lightbox, dialogs, drawers
  const [lightbox, setLightbox] = useState<{ url: string; caption: string } | null>(null);
  const [runPickerOpen, setRunPickerOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  const [jointsOpen, setJointsOpen] = useState(false);
  const [discardStep, setDiscardStep] = useState<0 | 1 | 2>(0);
  const [discardTyped, setDiscardTyped] = useState("");

  // Rework box state
  const [reworkOpen, setReworkOpen] = useState(false);
  const [reworkComment, setReworkComment] = useState("");
  const [reworkAgent, setReworkAgent] = useState("codex-gpt-6.2-astra-max");
  const [reworkUseJoints, setReworkUseJoints] = useState(true);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const v = createMeshViewer(canvas);
      viewerRef.current = v;
      return () => {
        v.destroy();
        viewerRef.current = null;
      };
    } catch (e) {
      setStageError(e instanceof Error ? e.message : String(e));
      setStageLoading(null);
      return;
    }
  }, []);

  const stopRigAnim = useCallback(() => {
    if (rigAnimRef.current) cancelAnimationFrame(rigAnimRef.current);
    rigAnimRef.current = 0;
    setRigPlaying(false);
  }, []);

  const exitRig = useCallback(
    (skipRestore = false) => {
      stopRigAnim();
      setRig(null);
      const v = viewerRef.current;
      if (v) {
        v.inset = 0;
        v.dirty = true;
        if (!skipRestore && loadedModelRef.current) {
          void v.show(loadedModelRef.current, true);
        }
      }
    },
    [stopRigAnim],
  );

  // Load selected OBJ whenever object / version / mtime changes
  const selectedVer = obj?.selected;
  useEffect(() => {
    const v = viewerRef.current;
    if (!v || !obj) return;
    exitRig(true);
    loadedModelRef.current = null;
    loadedBoxRef.current = null;
    setMeshStats(null);
    if (!selectedVer) {
      v.clear();
      setStageLoading(null);
      setStageError("该采集物体暂无可预览的三维网格版本");
      return;
    }
    let cancelled = false;
    v.clear();
    setStageError(null);
    setStageLoading("正在读取原始 OBJ…");
    fetchMesh(obj.id, selectedVer.key, selectedVer.entry_obj, (msg) => {
      if (!cancelled) setStageLoading(msg);
    })
      .then(async (m) => {
        if (cancelled || !viewerRef.current) return;
        const d = await viewerRef.current.show(m);
        if (cancelled || !d) return;
        loadedModelRef.current = m;
        loadedBoxRef.current = { lo: d.lo, hi: d.hi };
        setMeshStats({ dims: d.dims, faces: m.faces, materials: m.materials, textures: m.textures });
        setStageLoading(null);
      })
      .catch((e) => {
        if (!cancelled) {
          setStageLoading(null);
          setStageError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [obj?.id, selectedVer?.key, selectedVer?.entry_obj, selectedVer?.mtime_ns, exitRig]);

  // Enter URDF preview
  const toggleUrdf = async () => {
    if (rig) {
      exitRig();
      return;
    }
    if (!obj || !selectedVer?.urdf || !viewerRef.current) return;
    stopRigAnim();
    setStageLoading("正在读取 URDF…");
    try {
      const loaded = await loadUrdf(obj.id, selectedVer.key, selectedVer.urdf, (msg) => setStageLoading(msg));
      loaded.pose({});
      const zeroBounds = await viewerRef.current.show({ parts: loaded.parts }, true);
      if (!zeroBounds) return;
      loaded.check = checkZeroPose(zeroBounds, loadedBoxRef.current, selectedVer.entry_obj);
      loaded.pose();
      viewerRef.current.inset = () => {
        const stW = stageRef.current?.clientWidth || 0;
        const rgW = rigPanelRef.current?.offsetWidth || 0;
        return stW < 720 || !rgW ? 0 : rgW + 32;
      };
      viewerRef.current.dirty = true;
      setRig(loaded);
      setRigQ({ ...loaded.q });
    } catch (e) {
      toast.error("URDF 预览失败：" + errorMessage(e));
      exitRig();
    } finally {
      setStageLoading(null);
    }
  };

  const updateJointVal = (jName: string, val: number) => {
    if (!rig || !viewerRef.current) return;
    stopRigAnim();
    rig.q[jName] = val;
    rig.pose();
    viewerRef.current.dirty = true;
    setRigQ({ ...rig.q });
  };

  const zeroAllJoints = () => {
    if (!rig || !viewerRef.current) return;
    stopRigAnim();
    for (const j of rig.movable) rig.q[j.name] = Math.min(j.hi, Math.max(j.lo, 0));
    rig.pose();
    viewerRef.current.dirty = true;
    setRigQ({ ...rig.q });
  };

  const togglePlayRig = () => {
    if (!rig || !viewerRef.current) return;
    if (rigPlaying) {
      stopRigAnim();
      return;
    }
    setRigPlaying(true);
    const t0 = performance.now();
    const step = (now: number) => {
      if (!viewerRef.current) return;
      const t = (now - t0) / 4000;
      const u = (1 - Math.cos(t * 2 * Math.PI)) / 2;
      for (const j of rig.movable) {
        rig.q[j.name] = j.type === "continuous" ? (t % 1) * 2 * Math.PI - Math.PI : j.lo + (j.hi - j.lo) * u;
      }
      rig.pose();
      viewerRef.current.dirty = true;
      setRigQ({ ...rig.q });
      rigAnimRef.current = requestAnimationFrame(step);
    };
    rigAnimRef.current = requestAnimationFrame(step);
  };

  // Keyboard navigation (← / → in run review mode, Esc to close lightbox / URDF)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightbox) {
        if (e.key === "Escape") setLightbox(null);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (jointsOpen || runPickerOpen || bindOpen || discardStep > 0) return;
      if (rig && e.key === "Escape") {
        exitRig();
        return;
      }
      if (runData && e.key === "ArrowLeft") {
        e.preventDefault();
        goRunStep(-1);
      } else if (runData && e.key === "ArrowRight") {
        e.preventDefault();
        goRunStep(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, jointsOpen, runPickerOpen, bindOpen, discardStep, rig, exitRig, runData, goRunStep]);

  /* ── Mutations ── */
  const setMainMut = useMutation({
    mutationFn: (verKey: string) =>
      api.post<{ ok: boolean; demoted: string | null }>(`/api/meshes/objects/${encodeURIComponent(captureId)}/set-main`, { ver: verKey }),
    onSuccess: (res) => {
      toast.success(res.demoted ? `已设为主资产（原主资产已自动备份为 ${res.demoted}）` : "已设为主资产");
      void client.invalidateQueries({ queryKey: ["meshes"] });
      void client.invalidateQueries({ queryKey: ["material"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const handleSetMain = async (v: MeshVersion) => {
    if (!obj || v.kind === "main") return;
    const r = await confirm({
      title: v.kind === "run" ? "批准并设为主资产" : "切换为主资产",
      confirmText: "设为主资产",
      body: (
        <div className="space-y-2">
          <p>
            即将把 <b>{v.label}</b> 写入该采集物体的主资产目录：
          </p>
          <div className="rounded-lg bg-sunken px-2.5 py-1.5 font-mono text-[12px] break-all text-ink">
            {obj.capture_dir}/{obj.id}_asset
          </div>
          <p className="text-[12.5px] text-ink-3">
            {obj.has_main
              ? `当前已有的主资产不会丢失，会自动重命名为 ${obj.id}_asset_backup_时间戳 作为历史备份保留。`
              : "该物体目前尚未设置主资产。"}
          </p>
        </div>
      ),
    });
    if (r.ok) setMainMut.mutate(v.key);
  };

  const activeRunCtx = obj?.run_context;
  const isReworking = activeRunCtx?.rework?.status === "running";

  const startReworkMut = useMutation({
    mutationFn: () => {
      if (!activeRunCtx) throw new Error("请先选择一个精修轮次版本再发起返工");
      const useJ = jointsHas(obj?.joints) && reworkUseJoints;
      return api.post(`/api/meshes/objects/${encodeURIComponent(captureId)}/rework`, {
        run: activeRunCtx.run_id,
        comment: reworkComment.trim(),
        agent: reworkAgent,
        use_joints: useJ,
      });
    },
    onSuccess: () => {
      toast.success("已发起单轮返工，完成后将自动刷新交付模型");
      setReworkComment("");
      setReworkOpen(false);
      void client.invalidateQueries({ queryKey: ["meshes"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const discardMut = useMutation({
    mutationFn: () => {
      if (!activeRunCtx) throw new Error("未选择轮次");
      return api.post(`/api/meshes/objects/${encodeURIComponent(captureId)}/discard`, {
        run: activeRunCtx.run_id,
        confirm: discardTyped.trim(),
      });
    },
    onSuccess: () => {
      toast.success(`已从轮次 ${activeRunCtx?.run_name} 删除 ${captureId}`);
      setDiscardStep(0);
      setDiscardTyped("");
      void client.invalidateQueries({ queryKey: ["meshes"] });
      if (runData && runData.objects.length > 1) {
        const nextObj = runData.objects[runIdx + 1] || runData.objects[runIdx - 1];
        if (nextObj) {
          navigate(`/meshes/${encodeURIComponent(nextObj.id)}?run=${encodeURIComponent(runData.id)}`, { replace: true });
          return;
        }
      }
      navigate("/meshes", { replace: true });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (isLoading && !obj) {
    return (
      <div className="flex h-dvh items-center justify-center gap-3 text-ink-3">
        <Spinner />
        <span>正在加载采集物体 {captureId}…</span>
      </div>
    );
  }
  if (!obj) {
    return (
      <Empty
        icon={<Box className="size-6" />}
        title={`找不到采集物体 ${captureId}`}
        action={<Button onClick={() => navigate("/meshes")}>返回 Mesh 总览</Button>}
      >
        {error ? errorMessage(error) : "该采集目录及所有精修轮次中均无此编号。"}
      </Empty>
    );
  }

  const mainVer = obj.versions.find((v) => v.kind === "main") || null;
  const backupVers = obj.versions.filter((v) => v.group === "backup");
  const candidateVers = obj.versions.filter((v) => v.group === "unpromoted" || v.group === "main_source");
  const tallyApproved = runData ? runData.objects.filter((o) => o.approved).length : 0;
  const tallyRework = runData ? runData.objects.filter((o) => o.rework === "running").length : 0;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-surface">
      {/* Top bar */}
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-2.5">
        {fromMaterial ? (
          <div className="flex items-center gap-1.5">
            <Link
              to={`/materials/${fromMaterial.id}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 text-[12.5px] font-medium text-ink hover:border-line-strong"
            >
              <ArrowLeft className="size-3.5" />
              返回物料 {fromMaterial.code}
            </Link>
            <Link to="/meshes" className="px-2 text-[12.5px] text-ink-3 hover:text-ink">
              Mesh 总览
            </Link>
          </div>
        ) : (
          <Link
            to="/meshes"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 text-[12.5px] font-medium text-ink hover:border-line-strong"
          >
            <ArrowLeft className="size-3.5" />
            Mesh 总览
          </Link>
        )}

        <div className="flex items-center gap-2">
          <span className="rounded-md bg-sunken px-2 py-0.5 font-mono text-[13px] font-semibold text-ink">{obj.id}</span>
          <span className="max-w-[200px] truncate text-[14px] font-semibold">{obj.name}</span>
        </div>

        <button
          type="button"
          onClick={() => setRunPickerOpen(true)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-dashed border-line px-3 py-1.5 text-left text-[12.5px] transition-colors hover:border-accent"
        >
          <FolderOpen className="size-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1 truncate font-mono text-ink-2">
            {runData ? `连续审核轮次：${runData.name} (${runData.root})` : "单物体全版本透视模式（点击可进入任意精修轮次连续审核）"}
          </span>
          <span className="shrink-0 font-medium text-accent-ink">{runData ? "切换轮次" : "选择轮次"}</span>
        </button>

        {runData && (
          <div className="flex items-center gap-2.5">
            <span className="hidden text-[12px] text-ink-3 xl:inline">
              已批准 <b className="num text-ink-2">{tallyApproved}</b>
              {tallyRework > 0 && ` · 返工中 ${tallyRework}`}
            </span>
            {runIdx >= 0 && (
              <>
                <div className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-sunken sm:block">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${((runIdx + 1) / Math.max(1, runData.objects.length)) * 100}%` }}
                  />
                </div>
                <span className="num text-[12.5px] font-semibold">
                  {runIdx + 1} <span className="font-normal text-ink-3">/ {runData.objects.length}</span>
                </span>
              </>
            )}
            <div className="flex items-center gap-1">
              <Button size="sm" disabled={runIdx <= 0} onClick={() => goRunStep(-1)} title="上一个（←）">
                ← 上一个
              </Button>
              <Button size="sm" disabled={runIdx < 0 || runIdx >= runData.objects.length - 1} onClick={() => goRunStep(1)} title="下一个（→）">
                下一个 →
              </Button>
              <Button
                size="sm"
                variant="ghost"
                title="退出轮次连续模式，留在当前物体"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.delete("run");
                  setParams(next, { replace: true });
                }}
              >
                退出轮次
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Main split workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_430px]">
        {/* Left: WebGL2 3D Stage */}
        <section ref={stageRef} className="relative min-h-[46vh] bg-[#ebe7dc] lg:min-h-0">
          <canvas ref={canvasRef} className="block size-full cursor-grab touch-none active:cursor-grabbing" />

          {/* Floating stage tools */}
          <div className="absolute top-3.5 left-3.5 flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant={useTex ? "primary" : "secondary"}
              onClick={() => {
                const next = !useTex;
                setUseTex(next);
                if (viewerRef.current) {
                  viewerRef.current.useTex = next;
                  viewerRef.current.dirty = true;
                }
              }}
            >
              {useTex ? "贴图" : "素模"}
            </Button>
            <Button
              size="sm"
              variant={autoRot ? "primary" : "secondary"}
              onClick={() => {
                const next = !autoRot;
                setAutoRot(next);
                if (viewerRef.current) viewerRef.current.autoRot = next;
              }}
            >
              自动旋转
            </Button>
            <Button size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" />} onClick={() => viewerRef.current?.reset()}>
              复位
            </Button>
            {selectedVer?.urdf && (
              <Button
                size="sm"
                variant={rig ? "primary" : "secondary"}
                icon={<Sliders className="size-3.5" />}
                disabled={!meshStats}
                onClick={() => void toggleUrdf()}
              >
                关节 · URDF
              </Button>
            )}
          </div>

          {/* Active version badge */}
          {selectedVer && (
            <div className="absolute top-3.5 right-3.5 max-w-[60%] truncate rounded-lg border border-line bg-surface/95 px-3 py-1.5 text-[12px] text-ink-2 shadow-xs backdrop-blur-xs">
              <span className="font-medium text-ink">{selectedVer.label}</span>
              <span className="text-ink-3"> · {rig ? `URDF 关节预览 (${selectedVer.urdf})` : selectedVer.entry_obj}</span>
            </div>
          )}

          {/* URDF floating joint rig panel */}
          {rig && (
            <div
              ref={rigPanelRef}
              className="scroll-thin absolute right-3.5 bottom-10 flex max-h-[calc(100%-96px)] w-[min(330px,calc(100%-28px))] flex-col gap-2 overflow-y-auto rounded-2xl border border-line bg-surface p-3.5 text-[12.5px] shadow-[var(--shadow-pop)]"
            >
              <div className="flex items-center justify-between gap-2">
                <b className="text-[13.5px]">URDF 关节运动学预览</b>
                <div className="flex items-center gap-1">
                  <Button size="sm" disabled={!rig.movable.length} onClick={togglePlayRig}>
                    {rigPlaying ? "停止" : "演示"}
                  </Button>
                  <Button size="sm" disabled={!rig.movable.length} onClick={zeroAllJoints}>
                    归零
                  </Button>
                  <Button size="sm" variant="ghost" className="w-7 px-0" onClick={() => exitRig()} title="退出关节预览（Esc）">
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>
              <div className="font-mono text-[11.5px] text-ink-3">
                {rig.file} · {rig.links} 个部件 · {rig.movable.length} 个活动关节
                {rig.mimics.length > 0 && ` · ${rig.mimics.length} 个联动`}
              </div>
              {rig.check && (
                <div
                  className={cx(
                    "rounded-lg px-2.5 py-1.5 text-[12px] leading-snug",
                    rig.check.cls === "ok"
                      ? "bg-emerald-50 text-emerald-800"
                      : rig.check.cls === "warn"
                        ? "bg-amber-50 text-amber-800"
                        : "bg-rose-50 text-rose-800",
                  )}
                >
                  {rig.check.txt}
                </div>
              )}
              {rig.movable.length === 0 && rig.mimics.length === 0 && (
                <div className="text-[12px] text-ink-3">该 URDF 没有可动关节（全部为 fixed 固定连接）。</div>
              )}
              {rig.movable.map((j) => (
                <div key={j.name} className="space-y-1 border-t border-line pt-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold" title={j.name}>
                      {j.name}
                    </span>
                    <span className="num shrink-0 font-semibold text-accent-ink">{jointValText(j, rigQ[j.name] ?? 0)}</span>
                  </div>
                  <div className="text-[11.5px] text-ink-3">
                    {JKIND_LABEL[j.type] || j.type} · {j.parent} → {j.child} · {jointRangeText(j)}
                  </div>
                  <input
                    type="range"
                    min={j.lo}
                    max={j.hi}
                    step="any"
                    value={rigQ[j.name] ?? 0}
                    onChange={(e) => updateJointVal(j.name, Number(e.target.value))}
                    className="w-full accent-[var(--color-accent)]"
                  />
                </div>
              ))}
              {rig.mimics.map((j) => (
                <div key={j.name} className="space-y-0.5 border-t border-line pt-2 text-[11.5px] text-ink-3">
                  <div className="flex justify-between">
                    <b className="text-ink-2">{j.name}</b>
                    <span>联动</span>
                  </div>
                  <div>
                    {j.parent} → {j.child} · 跟随 {j.mimic?.joint} × {j.mimic?.mult}
                  </div>
                </div>
              ))}
              {rig.warn.length > 0 && (
                <div className="space-y-0.5 border-t border-line pt-2 text-[11.5px] text-amber-800">
                  {rig.warn.map((w, i) => (
                    <div key={i}>⚠ {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Loading / Error overlay */}
          {(stageLoading || stageError) && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#ebe7dc]/70 px-6 text-center backdrop-blur-[1px]">
              {stageLoading ? (
                <>
                  <Spinner className="size-6" />
                  <div className="text-[13px] font-medium text-ink-2">{stageLoading}</div>
                </>
              ) : (
                <div className="max-w-md rounded-xl border border-rose-200 bg-surface px-4 py-3 text-[13px] text-rose-700 shadow-sm">
                  模型加载失败：{stageError}
                </div>
              )}
            </div>
          )}

          <div className="pointer-events-none absolute bottom-2.5 left-3.5 text-[11.5px] text-ink-3">
            拖动旋转 · 滚轮缩放 · 右键或 Shift 拖动平移 · 双击复位{runData ? " · ← → 切换物体" : ""}
          </div>
        </section>

        {/* Right: Material linkage, all Mesh versions, metadata & review actions */}
        <aside className="flex min-h-0 flex-col border-t border-line bg-surface lg:border-t-0 lg:border-l">
          <div className="scroll-thin flex-1 space-y-5 overflow-y-auto p-5">
            {/* Status chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              {obj.has_main ? (
                <Badge tone="emerald">
                  <Star className="size-3 fill-current" />
                  已设主资产
                </Badge>
              ) : (
                <Badge tone="amber">尚未设置主资产</Badge>
              )}
              {activeRunCtx?.approved_at && <Badge tone="emerald">本轮已批准 · {activeRunCtx.approved_at.slice(5, 16)}</Badge>}
              {activeRunCtx?.rework && (
                <Badge
                  tone={
                    activeRunCtx.rework.status === "running"
                      ? "amber"
                      : activeRunCtx.rework.status === "done"
                        ? "emerald"
                        : "rose"
                  }
                >
                  {activeRunCtx.rework.status === "running"
                    ? "正在返工中…"
                    : activeRunCtx.rework.status === "done"
                      ? `返工完成${activeRunCtx.rework.urdf ? " · 已交付 URDF" : ""}`
                      : "返工失败"}
                </Badge>
              )}
              <button
                type="button"
                onClick={() => setJointsOpen(true)}
                className={cx(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-medium ring-1 transition-colors",
                  jointsHas(obj.joints)
                    ? "bg-accent-soft text-accent-ink ring-accent/20 hover:bg-accent-soft/80"
                    : "bg-sunken text-ink-2 ring-line hover:text-ink",
                )}
              >
                <Sliders className="size-3" />
                {jointsHas(obj.joints) ? `活动关节补充 · ${jointsText(obj.joints)}` : "补充活动关节 / 演示视频"}
              </button>
              {!obj.capture_exists && <Badge tone="rose">未找到 NAS 采集目录</Badge>}
            </div>

            {/* 1. Linked Material Card (Mesh → Material 1-click jump!) */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-ink-2">关联物料（点击直达物料详情）</span>
                <button
                  type="button"
                  onClick={() => setBindOpen(true)}
                  className="inline-flex items-center gap-1 text-[12px] text-accent-ink hover:underline"
                >
                  <Link2 className="size-3" />
                  {obj.materials.length > 0 ? "关联其他物料" : "关联到物料"}
                </button>
              </div>

              {obj.materials.length === 0 ? (
                <Card className="flex items-center justify-between gap-3 bg-canvas/60 px-3.5 py-3 text-[12.5px] text-ink-3">
                  <span>物料库中暂无绑定 {obj.capture_dir} 的物料</span>
                  <Button size="sm" onClick={() => setBindOpen(true)}>
                    选择物料绑定
                  </Button>
                </Card>
              ) : (
                obj.materials.map((m) => {
                  const instPhotos = (m.photos ?? []).filter((p) => p.role !== "demo");
                  const demoPhotos = (m.photos ?? []).filter((p) => p.role === "demo");
                  const metaParts = [
                    m.category_label,
                    m.brand,
                    m.spec,
                    m.storage_box ? `箱 ${m.storage_box}` : null,
                    m.manager ? `管理 ${m.manager}` : null,
                  ].filter(Boolean);
                  return (
                    <Card key={m.id} className="space-y-2.5 bg-canvas/60 p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          to={`/materials/${m.id}`}
                          className="group min-w-0 flex-1"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[12px] font-semibold text-ink ring-1 ring-line">
                              {m.code}
                            </span>
                            <span className="text-[14px] font-semibold text-ink group-hover:text-accent-ink group-hover:underline">
                              {m.name}
                            </span>
                            <PoseBadge value={m.requires_pose} />
                          </div>
                        </Link>
                        <Link
                          to={`/materials/${m.id}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-[12px] font-medium text-accent-ink shadow-2xs transition-colors hover:border-accent"
                        >
                          打开物料页
                          <ExternalLink className="size-3" />
                        </Link>
                      </div>

                      {metaParts.length > 0 && <div className="text-[12px] text-ink-3">{metaParts.join(" · ")}</div>}
                      {m.notes && <div className="text-[12px] text-ink-2 whitespace-pre-wrap">{m.notes}</div>}

                      {[
                        { label: "实拍注册照片", list: instPhotos },
                        { label: "商品示范照片", list: demoPhotos },
                      ].map(({ label, list }) =>
                        list.length > 0 ? (
                          <div key={label} className="space-y-1">
                            <div className="text-[11.5px] text-ink-3">
                              {label} · {list.length}
                            </div>
                            <div className={cx("grid gap-1.5", list.length === 1 ? "grid-cols-2" : "grid-cols-3")}>
                              {list.map((ph) => (
                                <button
                                  key={ph.id}
                                  type="button"
                                  onClick={() => setLightbox({ url: ph.url, caption: `${m.code} ${m.name} · ${label} · ${ph.created_at}` })}
                                  className="aspect-square overflow-hidden rounded-lg border border-line bg-surface transition-opacity hover:opacity-90"
                                >
                                  <img src={ph.thumb} alt="" loading="lazy" className="size-full object-cover" />
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : null,
                      )}
                    </Card>
                  );
                })
              )}
            </section>

            {/* 2. Complete Mesh Version Inventory (Main / Backups / All Unpromoted Candidates) */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-ink-2">
                  全部 Mesh 版本（点击切换预览 / 设为主资产）
                </span>
                <span className="num text-[12px] text-ink-3">共 {obj.versions.length} 个版本</span>
              </div>

              {/* Group A: Main Asset */}
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-ink-3">★ 主资产</div>
                {mainVer ? (
                  <VersionRow
                    v={mainVer}
                    active={selectedVer?.key === mainVer.key}
                    onSelect={() => selectVersion(mainVer.key)}
                    onPromote={() => void handleSetMain(mainVer)}
                  />
                ) : (
                  <div className="rounded-xl border border-dashed border-line px-3 py-2 text-[12px] text-ink-3">
                    暂无主资产（从下方候选版本点击“设为主资产”即可生成）
                  </div>
                )}
              </div>

              {/* Group B: Backups */}
              {backupVers.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11.5px] font-medium text-ink-3">↺ 历史备份 ({backupVers.length})</div>
                  {backupVers.map((v) => (
                    <VersionRow
                      key={v.key}
                      v={v}
                      active={selectedVer?.key === v.key}
                      onSelect={() => selectVersion(v.key)}
                      onPromote={() => void handleSetMain(v)}
                    />
                  ))}
                </div>
              )}

              {/* Group C: Unpromoted Candidates (refine_* runs, rework history, final_* raw scans) */}
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-ink-3">
                  ◇ 精修轮次 / 返工快照 / 原始重建 ({candidateVers.length})
                </div>
                {candidateVers.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line px-3 py-2 text-[12px] text-ink-3">
                    暂无其他精修或原始重建版本
                  </div>
                ) : (
                  candidateVers.map((v) => (
                    <VersionRow
                      key={v.key}
                      v={v}
                      active={selectedVer?.key === v.key}
                      activeRunId={runParam}
                      onSelect={() => selectVersion(v.key)}
                      onEnterRun={v.kind === "run" && v.run_id ? () => selectVersion(v.key, v.run_id) : undefined}
                      onPromote={() => void handleSetMain(v)}
                    />
                  ))
                )}
              </div>
            </section>

            {/* 3. Mesh Geometry Meta & Markdown Docs */}
            <section className="space-y-2">
              <Card className="divide-y divide-line text-[12.5px]">
                {meshStats && (
                  <div className="flex justify-between px-3.5 py-2">
                    <span className="text-ink-3">包围盒尺寸</span>
                    <span className="num font-medium">{meshStats.dims.map((x) => Math.round(x)).join(" × ")} mm</span>
                  </div>
                )}
                {meshStats && (
                  <div className="flex justify-between px-3.5 py-2">
                    <span className="text-ink-3">当前网格统计</span>
                    <span className="num">
                      {meshStats.faces.toLocaleString()} 面 · {meshStats.materials} 材质 · {meshStats.textures} 贴图
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-3 px-3.5 py-2">
                  <span className="shrink-0 text-ink-3">当前版本目录</span>
                  <span className="truncate font-mono text-[11.5px] text-ink-2" title={selectedVer?.path}>
                    {selectedVer?.path || "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-3 px-3.5 py-2">
                  <span className="shrink-0 text-ink-3">NAS 采集目录</span>
                  <span className="truncate font-mono text-[11.5px] text-ink-2">{obj.capture_dir}</span>
                </div>
              </Card>

              {obj.readme && (
                <details className="card px-3.5 py-2.5" open>
                  <summary className="cursor-pointer text-[13px] font-semibold text-ink">建模说明 (README.md)</summary>
                  <div className="mt-2" dangerouslySetInnerHTML={{ __html: mdLiteHtml(obj.readme) }} />
                </details>
              )}
              {obj.scores && (
                <details className="card px-3.5 py-2.5">
                  <summary className="cursor-pointer text-[13px] font-semibold text-ink">打分记录 (SCORES.md)</summary>
                  <div className="mt-2" dangerouslySetInnerHTML={{ __html: mdLiteHtml(obj.scores) }} />
                </details>
              )}
            </section>
          </div>

          {/* Sticky bottom review & asset promotion actions */}
          <div className="space-y-2.5 border-t border-line bg-canvas/80 p-3.5">
            {reworkOpen && activeRunCtx && (
              <div className="space-y-2.5 rounded-xl border border-line bg-surface p-3 shadow-xs">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-semibold text-ink">
                    发起单轮返工（针对轮次 <span className="font-mono">{activeRunCtx.run_name}</span>）
                  </span>
                  <button type="button" onClick={() => setReworkOpen(false)} className="text-ink-3 hover:text-ink">
                    <X className="size-4" />
                  </button>
                </div>
                <Textarea
                  rows={3}
                  value={reworkComment}
                  onChange={(e) => setReworkComment(e.target.value)}
                  placeholder="例如：把手和杯身连接处太粗；底部防滑垫未建出；贴图颜色偏暗。（若已勾选活动关节补充，可留空）"
                />
                <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-line bg-canvas/60 px-3 py-2 text-[12px]">
                  <div className="min-w-0">
                    <div className="font-semibold text-ink">活动关节补充</div>
                    <div className="truncate text-ink-3">
                      {jointsHas(obj.joints)
                        ? `${jointsText(obj.joints)}${obj.joints?.pending ? " · 关键帧提取中" : ""}`
                        : "未填写 · 用于拆分可动部件并生成带关节 URDF"}
                    </div>
                  </div>
                  <Button size="sm" onClick={() => setJointsOpen(true)}>
                    填写 / 传视频
                  </Button>
                </div>
                {jointsHas(obj.joints) && (
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-2 select-none">
                    <input
                      type="checkbox"
                      checked={reworkUseJoints}
                      onChange={(e) => setReworkUseJoints(e.target.checked)}
                      className="size-3.5 accent-[var(--color-accent)]"
                    />
                    本轮附带活动关节补充（拆分可动部件、补全遮挡面、修正 URDF）
                  </label>
                )}
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: "codex-gpt-6.2-astra-max", label: "Codex · gpt-6.2-astra" },
                    { id: "gemini-4-neon-medium", label: "Gemini-4-Neon · medium" },
                  ].map((ag) => (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() => setReworkAgent(ag.id)}
                      className={cx(
                        "h-8 rounded-lg border text-[12px] font-medium transition-colors",
                        reworkAgent === ag.id
                          ? "border-accent bg-accent-soft text-accent-ink"
                          : "border-line bg-surface text-ink-2 hover:text-ink",
                      )}
                    >
                      {ag.label}
                    </button>
                  ))}
                </div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setReworkOpen(false)}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={startReworkMut.isPending}
                    onClick={() => startReworkMut.mutate()}
                  >
                    开始返工
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {selectedVer && selectedVer.kind !== "main" ? (
                <Button
                  variant="primary"
                  className="flex-1"
                  disabled={!obj.capture_exists || isReworking}
                  loading={setMainMut.isPending}
                  icon={<Check className="size-4" />}
                  onClick={() => void handleSetMain(selectedVer)}
                >
                  {selectedVer.kind === "run"
                    ? selectedVer.is_main_source
                      ? "重新批准为主资产"
                      : "批准并设为主资产"
                    : "将当前预览版本设为主资产"}
                </Button>
              ) : (
                <Button variant="secondary" className="flex-1" disabled icon={<Star className="size-4" />}>
                  当前预览已是主资产
                </Button>
              )}

              {activeRunCtx && (
                <>
                  <Button
                    variant="secondary"
                    disabled={isReworking}
                    icon={<RefreshCw className={cx("size-4", isReworking && "animate-spin")} />}
                    onClick={() => setReworkOpen((o) => !o)}
                  >
                    {isReworking ? "返工中" : "返工"}
                  </Button>
                  <Button
                    variant="danger"
                    disabled={isReworking}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => {
                      setDiscardTyped("");
                      setDiscardStep(1);
                    }}
                  >
                    放弃本轮
                  </Button>
                </>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* Lightbox */}
      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-50 flex cursor-zoom-out flex-col items-center justify-center gap-3 bg-black/85 p-4"
        >
          <img src={lightbox.url} alt="" className="max-h-[84vh] max-w-[92vw] rounded-xl shadow-2xl" />
          <div className="text-[13px] text-neutral-300">{lightbox.caption}</div>
        </div>
      )}

      {/* Run switcher dialog */}
      <RunSwitchDialog
        open={runPickerOpen}
        onOpenChange={setRunPickerOpen}
        currentRunId={runParam}
        captureId={obj.id}
        onPickRun={(rid, targetObj) => {
          setRunPickerOpen(false);
          navigate(`/meshes/${encodeURIComponent(targetObj)}?run=${encodeURIComponent(rid)}`);
        }}
      />

      {/* Bind material dialog */}
      <BindMaterialDialog
        open={bindOpen}
        onOpenChange={setBindOpen}
        captureId={obj.id}
        captureDir={obj.capture_dir}
      />

      {/* Double-confirmation Discard dialog */}
      <Dialog
        open={discardStep > 0}
        onOpenChange={(o) => !o && setDiscardStep(0)}
        title={discardStep === 1 ? "放弃本轮交付？" : "再次确认永久删除"}
        width={440}
        footer={
          discardStep === 1 ? (
            <>
              <Button variant="ghost" onClick={() => setDiscardStep(0)}>
                取消
              </Button>
              <Button variant="danger" onClick={() => setDiscardStep(2)}>
                继续
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setDiscardStep(0)}>
                取消
              </Button>
              <Button
                variant="danger"
                disabled={discardTyped.trim() !== obj.id}
                loading={discardMut.isPending}
                onClick={() => discardMut.mutate()}
              >
                永久删除
              </Button>
            </>
          )
        }
      >
        {discardStep === 1 ? (
          <div className="space-y-2 text-[13.5px] text-ink-2">
            <p>
              将<b>永久删除</b>当前精修轮次目录下该物体的全部交付、过程文件与打分记录（不可恢复）：
            </p>
            <div className="rounded-lg bg-sunken px-3 py-2 font-mono text-[12px] break-all text-ink">
              {activeRunCtx?.run_root}/{obj.id}
            </div>
            <p className="text-[12.5px] text-ink-3">已写入 NAS 采集目录的主资产与历史备份不受影响。</p>
          </div>
        ) : (
          <div className="space-y-2.5 text-[13.5px] text-ink-2">
            <p>
              请输入物体采集编号 <b className="font-mono text-ink">{obj.id}</b> 以确认删除：
            </p>
            <Input
              autoFocus
              value={discardTyped}
              onChange={(e) => setDiscardTyped(e.target.value)}
              placeholder={obj.id}
              className="font-mono"
            />
          </div>
        )}
      </Dialog>

      {/* Movable Joints & Demo Video Drawer */}
      <JointsDrawer
        open={jointsOpen}
        onOpenChange={setJointsOpen}
        captureId={obj.id}
        onZoomSheet={(url, caption) => setLightbox({ url, caption })}
      />
    </div>
  );
}

/* ── Version list row component ── */
function VersionRow({
  v,
  active,
  activeRunId,
  onSelect,
  onEnterRun,
  onPromote,
}: {
  v: MeshVersion;
  active: boolean;
  activeRunId?: string;
  onSelect: () => void;
  onEnterRun?: () => void;
  onPromote: () => void;
}) {
  const kindBadge =
    v.kind === "main" ? (
      <Badge tone="emerald">★ 主资产</Badge>
    ) : v.kind === "backup" ? (
      <Badge tone="sky">
        <History className="size-3" />
        备份
      </Badge>
    ) : v.kind === "run" ? (
      <Badge tone={v.is_main_source ? "emerald" : "amber"}>
        <Layers className="size-3" />
        {v.is_main_source ? "主资产来源轮次" : "精修候选"}
      </Badge>
    ) : v.kind === "history" ? (
      <Badge>返工前快照</Badge>
    ) : (
      <Badge tone="violet">原始重建</Badge>
    );

  return (
    <div
      onClick={onSelect}
      className={cx(
        "group flex cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 transition-all",
        active ? "border-accent bg-accent-soft/45 shadow-2xs" : "border-line bg-surface hover:border-line-strong",
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {kindBadge}
          <span className="truncate text-[13px] font-semibold text-ink">{v.short_label}</span>
          {v.urdf && <Badge tone="violet">URDF</Badge>}
          {v.rework_status === "running" && <Badge tone="amber">返工中</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-3">
          {v.time && <span className="num">{v.time}</span>}
          {v.source_run && v.kind !== "run" && v.kind !== "raw" && <span>来源 {v.source_run}</span>}
          {v.name && v.name !== v.short_label && <span className="truncate">· {v.name}</span>}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        {onEnterRun && v.run_id !== activeRunId && (
          <Button size="sm" variant="ghost" onClick={onEnterRun} title="切换到该轮次的连续审核上下文">
            进轮次
          </Button>
        )}
        {v.can_promote && v.kind !== "main" && !v.is_main_source && (
          <Button size="sm" variant="subtle" onClick={onPromote}>
            设为主资产
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Run Switcher Dialog ── */
function RunSwitchDialog({
  open,
  onOpenChange,
  currentRunId,
  captureId,
  onPickRun,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  currentRunId?: string;
  captureId: string;
  onPickRun: (runId: string, targetObj: string) => void;
}) {
  const client = useQueryClient();
  const [custom, setCustom] = useState("");
  const { data } = useQuery({
    queryKey: ["meshes", "runs"],
    enabled: open,
    queryFn: () => api.get<{ runs: MeshRunSummary[] }>("/api/meshes/runs"),
  });

  const pick = async (rid: string) => {
    try {
      const d = await api.get<{ id: string; objects: { id: string }[] }>("/api/meshes/run", { run: rid });
      if (!d.objects.length) {
        toast.error("该轮次没有已交付的物体");
        return;
      }
      const keep = d.objects.some((o) => o.id === captureId) ? captureId : d.objects[0].id;
      onPickRun(d.id, keep);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const openCustom = useMutation({
    mutationFn: () => api.post<MeshRunSummary>("/api/meshes/runs/open", { path: custom.trim() }),
    onSuccess: (r) => {
      void client.invalidateQueries({ queryKey: ["meshes"] });
      setCustom("");
      void pick(r.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="选择精修审核轮次"
      description="若所选轮次包含当前物体，将直接定位到当前物体；否则打开该轮次的第一个物体。"
      width={560}
    >
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          {(data?.runs ?? []).map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => void pick(r.id)}
              className={cx(
                "flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors",
                r.id === currentRunId ? "border-accent bg-accent-soft/40" : "border-line hover:border-line-strong",
              )}
            >
              <span className="truncate font-mono text-[13.5px] font-semibold">{r.name}</span>
              <span className="num text-[12px] text-ink-2">
                {r.objects} 个物体 · 已批准 {r.approved}
              </span>
              <span className="truncate font-mono text-[11px] text-ink-3">{r.path}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-2 border-t border-line pt-3">
          <Input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="或输入自定义轮次根目录路径，如 /home/ubuntu/dyh/refine_..."
            className="flex-1 font-mono text-[12.5px]"
          />
          <Button variant="primary" disabled={!custom.trim()} loading={openCustom.isPending} onClick={() => openCustom.mutate()}>
            打开
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/* ── Bind Material Dialog ── */
function BindMaterialDialog({
  open,
  onOpenChange,
  captureId,
  captureDir,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  captureId: string;
  captureDir: string;
}) {
  const client = useQueryClient();
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<MaterialSummary | null>(null);
  const { data } = useQuery({
    queryKey: ["materials", "bind-mesh-search", q],
    enabled: open,
    queryFn: () => api.get<PageData<MaterialSummary>>("/api/materials", { q, page_size: 10 }),
  });
  const bind = useMutation({
    mutationFn: () =>
      api.post(`/api/meshes/objects/${encodeURIComponent(captureId)}/bind-material`, { material_id: chosen!.id }),
    onSuccess: () => {
      toast.success(`已将 ${chosen?.code} 绑定到 ${captureDir}`);
      void client.invalidateQueries({ queryKey: ["meshes"] });
      void client.invalidateQueries({ queryKey: ["material"] });
      void client.invalidateQueries({ queryKey: ["materials"] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`关联物料到采集 ${captureId}`}
      description={`绑定后会将所选物料的 mesh_path 设为 ${captureDir}（与 8765 采集后台兼容）。`}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={!chosen} loading={bind.isPending} onClick={() => bind.mutate()}>
            绑定到 {chosen?.code ?? "…"}
          </Button>
        </>
      }
    >
      <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索物料编号 M0036 或名称…" className="mb-3" />
      <div className="space-y-1">
        {(data?.items ?? []).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setChosen(m)}
            className={cx(
              "flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left",
              chosen?.id === m.id ? "border-accent bg-accent-soft/50" : "border-transparent hover:bg-sunken",
            )}
          >
            <span className="font-mono text-[12px] text-ink-3">{m.code}</span>
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{m.name}</span>
            <span className="text-[12px] text-ink-3">{m.category_label}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

/* ── Movable Joints & Demo Video Drawer ── */
interface JointItem {
  part: string;
  parent: string;
  type: "revolute" | "prismatic" | "continuous" | "other";
  lower: number | string | null;
  upper: number | string | null;
  desc: string;
}

interface JointVideoItem {
  file: string;
  name: string;
  size: number;
  uploaded_at: string;
  caption: string;
  duration?: number;
  width?: number;
  height?: number;
  frames_status: "pending" | "done" | "failed";
  frames: string[];
  sheet: string | null;
  frames_error?: string;
}

interface JointsDoc {
  object: string;
  rev: number;
  updated_at: string | null;
  joints: JointItem[];
  notes: string;
  videos: JointVideoItem[];
  dir: string;
  capture_exists: boolean;
  summary: MeshJointsSummary | null;
}

const JTYPES: { key: JointItem["type"]; label: string; unit?: string; hint: string }[] = [
  { key: "revolute", label: "转动", unit: "°", hint: "转轴位置、转动方向、最大角度及打开后露出的结构，如：盖子向后翻开约 110°。" },
  { key: "prismatic", label: "滑动", unit: "mm", hint: "滑动方向、最大行程及拉出后露出的结构，如：抽屉向前拉出约 120 mm。" },
  { key: "continuous", label: "连续旋转", hint: "绕哪根轴连续旋转、有无挡位，如：旋钮绕自身中轴无限位旋转。" },
  { key: "other", label: "其他", hint: "运动方式与范围，如：按键按下约 2 mm 后回弹；软管可弯曲。" },
];

function JointsDrawer({
  open,
  onOpenChange,
  captureId,
  onZoomSheet,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  captureId: string;
  onZoomSheet: (url: string, caption: string) => void;
}) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const [joints, setJoints] = useState<JointItem[]>([]);
  const [notes, setNotes] = useState("");
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [rev, setRev] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saveMsg, setSaveMsg] = useState("");
  const [uploading, setUploading] = useState<{ id: string; name: string; pct: number }[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const { data, refetch } = useQuery({
    queryKey: ["meshes", "joints", captureId],
    enabled: open,
    queryFn: () => api.get<JointsDoc>(`/api/meshes/objects/${encodeURIComponent(captureId)}/joints`),
    refetchInterval: (q) => (q.state.data?.videos?.some((v) => v.frames_status === "pending") ? 2500 : false),
  });

  useEffect(() => {
    if (!data) return;
    setRev(data.rev);
    if (!dirty) {
      setJoints(data.joints ?? []);
      setNotes(data.notes ?? "");
      setCaptions(Object.fromEntries((data.videos ?? []).map((v) => [v.file, v.caption || ""])));
      setSaveMsg(data.updated_at ? `已保存 ${data.updated_at.slice(5, 16)}` : "");
    }
  }, [data, dirty]);

  const parseNum = (v: number | string | null) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim().replace(/[°度]|mm$/gi, "").trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  const saveNow = useCallback(
    async (force = false) => {
      if (!dirty && !force) return;
      setSaveMsg("保存中…");
      try {
        const cleaned = joints.map((j) => ({
          ...j,
          lower: j.type === "revolute" || j.type === "prismatic" ? parseNum(j.lower) : null,
          upper: j.type === "revolute" || j.type === "prismatic" ? parseNum(j.upper) : null,
        }));
        const res = await api.post<JointsDoc>(`/api/meshes/objects/${encodeURIComponent(captureId)}/joints`, {
          joints: cleaned,
          notes,
          captions,
          rev,
          force,
        });
        setRev(res.rev);
        setDirty(false);
        setSaveMsg(res.updated_at ? `已保存 ${res.updated_at.slice(5, 16)}` : "已保存");
        void client.invalidateQueries({ queryKey: ["meshes", "object", captureId] });
      } catch (e) {
        setSaveMsg("保存失败：" + errorMessage(e));
      }
    },
    [dirty, joints, notes, captions, rev, captureId, client],
  );

  // Debounced autosave
  useEffect(() => {
    if (!dirty || !open) return;
    const t = window.setTimeout(() => void saveNow(), 900);
    return () => window.clearTimeout(t);
  }, [dirty, open, joints, notes, captions, saveNow]);

  const uploadFiles = (files: FileList | null) => {
    if (!files?.length) return;
    Array.from(files).forEach((file) => {
      const uid = Math.random().toString(36).slice(2);
      setUploading((u) => [...u, { id: uid, name: file.name, pct: 0 }]);
      const xhr = new XMLHttpRequest();
      xhr.open(
        "POST",
        `/api/meshes/objects/${encodeURIComponent(captureId)}/joint-videos?name=${encodeURIComponent(file.name)}`,
      );
      xhr.setRequestHeader("X-Actor", encodeURIComponent(getIdentity()));
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.round((ev.loaded / ev.total) * 100);
          setUploading((u) => u.map((x) => (x.id === uid ? { ...x, pct } : x)));
        }
      };
      xhr.onload = () => {
        setUploading((u) => u.filter((x) => x.id !== uid));
        if (xhr.status >= 200 && xhr.status < 300) {
          toast.success(`视频 ${file.name} 已上传，正在后台抽取关键帧`);
          void refetch();
          void client.invalidateQueries({ queryKey: ["meshes", "object", captureId] });
        } else {
          let msg = `上传失败 (${xhr.status})`;
          try {
            const j = JSON.parse(xhr.responseText);
            msg = j?.error?.message || msg;
          } catch {
            /* ignore */
          }
          toast.error(msg);
        }
      };
      xhr.onerror = () => {
        setUploading((u) => u.filter((x) => x.id !== uid));
        toast.error("网络中断，视频上传失败");
      };
      xhr.send(file);
    });
  };

  const mediaUrl = (rel: string) =>
    `/api/meshes/objects/${encodeURIComponent(captureId)}/joint-media?file=${encodeURIComponent(rel)}`;

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => {
        if (!o && dirty) void saveNow();
        onOpenChange(o);
      }}
      title={`活动关节补充 · ${captureId}`}
      width={520}
      footer={
        <div className="flex w-full items-center justify-between">
          <span className="text-[12px] text-ink-3">{saveMsg}</span>
          <Button
            variant="primary"
            onClick={async () => {
              if (dirty) await saveNow();
              onOpenChange(false);
            }}
          >
            完成
          </Button>
        </div>
      }
    >
      <div className="space-y-4 p-5 text-[13px]">
        <p className="leading-relaxed text-ink-3">
          原始扫描只记录一个静止姿态。为每个可动部件添加一条关节说明并上传演示视频；内容自动保存在采集目录{" "}
          <span className="font-mono text-[11.5px]">{data?.dir}</span>，所有精修轮次返工均可复用。
        </p>

        {data && !data.capture_exists ? (
          <div className="rounded-xl bg-rose-50 px-4 py-3 text-rose-800">
            未找到该物体的 NAS 采集目录，无法保存活动关节说明。
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <b className="text-[13.5px]">关节列表</b>
              <Button
                size="sm"
                icon={<Plus className="size-3.5" />}
                onClick={() => {
                  setJoints([...joints, { part: "", parent: "", type: "revolute", lower: null, upper: null, desc: "" }]);
                  setDirty(true);
                }}
              >
                添加关节
              </Button>
            </div>

            {joints.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-[12.5px] text-ink-3">
                还没有添加关节。盖子、抽屉、旋钮、按键等每个可动部件点“添加关节”填写一条。
              </div>
            ) : (
              <div className="space-y-3">
                {joints.map((j, idx) => {
                  const meta = JTYPES.find((t) => t.key === j.type) || JTYPES[0];
                  return (
                    <Card key={idx} className="space-y-2.5 bg-canvas/60 p-3.5">
                      <div className="flex items-center justify-between text-[12px] font-semibold text-ink-2">
                        <span>关节 {idx + 1}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setJoints(joints.filter((_, k) => k !== idx));
                            setDirty(true);
                          }}
                          className="text-ink-3 hover:text-rose-700"
                        >
                          删除
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-[12px] text-ink-3">
                          <span>活动部件</span>
                          <Input
                            value={j.part}
                            placeholder="例如：盖子"
                            onChange={(e) => {
                              const next = [...joints];
                              next[idx] = { ...j, part: e.target.value };
                              setJoints(next);
                              setDirty(true);
                            }}
                          />
                        </label>
                        <label className="space-y-1 text-[12px] text-ink-3">
                          <span>相对于</span>
                          <Input
                            value={j.parent}
                            placeholder="例如：主体"
                            onChange={(e) => {
                              const next = [...joints];
                              next[idx] = { ...j, parent: e.target.value };
                              setJoints(next);
                              setDirty(true);
                            }}
                          />
                        </label>
                      </div>
                      <Segmented
                        size="sm"
                        value={j.type}
                        onChange={(t) => {
                          const next = [...joints];
                          next[idx] = { ...j, type: t as JointItem["type"] };
                          setJoints(next);
                          setDirty(true);
                        }}
                        options={JTYPES.map((t) => ({ value: t.key, label: t.label }))}
                      />
                      {meta.unit && (
                        <div className="flex items-center gap-2 text-[12.5px] text-ink-2">
                          <span className="text-ink-3">范围</span>
                          <Input
                            value={j.lower ?? ""}
                            placeholder="下限"
                            className="w-24 text-center"
                            onChange={(e) => {
                              const next = [...joints];
                              next[idx] = { ...j, lower: e.target.value };
                              setJoints(next);
                              setDirty(true);
                            }}
                          />
                          <span>~</span>
                          <Input
                            value={j.upper ?? ""}
                            placeholder="上限"
                            className="w-24 text-center"
                            onChange={(e) => {
                              const next = [...joints];
                              next[idx] = { ...j, upper: e.target.value };
                              setJoints(next);
                              setDirty(true);
                            }}
                          />
                          <span className="text-ink-3">{meta.unit}</span>
                        </div>
                      )}
                      <Textarea
                        rows={2}
                        value={j.desc}
                        placeholder={meta.hint}
                        onChange={(e) => {
                          const next = [...joints];
                          next[idx] = { ...j, desc: e.target.value };
                          setJoints(next);
                          setDirty(true);
                        }}
                      />
                    </Card>
                  );
                })}
              </div>
            )}

            <div className="space-y-1.5">
              <b className="text-[13.5px]">其他补充说明</b>
              <Textarea
                rows={3}
                value={notes}
                placeholder="可选：整体说明，例如哪些部件固定不动、内部空腔结构、视频中需注意的细节…"
                onChange={(e) => {
                  setNotes(e.target.value);
                  setDirty(true);
                }}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <b className="text-[13.5px]">演示视频</b>
                <Button size="sm" icon={<Upload className="size-3.5" />} onClick={() => fileRef.current?.click()}>
                  上传视频
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    uploadFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>

              {uploading.map((u) => (
                <Card key={u.id} className="space-y-1.5 p-3">
                  <div className="flex justify-between text-[12px]">
                    <span className="truncate font-medium">{u.name}</span>
                    <span className="num text-ink-3">上传中 {u.pct}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-sunken">
                    <div className="h-full bg-accent transition-all" style={{ width: `${u.pct}%` }} />
                  </div>
                </Card>
              ))}

              {(data?.videos ?? []).map((v) => (
                <Card key={v.file} className="overflow-hidden bg-canvas/60">
                  <video src={mediaUrl(v.file)} controls preload="metadata" className="max-h-56 w-full bg-black" />
                  <div className="space-y-2 p-3">
                    <div className="flex items-center justify-between gap-2 text-[12.5px]">
                      <span className="truncate font-semibold">{v.name}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await confirm({
                            title: `删除视频「${v.name}」？`,
                            danger: true,
                            confirmText: "删除",
                            body: "视频文件与已提取的关键帧拼图将一并删除。",
                          });
                          if (!ok.ok) return;
                          await saveNow();
                          await api.post(`/api/meshes/objects/${encodeURIComponent(captureId)}/joint-videos/delete`, {
                            file: v.file,
                          });
                          void refetch();
                          void client.invalidateQueries({ queryKey: ["meshes", "object", captureId] });
                        }}
                        className="shrink-0 text-[12px] text-ink-3 hover:text-rose-700"
                      >
                        删除
                      </button>
                    </div>
                    <Input
                      value={captions[v.file] ?? v.caption ?? ""}
                      placeholder="可选：这段视频演示了哪个关节或动作"
                      onChange={(e) => {
                        setCaptions({ ...captions, [v.file]: e.target.value });
                        setDirty(true);
                      }}
                    />
                    {v.frames_status === "pending" && (
                      <div className="text-[12px] text-amber-800">正在后台抽取关键帧与总览拼图…</div>
                    )}
                    {v.frames_status === "failed" && (
                      <div className="text-[12px] text-rose-700">关键帧抽取失败：{v.frames_error}</div>
                    )}
                    {v.frames_status === "done" && v.sheet && (
                      <button
                        type="button"
                        onClick={() => onZoomSheet(mediaUrl(v.sheet!), `${v.name} · 关键帧总览 (${v.frames.length} 帧)`)}
                        className="block w-full overflow-hidden rounded-lg border border-line"
                      >
                        <img src={mediaUrl(v.sheet)} alt="关键帧拼图" className="block w-full" />
                      </button>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
