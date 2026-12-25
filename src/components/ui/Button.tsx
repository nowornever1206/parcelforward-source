import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons/Icon";

type Variant = "primary" | "accent" | "secondary" | "outline" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

type Common = {
  variant?: Variant;
  size?: Size;
  block?: boolean;
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
  children?: ReactNode;
  className?: string;
};

function classes({ variant = "primary", size = "md", block, className, iconOnly }: Common & { iconOnly?: boolean }) {
  return [
    "btn",
    `btn-${variant}`,
    size === "sm" ? "btn-sm" : size === "lg" ? "btn-lg" : "",
    block ? "btn-block" : "",
    iconOnly ? "btn-icon" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function Button({
  variant,
  size,
  block,
  icon,
  iconRight,
  loading,
  children,
  className,
  disabled,
  type = "button",
  ...rest
}: Common & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className">) {
  const iconOnly = !children && !!(icon || iconRight);
  return (
    <button
      type={type}
      className={classes({ variant, size, block, className, iconOnly })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === "sm" ? 16 : 18} /> : null}
      {children}
      {iconRight && !loading ? <Icon name={iconRight} size={size === "sm" ? 16 : 18} /> : null}
    </button>
  );
}

export function ButtonLink({
  href,
  variant,
  size,
  block,
  icon,
  iconRight,
  children,
  className,
}: Common & { href: string }) {
  const iconOnly = !children && !!(icon || iconRight);
  return (
    <Link href={href} className={classes({ variant, size, block, className, iconOnly })}>
      {icon ? <Icon name={icon} size={size === "sm" ? 16 : 18} /> : null}
      {children}
      {iconRight ? <Icon name={iconRight} size={size === "sm" ? 16 : 18} /> : null}
    </Link>
  );
}
