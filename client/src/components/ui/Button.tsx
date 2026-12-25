import type { Ref } from "react";
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./styles";

export interface ButtonProps extends Omit<AriaButtonProps, "className"> {
  /** Defaults to `secondary`, the default action style. */
  variant?: ButtonVariant;
  /** Defaults to `md`. `sm` is the button inside a compact component. */
  size?: ButtonSize;
  /** Layout-only additions (width, margin). Colour comes from the variant. */
  className?: string;
  /** The button element, such as for a view that gives the focus back to it. */
  ref?: Ref<HTMLButtonElement> | undefined;
}

/**
 * The shared text button. `primary` is at most one per view; `danger` belongs
 * only inside a confirming dialog.
 */
export default function Button({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: ButtonProps) {
  // `data-variant` names the variant, so a test can find the one primary
  // button of a view without reading its colour classes.
  return (
    <AriaButton
      data-variant={variant}
      {...props}
      className={buttonClass(variant, className, size)}
    />
  );
}
