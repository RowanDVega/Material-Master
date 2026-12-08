import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeftRight, Download, ImagePlus, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Button, Card, SectionTitle } from "@/ui/core";
import { useConfirm } from "@/ui/overlay";

export type PhotoRole = "demo" | "instance";
export interface MaterialPhoto { id: string; url: string; thumb: string; role?: PhotoRole; link_id?: string | null }

const LABEL: Record<PhotoRole, string> = { demo: "示范照片", instance: "实例照片" };
const HINT: Record<PhotoRole, string> = {
  demo: "商品长什么样：自动从购买链接抓取。淘宝、天猫、1688 等需要登录的网页抓不到，可以手动上传商品图。",
  instance: "实物长什么样：物料拍照登记、到货时拍照上传。",
};

/** The material page's two photo sections: 示范照片 (from purchase links) and 实例照片 (the real object). */
export function PhotoSections({ materialId, photos, hasLinks }: { materialId: string; photos: MaterialPhoto[]; hasLinks: boolean }) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const inputs = { demo: useRef<HTMLInputElement>(null), instance: useRef<HTMLInputElement>(null) };
  const done = () => client.invalidateQueries();
  const fail = (e: unknown) => toast.error(errorMessage(e));

  const fetchDemo = useMutation({
    mutationFn: () => api.post<{ fetched: number; links: number; failed: { url: string; reason: string }[] }>(
      `/api/materials/${materialId}/demo-photos/fetch`, {}),
    onSuccess: (r) => {
      void done();
      if (r.fetched) toast.success(`已抓取 ${r.fetched} 张示范照片`);
      if (r.failed.length) toast.warning(`${r.failed.length} 个链接没抓到`, { description: r.failed.map((f) => f.reason).join("；") });
      if (!r.fetched && !r.failed.length) toast.info(r.links ? "每个链接都已有示范照片" : "还没有购买链接");
    },
    onError: fail,
  });
  const setRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: PhotoRole }) => api.post(`/api/files/${id}/role`, { role }),
    onSuccess: (_, v) => { void done(); toast.success(`已改为${LABEL[v.role]}`); },
    onError: fail,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/api/files/${id}`), onSuccess: done, onError: fail });

  const upload = (role: PhotoRole, files: FileList | null) => {
    if (!files?.length) return;
    const data = new FormData();
    Array.from(files).forEach((f) => data.append("files", f));
    const id = toast.loading("正在上传照片…");
    api.post<{ order_completed?: boolean }>(`/api/materials/${materialId}/photos?role=${role}`, data)
      .then((result) => { toast.success(result.order_completed ? "照片已上传，已登记采购" : `${LABEL[role]}已上传`, { id }); void done(); })
      .catch((e) => toast.error(errorMessage(e), { id }));
  };

  return (
    <>
      {(["demo", "instance"] as const).map((role) => {
        const list = photos.filter((p) => (p.role ?? "instance") === role);
        const other: PhotoRole = role === "demo" ? "instance" : "demo";
        return (
          <section key={role} className="space-y-3">
            <SectionTitle extra={<div className="flex gap-1">
              {role === "demo" && hasLinks && <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />}
                loading={fetchDemo.isPending} onClick={() => fetchDemo.mutate()}>从链接抓取</Button>}
              <Button size="sm" variant="ghost" icon={<ImagePlus className="size-3.5" />} onClick={() => inputs[role].current?.click()}>上传</Button>
            </div>}>
              {LABEL[role]} <span className="num text-ink-3">{list.length}</span>
            </SectionTitle>
            <input ref={inputs[role]} type="file" accept="image/*,.heic,.heif" multiple className="hidden"
              onChange={(e) => { upload(role, e.target.files); e.target.value = ""; }} />
            <p className="-mt-1.5 text-[12px] text-ink-3">{HINT[role]}</p>
            {list.length ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {list.map((p) => (
                  <div key={p.id} className="group relative aspect-square overflow-hidden rounded-xl ring-1 ring-line">
                    <a href={p.url} target="_blank" rel="noreferrer" title="查看完整大图" aria-label="查看完整大图"><img src={p.thumb} alt="" loading="lazy" className="size-full object-cover transition-transform group-hover:scale-105" /></a>
                    <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100">
                      <button title={`改为${LABEL[other]}`} onClick={() => setRole.mutate({ id: p.id, role: other })}
                        className="grid size-6 place-items-center rounded-full bg-black/55 text-white"><ArrowLeftRight className="size-3" /></button>
                      <button title="删除" onClick={async () => { const r = await confirm({ title: "删除这张照片？", danger: true, confirmText: "删除" });
                        if (r.ok) remove.mutate(p.id); }}
                        className="grid size-6 place-items-center rounded-full bg-black/55 text-white"><Trash2 className="size-3" /></button>
                    </div>
                  </div>
                ))}
              </div>
            ) : <Card className="px-4 py-5 text-center text-[13px] text-ink-3">
              {role === "demo" ? (hasLinks ? "还没有示范照片，可以点「从链接抓取」或手动上传" : "添加购买链接后会自动抓取示范照片") : "还没有实例照片，登记或到货后拍照上传"}
            </Card>}
          </section>
        );
      })}
    </>
  );
}
