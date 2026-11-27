import type React from 'react'

/** Keep Enter/Space on a nested button local; the worktree list treats them as row activation. */
export function stopActivationKeyPropagation(e: React.KeyboardEvent): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.stopPropagation()
  }
}
