/** Narrowest label column before a settings row's control moves under the label. */
const STACK_BELOW = 140;

/**
 * Does the control go under a label column measured like this? A column
 * with no height either is one in a closed tab: not shown, so nothing to go
 * by. Width alone doesn't tell: several buttons squeeze a shown column to 0,
 * and its text then runs a letter per line.
 */
export function controlGoesUnder({ width, height }: { width: number; height: number }): boolean {
  return height > 0 && width < STACK_BELOW;
}
