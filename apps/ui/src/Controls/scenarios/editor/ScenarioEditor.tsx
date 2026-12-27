import { useEffect, useId, useMemo, useRef, useState } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { countOf, humanize, slugify } from "@/lib/scenarioRuns";
import { formatClock } from "@/utils/duration";
import {
  initialValue,
  labelOf,
  switchVariant,
  variantsOf,
  type JsonSchema,
  type Path,
} from "@/lib/scenarioSchema";
import { NativeSelect } from "@/components/Inputs";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Eyebrow, LList, LRow, Tag, mono } from "@/Dock/DockPanelKit";
import { PanelErrorState, PanelLoadingState } from "@/Controls/PanelPrimitives";
import type { ScenarioDocument } from "@/types";
import SaveScenarioDialog from "../SaveScenarioDialog";
import {
  addItem,
  draftSaved,
  hideDraft,
  isDirty,
  removeItem,
  select,
  setAt,
  type Draft,
  type DraftState,
  type ItemList,
} from "./draftStore";
import { SchemaFields, SchemaFormProvider, type PickControl } from "./SchemaForm";
import Timeline from "./Timeline";
import { useDraftValidation, useScenarioSchema, type DraftValidation } from "./useScenarioSchema";

type Typed = { type: string } & Record<string, unknown>;

export interface ScenarioEditorProps {
  draft: Draft;
  selected: DraftState["selected"];
  pick?: PickControl;
  vehicles?: { id: string; name: string }[];
  /** A scenario is running or paused; running the draft would cut it short. */
  busy: boolean;
  onSaved: () => void;
  /** Loads and starts the draft. */
  onRun: (doc: ScenarioDocument) => Promise<void>;
}

export default function ScenarioEditor(props: ScenarioEditorProps) {
  const { schema, error, retry } = useScenarioSchema();
  if (error) {
    return (
      <>
        <PanelErrorState onRetry={retry}>{error}</PanelErrorState>
        <Button variant="outline" size="sm" className="self-start" onClick={hideDraft}>
          Back
        </Button>
      </>
    );
  }
  if (!schema) return <PanelLoadingState>Reading the scenario format…</PanelLoadingState>;
  return <Editor {...props} schema={schema} />;
}

