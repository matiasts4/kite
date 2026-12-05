import React from 'react';
import { FocusTimerMod, type InteractiveModProps } from './FocusTimerMod';
import { resetFocusTimerStoreForTests } from './focusTimerModStore';

export type { InteractiveModProps };

/**
 * @deprecated Absorbed into `FocusTimerMod` Sprint mode.
 * Kept strictly as a thin compatibility wrapper so legacy imports never break.
 */
export function resetBombSprintStoreForTests(): void {
  resetFocusTimerStoreForTests();
}

/**
 * @deprecated Absorbed into `FocusTimerMod` Sprint mode.
 */
export const BombSprintMod: React.FC<InteractiveModProps> = (props) => (
  <FocusTimerMod {...props} initialMode="sprint" />
);

export default BombSprintMod;
