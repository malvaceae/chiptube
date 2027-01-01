import type { CSSProperties, ReactNode } from "react";

export function RollLayout({
  controls,
  matrix,
  pitch = 100,
  children,
}: {
  controls: ReactNode;
  matrix: ReactNode;
  pitch?: number;
  children: ReactNode;
}) {
  return (
    <>
      <div
        className="rollEditor"
        style={{ "--row-height": "calc(var(--rh) * " + pitch / 100 + ")" } as CSSProperties}
      >
        <div className="rollControls">{controls}</div>
        {matrix}
      </div>
      {children}
    </>
  );
}
