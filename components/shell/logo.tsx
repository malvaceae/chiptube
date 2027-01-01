import Link from "next/link";

export function Logo({ home = false, onNavigate }: { home?: boolean; onNavigate?: () => void }) {
  return (
    <Link
      className="logo"
      href="/"
      aria-label="ChipTube"
      aria-current={home ? "page" : undefined}
      onNavigate={onNavigate}
    >
      <svg viewBox="0 0 32 32" aria-hidden="true" width="31" height="31">
        <rect x="1" y="1" width="30" height="30" fill="#131620" rx="5" stroke="#303749" />
        <path fill="#22D3EE" d="M5 13h6v12H5zM13 21h6v4h-6z" />
        <path fill="#F59E0B" d="M13 6h6v13h-6z" />
        <path fill="#FB7185" d="M21 9h6v16h-6z" />
      </svg>
      <span>ChipTube</span>
    </Link>
  );
}
