import { useId } from "react";
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { Icon } from "@/components/icons/Icon";
import { useHydrated } from "@/components/useHydrated";

type FieldShell = {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
};

// Field wires the label, hint and error text to the control for assistive technology.
function Shell({ label, hint, error, required, className, id, children }: FieldShell & { id: string; children: ReactNode }) {
  return (
    <div className={`field ${className ?? ""}`}>
      <label className="field-label" htmlFor={id}>
        {label}
        {required ? <span className="req" aria-hidden="true">*</span> : null}
      </label>
      {children}
      {hint && !error ? <span className="field-hint" id={`${id}-hint`}>{hint}</span> : null}
      {error ? (
        <span className="field-error" id={`${id}-err`} role="alert">
          <Icon name="alert" size={16} />
          {error}
        </span>
      ) : null}
    </div>
  );
}

function describedBy(id: string, hint?: string, error?: string) {
  return error ? `${id}-err` : hint ? `${id}-hint` : undefined;
}

export function Input({
  id: propId, label, hint, error, required, className, large, affix, ...rest
}: FieldShell & { large?: boolean; affix?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "className">) {
  const autoId = useId();
  const id = propId ?? autoId;
  const ready = useHydrated(); // read-only until React has taken over, so nothing typed is lost
  const control = (
    <input
      className={`input ${large ? "input-lg" : ""}`}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy(id, hint, error)}
      required={required}
      {...rest}
      id={id}
      readOnly={rest.readOnly || !ready}
    />
  );
  return (
    <Shell label={label} hint={hint} error={error} required={required} className={className} id={id}>
      {affix ? (
        <div className="input-affix">
          {control}
          <span className="affix">{affix}</span>
        </div>
      ) : (
        control
      )}
    </Shell>
  );
}

export function Select({
  id: propId, label, hint, error, required, className, large, children, ...rest
}: FieldShell & { large?: boolean; children: ReactNode } & Omit<SelectHTMLAttributes<HTMLSelectElement>, "className">) {
  const autoId = useId();
  const id = propId ?? autoId;
  return (
    <Shell label={label} hint={hint} error={error} required={required} className={className} id={id}>
      <select
        className={`select ${large ? "select-lg" : ""}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
        required={required}
        {...rest}
        id={id}
      >
        {children}
      </select>
    </Shell>
  );
}

export function Textarea({
  id: propId, label, hint, error, required, className, ...rest
}: FieldShell & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className">) {
  const autoId = useId();
  const id = propId ?? autoId;
  const ready = useHydrated();
  return (
    <Shell label={label} hint={hint} error={error} required={required} className={className} id={id}>
      <textarea
        className="textarea"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
        required={required}
        {...rest}
        id={id}
        readOnly={rest.readOnly || !ready}
      />
    </Shell>
  );
}

export function Checkbox({ children, ...rest }: { children: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const ready = useHydrated(); // a tick before React takes over would be undone
  return (
    <label className="check">
      <input type="checkbox" {...rest} disabled={rest.disabled || !ready} />
      <span>{children}</span>
    </label>
  );
}

export function SearchField({
  placeholder,
  label,
  ...rest
}: { label: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className">) {
  const ready = useHydrated();
  return (
    <div className="search">
      <Icon name="search" size={18} className="icon-left" />
      <input type="search" className="input" placeholder={placeholder} aria-label={label} {...rest} readOnly={rest.readOnly || !ready} />
    </div>
  );
}

export function NumberStepper({
  value,
  onChange,
  min = 0,
  max = 999,
  large,
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  large?: boolean;
  label: string;
}) {
  return (
    <div className={`num-stepper ${large ? "is-lg" : ""}`} role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label="−">
        <Icon name="minus" size={18} />
      </button>
      <output aria-live="polite">{value}</output>
      <button type="button" onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label="+">
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}
