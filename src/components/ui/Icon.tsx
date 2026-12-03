import React from 'react';
import type { LucideIcon, LucideProps } from 'lucide-react';

export const ICON_SIZES = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
} as const;

export type IconSize = keyof typeof ICON_SIZES | number;

export interface IconProps extends Omit<LucideProps, 'size' | 'ref'> {
  icon: LucideIcon;
  size?: IconSize;
  active?: boolean;
  label?: string;
}

/**
 * Shared Lucide icon wrapper enforcing Kite Code's optical sizing and stroke rhythm.
 */
export const Icon: React.FC<IconProps> = ({
  icon: IconComponent,
  size = 'sm',
  active = false,
  strokeWidth,
  label,
  className,
  ...rest
}) => {
  const resolvedSize = typeof size === 'number' ? size : ICON_SIZES[size];
  const resolvedStroke = strokeWidth ?? (active ? 2 : 1.75);

  return (
    <IconComponent
      size={resolvedSize}
      strokeWidth={resolvedStroke}
      className={className}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      focusable="false"
      {...rest}
    />
  );
};
