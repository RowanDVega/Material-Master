import { useRef, type ChangeEvent, type ReactNode } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, ImagePlus, Package } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import type { MaterialSummary } from "@/lib/types";
import { Badge, Button, Card, Empty, Skeleton } from "@/ui/core";

const ENDPOINT = "/api/photo-archive";
type Photo = { url: string; thumb: string };
type Match = {
  id: string;
  status: "queued" | "matching" | "matched" | "review" | "failed" | "archived";
  message: string;
  material: MaterialSummary | null;
  captured: Photo | null;
  product: Photo | null;
  candidates: { id: string; code: string; name: string; spec: string }[];
};

export type ArchiveComparison = {
  id: string;
  captured: Photo;
  product: Photo | null;
  archived: boolean;
  saving: boolean;
  confirm: () => void;
};

export function PhotoArchivePanel({ area, name, backState, onBack, renderMaterial }: {
  area: string;
  name: string;
  backState: { materialPhotosBack: string };
  onBack: () => void;
  renderMaterial: (material: MaterialSummary, comparison: ArchiveComparison) => ReactNode;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const key = ["photo-archive", area];
  const matches = useQuery({
    queryKey: key,
    queryFn: () => api.get<{ available: boolean; items: Match[] }>(ENDPOINT, { area_id: area }),
    refetchInterval: 3000,
  });
  const sending = useIsMutating({ mutationKey: ["photo-archive-upload", area] });
  const upload = useMutation({
    mutationKey: ["photo-archive-upload", area],
    mutationFn: (photos: File[]) => {
      const form = new FormData();
      form.append("area_id", area);
      for (const photo of photos) form.append("files", photo);
      return api.post(ENDPOINT, form);
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`${ENDPOINT}/${id}/retry`, {}),
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const confirm = useMutation({
    mutationFn: ({ id, material }: { id: string; material: MaterialSummary }) =>
      api.post<{ order_completed: boolean }>(`${ENDPOINT}/${id}/confirm`, { material_id: material.id }),
    onSuccess: (result, { material }) => {
      toast.success(result.order_completed ? `已归档并登记采购：${material.name}` : `已归档：${material.name}`);
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ["materials"] });
      void client.invalidateQueries({ queryKey: ["purchasing"] });
      void client.invalidateQueries({ queryKey: ["material", material.id] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function picked(event: ChangeEvent<HTMLInputElement>) {
    const photos = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!photos.length) return;
    if (photos.length > 8 || photos.some((photo) => photo.size > 20 * 1024 * 1024)) {
      toast.error("每次最多选 8 张，每张不超过 20 MB。");
      return;
    }
    upload.mutate(photos);
  }

  return <>
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" className="min-h-10 !px-2" icon={<ArrowLeft className="size-4" />} onClick={onBack}>返回物料列表</Button>
        <span className="text-sm text-ink-3">{name} · 采购中</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" className="min-h-11 flex-1" icon={<Camera className="size-4" />}
          disabled={matches.data?.available !== true} onClick={() => camera.current?.click()}>拍照</Button>
        <Button className="min-h-11" icon={<ImagePlus className="size-4" />}
          disabled={matches.data?.available !== true} onClick={() => library.current?.click()}>选照片</Button>
      </div>
      <input ref={camera} aria-label="拍摄归档照片" type="file" accept="image/*" capture="environment" hidden onChange={picked} />
      <input ref={library} aria-label="选择归档照片" type="file" accept="image/*,.heic,.heif" multiple hidden onChange={picked} />
      <p className="text-[12px] text-ink-3">{sending ? "照片正在上传，可以继续拍摄。" : "拍完可继续拍，匹配结果会自动更新，确认后才归档。"}</p>
    </Card>
    {matches.isPending && <Skeleton className="h-24" />}
    {matches.isError && <Card className="p-3 text-sm text-rose-700">{errorMessage(matches.error)}
      <button type="button" className="ml-2 underline" onClick={() => void matches.refetch()}>重试</button></Card>}
    {matches.data?.available === false && <p className="text-sm text-rose-700">自动匹配暂时不可用，可返回手动归档。</p>}
    {matches.isSuccess && !matches.data.items.length && <Empty title="还没有待匹配照片" />}
    {matches.data?.items.map((job) => {
      const material = job.material;
      if (material && job.captured && (job.status === "matched" || job.status === "archived")) {
        return renderMaterial(material, {
          id: job.id, captured: job.captured, product: job.product, archived: job.status === "archived",
          saving: confirm.isPending && confirm.variables?.id === job.id,
          confirm: () => confirm.mutate({ id: job.id, material }),
        });
      }
      const waiting = job.status === "queued" || job.status === "matching";
      return <Card key={job.id} className="flex items-start gap-3 p-3">
        {job.captured ? <a href={job.captured.url} target="_blank" rel="noreferrer" className="shrink-0">
          <img src={job.captured.thumb} alt="手机拍摄照片" className="size-16 rounded-lg object-contain ring-1 ring-line" />
        </a> : <Package className="size-8 shrink-0 text-ink-3" />}
        <div className="min-w-0 flex-1 space-y-1">
          <Badge tone={waiting ? "sky" : "amber"}>{job.status === "queued" ? "排队中"
            : job.status === "matching" ? "匹配中" : job.status === "failed" ? "匹配失败" : "待人工查看"}</Badge>
          {job.message && <p className="text-[12px] text-ink-3">{job.message}</p>}
          {job.candidates.length > 0 && <ul className="space-y-0.5 text-[13px]">
            {job.candidates.map((item) => <li key={item.id}>
              <Link to={`/materials/${item.id}`} state={backState} className="break-words text-accent hover:underline">{item.code} {item.name}</Link>
            </li>)}
          </ul>}
          {(job.status === "failed" || job.status === "review") && <Button size="sm" onClick={() => retry.mutate(job.id)}
            disabled={retry.isPending && retry.variables === job.id}>重新匹配</Button>}
        </div>
      </Card>;
    })}
  </>;
}

