import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode,
  type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, Loader2, Star } from "lucide-react";
import * as RTooltip from "@radix-ui/react-tooltip";

export { clsx as cx };

type Variant = "primary" | "secondary" | "ghost" | "danger" | "subtle";
type Size = "sm" | "md" | "lg";

const variants: Record<Variant, string> = {
  primary: "bg-accent text-white hover:bg-accent-hover shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_1px_2px_rgb(201_100_66/0.3)]",
  secondary: "bg-surface text-ink border border-line hover:border-line-strong hover:bg-[#f8f6ef] shadow-[0_1px_1px_rgb(0_0_0/0.03)]",
  ghost: "text-ink-2 hover:bg-sunken hover:text-ink",
  subtle: "bg-sunken text-ink-2 hover:text-ink hover:bg-[#e8e5de]",
  danger: "bg-surface text-rose-700 border border-rose-200 hover:bg-rose-50",
};
const sizes: Record<Size, string> = {
  sm: "h-7 px-2.5 text-[12.5px] gap-1.5 rounded-md",
  md: "h-9 px-3.5 text-[13.5px] gap-2 rounded-lg",
  lg: "h-10 px-4 text-[14px] gap-2 rounded-lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant; size?: Size; loading?: boolean; icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, icon, className, children, disabled, ...rest }, ref) {
  return (
    <button ref={ref} disabled={disabled || loading}
      className={clsx("inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition-colors select-none",
        "disabled:opacity-50 disabled:pointer-events-none", variants[variant], sizes[size], className)} {...rest}>
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
});

export function IconButton({ label, className, ...rest }: ButtonProps & { label: string }) {
  return (
    <Tip text={label}>
      <Button variant="ghost" size="sm" aria-label={label} className={clsx("w-7 px-0", className)} {...rest} />
    </Tip>
  );
}

/** Hover hint. `delay` (ms) is how long the pointer must rest before it shows — long enough that
 * sweeping across a list doesn't flash a hint for every row. */
