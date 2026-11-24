import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import * as RDialog from "@radix-ui/react-dialog";
import * as RPopover from "@radix-ui/react-popover";
import * as RMenu from "@radix-ui/react-dropdown-menu";
import { X } from "lucide-react";
import { Button, cx, Textarea } from "./core";

export function Dialog({ open, onOpenChange, title, description, children, footer, width = 520 }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description?: ReactNode;
  children?: ReactNode; footer?: ReactNode; width?: number;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="anim-fade fixed inset-0 z-40 bg-[#1d1c1a]/30 backdrop-blur-[2px]" />
        <RDialog.Content style={{ width: `min(${width}px, calc(100vw - 32px))` }}
          className="anim-pop fixed top-[8vh] left-1/2 z-50 flex max-h-[84vh] -translate-x-1/2 flex-col rounded-2xl border border-line bg-surface shadow-[var(--shadow-pop)] outline-none">
          <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
            <div>
              <RDialog.Title className="text-[16px] font-semibold">{title}</RDialog.Title>
              {description && <RDialog.Description className="mt-1 text-[13px] text-ink-3">{description}</RDialog.Description>}
            </div>
            <RDialog.Close className="-mr-1 rounded-md p-1 text-ink-3 hover:bg-sunken hover:text-ink" aria-label="关闭"><X className="size-4" /></RDialog.Close>
          </div>
          {children && <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>}
          {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function Drawer({ open, onOpenChange, title, children, footer, width = 560 }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; children: ReactNode; footer?: ReactNode; width?: number;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="anim-fade fixed inset-0 z-40 bg-[#1d1c1a]/20" />
        <RDialog.Content style={{ width: `min(${width}px, 100vw)` }}
          className="anim-slide fixed top-0 right-0 bottom-0 z-50 flex flex-col border-l border-line bg-surface shadow-[var(--shadow-pop)] outline-none">
          <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-3.5">
            <RDialog.Title className="min-w-0 truncate text-[15px] font-semibold">{title}</RDialog.Title>
            <RDialog.Close className="rounded-md p-1 text-ink-3 hover:bg-sunken hover:text-ink" aria-label="关闭"><X className="size-4" /></RDialog.Close>
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function Popover({ trigger, children, align = "start", className }: {
  trigger: ReactNode; children: ReactNode; align?: "start" | "center" | "end"; className?: string;
}) {
  return (
    <RPopover.Root>
      <RPopover.Trigger asChild>{trigger}</RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content align={align} sideOffset={6}
          className={cx("anim-pop z-50 rounded-xl border border-line bg-surface p-3 shadow-[var(--shadow-pop)] outline-none", className)}>
          {children}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}

export interface MenuItem { label: ReactNode; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean }

export function Menu({ trigger, items, align = "end" }: { trigger: ReactNode; items: (MenuItem | "sep")[]; align?: "start" | "end" }) {
  return (
    <RMenu.Root>
      <RMenu.Trigger asChild>{trigger}</RMenu.Trigger>
      <RMenu.Portal>
        <RMenu.Content align={align} sideOffset={6}
          className="anim-pop z-50 min-w-44 rounded-xl border border-line bg-surface p-1 shadow-[var(--shadow-pop)]">
          {items.map((item, i) => item === "sep"
            ? <RMenu.Separator key={i} className="my-1 h-px bg-line" />
            : (
              <RMenu.Item key={i} disabled={item.disabled} onSelect={item.onSelect}
                className={cx("flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] outline-none select-none",
                  "data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-sunken",
                  item.danger ? "text-rose-700" : "text-ink")}>
                {item.icon && <span className="text-ink-3 [&>svg]:size-4">{item.icon}</span>}
                {item.label}
              </RMenu.Item>
            ))}
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
  );
}

/* ── confirm(): promise-based confirmation dialog, optionally asking for a reason ── */

interface ConfirmOptions {
  title: ReactNode; body?: ReactNode; confirmText?: string; danger?: boolean;
  reason?: { label: string; required?: boolean; placeholder?: string };
}
type ConfirmResult = { ok: boolean; reason: string };
const ConfirmContext = createContext<(o: ConfirmOptions) => Promise<ConfirmResult>>(async () => ({ ok: false, reason: "" }));

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (r: ConfirmResult) => void }) | null>(null);
  const [reason, setReason] = useState("");
  const confirm = useCallback((options: ConfirmOptions) => new Promise<ConfirmResult>((resolve) => {
    setReason("");
    setState({ ...options, resolve });
  }), []);
  const close = (ok: boolean) => {
    state?.resolve({ ok, reason: reason.trim() });
    setState(null);
  };
  const blocked = !!state?.reason?.required && !reason.trim();
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog open={!!state} onOpenChange={(o) => !o && close(false)} title={state?.title} width={440}
        footer={<>
          <Button variant="ghost" onClick={() => close(false)}>取消</Button>
          <Button variant={state?.danger ? "danger" : "primary"} disabled={blocked} onClick={() => close(true)}>
            {state?.confirmText ?? "确定"}
          </Button>
        </>}>
        <div className="space-y-3 text-[13.5px] text-ink-2">
          {state?.body}
          {state?.reason && (
            <label className="flex flex-col gap-1.5">
              <span className="label">{state.reason.label}</span>
              <Textarea autoFocus value={reason} placeholder={state.reason.placeholder} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
        </div>
      </Dialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  return useContext(ConfirmContext);
}
