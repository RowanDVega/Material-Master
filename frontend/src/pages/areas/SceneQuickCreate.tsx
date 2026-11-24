import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Button, Field, IconButton, Input, Textarea } from "@/ui/core";
import { Dialog } from "@/ui/overlay";

export function SceneQuickCreate({ areaId, onCreated }: { areaId: string; onCreated: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "" });
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: () => api.post<{ id: string }>("/api/scenes", { area_id: areaId, ...form }),
    onSuccess: (r) => {
      client.invalidateQueries({ queryKey: ["areas"] });
      onCreated(r.id);
      setOpen(false);
      setForm({ name: "", description: "" });
      toast.success("已新建场景");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <>
      <IconButton label="新建场景" className="h-9 w-9" icon={<Plus className="size-4" />} onClick={() => setOpen(true)} disabled={!areaId} />
      <Dialog open={open} onOpenChange={setOpen} title="新建场景" width={420}
        footer={<Button variant="primary" disabled={!form.name.trim()} loading={create.isPending} onClick={() => create.mutate()}>创建</Button>}>
        <div className="space-y-3">
          <Field label="场景名称" required><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：花店" /></Field>
          <Field label="说明"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} /></Field>
        </div>
      </Dialog>
    </>
  );
}