export function Tip({ text, children, side = "top", delay = 250 }: { text: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right"; delay?: number }) {
  if (!text) return <>{children}</>;
  return (
    <RTooltip.Root delayDuration={delay}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content side={side} sideOffset={6}
          className="anim-fade z-50 max-w-xs rounded-md bg-ink px-2 py-1 text-[12px] leading-snug text-white shadow-[var(--shadow-pop)]">
          {text}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

export type Tone = "neutral" | "accent" | "amber" | "sky" | "emerald" | "rose" | "violet";
const tones: Record<Tone, string> = {
  neutral: "bg-sunken text-ink-2 ring-line",
  accent: "bg-accent-soft text-accent-ink ring-accent/15",
  amber: "bg-amber-50 text-amber-800 ring-amber-200/70",
  sky: "bg-sky-50 text-sky-800 ring-sky-200/70",
  emerald: "bg-emerald-50 text-emerald-800 ring-emerald-200/70",
  rose: "bg-rose-50 text-rose-700 ring-rose-200/70",
  violet: "bg-violet-50 text-violet-800 ring-violet-200/70",
};
const dots: Record<Tone, string> = {
  neutral: "bg-ink-3", accent: "bg-accent", amber: "bg-amber-500", sky: "bg-sky-500",
  emerald: "bg-emerald-500", rose: "bg-rose-500", violet: "bg-violet-500",
};

export function Badge({ tone = "neutral", dot, children, className }: { tone?: Tone; dot?: boolean; children: ReactNode; className?: string }) {
  return (
    <span className={clsx("inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium whitespace-nowrap ring-1 ring-inset", tones[tone], className)}>
      {dot && <span className={clsx("size-1.5 rounded-full", dots[tone])} />}
      {children}
    </span>
  );
}

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return <div className={clsx("card", className)} {...rest}>{children}</div>;
}

export function SectionTitle({ children, extra, className }: { children: ReactNode; extra?: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex items-center justify-between gap-3", className)}>
      <h3 className="text-[13px] font-semibold tracking-wide text-ink-2">{children}</h3>
      {extra}
    </div>
  );
}

export function Field({ label, hint, error, children, className, required }: {
  label?: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; className?: string; required?: boolean;
}) {
  return (
    <label className={clsx("flex flex-col gap-1.5", className)}>
      {label && <span className="label">{label}{required && <span className="ml-0.5 text-rose-600">*</span>}</span>}
      {children}
      {error ? <span className="text-[12px] text-rose-600">{error}</span>
        : hint && <span className="text-[12px] text-ink-3">{hint}</span>}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={clsx("field", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} rows={3} className={clsx("field resize-y", className)} {...rest} />;
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={clsx("field cursor-pointer appearance-none bg-[length:16px] bg-[right_8px_center] bg-no-repeat pr-8", className)}
      style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238f8b82' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}
      {...rest}>
      {children}
    </select>
  );
}

export function Checkbox({ checked, onChange, indeterminate, label, className }: {
  checked: boolean; onChange: (v: boolean) => void; indeterminate?: boolean; label?: ReactNode; className?: string;
}) {
  return (
    <label className={clsx("inline-flex cursor-pointer items-center gap-2 select-none", className)} onClick={(e) => e.stopPropagation()}>
      <input type="checkbox" checked={checked} ref={(el) => { if (el) el.indeterminate = !!indeterminate; }}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 cursor-pointer rounded border-line-strong accent-[var(--color-accent)]" />
      {label}
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, size = "md" }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; count?: number }[]; size?: "sm" | "md";
}) {
  return (
    <div className="inline-flex rounded-lg bg-sunken p-0.5">
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}
          className={clsx("inline-flex items-center gap-1.5 rounded-md font-medium transition-all whitespace-nowrap",
            size === "sm" ? "h-6 px-2 text-[12px]" : "h-8 px-3 text-[13px]",
            o.value === value ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-ink-2 hover:text-ink")}>
          {o.label}
          {o.count !== undefined && <span className={clsx("num text-[11.5px]", o.value === value ? "text-ink-3" : "text-ink-3/80")}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx("size-4 animate-spin text-ink-3", className)} />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx("animate-pulse rounded-md bg-sunken", className)} />;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      {icon && <div className="mb-1 grid size-11 place-items-center rounded-xl bg-sunken text-ink-3">{icon}</div>}
      <div className="text-[14px] font-medium text-ink">{title}</div>
      {children && <div className="max-w-sm text-[13px] text-ink-3">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Page switcher. Lists show one above and one below; `top` hides it when everything fits on one page,
 * and the bottom one scrolls back up so the new page starts at its first row. */
export function Pagination({ page, pageSize, total, onChange: change, top }: {
  page: number; pageSize: number; total: number; onChange: (p: number) => void; top?: boolean;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const onChange = (p: number) => { change(p); if (!top) document.querySelector("main")?.scrollTo({ top: 0 }); };
  if (total <= pageSize) return top ? null : <div className="text-[12.5px] text-ink-3">共 <span className="num">{total}</span> 项</div>;
  return (
    <div className="flex items-center gap-3 text-[12.5px] text-ink-3">
      <span>共 <span className="num">{total}</span> 项</span>
      <div className="flex items-center gap-1">
        <IconButton label="上一页" disabled={page <= 1} onClick={() => onChange(page - 1)} icon={<ChevronLeft className="size-4" />} />
        <span className="num min-w-14 text-center text-ink-2">{page} / {pages}</span>
        <IconButton label="下一页" disabled={page >= pages} onClick={() => onChange(page + 1)} icon={<ChevronRight className="size-4" />} />
      </div>
    </div>
  );
}

export function Stars({ value, onChange, size = 14 }: { value: number | null; onChange?: (v: number | null) => void; size?: number }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => {
        const on = value !== null && n <= value;
        const star = <Star style={{ width: size, height: size }}
          className={clsx(on ? "fill-amber-400 text-amber-400" : "fill-transparent text-line-strong", onChange && "transition-transform hover:scale-110")} />;
        return onChange
          ? <button key={n} type="button" aria-label={`${n} 分`} onClick={() => onChange(value === n ? null : n)}>{star}</button>
          : <span key={n}>{star}</span>;
      })}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Stat({ label, value, hint, tone = "neutral", onClick }: {
  label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: Tone; onClick?: () => void;
}) {
  const accent: Record<Tone, string> = {
    neutral: "text-ink", accent: "text-accent", amber: "text-amber-700", sky: "text-sky-700",
    emerald: "text-emerald-700", rose: "text-rose-700", violet: "text-violet-700",
  };
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      className={clsx("card group flex min-w-0 flex-col items-start gap-1 px-4 py-3.5 text-left transition-colors",
        onClick && "hover:border-line-strong")}>
      <span className="text-[12.5px] text-ink-3">{label}</span>
      <span className={clsx("num text-[26px] leading-none font-semibold tracking-tight", accent[tone])}>{value}</span>
      {hint && <span className="text-[12px] text-ink-3">{hint}</span>}
    </button>
  );
}

export function Meter({ parts, className }: { parts: { value: number; className: string; label?: string }[]; className?: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  return (
    <div className={clsx("flex h-1.5 w-full overflow-hidden rounded-full bg-sunken", className)}>
      {parts.map((p, i) => p.value > 0 && (
        <div key={i} title={p.label} className={clsx("h-full", p.className)} style={{ width: `${(p.value / total) * 100}%` }} />
      ))}
    </div>
  );
}
