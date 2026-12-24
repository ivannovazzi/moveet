import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button, Switch } from "@/components/Inputs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mono } from "@/Dock/DockPanelKit";
import { VEHICLE_TYPES } from "@/lib/conditions";
import { humanize } from "@/lib/scenarioRuns";
import {
  initialValue,
  kindOf,
  labelOf,
  pathKey,
  type JsonSchema,
  type Path,
} from "@/lib/scenarioSchema";
import type { MapPickPurpose } from "@/hooks/useMapPick";
import type { Position } from "@/types";

/** The map pick, shared with start points and the vehicle card. */
export interface PickControl {
  purpose: MapPickPurpose | null;
  start: (purpose: MapPickPurpose) => void;
  cancel: () => void;
}

export interface FormContext {
  /** Messages by path, see `indexIssues`. */
  issues: ReadonlyMap<string, string>;
  /** `undefined` removes the value. */
  onChange: (path: Path, value: unknown) => void;
  pick?: PickControl;
  /** Id of a datalist with the vehicles there are now. */
  vehicleListId?: string;
}

const Context = createContext<FormContext>({ issues: new Map(), onChange: () => {} });
export const SchemaFormProvider = Context.Provider;

export const selectClass =
  "h-7 w-full min-w-0 rounded-md border border-border bg-popover px-1.5 text-meta text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive";
export const inputClass = "h-7 min-w-0 px-2 text-meta md:text-meta";
const linkClass =
  "rounded-[2px] text-meta text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const chipClass = (pressed: boolean) =>
  cn(
    "rounded-md px-2 py-[3px] text-micro font-medium transition-[color,background-color] duration-fast ease-standard",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    pressed
      ? "bg-foreground/[0.06] text-foreground shadow-[inset_0_0_0_1px_var(--color-border-soft)]"
      : "text-muted-foreground hover:bg-foreground/[0.035] hover:text-foreground"
  );

interface FieldProps {
  schema: JsonSchema;
  value: unknown;
  path: Path;
  name: string;
  label: string;
  required: boolean;
}

/** Fields for an object's properties. `only` picks and orders them. */
export function SchemaFields({
  schema,
  value,
  path,
  only,
  omit = [],
}: {
  schema: JsonSchema;
  value: Record<string, unknown>;
  path: Path;
  only?: string[];
  omit?: string[];
}) {
  const names = (only ?? Object.keys(schema.properties ?? {})).filter(
    (name) => schema.properties?.[name] && !omit.includes(name)
  );
  return (
    <>
      {names.map((name) => (
        <Field
          key={name}
          schema={schema.properties![name]}
          value={value[name]}
          path={[...path, name]}
          name={name}
          label={labelOf(name)}
          required={schema.required?.includes(name) ?? false}
        />
      ))}
    </>
  );
}

function Field(props: FieldProps) {
  switch (kindOf(props.schema)) {
    case "group":
      return <GroupField {...props} />;
    case "point":
    case "pair":
      return <PlaceField {...props} />;
    case "list":
      return <ListField {...props} />;
    case "counts":
      return <CountsField {...props} />;
    case "choices":
      return <ChoicesField {...props} />;
    default:
      return <LineField {...props} />;
  }
}

/** A label, one control, and what is wrong with it. */
function Line({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-x-3 gap-y-0.5">
      <Label htmlFor={id} className="text-meta font-normal text-muted-foreground">
        {label}
      </Label>
      {children}
      {error && <FieldError id={`${id}-error`} message={error} className="col-start-2" />}
    </div>
  );
}

function FieldError({
  id,
  message,
  className,
}: {
  id?: string;
  message: string;
  className?: string;
}) {
  return (
    <p id={id} className={cn("break-words text-micro text-status-error", className)}>
      {message}
    </p>
  );
}

function toNumber(text: string): number | undefined {
  const n = Number(text);
  return text.trim() === "" || !Number.isFinite(n) ? undefined : n;
}

