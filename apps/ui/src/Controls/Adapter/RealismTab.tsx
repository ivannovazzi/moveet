import { Eyebrow, LList, LRow, Tag } from "@/Dock/DockPanelKit";
import type { ConfigResponse } from "./adapterClient";
import ConfigForm from "./ConfigForm";

interface RealismTabProps {
  config: ConfigResponse | null;
  loading: boolean;
  onSetRealism: (config: Record<string, unknown>) => void;
}

export default function RealismTab({ config, loading, onSetRealism }: RealismTabProps) {
  const realism = config?.realism;
  if (!realism) {
    return (
      <LList>
        <LRow
          tone="idle"
          primary="Realism unavailable"
          secondary="The adapter does not report it"
        />
      </LList>
    );
  }

  const s = realism.status;
  const rows: Array<[string, number]> = [
    ["devices", s.devices],
    ["connected", s.connected],
    ["degraded", s.degraded],
    ["disconnected", s.disconnected],
    ["buffered", s.buffered],
  ];

  return (
    <div>
      <LList>
        <LRow
          tone={s.enabled ? "accent" : "idle"}
          primary="Device realism"
          secondary={"Dropouts, delays and noise, as real devices have them"}
          meta={<Tag tone={s.enabled ? "ok" : "idle"}>{s.enabled ? "On" : "Off"}</Tag>}
        />
        {rows.map(([key, value]) => (
          <LRow
            key={key}
            primary={<span className="block font-normal first-letter:uppercase">{key}</span>}
            meta={<span className="text-meta tabular-nums text-foreground">{value}</span>}
          />
        ))}
      </LList>

      <div className="flex flex-col gap-3 border-t border-border-soft px-4 py-3">
        <Eyebrow>Configuration</Eyebrow>
        <ConfigForm
          key="realism"
          fields={realism.schema}
          initial={realism.config}
          submitLabel="Save"
          loading={loading}
          onSubmit={(values) => onSetRealism(values)}
        />
      </div>
    </div>
  );
}
