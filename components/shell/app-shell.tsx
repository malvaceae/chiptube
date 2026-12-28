"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isStudio = pathname === "/studio";

  if (isStudio) {
    return <main className="flex w-full flex-1 flex-col">{children}</main>;
  }

  return <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">{children}</main>;
}
