import Image from "next/image";
import { cn } from "@/lib/utils";

export const BRAND_LOGO_ALT = "KOMORIKO";

/** Intrinsic size of /brand/logo-horizontal.png (trimmed, transparent). */
const HORIZONTAL_W = 900;
const HORIZONTAL_H = 265;

type BrandMarkProps = {
  /** Adds a white tile behind raster logos on dark backgrounds. */
  tone?: "light" | "dark";
  /** Large horizontal lockup (bag mark + Komoriko wordmark), for hero/footer/login blocks. */
  full?: boolean;
  /** Square bag mark only — for tight spaces (sidebar, mobile header). */
  iconOnly?: boolean;
  /** Always show the horizontal bag lockup at a compact height (portal chrome). */
  compact?: boolean;
  className?: string;
  /** Extra classes for the horizontal lockup wrapper (e.g. responsive visibility). */
  wordClassName?: string;
};

function logoSurface(tone: "light" | "dark") {
  return tone === "light" ? "rounded-xl bg-white px-2 py-1 shadow-sm" : "";
}

function MarkIcon({ className, surface }: { className?: string; surface?: string }) {
  return (
    <span className={cn("relative block h-10 w-10 shrink-0 overflow-hidden rounded-lg", surface, className)}>
      <Image
        src="/brand/logo-stack.png"
        alt={BRAND_LOGO_ALT}
        fill
        priority
        className="object-contain"
        sizes="40px"
      />
    </span>
  );
}

function HorizontalLockup({
  className,
  surface,
  heightClass = "h-12",
}: {
  className?: string;
  surface?: string;
  heightClass?: string;
}) {
  return (
    <span className={cn("inline-flex shrink-0 items-center", surface, className)}>
      <Image
        src="/brand/logo-horizontal.png"
        alt={BRAND_LOGO_ALT}
        width={HORIZONTAL_W}
        height={HORIZONTAL_H}
        priority
        className={cn("w-auto", heightClass)}
      />
    </span>
  );
}

/**
 * KOMORIKO brand lockups: square bag mark and the horizontal lockup.
 */
export function BrandMark({
  tone = "dark",
  full = false,
  iconOnly = false,
  compact = false,
  className,
  wordClassName,
}: BrandMarkProps) {
  const surface = logoSurface(tone);

  if (full) {
    return (
      <span className={cn("inline-block w-[min(240px,78vw)]", surface, className)}>
        <Image
          src="/brand/logo-horizontal.png"
          alt={BRAND_LOGO_ALT}
          width={HORIZONTAL_W}
          height={HORIZONTAL_H}
          priority
          className="h-auto w-full"
        />
      </span>
    );
  }

  if (iconOnly) {
    return <MarkIcon className={className} surface={surface} />;
  }

  if (compact) {
    return <HorizontalLockup className={className} surface={surface} heightClass="h-10" />;
  }

  return (
    <span className={cn("flex items-center", className)}>
      <MarkIcon className="sm:hidden" surface={surface} />
      <HorizontalLockup className={cn("hidden sm:inline-flex", wordClassName)} surface={surface} />
    </span>
  );
}
