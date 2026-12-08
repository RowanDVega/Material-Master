import { useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Box, ClipboardCheck, LayoutGrid, ListChecks, Map, Package, Search, ShoppingCart, UserRound, WifiOff } from "lucide-react";
import { api } from "@/lib/api";
import { useAccount, useIdentity, useLiveUpdates } from "@/lib/hooks";
import { cx, Kbd } from "@/ui/core";
import { CommandPalette } from "./CommandPalette";
import { IdentityDialog, ReviewerDialog } from "./Identity";

const NAV = [
  { to: "/", label: "概览", icon: LayoutGrid, end: true },
  { to: "/tasks", label: "任务", icon: ListChecks },
  { to: "/areas", label: "场景", icon: Map },
  { to: "/review", label: "审核", icon: ClipboardCheck, badge: "review" },
  { to: "/materials", label: "物料", icon: Package },
  { to: "/meshes", label: "Mesh", icon: Box },
  { to: "/purchasing", label: "采购", icon: ShoppingCart },
] as const;

export function Shell() {
  const online = useLiveUpdates();
  const identity = useIdentity();
  const { data: account } = useAccount();
  const [palette, setPalette] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [reviewerOpen, setReviewerOpen] = useState(false);
  const location = useLocation();
  const { data: reviewStats } = useQuery({
    queryKey: ["review-stats"], queryFn: () => api.get<{ pending: number; on_hold: number }>("/api/reviews/stats"),
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { if (!identity) setIdentityOpen(true); }, [identity]);

  const fullBleed = location.pathname.startsWith("/review/session") || /^\/meshes\/.+/.test(location.pathname);

  return (
    <div className="flex h-dvh overflow-hidden">
      <aside className="hidden w-[228px] shrink-0 flex-col border-r border-line bg-[#efebe1] md:flex">
        <div className="flex items-center gap-2.5 px-5 pt-5 pb-6">
          <div className="grid size-8 place-items-center rounded-[9px] bg-accent text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.2)]">
            <svg viewBox="0 0 32 32" className="size-5"><path d="M9 11h14M9 16h9M9 21h11" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" fill="none" /></svg>
          </div>
          <div className="leading-tight">
            <div className="text-[14.5px] font-semibold tracking-tight">任务与物料</div>
            <div className="text-[11.5px] text-ink-3">设计 · 审核 · 采购 · 采集</div>
          </div>
        </div>
        <button onClick={() => setPalette(true)}
          className="mx-3 mb-4 flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-ink-3 transition-colors hover:border-line-strong">
          <Search className="size-3.5" /><span className="flex-1 text-left">搜索任务、物料…</span><Kbd>⌘K</Kbd>
        </button>
        <nav className="flex flex-col gap-0.5 px-3">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={"end" in item}
              className={({ isActive }) => cx("group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] font-medium transition-colors",
                isActive ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.06)] ring-1 ring-line" : "text-ink-2 hover:bg-sunken hover:text-ink")}>
              {({ isActive }) => (<>
                <item.icon className={cx("size-[17px]", isActive ? "text-accent" : "text-ink-3 group-hover:text-ink-2")} strokeWidth={2} />
                <span className="flex-1">{item.label}</span>
                {"badge" in item && reviewStats && reviewStats.pending > 0 && (
                  <span className="num rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800">{reviewStats.pending}</span>
                )}
              </>)}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-1 border-t border-line p-3">
          {!online && (
            <div className="mb-1 flex items-center gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-800">
              <WifiOff className="size-3.5" />实时同步已断开，正在重连
            </div>
          )}
          <FooterButton onClick={() => setIdentityOpen(true)} icon={<UserRound className="size-4" />}
            title={identity || "设置我的名字"} subtitle="操作记录署名" />
          <FooterButton onClick={() => setReviewerOpen(true)} icon={<ClipboardCheck className="size-4" />}
            title={account ? account.username : "审核员登录"} subtitle={account ? "已登录审核员" : "审核需要登录"} />
        </div>
      </aside>
      <main className={cx("min-w-0 flex-1 overflow-y-auto scroll-thin", fullBleed && "bg-surface")}>
        <Outlet />
      </main>
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <IdentityDialog open={identityOpen} onOpenChange={setIdentityOpen} />
      <ReviewerDialog open={reviewerOpen} onOpenChange={setReviewerOpen} />
    </div>
  );
}

function FooterButton({ icon, title, subtitle, onClick }: { icon: ReactNode; title: string; subtitle: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-sunken">
      <span className="grid size-7 place-items-center rounded-full bg-sunken text-ink-2 ring-1 ring-line">{icon}</span>
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[13px] font-medium">{title}</span>
        <span className="block text-[11.5px] text-ink-3">{subtitle}</span>
      </span>
    </button>
  );
}

export function PageHeader({ title, subtitle, actions, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="sticky top-0 z-20 border-b border-line/70 bg-canvas/85 px-8 pt-6 pb-4 backdrop-blur-md">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] leading-tight font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1 text-[13px] text-ink-3">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </header>
  );
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("px-8 py-6", className)}>{children}</div>;
}
