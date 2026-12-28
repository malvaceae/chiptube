import Link from "next/link";

export function Brand({ current = false }: { current?: boolean }) {
  return (
    <Link
      href="/"
      aria-label="ChipTube"
      aria-current={current ? "page" : undefined}
      className="brand"
    >
      <svg viewBox="0 0 32 32" aria-hidden="true" width="31" height="31">
        <rect x="1" y="1" width="30" height="30" fill="#131620" rx="5" stroke="#303749" />
        <path fill="#22D3EE" d="M6 13h5v11H6zM14 21h4v4h-4z" />
        <path fill="#F59E0B" d="M14 7h4v12h-4z" />
        <path fill="#FB7185" d="M21 10h5v14h-5z" />
      </svg>
      <span className="brand-label">
        <span className="wordmark">ChipTube</span>
      </span>
    </Link>
  );
}
