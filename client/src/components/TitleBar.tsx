import type { ReactNode } from "react";
import RouboLogo from "./RouboLogo";

export default function TitleBar({
  projectName,
  children,
}: {
  projectName?: string;
  /** Controls of the window, beside its name: the other end has the window buttons on Linux and Windows. */
  children?: ReactNode;
}) {
  const isMac = window.roubo?.platform === "darwin";

  return (
    <header
      className={`h-10 shrink-0 flex items-center border-b border-border bg-bg-base drag-region ${
        // The window buttons of Linux and Windows lie over this end, and take its clicks.
        children && !isMac ? "pr-36" : ""
      }`}
    >
      <div className={`flex min-w-0 items-center gap-2.5 ${isMac ? "pl-[92px]" : "pl-5"}`}>
        {projectName ? (
          <h1 className="text-11 font-semibold text-text-primary truncate">{projectName}</h1>
        ) : (
          <>
            <RouboLogo className="w-[18px] h-[18px] text-accent shrink-0" />
            <h1 className="text-11 font-bold tracking-[0.2em] uppercase text-text-primary">
              ROUBO
            </h1>
          </>
        )}
        {children && <div className="no-drag-region shrink-0">{children}</div>}
      </div>
    </header>
  );
}
