import { lazy, useState, type ComponentType } from "react";

export type Preloadable<P> = ComponentType<P> & { preload: () => Promise<void> };

/**
 * How soon after a failed load a render still belongs to that failure. React
 * renders again at once to be sure of an error; a person who presses Retry
 * takes longer.
 */
const SAME_FAILURE_MS = 250;

/**
 * `React.lazy` with a `preload`. Once the module is here the component renders
 * in the same pass; `lazy` on its own shows its fallback for a moment even when
 * the module has already been fetched. A load that failed is tried again the
 * next time the component is mounted; `lazy` would keep the error for good.
 */
export function preloadable<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>
): Preloadable<P> {
  let loaded: ComponentType<P> | undefined;
  let failedAt: number | undefined;
  let attempt: { module: ReturnType<typeof load>; Lazy: ComponentType<P> } | undefined;

  const start = () => {
    failedAt = undefined;
    const module = load().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error) => {
        failedAt = performance.now();
        throw error;
      }
    );
    attempt = { module, Lazy: lazy(() => module) as unknown as ComponentType<P> };
    return attempt;
  };

  const body = () => {
    if (loaded) return loaded;
    const retry = failedAt !== undefined && performance.now() - failedAt > SAME_FAILURE_MS;
    return (attempt && !retry ? attempt : start()).Lazy;
  };

  // biome-ignore lint/correctness/noComponentHookFactories: a factory by design; callers run it once, at module level.
  function Component(props: P) {
    // Decided once per mount: changing over later would mount the panel again
    // and lose what was typed in it.
    const [Body] = useState(body);
    return <Body {...props} />;
  }
  return Object.assign(Component, {
    preload: async () => {
      await (attempt && failedAt === undefined ? attempt : start()).module;
    },
  });
}
