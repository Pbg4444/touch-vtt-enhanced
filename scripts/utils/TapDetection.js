import {
  getSetting, TEMPLATE_TAP_DISTANCE, CANVAS_RIGHT_CLICK, CANVAS_RIGHT_CLICK_TIMEOUT, CANVAS_PING, CANVAS_LONG_PRESS_TIMEOUT,
} from "../config/TouchSettings.js"

// How far a finger may move and still have tapped. Foundry 13: the setting for the source buttons of templates. Foundry 14: the
// distance at which Foundry itself starts a drag (a quarter of a grid square, on the screen).
export function tapDistance() {
  if (game.release.generation < 14) return getSetting(TEMPLATE_TAP_DISTANCE)
  return Math.max(8, canvas.dimensions.size / 4 * canvas.stage.scale.x)
}

// A touch that is finished is a tap, unless it was held long enough to be a right click or a ping (those that are on)
export function tapTimeLimit() {
  const limits = []
  if (getSetting(CANVAS_RIGHT_CLICK)) limits.push(getSetting(CANVAS_RIGHT_CLICK_TIMEOUT))
  if (getSetting(CANVAS_PING)) limits.push(getSetting(CANVAS_LONG_PRESS_TIMEOUT))
  return limits.length > 0 ? Math.min(...limits) : Infinity
}

// `start` is {x, y, time} of the press, `end` the event of the release
export function isTap(start, end) {
  return Math.hypot(end.clientX - start.x, end.clientY - start.y) <= tapDistance() && Date.now() - start.time < tapTimeLimit()
}
