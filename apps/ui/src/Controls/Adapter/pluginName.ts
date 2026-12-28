import type { PluginInfo } from "./adapterClient";

/** What people call a source or sink. Its type, when the adapter does not list it. */
export function pluginName(plugins: PluginInfo[] | undefined, type: string): string {
  return plugins?.find((plugin) => plugin.type === type)?.name || type;
}