function LineField({ schema, value, path, name, label, required }: FieldProps) {
  const id = useId();
  const { issues, onChange, vehicleListId } = useContext(Context);
  const error = issues.get(pathKey(path));
  const invalid = {
    id,
    "aria-invalid": error !== undefined,
    "aria-describedby": error ? `${id}-error` : undefined,
  };
  const kind = kindOf(schema);

  // The one text people write sentences in.
  if (name === "description") {
    return (
      <div className="flex flex-col gap-1">
        <Label htmlFor={id} className="text-meta font-normal text-muted-foreground">
          {label}
        </Label>
        <textarea
          {...invalid}
          rows={2}
          className="field-sizing-content max-h-40 min-h-12 w-full resize-y rounded-md border border-border bg-transparent px-2 py-1.5 text-meta text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
          value={typeof value === "string" ? value : ""}
          placeholder={required ? "" : "Not set"}
          onChange={(e) => onChange(path, e.target.value || (required ? "" : undefined))}
        />
        {error && <FieldError id={`${id}-error`} message={error} />}
      </div>
    );
  }

  let control: ReactNode;
  if (kind === "choice") {
    control = (
      <select
        {...invalid}
        className={selectClass}
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(path, e.target.value || undefined)}
      >
        {!required && (
          <option value="">
            {schema.default === undefined ? "Not set" : `Default (${schema.default})`}
          </option>
        )}
        {schema.enum!.map((option) => (
          <option key={option} value={option}>
            {humanize(option)}
          </option>
        ))}
      </select>
    );
  } else if (kind === "toggle") {
    control = (
      <Switch
        {...invalid}
        size="sm"
        isSelected={value === true}
        onChange={(on) => onChange(path, on || (required ? false : undefined))}
      />
    );
  } else if (kind === "words") {
    control = <WordsInput {...invalid} value={value} required={required} path={path} />;
  } else if (kind === "number") {
    control = (
      <Input
        {...invalid}
        type="number"
        step="any"
        min={schema.minimum ?? schema.exclusiveMinimum}
        max={schema.maximum}
        className={cn(inputClass, mono)}
        value={typeof value === "number" ? value : ""}
        placeholder={
          schema.default === undefined ? (required ? "" : "Not set") : String(schema.default)
        }
        onChange={(e) => onChange(path, toNumber(e.target.value))}
      />
    );
  } else {
    control = (
      <Input
        {...invalid}
        className={inputClass}
        value={typeof value === "string" ? value : ""}
        placeholder={required ? "" : "Not set"}
        list={name === "vehicleId" ? vehicleListId : undefined}
        onChange={(e) => onChange(path, e.target.value || (required ? "" : undefined))}
      />
    );
  }
  return (
    <Line id={id} label={label} error={error}>
      {control}
    </Line>
  );
}

const splitWords = (text: string) =>
  text
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);

/** A list of names, typed with commas. Keeps the text as typed while it means the same list. */
function WordsInput({
  value,
  required,
  path,
  ...input
}: {
  value: unknown;
  required: boolean;
  path: Path;
  id: string;
}) {
  const { onChange } = useContext(Context);
  const words = Array.isArray(value) ? value.map(String) : [];
  const [typed, setTyped] = useState(words.join(", "));
  const same = splitWords(typed).join("\n") === words.join("\n");
  return (
    <Input
      {...input}
      className={inputClass}
      value={same ? typed : words.join(", ")}
      placeholder={required ? "Separate with commas" : "Not set"}
      onChange={(e) => {
        setTyped(e.target.value);
        const next = splitWords(e.target.value);
        onChange(path, next.length > 0 || required ? next : undefined);
      }}
    />
  );
}

