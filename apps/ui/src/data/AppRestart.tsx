import { createContext, Fragment, useCallback, useContext, useState, type ReactNode } from "react";

const RestartContext = createContext<() => void>(() => {});

/**
 * Lets the app start over in place, without a page reload.
 *
 * Used when the simulator only comes up after the page did. Every data hook
 * has by then failed its first fetch, and most of them fetch once: mounting
 * the tree again is what gives each of them its first fetch back. Nothing is
 * lost by it, because nothing had loaded.
 */
export function AppRestartProvider({ children }: { children: ReactNode }) {
  const [generation, setGeneration] = useState(0);
  const restart = useCallback(() => setGeneration((n) => n + 1), []);
  return (
    <RestartContext value={restart}>
      <Fragment key={generation}>{children}</Fragment>
    </RestartContext>
  );
}

export function useAppRestart(): () => void {
  return useContext(RestartContext);
}
