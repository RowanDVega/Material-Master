import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage, getIdentity, setIdentity } from "@/lib/api";
import { useAccount } from "@/lib/hooks";
import type { Account } from "@/lib/types";
import { Button, Field, Input, Segmented } from "@/ui/core";
import { Dialog } from "@/ui/overlay";

export function IdentityDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [name, setName] = useState(getIdentity());
  useEffect(() => { if (open) setName(getIdentity()); }, [open]);
  const save = () => {
    if (!name.trim()) return;
    setIdentity(name);
    onOpenChange(false);
    toast.success(`你好，${name.trim()}`);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="我是谁" width={420}
      description="名字只保存在这台电脑的浏览器里，用于在任务和物料的历史中署名。局域网内查看和编辑不需要登录。"
      footer={<Button variant="primary" onClick={save} disabled={!name.trim()}>保存</Button>}>
      <Field label="你的名字">
        <Input autoFocus value={name} placeholder="例如：杜禹衡" onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && save()} />
      </Field>
    </Dialog>
  );
}

export function ReviewerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const client = useQueryClient();
  const { data: account } = useAccount();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [form, setForm] = useState({ username: "", password: "" });
  const submit = useMutation({
    mutationFn: () => api.post<{ account: Account }>(`/api/auth/${mode}`, form),
    onSuccess: (r) => {
      client.setQueryData(["account"], r.account);
      client.invalidateQueries({ queryKey: ["reviews"] });
      toast.success(`已登录：${r.account.username}`);
      onOpenChange(false);
      setForm({ username: "", password: "" });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const logout = useMutation({
    mutationFn: () => api.post("/api/auth/logout"),
    onSuccess: () => {
      client.setQueryData(["account"], null);
      client.invalidateQueries({ queryKey: ["reviews"] });
      onOpenChange(false);
      toast("已退出审核员账号");
    },
  });
  if (account) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title="审核员账号" width={400}
        footer={<>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>关闭</Button>
          <Button variant="danger" loading={logout.isPending} onClick={() => logout.mutate()}>退出登录</Button>
        </>}>
        <p className="text-[13.5px] text-ink-2">当前已登录：<b className="text-ink">{account.username}</b>。退出时会释放你正在领取的审核。</p>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="审核员" width={400}
      description="只有领取和决定审核需要登录，其他操作局域网内可直接使用。"
      footer={<Button variant="primary" loading={submit.isPending} disabled={!form.username || !form.password}
        onClick={() => submit.mutate()}>{mode === "login" ? "登录" : "注册并登录"}</Button>}>
      <div className="space-y-4">
        <Segmented value={mode} onChange={setMode} options={[{ value: "login", label: "登录" }, { value: "register", label: "注册新账号" }]} />
        <Field label="用户名"><Input autoFocus value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
        <Field label="密码"><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && form.username && form.password && submit.mutate()} /></Field>
      </div>
    </Dialog>
  );
}
