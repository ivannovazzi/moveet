import { Suspense, type ComponentProps } from "react";
import { preloadable } from "@/utils/preloadable";

const MapTree = preloadable(() => import("./Map"));

// The WebGL stack is most of the bytes. It is asked for right away, next to the
// data the map draws, so the shell around it does not wait for it.
void MapTree.preload().catch(() => {});

/** The map, loaded beside the app instead of before it. */
export default function LazyMap(props: ComponentProps<typeof MapTree>) {
  return (
    <Suspense fallback={null}>
      <MapTree {...props} />
    </Suspense>
  );
}
