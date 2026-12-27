"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BarChart3,
  Clock,
  Code,
  Copy,
  ImageIcon,
  Layers,
  MousePointerClick,
  Palette,
  RotateCcw,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Type,
} from "lucide-react";
import {
  inspectSceneDirective,
  type DirectiveEditableScalar,
  type DirectiveValueSchema,
  type InspectedDirectiveValue,
  type Scene,
  type SceneDirectiveInspection,
  type SceneType,
} from "@markdown-video/core";
import { useVideoStore } from "@/lib/use-video-store";
import { applyDirectiveEditInEditor } from "@/lib/editor/apply-directive-edit";
import { rewriteSceneOperation, type SceneOperation } from "@/lib/editor/scene-operations";
import { flushPendingEditorText } from "@/lib/editor/codemirror/store-sync";
import { Label } from "@components/ui/label";
import { cn } from "@/lib/utils";

const SCENE_TYPE_TO_DIRECTIVE: Partial<Record<SceneType, string>> = {
  text: "text",
  code: "code",
  image: "image",
  split: "layout",
  terminal: "terminal",
  diff: "diff",
  chart: "chart",
  mockup: "mockup",
  qr: "qr",
  countdown: "countdown",
  progress: "progress",
  emoji: "emoji",
};


// Positional scene metadata directives use their required first token to mean
// "this directive exists". The core rewrite engine therefore treats clearing
// that token as removing the whole metadata directive, unlike content-bearing
// positional directives where removal would eat user content.
const REMOVABLE_REQUIRED_POSITIONAL_DIRECTIVES = new Set([
  "duration",
  "background",
  "transition",
  "chapter",
  "voice",
  "locale",
]);


// Schema names are intentionally terse positional tokens ("seconds", "code").
// These are presentation labels only; the control types, options, defaults and
// validation still come entirely from the core directive schema.
const SCENE_VALUE_DISPLAY_LABELS: Record<string, string> = {
  "duration.seconds": "Scene duration",
  "background.color": "Background",
  "transition.type": "Transition",
  "transition.duration": "Transition duration",
  "chapter.title": "Chapter title",
  "locale.code": "Locale",
};

const TYPE_ICONS: Record<string, typeof Layers> = {
  text: Type,
  code: Code,
  image: ImageIcon,
  video: Layers,
  split: Layers,
  terminal: Terminal,
  chart: BarChart3,
  mockup: Smartphone,
  diff: Code,
};

function titleCase(name: string): string {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (char) => char.toUpperCase());
}

function numericDraft(rawValue: string | undefined): string {
  if (!rawValue) return "";
  return rawValue.replace(/s$/i, "");
}

function hexForColorInput(value: string | undefined): string | null {
  if (!value) return null;
  const hex = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  if (/^#[0-9a-f]{3}$/i.test(hex)) {
    return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  return null;
}

function validateNumberDraft(
  draft: string,
  schema: DirectiveValueSchema
): { value?: number; error?: string } {
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(draft.trim())) {
    return { error: "Enter a number" };
  }
  const value = Number.parseFloat(draft);
  if (!Number.isFinite(value)) return { error: "Enter a finite number" };
  if (schema.min !== undefined) {
    const invalid = schema.exclusiveMin ? value <= schema.min : value < schema.min;
    if (invalid) {
      return {
        error: `Must be ${schema.exclusiveMin ? "greater than" : "at least"} ${schema.min}`,
      };
    }
  }
  if (schema.max !== undefined && value > schema.max) {
    return { error: `Must be at most ${schema.max}` };
  }
  // The editor UI additionally keeps scene durations in a sane authoring
  // range. The document schema intentionally remains permissive for CLI users.
  if (schema.name === "seconds" && schema.unit === "seconds" && value > 600) {
    return { error: "Scene duration must be at most 600 seconds" };
  }
  return { value };
}

function controlValueText(inspection: InspectedDirectiveValue): string {
  if (!inspection.present || inspection.rawValue === undefined) return "";
  return inspection.schema.type === "number"
    ? numericDraft(inspection.rawValue)
    : inspection.rawValue;
}

interface ControlShellProps {
  label: string;
  accessibilityLabel: string;
  inspection: InspectedDirectiveValue;
  onJump: (line?: number) => void;
  onClear?: () => void;
  children: ReactNode;
  error?: string;
  hint?: string;
}

