import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { count } from "@/lib/plural";
import { Eyebrow, LList, LRow, Tag } from "@/Dock/DockPanelKit";
import type { HealthResponse, ConfigResponse } from "./adapterClient";
import ConfigForm from "./ConfigForm";
import PluginIcon from "./PluginIcon";
import { pluginName } from "./pluginName";

interface SourceTabProps {
  health: HealthResponse;
  config: ConfigResponse | null;
  loading: boolean;
  /** Resolves to why the adapter refused, or nothing when it is done. */
  onConnect: (type: string, config?: Record<string, unknown>) => Promise<string | undefined>;
}

export default function SourceTab({ health, config, loading, onConnect }: SourceTabProps) {
  const [selectedType, setSelectedType] = useState<string>(health.source?.type ?? "");

  const plugin = health.availableSources.find((s) => s.type === selectedType);
  const currentConfig =
    config && selectedType === config.activeSource ? config.sourceConfig[selectedType] : undefined;

  const sourceTone = !health.source ? "idle" : health.source.healthy ? "ok" : "error";
  const sourceTag = !health.source ? "None" : health.source.healthy ? "Live" : "Down";

  return (
    <div>
      <LList>
        <LRow
          tone={sourceTone}
          lead={
            health.source ? <PluginIcon type={health.source.type} className="-mt-1" /> : undefined
          }
          primary={
            health.source
              ? pluginName(health.availableSources, health.source.type)
              : "No source connected"
          }
          secondary={`${count(health.availableSources.length, "source")} available`}
          meta={<Tag tone={sourceTone}>{sourceTag}</Tag>}
        />
      </LList>

      <div className="flex flex-col gap-3 border-t border-border-soft px-4 py-3">
        <label className="flex flex-col gap-1.5">
          <Eyebrow>Source type</Eyebrow>
          <Select value={selectedType} onValueChange={(key) => setSelectedType(String(key))}>
            <SelectTrigger className="h-8 w-full" aria-label="Source type">
              <SelectValue placeholder="Pick a source" />
            </SelectTrigger>
            <SelectContent>
              {health.availableSources.map((s) => (
                <SelectItem key={s.type} value={s.type}>
                  <PluginIcon type={s.type} />
                  {s.name || s.type}
                  {health.source?.type === s.type ? " (active)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        {plugin && plugin.configSchema.length > 0 && (
          <ConfigForm
            key={selectedType}
            fields={plugin.configSchema}
            initial={currentConfig}
            submitLabel="Connect"
            loading={loading}
            onSubmit={(values) => onConnect(selectedType, values)}
          />
        )}

        {plugin && plugin.configSchema.length === 0 && (
          <Button
            size="sm"
            disabled={loading || !selectedType}
            onClick={() => onConnect(selectedType)}
          >
            {loading ? "Connecting…" : "Connect source"}
          </Button>
        )}

        {!plugin && (
          <p className="text-meta text-muted-foreground">
            Choose a source type to view its configuration.
          </p>
        )}
      </div>
    </div>
  );
}
