// How dangerous tools are handled is a browser preference, not per-chat state:
// the composer and Settings both read and write this one key.

import { DEFAULT_APPROVALS, isApprovalMode, type ApprovalMode } from '../../shared/config'

export const APPROVALS_KEY = 'approvals'

export function readApprovalMode(): ApprovalMode {
  const saved = localStorage.getItem(APPROVALS_KEY)
  return isApprovalMode(saved) ? saved : DEFAULT_APPROVALS
}

export function writeApprovalMode(mode: ApprovalMode): void {
  localStorage.setItem(APPROVALS_KEY, mode)
}
