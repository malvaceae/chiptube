export function BrandIcon({ className = "size-7" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="10"
        fill="#131620"
        stroke="#262C3D"
        strokeWidth="2"
      />
      <rect x="14" y="26" width="9" height="22" rx="2.5" fill="#22D3EE" />
      <rect x="27.5" y="14" width="9" height="24" rx="2.5" fill="#F59E0B" />
      <rect x="27.5" y="42" width="9" height="8" rx="2.5" fill="#22D3EE" />
      <rect x="41" y="20" width="9" height="28" rx="2.5" fill="#FB7185" />
    </svg>
  );
}