function ChoicesField({ schema, value, path, label, required }: FieldProps) {
  const id = useId();
  const { issues, onChange } = useContext(Context);
  const chosen = Array.isArray(value) ? (value as string[]) : [];
  const options = (schema.items || {}).enum ?? [];
  const error = issues.get(pathKey(path));
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="text-meta text-muted-foreground">
        {label}
      </span>
      <div role="group" aria-labelledby={id} className="flex flex-wrap gap-1">
        {options.map((option) => {
          const on = chosen.includes(option);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={on}
              className={chipClass(on)}
              onClick={() => {
                const next = on ? chosen.filter((x) => x !== option) : [...chosen, option];
                onChange(path, next.length > 0 || required ? next : undefined);
              }}
            >
              {humanize(option)}
            </button>
          );
        })}
      </div>
      {error && <FieldError message={error} />}
    </div>
  );
}

/** Numbers by vehicle type. A name that is none is shown too, so that it can be cleared. */
function CountsField({ value, path, label }: FieldProps) {
  const id = useId();
  const { issues, onChange } = useContext(Context);
  const counts = (value ?? {}) as Record<string, unknown>;
  const names = [...new Set<string>([...VEHICLE_TYPES, ...Object.keys(counts)])];
  const problem = issues.get(pathKey(path));
  return (
    <div className="flex flex-col gap-1" role="group" aria-labelledby={id}>
      <span id={id} className="text-meta text-muted-foreground">
        {label}
      </span>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1">
        {names.map((name) => {
          const error = issues.get(pathKey([...path, name]));
          return (
            <label
              key={name}
              className="flex items-center justify-between gap-2 text-meta text-muted-foreground"
            >
              {humanize(name)}
              <Input
                type="number"
                min={0}
                className={cn(inputClass, mono, "w-16")}
                aria-invalid={error !== undefined}
                title={error}
                value={typeof counts[name] === "number" ? (counts[name] as number) : ""}
                placeholder="0"
                onChange={(e) => {
                  const { [name]: _before, ...others } = counts;
                  const count = toNumber(e.target.value);
                  const next = count === undefined ? others : { ...others, [name]: count };
                  onChange(path, Object.keys(next).length > 0 ? next : undefined);
                }}
              />
            </label>
          );
        })}
      </div>
      {problem && <FieldError message={problem} />}
    </div>
  );
}

function GroupField({ schema, value, path, label, required }: FieldProps) {
  const id = useId();
  const { issues, onChange } = useContext(Context);
  const error = issues.get(pathKey(path));
  const present = value !== undefined;
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span id={id} className="text-meta font-medium text-foreground">
          {label}
        </span>
        {!required && (
          <Switch
            size="sm"
            aria-labelledby={id}
            isSelected={present}
            onChange={(on) => onChange(path, on ? initialValue(schema) : undefined)}
          />
        )}
      </div>
      {error && <FieldError message={error} />}
      {(present || required) && (
        <div className="flex flex-col gap-1.5 border-l border-border-soft pl-3">
          <SchemaFields
            schema={schema}
            value={(value ?? {}) as Record<string, unknown>}
            path={path}
          />
        </div>
      )}
    </div>
  );
}

const round = (degrees: number) => Math.round(degrees * 1e6) / 1e6;

/** A button that waits for a map click, or calls the wait off. */
function PickButton({
  path,
  label,
  onPick,
  children,
}: {
  path: Path;
  label: string;
  onPick: (position: Position) => void;
  children: ReactNode;
}) {
  const { pick } = useContext(Context);
  if (!pick) return null;
  const key = pathKey(path);
  const waiting = pick.purpose?.kind === "scenario-point" && pick.purpose.key === key;
  return (
    <button
      type="button"
      className={linkClass}
      aria-pressed={waiting}
      aria-label={`${waiting ? "Cancel picking" : "Pick on map"}: ${label}`}
      onClick={() =>
        waiting
          ? pick.cancel()
          : pick.start({
              kind: "scenario-point",
              key,
              onPick: ([lat, lng]) => onPick([round(lat), round(lng)]),
            })
      }
    >
      {waiting ? "Click the map, or cancel" : children}
    </button>
  );
}

