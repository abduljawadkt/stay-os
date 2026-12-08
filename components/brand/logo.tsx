import { brand } from "@/config/brand";
import { cn } from "@/lib/utils";

/** The Doorway mark: an arched door standing on a threshold, with a keyhole. The full logo set and its usage rules are
 * in brand/logo (concept A); the tile follows --brand, so it is the lighter teal in dark mode. */
export function LogoMark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cn("shrink-0", className)} aria-hidden>
      <rect width="64" height="64" rx="15" className="fill-brand" />
      <path d="M21 48.5V26.5a11 11 0 0 1 22 0v22M15 48.5h34" fill="none" stroke="white" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M32 28.7a3.8 3.8 0 0 1 1.6 7.25V40a1.6 1.6 0 0 1-3.2 0v-4.05A3.8 3.8 0 0 1 32 28.7z" fill="white" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-[15px] font-semibold tracking-[-0.02em] text-fg">{brand.name}</span>
    </span>
  );
}
