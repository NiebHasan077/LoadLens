"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { requestOpening, type Opening } from "@/lib/loadlens/opening";

const OpeningContext = createContext<Opening | null | undefined>(undefined);

/** What only the server knows: undefined until it has answered, and null when no answer came. */
export function useOpening() {
  return useContext(OpeningContext);
}

/** Asks the server once for each page, while the planner on screen loads. */
export function OpeningProvider({ children }: { children: ReactNode }) {
  const [opening, setOpening] = useState<Opening | null>();

  useEffect(() => {
    let isCurrent = true;
    void requestOpening().then((answer) => {
      if (isCurrent) setOpening(answer);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  return <OpeningContext value={opening}>{children}</OpeningContext>;
}
