import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { Switch } from "@/components/ui/Switch";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import { SETTING_RANGES, type SettingKey } from "@/lib/settingsSchema";
import type { AppSettings } from "@/lib/types";
import { cn } from "@/lib/utils";

export const fieldClass = cn(
  "h-9 rounded-md border border-border-default bg-bg-base px-3 text-sm text-text-primary",
  "placeholder:text-text-muted transition-colors hover:border-border-highlight",
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]",
  "aria-[invalid=true]:border-accent-danger",
);

/** A titled block of rows. */
export function SettingsGroup({
  title,
  description,
  aside,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      {(title || aside) && (
        <div className="mb-2 flex items-end justify-between gap-4 px-1">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
            {description && (
              <p className="mt-0.5 max-w-[62ch] text-[13px] text-text-muted">{description}</p>
            )}
          </div>
          {aside}
        </div>
      )}
      <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-bg-surface">
        {children}
      </div>
    </section>
  );
}

/**
 * One setting: what it is on the left, its control on the right. `name` is the
 * key used by the search box, the changed mark and `?focus=`.
 */
export function SettingRow({
  name,
  label,
  hint,
  error,
  changed,
  stacked = false,
  htmlFor,
  children,
}: {
  name: string;
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  changed?: boolean;
  /** Puts the control under the text, for wide ones. */
  stacked?: boolean;
  htmlFor?: string;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation("settings");
  const hintKey = `form.rows.${name}.hint`;
  const text = hint ?? (i18n.exists(`settings:${hintKey}`) ? t(hintKey) : null);
  const Label = htmlFor ? "label" : "p";

  return (
    <div
      data-setting={name}
      className={cn(
        "scroll-mt-24 px-4 py-3.5 transition-colors duration-700",
        "data-[found]:bg-accent-primary-subtle data-[found]:duration-0",
        stacked ? "space-y-3" : "flex items-center justify-between gap-6",
      )}
    >
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="flex items-center gap-2 text-sm font-medium text-text-primary">
          {label ?? t(`form.rows.${name}.label`)}
          {changed && (
            <span
              title={t("form.save.unsavedMark")}
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-primary"
            />
          )}
        </Label>
        {text && <p className="mt-0.5 max-w-[58ch] text-[13px] leading-snug text-text-muted">{text}</p>}
        {error && (
          <p role="alert" className="mt-1 text-[13px] text-accent-danger">
            {error}
          </p>
        )}
      </div>
      {children && <div className={cn(stacked ? "" : "shrink-0")}>{children}</div>}
    </div>
  );
}

type KeysOf<T> = {
  [K in SettingKey]-?: NonNullable<AppSettings[K]> extends T ? K : never;
}[SettingKey];

export function ToggleSetting({ name, disabled }: { name: KeysOf<boolean>; disabled?: boolean }) {
  const { t } = useTranslation("settings");
  const { values, changed, change } = useSettingsDraft();
  const id = useId();
  return (
    <SettingRow name={name} changed={changed.includes(name)} htmlFor={id}>
      <Switch
        id={id}
        checked={Boolean(values?.[name])}
        onChange={(checked) => change({ [name]: checked })}
        disabled={disabled}
        aria-label={t(`form.rows.${name}.label`)}
      />
    </SettingRow>
  );
}

/** Bare number box bound to a setting; shows its range when out of it. */
export function NumberField({ name, id, className }: { name: KeysOf<number>; id?: string; className?: string }) {
  const { t } = useTranslation("settings");
  const { values, change } = useSettingsDraft();
  const value = values?.[name];
  const range = SETTING_RANGES[name];
  const invalid =
    typeof value !== "number" ||
    Number.isNaN(value) ||
    (range !== undefined && (value < range.min || value > range.max));
  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      min={range?.min}
      max={range?.max}
      value={typeof value === "number" && !Number.isNaN(value) ? value : ""}
      onChange={(event) => change({ [name]: event.target.valueAsNumber })}
      aria-invalid={invalid}
      aria-label={t(`form.rows.${name}.label`)}
      className={cn(fieldClass, "w-24 text-right tabular-nums", className)}
    />
  );
}

export function NumberSetting({ name, unit }: { name: KeysOf<number>; unit?: string }) {
  const { t } = useTranslation("settings");
  const { changed, invalid } = useSettingsDraft();
  const id = useId();
  const range = SETTING_RANGES[name];
  return (
    <SettingRow
      name={name}
      changed={changed.includes(name)}
      htmlFor={id}
      error={invalid.includes(name) && range ? t("form.range", range) : undefined}
    >
      <div className="flex items-center gap-2">
        <NumberField name={name} id={id} />
        {unit && <span className="w-16 text-[13px] text-text-muted">{unit}</span>}
      </div>
    </SettingRow>
  );
}

export function TextSetting({
  name,
  placeholder,
  secret = false,
}: {
  name: KeysOf<string>;
  placeholder?: string;
  /** Hides the value behind a show/hide button. */
  secret?: boolean;
}) {
  const { t } = useTranslation("settings");
  const { values, changed, change } = useSettingsDraft();
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <SettingRow name={name} changed={changed.includes(name)} htmlFor={id}>
      <div className="relative">
        <input
          id={id}
          type={secret && !visible ? "password" : "text"}
          autoComplete="off"
          spellCheck={false}
          value={(values?.[name] as string | null | undefined) ?? ""}
          onChange={(event) => change({ [name]: event.target.value })}
          placeholder={placeholder}
          className={cn(fieldClass, "w-72", secret && "pr-9")}
        />
        {secret && (
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={t(visible ? "form.hideSecret" : "form.showSecret")}
            className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded text-text-muted hover:text-text-primary"
          >
            {visible ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        )}
      </div>
    </SettingRow>
  );
}

/** Settings few people need, folded away. Opens itself when a row inside is searched. */
export function Disclosure({
  title,
  hint,
  badge,
  defaultOpen = false,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={defaultOpen || undefined} className="group/disclosure">
      <summary
        className={cn(
          "flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 text-sm font-medium text-text-primary",
          "hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]",
          "[&::-webkit-details-marker]:hidden",
        )}
      >
        <ChevronRight
          size={15}
          className="shrink-0 text-text-muted transition-transform group-open/disclosure:rotate-90"
        />
        <span className="min-w-0 flex-1">
          {title}
          {hint && <span className="block text-[13px] font-normal text-text-muted">{hint}</span>}
        </span>
        {badge}
      </summary>
      <div className="divide-y divide-border-subtle border-t border-border-subtle">{children}</div>
    </details>
  );
}
