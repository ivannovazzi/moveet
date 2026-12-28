import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TrashIcon } from "@/components/Icons";
import { CreateButton, PanelEmptyState, PanelToolbar } from "@/Controls/PanelPrimitives";
import { Eyebrow, LList, LRow, Tag } from "@/Dock/DockPanelKit";
import { count } from "@/lib/plural";
import type { HealthResponse, ConfigResponse } from "./adapterClient";
import ConfigForm from "./ConfigForm";
import PluginIcon from "./PluginIcon";
import { pluginName } from "./pluginName";

interface SinksTabProps {
  health: HealthResponse;
  config: ConfigResponse | null;
  loading: boolean;
  /** Resolves to why the adapter refused, or nothing when it is done. */
  onAdd: (type: string, config?: Record<string, unknown>) => Promise<string | undefined>;
  onRemove: (type: string) => void;
}

/** Render a (redacted) config value for the read-only summary line. */
function formatConfigValue(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** One-line monospace digest of a sink's config for the row's secondary line. */
function summarize(current: Record<string, unknown> | undefined): string {
  if (!current) return "no config";
  const entries = Object.entries(current);
  if (entries.length === 0) return "no config";
  return entries.map(([k, v]) => `${k}=${formatConfigValue(v)}`).join(" · ");
}

export default function SinksTab({ health, config, loading, onAdd, onRemove }: SinksTabProps) {
  const [addingType, setAddingType] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [editingType, setEditingType] = useState<string | null>(null);

  const activeSinks = health.sinks;
  const availableToAdd = health.availableSinks.filter(
    (s) => !activeSinks.some((a) => a.type === s.type)
  );
  const addPlugin = health.availableSinks.find((s) => s.type === addingType);

  return (
    <div>
      <PanelToolbar
        summary={activeSinks.length === 0 ? "No sinks" : count(activeSinks.length, "active sink")}
      >
        {availableToAdd.length > 0 && !showAdd && (
          <CreateButton onClick={() => setShowAdd(true)}>Add sink</CreateButton>
        )}
      </PanelToolbar>

      <LList>
        {activeSinks.length === 0 && !showAdd && (
          <PanelEmptyState className="my-2" title="No active sinks">
            A sink receives the position reports. Add one to publish them.
          </PanelEmptyState>
        )}

        {activeSinks.map((sink) => {
          const schema =
            health.availableSinks.find((s) => s.type === sink.type)?.configSchema ?? [];
          const name = pluginName(health.availableSinks, sink.type);
          const current = config?.sinkConfig[sink.type];
          const isEditing = editingType === sink.type;
          const tone = sink.healthy ? "ok" : "error";
          return (
            <Fragment key={sink.type}>
              <LRow
                tone={tone}
                lead={<PluginIcon type={sink.type} className="-mt-1" />}
                primary={name}
                secondary={summarize(current)}
                meta={
                  <>
                    <Tag tone={tone}>{sink.healthy ? "OK" : "Down"}</Tag>
                    {schema.length > 0 && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingType(isEditing ? null : sink.type)}
                        aria-label={`${isEditing ? "Cancel editing" : "Edit"} ${name}`}
                      >
                        {isEditing ? "Cancel" : "Edit"}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => onRemove(sink.type)}
                      aria-label={`Remove ${name}`}
                    >
                      <TrashIcon />
                    </Button>
                  </>
                }
              />
              {isEditing && schema.length > 0 && (
                <div className="px-4 pb-3 pt-1">
                  <ConfigForm
                    key={`edit-${sink.type}`}
                    fields={schema}
                    initial={current}
                    submitLabel="Save"
                    loading={loading}
                    onSubmit={async (values) => {
                      const error = await onAdd(sink.type, values);
                      if (!error) setEditingType(null);
                      return error;
                    }}
                  />
                </div>
              )}
            </Fragment>
          );
        })}
      </LList>

      {availableToAdd.length > 0 && showAdd && (
        <div className="flex flex-col gap-3 border-t border-border-soft px-4 py-3 first:border-t-0">
          <div className="flex items-center justify-between">
            <Eyebrow>Add sink</Eyebrow>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setShowAdd(false);
                setAddingType("");
              }}
            >
              Cancel
            </Button>
          </div>
          <Select value={addingType} onValueChange={(key) => setAddingType(String(key))}>
            <SelectTrigger className="h-8 w-full" aria-label="Sink type">
              <SelectValue placeholder="Pick a type" />
            </SelectTrigger>
            <SelectContent>
              {availableToAdd.map((s) => (
                <SelectItem key={s.type} value={s.type}>
                  <PluginIcon type={s.type} />
                  {s.name || s.type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {addPlugin && addPlugin.configSchema.length > 0 && (
            <ConfigForm
              key={addingType}
              fields={addPlugin.configSchema}
              initial={config?.sinkConfig[addingType]}
              submitLabel="Add"
              loading={loading}
              onSubmit={async (values) => {
                const error = await onAdd(addingType, values);
                if (!error) {
                  setAddingType("");
                  setShowAdd(false);
                }
                return error;
              }}
            />
          )}

          {addPlugin && addPlugin.configSchema.length === 0 && (
            <Button
              size="sm"
              disabled={loading}
              onClick={() => {
                onAdd(addingType);
                setAddingType("");
                setShowAdd(false);
              }}
            >
              {loading ? "Adding…" : "Add sink"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
