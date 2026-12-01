import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import type { MaterialSummary } from "@/lib/types";
import { Badge, Empty, Skeleton } from "@/ui/core";
import { Dialog } from "@/ui/overlay";

interface Photo { id: string; url: string; thumb: string; role?: "demo" | "instance"; created_at: string }

/** Pick one of a material's existing photos (示范 or 实例) to use, copied, as this registration's 实例照片. */
export function CopyPhotoDialog({ material, onClose, onPick }: {
  material: MaterialSummary; onClose: () => void; onPick: (file: File) => void;
}) {
  const [loading, setLoading] = useState("");
  const detail = useQuery({
    queryKey: ["material", material.id, "photos-for-copy"],
    queryFn: () => api.get<{ photos: Photo[] }>(`/api/materials/${material.id}`),
  });
  const photos = [...(detail.data?.photos ?? [])].sort((a, b) => (a.role === b.role ? 0 : a.role === "instance" ? -1 : 1));

  async function pick(p: Photo) {
    setLoading(p.id);
    try {
      const r = await fetch(p.url, { credentials: "same-origin" });
      if (!r.ok) throw new Error(`照片读取失败（${r.status}）`);
      const blob = await r.blob();
      const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
      onPick(new File([blob], `复制_${material.code}.${ext}`, { type: blob.type || "image/jpeg" }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading("");
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !loading) onClose(); }} title="复制已有照片"
      description={`${material.name} · ${material.code}。选一张已有照片，复制一份作为本次登记的实例照片，之后确认上传。`}>
      {detail.isPending && <div className="grid grid-cols-3 gap-2">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="aspect-square" />)}</div>}
      {detail.isError && <p role="alert" className="text-sm text-rose-700">{errorMessage(detail.error)}</p>}
      {detail.isSuccess && !photos.length && <Empty title="这个物料还没有照片" />}
      <div className="grid grid-cols-3 gap-2">
        {photos.map((p) => (
          <button key={p.id} type="button" disabled={!!loading} onClick={() => void pick(p)}
            className="relative aspect-square overflow-hidden rounded-xl ring-1 ring-line hover:ring-2 hover:ring-accent disabled:opacity-60">
            <img src={p.thumb} alt="" loading="lazy" className="size-full object-cover" />
            <span className="absolute bottom-1 left-1">
              <Badge tone={p.role === "demo" ? "sky" : "emerald"}>{p.role === "demo" ? "示范" : "实例"}</Badge>
            </span>
            {loading === p.id && <span className="absolute inset-0 grid place-items-center bg-white/60 text-[12px]">读取中…</span>}
          </button>
        ))}
      </div>
    </Dialog>
  );
}