function Editor({
  schema,
  draft,
  selected,
  pick,
  vehicles = [],
  busy,
  onSaved,
  onRun,
}: ScenarioEditorProps & { schema: JsonSchema }) {
  const { doc, fileName } = draft;
  const vehicleListId = useId();
  const back = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const validation = useDraftValidation(doc);
  const { issues } = validation;
  const dirty = isDirty(draft);

  useEffect(() => back.current?.focus(), []);

  const actions = useMemo(
    () => variantsOf((schema.properties?.events?.items || undefined)?.properties?.action),
    [schema]
  );
  const assertions = useMemo(
    () => variantsOf(schema.properties?.assertions?.items || undefined),
    [schema]
  );

  const form = useMemo(
    () => ({ issues, onChange: setAt, pick, vehicleListId }),
    [issues, pick, vehicleListId]
  );

  // A pick that waits for a field that goes away would write nowhere.
  const dropPick = () => {
    if (pick?.purpose?.kind === "scenario-point") pick.cancel();
  };

  const isInvalid = (path: Path) => {
    const prefix = `${path.join(".")}.`;
    return [...issues.keys()].some((key) => key.startsWith(prefix) || `${key}.` === prefix);
  };

  const events = doc.events
    .map((event, index) => ({
      index,
      at: event.at,
      type: event.action.type,
      invalid: isInvalid(["events", index]),
    }))
    .sort((a, b) => a.at - b.at || a.index - b.index);

  const selectedEvent = selected?.list === "events" ? doc.events[selected.index] : undefined;
  const blocked = validation.state === "checking" || validation.state === "invalid";

  const run = async () => {
    dropPick();
    setStarting(true);
    await onRun(doc);
    setStarting(false);
  };

  const row = (list: ItemList, index: number) => ({
    selected: selected?.list === list && selected.index === index,
    invalid: isInvalid([list, index]),
    onToggle: (open: boolean) => {
      dropPick();
      select(open ? { list, index } : null);
    },
    onRemove: () => {
      dropPick();
      removeItem(list, index);
    },
  });

  return (
    <SchemaFormProvider value={form}>
      <datalist id={vehicleListId}>
        {vehicles.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </datalist>

      <div className="flex items-center justify-between gap-2">
        <Button
          variant="outline"
          ref={back}
          size="sm"
          onClick={hideDraft}
          title="The draft is kept"
        >
          Back
        </Button>
        <div className="flex gap-1.5">
          <Button variant="outline" size="sm" disabled={blocked} onClick={() => setSaving(true)}>
            Save
          </Button>
          <Button
            size="sm"
            variant="default"
            disabled={blocked || busy || starting}
            title={busy ? "Stop the current run first" : undefined}
            onClick={() => void run()}
          >
            {starting ? "Starting…" : "Run"}
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className={cn(mono, "min-w-0 truncate text-meta text-muted-foreground")}>
          {fileName ?? "not saved yet"}
          {fileName && dirty && ", unsaved changes"}
        </span>
        <ValidationNote validation={validation} />
      </div>
      {validation.warnings.map(({ path, message }) => (
        <div key={path.join(".")} className="flex items-start justify-between gap-2">
          <p className="text-meta text-status-warn">{message}</p>
          <Button variant="outline" size="sm" onClick={() => setAt(path, undefined)}>
            Remove {path.join(" ")}
          </Button>
        </div>
      ))}

      <section aria-label="Scenario details" className="flex flex-col gap-1.5">
        <SchemaFields
          schema={schema}
          value={doc as unknown as Record<string, unknown>}
          path={[]}
          only={["name", "description", "duration"]}
        />
      </section>

      <section aria-label="Timeline" className="flex flex-col gap-2">
        <SectionHead title="Timeline" count={events.length}>
          <AddSelect
            label="Add event"
            variants={actions}
            onAdd={(action) => addItem("events", { at: selectedEvent?.at ?? 0, action })}
          />
        </SectionHead>
        {events.length === 0 ? (
          <p className="text-meta text-muted-foreground">
            No events. The simulation runs for the whole duration without interference.
          </p>
        ) : (
          <>
            <Timeline
              events={events}
              duration={doc.duration}
              selected={selected?.list === "events" ? selected.index : null}
              onSelect={(index) => select({ list: "events", index })}
              onMove={(index, at) => setAt(["events", index, "at"], at)}
            />
            <LList className="-mx-4">
              {events.map(({ index, at, type }) => (
                <ItemRow
                  key={index}
                  {...row("events", index)}
                  kind="event"
                  title={humanize(type)}
                  lead={typeof at === "number" ? formatClock(at) : "?"}
                  detail={
                    at > doc.duration
                      ? "After the end: this event will not run"
                      : describe(doc.events[index].action)
                  }
                  onDuplicate={() => addItem("events", doc.events[index])}
                >
                  <SchemaFields
                    schema={(schema.properties?.events?.items || {}) as JsonSchema}
                    value={doc.events[index] as unknown as Record<string, unknown>}
                    path={["events", index]}
                    only={["at"]}
                  />
                  <VariantFields
                    label="Action"
                    variants={actions}
                    value={doc.events[index].action}
                    path={["events", index, "action"]}
                    issue={issues.get(`events.${index}.action`)}
                    onSwitch={dropPick}
                  />
                </ItemRow>
              ))}
            </LList>
          </>
        )}
      </section>

      <section aria-label="Assertions" className="flex flex-col gap-2">
        <SectionHead title="Assertions" count={doc.assertions?.length ?? 0}>
          <AddSelect
            label="Add assertion"
            variants={assertions}
            onAdd={(assertion) => addItem("assertions", assertion)}
          />
        </SectionHead>
        {!doc.assertions?.length ? (
          <p className="text-meta text-muted-foreground">
            No assertions, so runs of this scenario are not graded.
          </p>
        ) : (
          <LList className="-mx-4">
            {doc.assertions.map((assertion, index) => (
              <ItemRow
                key={index}
                {...row("assertions", index)}
                kind="assertion"
                title={humanize(assertion.type)}
                detail={describe(assertion)}
              >
                <VariantFields
                  label="Assertion"
                  variants={assertions}
                  value={assertion}
                  path={["assertions", index]}
                  issue={issues.get(`assertions.${index}`)}
                />
              </ItemRow>
            ))}
          </LList>
        )}
      </section>

      {saving && (
        <SaveScenarioDialog
          title="Save scenario"
          description={
            fileName
              ? `Keep the name to replace ${fileName}, or change it to save a copy.`
              : "Adds it to the scenario library."
          }
          suggestedName={fileName?.replace(/\.json$/, "") ?? slugify(doc.name)}
          onSave={(name, overwrite) =>
            client.saveScenarioFile(name, doc, overwrite || `${name}.json` === fileName)
          }
          onSaved={(file) => {
            draftSaved(file.fileName, doc);
            setSaving(false);
            toast.success(`Saved ${file.fileName}`);
            onSaved();
          }}
          onClose={() => setSaving(false)}
        />
      )}
    </SchemaFormProvider>
  );
}

function ValidationNote({ validation: { state, issues } }: { validation: DraftValidation }) {
  const text = {
    checking: "Checking…",
    valid: "Valid",
    invalid: `${issues.size} to fix`,
    unknown: "Not checked: no answer from the simulator",
  }[state];
  return (
    <span
      role="status"
      className={cn(
        "shrink-0 text-micro",
        state === "valid" && "text-status-ok",
        state === "invalid" && "text-status-error",
        (state === "checking" || state === "unknown") && "text-muted-foreground"
      )}
    >
      {text}
    </span>
  );
}

function SectionHead({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Eyebrow>
        {title} <span className={cn(mono, "text-muted-foreground")}>{count}</span>
      </Eyebrow>
      {children}
    </div>
  );
}

function AddSelect({
  label,
  variants,
  onAdd,
}: {
  label: string;
  variants: Map<string, JsonSchema>;
  onAdd: (value: Typed) => void;
}) {
  return (
    <NativeSelect
      aria-label={label}
      className="w-40"
      value=""
      onChange={(e) => {
        const variant = variants.get(e.target.value);
        if (variant) onAdd(initialValue(variant) as Typed);
      }}
    >
      <option value="">{label}…</option>
      {[...variants.keys()].map((type) => (
        <option key={type} value={type}>
          {humanize(type)}
        </option>
      ))}
    </NativeSelect>
  );
}

/** The fields of an event's action or an assertion, with its type on top. */
function VariantFields({
  label,
  variants,
  value,
  path,
  issue,
  onSwitch,
}: {
  label: string;
  variants: Map<string, JsonSchema>;
  value: Typed;
  path: Path;
  issue?: string;
  onSwitch?: () => void;
}) {
  const id = useId();
  const variant = variants.get(value.type);
  return (
    <>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3">
        <Label htmlFor={id} className="text-meta font-normal text-muted-foreground">
          {label}
        </Label>
        <NativeSelect
          id={id}
          className="w-full"
          value={value.type}
          onChange={(e) => {
            onSwitch?.();
            setAt(path, switchVariant(value, variant, variants.get(e.target.value)!));
          }}
        >
          {!variant && <option value={value.type}>{value.type}</option>}
          {[...variants.keys()].map((type) => (
            <option key={type} value={type}>
              {humanize(type)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {issue && <p className="text-micro text-status-error">{issue}</p>}
      {variant && <SchemaFields schema={variant} value={value} path={path} omit={["type"]} />}
    </>
  );
}

const degrees = (n: number) => String(Math.round(n * 1e4) / 1e4);

/** The name of a place, or its coordinates. `null` for anything else. */
function placeOf(value: unknown): string | null {
  const { lat, lng, label } = Array.isArray(value)
    ? { lat: value.length === 2 ? value[0] : undefined, lng: value[1], label: undefined }
    : ((value ?? {}) as Record<string, unknown>);
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  return typeof label === "string" && label ? label : `${degrees(lat)}, ${degrees(lng)}`;
}

/** The places in an action or assertion, from the first to the last. */
function describePlaces(values: unknown[]): string[] {
  const places = values.flatMap((value) => {
    const place = placeOf(value);
    if (place) return [place];
    return Array.isArray(value) ? value.flatMap((item) => placeOf(item) ?? []) : [];
  });
  if (places.length < 2) return places;
  const between = places.length - 2;
  return [
    `${places[0]} to ${places[places.length - 1]}`,
    ...(between > 0 ? [`${countOf(between, "stop")} between`] : []),
  ];
}

/** Where an action or assertion takes place and its simple values, on one line. */
function describe({ type: _type, label, ...rest }: Typed): string {
  if (typeof label === "string" && label) return label;
  const places = describePlaces(Object.values(rest));
  const values = Object.entries(rest).flatMap(([key, value]) => {
    if (Array.isArray(value) && value.some(placeOf)) return [];
    if (typeof value === "string" || typeof value === "number") {
      return [`${labelOf(key).toLowerCase()} ${value}`];
    }
    if (Array.isArray(value) && typeof value[0] === "object") {
      return [`${value.length} ${labelOf(key).toLowerCase()}`];
    }
    return [];
  });
  return [...places, ...values].slice(0, 3).join(", ");
}

function ItemRow({
  kind,
  title,
  lead,
  detail,
  selected,
  invalid,
  onToggle,
  onRemove,
  onDuplicate,
  children,
}: {
  kind: "event" | "assertion";
  title: string;
  lead?: string;
  detail: string;
  selected: boolean;
  invalid: boolean;
  onToggle: (open: boolean) => void;
  onRemove: () => void;
  onDuplicate?: () => void;
  children: React.ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  // An event picked on the timeline, or just added, may be out of view.
  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const name = lead ? `${title} at ${lead}` : title;
  return (
    <div
      ref={row}
      className={cn(
        "flex flex-col border-t border-border-soft first:border-t-0",
        selected && "rounded-md bg-foreground/[0.04]"
      )}
    >
      <LRow
        tone={invalid ? "error" : selected ? "accent" : "idle"}
        primary={
          <span className="inline-flex items-baseline gap-2">
            {lead && <span className={cn(mono, "text-meta text-muted-foreground")}>{lead}</span>}
            {title}
          </span>
        }
        secondary={detail || undefined}
        meta={
          <span className="flex items-center gap-2">
            {invalid && <Tag tone="error">Fix</Tag>}
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={selected}
              aria-label={`${selected ? "Close" : "Edit"} ${kind}: ${name}`}
              onClick={() => onToggle(!selected)}
            >
              {selected ? "Done" : "Edit"}
            </Button>
          </span>
        }
      />
      {selected && (
        <div role="group" aria-label={`Edit ${name}`} className="flex flex-col gap-2 px-3 pb-3">
          {children}
          <div className="flex justify-end gap-1.5 pt-1">
            {onDuplicate && (
              <Button size="sm" variant="ghost" onClick={onDuplicate}>
                Duplicate
              </Button>
            )}
            <Button size="sm" variant="ghost" className="text-status-error" onClick={onRemove}>
              Remove {kind}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
