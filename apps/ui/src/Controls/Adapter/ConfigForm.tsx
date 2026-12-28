import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronDown } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { AdvancedGroup, ConfigField } from "./adapterClient";

interface ConfigFormProps {
  fields: ConfigField[];
  initial?: Record<string, unknown>;
  submitLabel: string;
  loading?: boolean;
  /** May resolve to why the values were refused. */
  onSubmit: (values: Record<string, unknown>) => unknown;
}

const GROUPS: Array<[AdvancedGroup, string]> = [
  ["connection", "Connection"],
  ["delivery", "Delivery"],
  ["payload", "Payload"],
  ["vehicles", "Vehicles"],
  ["tls", "TLS"],
];

/** A required field is always in sight, whatever its marker says. So is one with an unknown marker. */
const isAdvanced = (field: ConfigField) =>
  !field.required && GROUPS.some(([group]) => group === field.advanced);

/** Settings from the environment are text, so "5000" is the default 5000. */
function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const isChanged = (field: ConfigField, value: unknown) =>
  asText(value) !== asText(getInitialValue(field));

/**
 * The placeholder as a line of its own, for the fields that cannot show it
 * themselves: a switch, a choice, and one that starts filled in.
 */
function hint(field: ConfigField): string | undefined {
  const shownInField =
    field.type !== "boolean" && field.type !== "select" && asText(field.default) === "";
  return shownInField ? undefined : field.placeholder;
}

function getInitialValue(field: ConfigField, initial?: Record<string, unknown>): unknown {
  if (initial && field.name in initial) return initial[field.name];
  if (field.default !== undefined) return field.default;
  if (field.type === "boolean") return false;
  if (field.type === "number") return 0;
  return "";
}

export default function ConfigForm({
  fields,
  initial,
  submitLabel,
  loading,
  onSubmit,
}: ConfigFormProps) {
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const v: Record<string, unknown> = {};
    for (const f of fields) v[f.name] = getInitialValue(f, initial);
    return v;
  });

  const advanced = fields.filter(isAdvanced);
  const changed = advanced.filter((field) => isChanged(field, values[field.name])).length;
  // Something set in there is worth seeing at once.
  const [showAdvanced, setShowAdvanced] = useState(changed > 0);
  const advancedId = useId();
  const formRef = useRef<HTMLFormElement>(null);

  /** Opened before the browser or the form moves the focus to a field in there. */
  const revealAdvanced = () => flushSync(() => setShowAdvanced(true));

  const set = (name: string, value: unknown) => setValues((prev) => ({ ...prev, [name]: value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed: Record<string, unknown> = {};
    for (const f of fields) {
      if (f.type === "json" && typeof values[f.name] === "string") {
        const str = values[f.name] as string;
        if (str.trim()) {
          try {
            parsed[f.name] = JSON.parse(str);
          } catch {
            setJsonError(`"${f.label}" contains invalid JSON`);
            if (isAdvanced(f)) revealAdvanced();
            formRef.current
              ?.querySelector<HTMLElement>(`[data-field="${f.name}"] textarea`)
              ?.focus();
            return;
          }
        }
      } else {
        parsed[f.name] = values[f.name];
      }
    }
    setJsonError(null);
    // The adapter names the field it refuses.
    const error = await onSubmit(parsed);
    if (
      typeof error === "string" &&
      advanced.some((field) => new RegExp(`\\b${field.name}\\b`).test(error))
    ) {
      setShowAdvanced(true);
    }
  };

  const renderField = (field: ConfigField) => {
    const line = hint(field);
    return (
      <label key={field.name} data-field={field.name} className="flex flex-col gap-1.5 text-label">
        <span className="font-medium text-foreground">
          {field.label}
          {field.required && <span className="ml-0.5 text-status-error">*</span>}
        </span>
        {line && <span className="text-meta text-muted-foreground">{line}</span>}
        {renderInput(field, values[field.name], set)}
      </label>
    );
  };

  return (
    <form ref={formRef} className="flex flex-col gap-3" onSubmit={handleSubmit}>
      {fields.filter((field) => !isAdvanced(field)).map(renderField)}
      {advanced.length > 0 && (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            aria-expanded={showAdvanced}
            aria-controls={advancedId}
            onClick={() => setShowAdvanced((shown) => !shown)}
            className={cn(
              "-ml-1 flex items-center gap-1 self-start rounded-md px-1 py-0.5 text-meta font-medium",
              "text-muted-foreground transition-colors duration-fast ease-standard",
              "hover:text-foreground focus-ring"
            )}
          >
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-3 transition-transform duration-fast ease-standard",
                !showAdvanced && "-rotate-90"
              )}
            />
            Advanced
            {changed > 0 && <span className="font-normal">· {changed} changed</span>}
          </button>
          {/* Stays in the page while closed, so that the browser still checks its fields. */}
          <div
            id={advancedId}
            hidden={!showAdvanced}
            onInvalidCapture={showAdvanced ? undefined : revealAdvanced}
            className={cn("flex-col gap-4", showAdvanced && "flex")}
          >
            {GROUPS.map(([group, label]) => {
              const members = advanced.filter((field) => field.advanced === group);
              if (members.length === 0) return null;
              return (
                <fieldset key={group} className="flex min-w-0 flex-col gap-3">
                  <legend className="mb-2 text-meta font-semibold text-muted-foreground">
                    {label}
                  </legend>
                  {members.map(renderField)}
                </fieldset>
              );
            })}
          </div>
        </div>
      )}
      {jsonError && (
        <div role="alert" className="text-meta text-status-error">
          {jsonError}
        </div>
      )}
      <Button type="submit" size="sm" className="self-start" disabled={loading}>
        {loading ? `${submitLabel}…` : submitLabel}
      </Button>
    </form>
  );
}

