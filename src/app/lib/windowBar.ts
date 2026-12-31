import { desktop } from './desktop'

/** True in the desktop window, which has no system bar of its own. */
export const hasWindowBar = (): boolean => Boolean(desktop()?.window)

/** Before the first paint, so the page does not jump down when its bar comes. */
export const makeRoomForWindowBar = () => {
  if (hasWindowBar()) document.documentElement.dataset.bar = ''
}
