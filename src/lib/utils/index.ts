/**
 * Barrel for shared utilities.
 *
 * Shadcn-generated components import `cn` from `@/lib/utils`, so that specifier
 * has to resolve here.
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge conditional class names, letting later Tailwind utilities win over
 * earlier ones in the same group (`px-2` then `px-4` yields `px-4`, not both).
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export * from './math';
