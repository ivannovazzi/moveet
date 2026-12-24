import { lazy, useState, type ComponentType } from "react";

export type Preloadable<P> = ComponentType<P> & { preload: () => Promise<void> };

/**
 * `React.lazy` with a `preload`. Once the module is here the component renders
 * in the same pass; `lazy` on its own shows its fallback for a moment even when
 * the module has already been fetched.
 */
export function preloadable<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>
): Preloadable<P> {
  let loaded: ComponentType<P> | undefined;
  let loading: ReturnType<typeof load> | undefined;
  const fetchOnce = () => {
    loading ??= load().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error) => {
        loading = undefined;
        throw error;
      }
    );
    return loading;
  };
  const Lazy = lazy(fetchOnce) as unknown as ComponentType<P>;

  function Component(props: P) {
    // Decided once per mount: changing over later would mount the panel again
    // and lose what was typed in it.
    const [Body] = useState(() => loaded ?? Lazy);
    return <Body {...props} />;
  }
  return Object.assign(Component, {
    preload: async () => {
      await fetchOnce();
    },
  });
}