/** A coordinate, as `{lat, lng}` with maybe more fields, or as `[lat, lng]`. */
function PlaceField({ schema, value, path, label, required }: FieldProps) {
  const id = useId();
  const { issues, onChange } = useContext(Context);
  const isPair = kindOf(schema) === "pair";
  const place = (value ?? {}) as Record<string | number, unknown>;
  const [latKey, lngKey] = isPair ? [0, 1] : ["lat", "lng"];

  const write = (key: string | number, next: number | undefined) => {
    const at = { [latKey]: place[latKey], [lngKey]: place[lngKey], [key]: next };
    if (isPair) {
      // JSON has no gaps in an array: the missing half goes as null, and is reported.
      const pair = [at[0] ?? null, at[1] ?? null];
      onChange(path, pair.every((n) => n === null) ? undefined : pair);
      return;
    }
    const { [key]: _before, ...others } = place;
    const point = next === undefined ? others : { ...others, [key]: next };
    onChange(path, Object.keys(point).length > 0 ? point : undefined);
  };
  const setBoth = ([lat, lng]: Position) =>
    onChange(path, isPair ? [lat, lng] : { ...place, lat, lng });

  const errors = [path, [...path, latKey], [...path, lngKey]].map((p) => issues.get(pathKey(p)));
  const error = errors.find((message) => message !== undefined);
  const describedBy = error ? `${id}-error` : undefined;
  const extra = isPair
    ? []
    : Object.keys(schema.properties ?? {}).filter((name) => name !== "lat" && name !== "lng");

  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span id={id} className="text-meta text-muted-foreground">
          {label}
        </span>
        <span className="flex items-center gap-3">
          {!required && value !== undefined && (
            <button
              type="button"
              className={linkClass}
              aria-label={`Clear: ${label}`}
              onClick={() => onChange(path, undefined)}
            >
              Clear
            </button>
          )}
          <PickButton path={path} label={label} onPick={setBoth}>
            Pick on map
          </PickButton>
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {([latKey, lngKey] as const).map((key, i) => (
          <Input
            key={key}
            type="number"
            step="any"
            aria-label={`${label} ${i === 0 ? "latitude" : "longitude"}`}
            aria-invalid={error !== undefined}
            aria-describedby={describedBy}
            placeholder={i === 0 ? "Latitude" : "Longitude"}
            className={cn(inputClass, mono)}
            value={typeof place[key] === "number" ? (place[key] as number) : ""}
            onChange={(e) => write(key, toNumber(e.target.value))}
          />
        ))}
      </div>
      {error && <FieldError id={describedBy} message={error} />}
      {extra.length > 0 && value !== undefined && (
        <SchemaFields schema={schema} value={place} path={path} only={extra} />
      )}
    </div>
  );
}

function ListField({ schema, value, path, name, label }: FieldProps) {
  const { issues, onChange } = useContext(Context);
  const items = Array.isArray(value) ? value : [];
  const itemSchema = schema.items || {};
  const one = label.replace(/s$/, "");
  const error = issues.get(pathKey(path));
  const append = (item: unknown) => onChange(path, [...items, item]);
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      {items.map((item, i) => (
        // Items have no identity of their own, and are only added at the end.
        <div key={i} className="flex flex-col gap-1.5 border-l border-border-soft pl-3">
          <Field
            schema={itemSchema}
            value={item}
            path={[...path, i]}
            name={name}
            label={`${one} ${i + 1}`}
            required
          />
          <button
            type="button"
            className={cn(linkClass, "self-end text-muted-foreground")}
            aria-label={`Remove ${one.toLowerCase()} ${i + 1}`}
            onClick={() =>
              onChange(
                path,
                items.filter((_, j) => j !== i)
              )
            }
          >
            Remove
          </button>
        </div>
      ))}
      {error && <FieldError message={error} />}
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => append(initialValue(itemSchema) ?? {})}>
          Add {one.toLowerCase()}
        </Button>
        {kindOf(itemSchema) === "point" && (
          <PickButton
            path={[...path, items.length]}
            label={`new ${one.toLowerCase()}`}
            onPick={([lat, lng]) => append({ lat, lng })}
          >
            Add on map
          </PickButton>
        )}
      </div>
    </div>
  );
}