function ControlShell({
  label,
  accessibilityLabel,
  inspection,
  onJump,
  onClear,
  children,
  error,
  hint,
}: ControlShellProps) {
  return (
    <div className="space-y-1.5" data-property-control={label}>
      <div className="flex items-center gap-1.5">
        <Label className="flex-1 text-xs font-medium text-muted-foreground dark:text-muted-foreground">
          {label}
        </Label>
        {inspection.line && (
          <button
            type="button"
            aria-label={`Jump to ${accessibilityLabel} in markdown source`}
            title={`Jump to line ${inspection.line}`}
            onClick={() => onJump(inspection.line)}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent-soft hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:text-muted-foreground dark:hover:bg-accent-soft dark:hover:text-accent"
          >
            <MousePointerClick className="h-3.5 w-3.5" />
          </button>
        )}
        {inspection.present && onClear && (
          <button
            type="button"
            aria-label={`Reset ${accessibilityLabel} to default`}
            title="Remove the explicit value"
            onClick={onClear}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:text-muted-foreground dark:hover:bg-surface dark:hover:text-foreground"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {children}
      {error ? (
        <p className="text-xs text-destructive dark:text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground dark:text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

interface ValueControlProps {
  directive: string;
  inspection: InspectedDirectiveValue;
  onCommit: (
    directive: string,
    valueName: string,
    value: DirectiveEditableScalar | null,
    kind: "property" | "positional"
  ) => boolean;
  onJump: (line?: number) => void;
  disabledReason?: string;
}

function ValueControl({
  directive,
  inspection,
  onCommit,
  onJump,
  disabledReason,
}: ValueControlProps) {
  const schema = inspection.schema;
  const schemaLabel = titleCase(schema.name);
  const label = SCENE_VALUE_DISPLAY_LABELS[`${directive}.${schema.name}`] ?? schemaLabel;
  const accessibilityLabel = `${titleCase(directive)} ${schemaLabel}`;
  const [draft, setDraft] = useState(() => controlValueText(inspection));
  const [focused, setFocused] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const commit = useCallback(
    (value: DirectiveEditableScalar | null) =>
      onCommit(directive, inspection.name, value, inspection.kind),
    [directive, inspection.kind, inspection.name, onCommit]
  );

  // Text and number fields feel live, but they must not create one undo entry
  // per keystroke. Coalesce in-progress scalar typing briefly; blur/reset are
  // discrete action boundaries and flush the latest value synchronously.
  const commitTimerRef = useRef<number | null>(null);
  const cancelScheduledCommit = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  }, []);
  useEffect(() => cancelScheduledCommit, [cancelScheduledCommit]);
  const scheduleCommit = useCallback(
    (value: DirectiveEditableScalar | null) => {
      cancelScheduledCommit();
      commitTimerRef.current = window.setTimeout(() => {
        commitTimerRef.current = null;
        commit(value);
      }, 350);
    },
    [cancelScheduledCommit, commit]
  );
  const flushCommit = useCallback(
    (value: DirectiveEditableScalar | null) => {
      cancelScheduledCommit();
      commit(value);
    },
    [cancelScheduledCommit, commit]
  );

  const clear = useCallback(() => {
    setDraft("");
    setDraftError(null);
    flushCommit(null);
  }, [flushCommit]);

  const canClear =
    !schema.required ||
    (inspection.kind === "positional" && REMOVABLE_REQUIRED_POSITIONAL_DIRECTIVES.has(directive));
  const disabled = Boolean(disabledReason);
  const inputClass = cn(
    "w-full rounded-md border border-border bg-panel px-2.5 py-1.5 text-sm text-foreground shadow-sm outline-none transition-colors",
    "placeholder:text-muted-foreground focus:border-accent focus:ring-2 focus:ring-accent-soft",
    "dark:border-border dark:bg-surface dark:text-foreground dark:placeholder:text-muted-foreground dark:focus:border-accent dark:focus:ring-accent-soft",
    disabled && "cursor-not-allowed opacity-55"
  );

  if (schema.type === "array" || schema.type === "object") {
    return (
      <ControlShell label={label} accessibilityLabel={accessibilityLabel} inspection={inspection} onJump={onJump}>
        <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground dark:border-border dark:text-muted-foreground">
          Structured value — edit in markdown
        </div>
      </ControlShell>
    );
  }

  if (schema.type === "enum") {
    const options = schema.values ?? [];
    const raw = inspection.present ? String(inspection.value ?? inspection.rawValue ?? "") : "";
    const selectValue = inspection.present && raw ? raw : "__default";
    return (
      <ControlShell label={label} accessibilityLabel={accessibilityLabel} inspection={inspection} onJump={onJump} onClear={canClear ? clear : undefined}>
        <select
          aria-label={accessibilityLabel}
          value={selectValue}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            commit(next === "__default" ? null : next);
          }}
          className={inputClass}
        >
          <option value="__default">
            {schema.default !== undefined ? `Default (${String(schema.default)})` : "Not set"}
          </option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
          {inspection.present && !options.includes(raw) && raw && (
            <option value={raw}>{raw} (invalid)</option>
          )}
        </select>
        {disabledReason && <p className="mt-1 text-xs text-muted-foreground dark:text-muted-foreground">{disabledReason}</p>}
      </ControlShell>
    );
  }

  if (schema.type === "boolean") {
    const effective =
      typeof inspection.value === "boolean"
        ? inspection.value
        : typeof schema.default === "boolean"
          ? schema.default
          : false;
    return (
      <ControlShell label={label} accessibilityLabel={accessibilityLabel} inspection={inspection} onJump={onJump} onClear={canClear ? clear : undefined}>
        <label className="flex min-h-9 cursor-pointer items-center justify-between rounded-md border border-border bg-panel px-2.5 py-1.5 dark:border-border dark:bg-surface">
          <span className="text-sm text-foreground dark:text-foreground">
            {effective ? "Enabled" : "Disabled"}
            {!inspection.present && (
              <span className="ml-2 text-xs text-muted-foreground dark:text-muted-foreground">default</span>
            )}
          </span>
          <input
            type="checkbox"
            aria-label={accessibilityLabel}
            checked={effective}
            disabled={disabled}
            onChange={(event) => commit(event.target.checked)}
            className="h-4 w-4 accent-accent"
          />
        </label>
      </ControlShell>
    );
  }

  if (schema.type === "number") {
    const external = controlValueText(inspection);
    const shown = focused ? draft : external;
    return (
      <ControlShell
        label={label}
        accessibilityLabel={accessibilityLabel}
        inspection={inspection}
        onJump={onJump}
        onClear={canClear ? clear : undefined}
        error={focused ? draftError ?? undefined : undefined}
        hint={!focused && !inspection.present && schema.default !== undefined ? `Default: ${schema.default}` : undefined}
      >
        <div className="relative">
          <input
            type="number"
            inputMode="decimal"
            aria-label={accessibilityLabel}
            value={shown}
            disabled={disabled}
            min={schema.min}
            max={schema.max}
            step={schema.unit === "seconds" ? 0.1 : 1}
            placeholder={schema.default !== undefined ? String(schema.default) : ""}
            onFocus={() => {
              setFocused(true);
              setDraft(external);
              setDraftError(null);
            }}
            onBlur={() => {
              if (!disabled) {
                if (draft.trim() === "" && !schema.required) {
                  flushCommit(null);
                } else {
                  const parsed = validateNumberDraft(draft, schema);
                  if (!parsed.error && parsed.value !== undefined) {
                    flushCommit(parsed.value);
                  }
                }
              }
              setFocused(false);
              setDraftError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
            onChange={(event) => {
              const next = event.target.value;
              setDraft(next);
              cancelScheduledCommit();
              if (disabled || next.trim() === "") {
                setDraftError(null);
                return;
              }
              const parsed = validateNumberDraft(next, schema);
              if (parsed.error || parsed.value === undefined) {
                setDraftError(parsed.error ?? "Invalid number");
                return;
              }
              setDraftError(null);
              scheduleCommit(parsed.value);
            }}
            className={cn(inputClass, schema.unit === "seconds" && "pr-8")}
          />
          {schema.unit === "seconds" && (
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground dark:text-muted-foreground">
              s
            </span>
          )}
        </div>
        {disabledReason && <p className="mt-1 text-xs text-muted-foreground dark:text-muted-foreground">{disabledReason}</p>}
      </ControlShell>
    );
  }

  // string/color/url share the same validated single-line text control; color
  // additionally gets a native swatch when the authored value is hex.
  const external = controlValueText(inspection);
  const shown = focused ? draft : external;
  const hex = schema.type === "color" ? hexForColorInput(shown) : null;
  return (
    <ControlShell
      label={label}
      accessibilityLabel={accessibilityLabel}
      inspection={inspection}
      onJump={onJump}
      onClear={canClear ? clear : undefined}
      error={focused ? draftError ?? undefined : undefined}
      hint={!focused && !inspection.present && schema.default !== undefined ? `Default: ${schema.default}` : undefined}
    >
      <div className="flex items-center gap-2">
        {schema.type === "color" && (
          <input
            type="color"
            aria-label={`${accessibilityLabel} picker`}
            value={hex ?? "#000000"}
            disabled={disabled || (!hex && shown.trim() !== "")}
            onChange={(event) => {
              setDraft(event.target.value);
              commit(event.target.value);
            }}
            className="h-9 w-10 shrink-0 cursor-pointer rounded-md border border-border bg-panel p-1 disabled:cursor-not-allowed disabled:opacity-40 dark:border-border dark:bg-surface"
          />
        )}
        <input
          type="text"
          aria-label={accessibilityLabel}
          value={shown}
          disabled={disabled}
          placeholder={schema.default !== undefined ? String(schema.default) : schema.description}
          onFocus={() => {
            setFocused(true);
            setDraft(external);
            setDraftError(null);
          }}
          onBlur={() => {
            if (!disabled) {
              if (draft.trim() === "" && !schema.required) {
                flushCommit(null);
              } else if (!/[\r\n]/.test(draft) && draft.trim() !== "") {
                flushCommit(draft);
              }
            }
            setFocused(false);
            setDraftError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            cancelScheduledCommit();
            if (disabled) return;
            if (next.trim() === "") {
              setDraftError(null);
              return;
            }
            if (/[\r\n]/.test(next)) {
              setDraftError("Value must stay on one line");
              return;
            }
            setDraftError(null);
            scheduleCommit(next);
          }}
          className={inputClass}
        />
      </div>
      {disabledReason && <p className="mt-1 text-xs text-muted-foreground dark:text-muted-foreground">{disabledReason}</p>}
    </ControlShell>
  );
}

function inspectionValue(
  inspection: SceneDirectiveInspection | null,
  kind: "property" | "positional",
  name: string
): InspectedDirectiveValue | undefined {
  return (kind === "property" ? inspection?.properties : inspection?.positional)?.find(
    (value) => value.name === name
  );
}

function useCurrentSceneSelection() {
  const scenes = useVideoStore((state) => state.scenes);
  const currentTime = useVideoStore((state) => state.currentTime);
  // This scan is tiny (one number per scene), and keeping it unmemoized lets
  // the React Compiler own render optimization instead of fighting a manual
  // object-shaped useMemo.
  let accumulated = 0;
  for (let index = 0; index < scenes.length; index++) {
    if (currentTime >= accumulated && currentTime < accumulated + scenes[index].duration) {
      return { scene: scenes[index], sceneIndex: index };
    }
    accumulated += scenes[index].duration;
  }
  const fallbackIndex = Math.max(0, scenes.length - 1);
  return scenes.length > 0
    ? { scene: scenes[fallbackIndex], sceneIndex: fallbackIndex }
    : { scene: null, sceneIndex: -1 };
}

function EditableSceneProperties({ scene, sceneIndex }: { scene: Scene; sceneIndex: number }) {
  const markdown = useVideoStore((state) => state.markdown);
  const scenes = useVideoStore((state) => state.scenes);
  const setHighlightRange = useVideoStore((state) => state.setHighlightRange);

  const contentDirective = SCENE_TYPE_TO_DIRECTIVE[scene.type];
  const inspections = useMemo(
    () => ({
      duration: inspectSceneDirective(markdown, sceneIndex, "duration"),
      background: inspectSceneDirective(markdown, sceneIndex, "background"),
      transition: inspectSceneDirective(markdown, sceneIndex, "transition"),
      chapter: inspectSceneDirective(markdown, sceneIndex, "chapter"),
      locale: inspectSceneDirective(markdown, sceneIndex, "locale"),
      content: contentDirective
        ? inspectSceneDirective(markdown, sceneIndex, contentDirective)
        : null,
      particles: inspectSceneDirective(markdown, sceneIndex, "particles"),
      presenter: inspectSceneDirective(markdown, sceneIndex, "presenter"),
      callout: inspectSceneDirective(markdown, sceneIndex, "callout"),
    }),
    [markdown, sceneIndex, contentDirective]
  );

  const commit = useCallback(
    (
      directive: string,
      valueName: string,
      value: DirectiveEditableScalar | null,
      kind: "property" | "positional"
    ) => {
      return applyDirectiveEditInEditor({
        sceneIndex,
        directive,
        valueName,
        value,
        kind,
      }).ok;
    },
    [sceneIndex]
  );

  const jump = useCallback(
    (line?: number) => {
      if (!line) return;
      setHighlightRange({ startLine: line, endLine: line });
    },
    [setHighlightRange]
  );

  const applySceneOperation = useCallback(
    (operation: SceneOperation) => {
      flushPendingEditorText();
      const before = useVideoStore.getState();
      const ranges = before.scenes.map((item) => item.sourceMap?.scene);
      const rewritten = rewriteSceneOperation(before.markdown, ranges, sceneIndex, operation);
      if (rewritten === null) {
        console.warn(`[markdown-video] Scene ${operation} skipped: inconsistent scene source ranges`);
        return false;
      }

      const sceneStart = before.scenes
        .slice(0, sceneIndex)
        .reduce((total, item) => total + item.duration, 0);
      const duplicatedSceneEnd = sceneStart + (before.scenes[sceneIndex]?.duration ?? 0);
      before.setMarkdown(rewritten);

      const after = useVideoStore.getState();
      if (operation === "duplicate") {
        // Put playback and the properties panel on the new copy so the action
        // is visible immediately rather than only as a markdown diff.
        after.seekTo(Math.min(duplicatedSceneEnd, after.totalDuration));
      } else {
        after.seekTo(Math.min(sceneStart, after.totalDuration));
      }
      return true;
    },
    [sceneIndex]
  );

  const TypeIcon = TYPE_ICONS[scene.type] || Layers;
  const contentSchema = inspections.content;
  const transitionPresent = inspections.transition?.present === true;
  const effectInspections = [inspections.particles, inspections.presenter, inspections.callout].filter(
    (inspection): inspection is SceneDirectiveInspection => Boolean(inspection?.present)
  );

  return (
    <aside className="flex h-full w-80 flex-col border-l border-border bg-panel dark:border-border dark:bg-panel">
      <div className="shrink-0 border-b border-border p-4 dark:border-border">
        <h3 className="text-sm font-medium text-foreground dark:text-foreground">Scene Properties</h3>
        <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground dark:text-muted-foreground">
          <MousePointerClick className="h-3 w-3 text-accent dark:text-accent" />
          Edits write markdown directly
        </p>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        <section className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-surface p-2.5 dark:border-border dark:bg-surface">
            <TypeIcon className="h-4 w-4 text-info dark:text-info" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium capitalize text-foreground dark:text-foreground">
                {scene.type} scene
              </div>
              <div className="text-xs text-muted-foreground dark:text-muted-foreground">
                Scene {sceneIndex + 1} of {scenes.length}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Duplicate scene"
                title="Duplicate scene (undoable)"
                onClick={() => applySceneOperation("duplicate")}
                className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-info-soft hover:text-info focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:text-muted-foreground dark:hover:bg-info-soft dark:hover:text-info"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Delete scene"
                title="Delete scene (undoable)"
                onClick={() => applySceneOperation("delete")}
                className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-destructive-soft hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:text-muted-foreground dark:hover:bg-destructive-soft dark:hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground dark:text-muted-foreground">
              <Clock className="h-3.5 w-3.5" /> Scene
            </div>
            {inspectionValue(inspections.duration, "positional", "seconds") && (
              <ValueControl
                directive="duration"
                inspection={inspectionValue(inspections.duration, "positional", "seconds")!}
                onCommit={commit}
                onJump={jump}
              />
            )}
            {inspectionValue(inspections.background, "positional", "color") && (
              <ValueControl
                directive="background"
                inspection={inspectionValue(inspections.background, "positional", "color")!}
                onCommit={commit}
                onJump={jump}
              />
            )}
            {inspectionValue(inspections.transition, "positional", "type") && (
              <ValueControl
                directive="transition"
                inspection={inspectionValue(inspections.transition, "positional", "type")!}
                onCommit={commit}
                onJump={jump}
              />
            )}
            {inspectionValue(inspections.transition, "positional", "duration") && (
              <ValueControl
                directive="transition"
                inspection={inspectionValue(inspections.transition, "positional", "duration")!}
                onCommit={commit}
                onJump={jump}
                disabledReason={transitionPresent ? undefined : "Set a transition type first"}
              />
            )}
            {inspectionValue(inspections.chapter, "positional", "title") && (
              <ValueControl
                directive="chapter"
                inspection={inspectionValue(inspections.chapter, "positional", "title")!}
                onCommit={commit}
                onJump={jump}
              />
            )}
            {inspectionValue(inspections.locale, "positional", "code") && (
              <ValueControl
                directive="locale"
                inspection={inspectionValue(inspections.locale, "positional", "code")!}
                onCommit={commit}
                onJump={jump}
              />
            )}
          </div>
        </section>

        {contentSchema && (
          <section className="space-y-4 border-t border-border pt-4 dark:border-border">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground dark:text-muted-foreground">
              <Palette className="h-3.5 w-3.5" /> {titleCase(contentSchema.directiveName)} settings
            </div>
            {contentSchema.positional.map((inspection) => (
              <ValueControl
                key={`positional-${inspection.name}`}
                directive={contentSchema.directiveName}
                inspection={inspection}
                onCommit={commit}
                onJump={jump}
              />
            ))}
            {contentSchema.properties.map((inspection) => (
              <ValueControl
                key={`property-${inspection.name}`}
                directive={contentSchema.directiveName}
                inspection={inspection}
                onCommit={commit}
                onJump={jump}
              />
            ))}
            {scene.type === "split" && (
              <p className="rounded-md bg-info-soft px-2.5 py-2 text-xs text-info dark:bg-info-soft dark:text-info">
                Nested split-panel content remains markdown-edited; scene-level layout properties are editable here.
              </p>
            )}
          </section>
        )}

        {effectInspections.length > 0 && (
          <section className="space-y-4 border-t border-border pt-4 dark:border-border">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground dark:text-muted-foreground">
              <Sparkles className="h-3.5 w-3.5" /> Effects
            </div>
            {effectInspections.map((effect) => (
              <div key={effect.directiveName} className="space-y-4 rounded-lg border border-hairline p-3 dark:border-border">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground dark:text-muted-foreground">
                  {titleCase(effect.directiveName)}
                </div>
                {effect.positional.map((inspection) => (
                  <ValueControl
                    key={`${effect.directiveName}-positional-${inspection.name}`}
                    directive={effect.directiveName}
                    inspection={inspection}
                    onCommit={commit}
                    onJump={jump}
                  />
                ))}
                {effect.properties.map((inspection) => (
                  <ValueControl
                    key={`${effect.directiveName}-property-${inspection.name}`}
                    directive={effect.directiveName}
                    inspection={inspection}
                    onCommit={commit}
                    onJump={jump}
                  />
                ))}
              </div>
            ))}
            {scene.camera && (
              <p className="rounded-md border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground dark:border-border dark:text-muted-foreground">
                Camera keyframes are shown in markdown; simple camera editing is not enabled yet.
              </p>
            )}
          </section>
        )}
      </div>

      <div className="shrink-0 border-t border-border p-4 dark:border-border">
        <p className="text-xs text-muted-foreground dark:text-muted-foreground">
          {scenes.length} scene{scenes.length !== 1 ? "s" : ""} total · markdown remains the source of truth
        </p>
      </div>
    </aside>
  );
}

export function SceneProperties() {
  const { scene, sceneIndex } = useCurrentSceneSelection();

  if (!scene) {
    return (
      <aside className="w-80 border-l border-border bg-panel p-4 dark:border-border dark:bg-panel">
        <h3 className="mb-4 text-sm font-medium text-foreground dark:text-foreground">
          Scene Properties
        </h3>
        <p className="text-sm text-muted-foreground dark:text-muted-foreground">No scene selected</p>
      </aside>
    );
  }

  return <EditableSceneProperties key={`${sceneIndex}-${scene.type}`} scene={scene} sceneIndex={sceneIndex} />;
}