const inputCls = "h-8";

function renderInput(
  field: ConfigField,
  value: unknown,
  set: (name: string, value: unknown) => void
) {
  switch (field.type) {
    case "boolean":
      return (
        <span className="flex items-center justify-between gap-2">
          <span className="text-meta text-muted-foreground">
            {value === true ? "Enabled" : "Disabled"}
          </span>
          <Switch
            checked={Boolean(value)}
            onCheckedChange={(selected) => set(field.name, selected)}
          />
        </span>
      );
    case "number":
      return (
        <Input
          type="number"
          // Which numbers are allowed is up to the adapter. The browser would count
          // whole steps from the last value, and refuse 20 after 1.5.
          step="any"
          className={inputCls}
          value={String(value as number)}
          placeholder={field.placeholder}
          required={field.required}
          aria-label={field.label}
          onChange={(e) => set(field.name, Number(e.target.value))}
        />
      );
    case "password":
      return (
        <Input
          type="password"
          className={inputCls}
          value={value as string}
          placeholder={field.placeholder}
          required={field.required}
          aria-label={field.label}
          onChange={(e) => set(field.name, e.target.value)}
        />
      );
    case "select":
      return (
        <Select
          value={(value as string) || ""}
          onValueChange={(key) => set(field.name, String(key))}
        >
          <SelectTrigger className="w-full" aria-label={field.label}>
            <SelectValue placeholder="--" />
          </SelectTrigger>
          <SelectContent>
            {field.options?.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "json":
      return (
        <textarea
          className={cn(
            "min-h-[72px] w-full rounded-md border border-input bg-field px-2.5 py-2 font-mono text-meta",
            "transition-colors duration-fast ease-standard hover:border-foreground/25 focus-ring"
          )}
          value={
            typeof value === "string" ? value : value != null ? JSON.stringify(value, null, 2) : ""
          }
          placeholder={field.placeholder ?? "{}"}
          rows={3}
          onChange={(e) => set(field.name, e.target.value)}
        />
      );
    default:
      return (
        <Input
          type="text"
          className={inputCls}
          value={value as string}
          placeholder={field.placeholder}
          required={field.required}
          aria-label={field.label}
          onChange={(e) => set(field.name, e.target.value)}
        />
      );
  }
}
