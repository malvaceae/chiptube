import Link from "next/link";
import { BrandIcon } from "@/components/brand-icon";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-10 border-b border-border bg-surface">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 rounded-control text-text transition-opacity hover:opacity-90"
          >
            <BrandIcon className="size-7 shrink-0" />
            <span className="font-accent text-base tracking-wide">ChipTube</span>
          </Link>

          <nav aria-label="Main navigation" className="flex items-center gap-1">
            <Link
              href="/"
              aria-current="page"
              className="flex items-center gap-2 rounded-control border border-border bg-elevated px-3 py-1.5 text-sm font-medium text-text"
            >
              <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
              Home
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-control border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-text-muted">
            <span className="size-1.5 rounded-full bg-track-5" aria-hidden="true" />
            MIDI / SF2
          </span>
        </div>
      </div>
    </header>
  );
}
