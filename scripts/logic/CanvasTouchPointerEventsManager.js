import {dispatchCopy, dispatchModifiedEvent} from "./FakeTouchEvent.js"
import Vectors from "./Vectors.js"
import FoundryCanvas from "../foundryvtt/FoundryCanvas.js"
import Screen from "../browser/Screen.js"
import {getSetting, DEBUG_MODE_SETTING, ZOOM_THRESHOLD_SETTING, PAN_THRESHOLD_SETTING, GESTURE_MODE_SETTING, DRAG_PROTECT_DISTANCE, GESTURE_MODE_SPLIT, GESTURE_MODE_OFF} from "../config/TouchSettings.js"
import TouchPointerEventsManager from "./TouchPointerEventsManager.js"
import {debugLog, setDebugStatusProvider} from "./DebugOverlay.js"
import {usesRegions, regionContainsPoint} from "../foundryvtt/FoundryTemplates.js"
import {startSensitivity, movementGain, amplifyPoint, amplifyScale} from "./Sensitivity.js"

// Is a point of the canvas on a placeable, for the purpose of hovering it? In v13 a template is only hit through its source button: its
// bounding box (the whole area, for Foundry the template isn't there) must not count, or tapping the area would "hover" it.
// In v14 templates are regions, and a region is hit through its area (its bounding box is much bigger than a cone or a line).
function isOverPlaceable(placeable, point) {
  if (usesRegions() && placeable.document?.documentName === "Region") return regionContainsPoint(placeable, point)
  const icon = placeable.document?.documentName === "MeasuredTemplate" ? placeable.controlIcon : null
  if (!icon) return placeable.bounds.contains(point.x, point.y)
  const width = icon.hitArea?.width ?? icon.width
  const height = icon.hitArea?.height ?? icon.height
  const left = placeable.x + icon.x
  const top = placeable.y + icon.y
  return point.x >= left && point.x <= left + width && point.y >= top && point.y <= top + height
}

// This class is similar in structure to the original CanvasTouchToMouseAdapter, but it doesn't capture/prevent events
// It only hooks into the PointerEvents and tracks them for specific fixes (by dispatching additional events) and multi-touch management

class CanvasTouchPointerEventsManager extends TouchPointerEventsManager {
  constructor(element) {
    super(element)


    // Extra fingers that landed while an existing finger was dragging something (token, selection box, ...).
    // They are swallowed completely: no cancel, no pan/zoom, no synthetic mouse events, until they are lifted.
    this._ignoredPointers = new Set()
    // Fingers that landed while another finger was already on the canvas. They only feed pinch/pan tracking: Foundry only has
    // one "mouse", so if it also saw these fingers, its drag logic would follow whichever finger moved last (and a drag started
    // by the extra finger's position would even be owned by it), making e.g. a held token jump to the other finger.
    this._gestureOnlyPointers = new Set()
    // Fingers that landed on a non-canvas element (sidebar, hotbar, controls...) while a finger is on the canvas. The UI is locked
    // for them: nothing sees their press, move, release or click. Otherwise Foundry would drop/teleport whatever the canvas finger holds.
    this._foreignPointers = new Set()
    // Fingers that landed on a non-canvas element while NO finger was on the canvas (they are allowed to use the UI), and the last tap that was blocked
    this._uiPointers = new Set()
    this._lockedTap = null
    // True while a touch-driven drag (token, selection box, ...) is running. Set from the MouseInteractionManager callback
    // wrapper in touch-vtt.js on dragLeftStart / dragLeftDrop / dragLeftCancel, and cleared when the last finger lifts
    // (so multi-click workflows like wall chains, which stay "dragging" between taps, don't count).
    this._touchDragActive = false
    this._touchDragOwner = null
    this._canvasElement = element

    setDebugStatusProvider(() => "touches[" + this.touchIds + "] gestureOnly[" + [...this._gestureOnlyPointers] + "] ignored[" + [...this._ignoredPointers] +
      "] uiLocked[" + [...this._foreignPointers] + "] uiFree[" + [...this._uiPointers] + "] drag=" + this._touchDragActive + " gestures=" + this.gesturesEnabled())

    this.GESTURE_STATUSES = {NONE: 0, WAITING: 1, ACTIVE: 2}
    this._zoomGesture = {
      status: this.GESTURE_STATUSES.NONE,
      initiatingCoords: null,
      initiatingWorldCoords: null,
      activationCoords: null,
      activationWorldCoords: null
    }
    this._panGesture = {
      status: this.GESTURE_STATUSES.NONE,
      initiatingCoords: null,
      activationCoords: null
    }

    // Fix for some trackpads sending pointerdown of type mouse without any previous move event
    const trackPadPointerUp = (evt) => {
      evt.preventDefault()
      evt.stopPropagation()
      evt.stopImmediatePropagation()
      document.body.removeEventListener("pointerup", trackPadPointerUp)
      dispatchModifiedEvent(evt, "pointerup")
      return false
    }
    document.body.addEventListener("pointerdown", evt => {
      if (evt.isTrusted && !evt.pressure && evt.target === element) {
        evt.preventDefault()
        evt.stopPropagation()
        evt.stopImmediatePropagation()
        dispatchModifiedEvent(evt, "pointermove")
        dispatchModifiedEvent(evt, "pointerdown")
        document.body.addEventListener("pointerup", trackPadPointerUp)
        return false
      }
    }, {
      capture: true,
      passive: false,
    })

    // First pointerdown listener on the window (capture): housekeeping and classification of fingers that are NOT on the canvas
    window.addEventListener("pointerdown", evt => {
      if (!evt.isTrusted || evt.pointerType !== "touch") return
      // A pointerdown for an id we still track can only mean that we missed the release of its previous owner
      this.forgetPointer(evt.pointerId)
      if (evt.target === element || this.isTouchHud(evt.target)) return
      if (this.shouldLockUiTouch(evt)) {
        // The UI is locked while a finger is on the canvas: nobody gets to see this press, and its click is blocked too
        this._foreignPointers.add(evt.pointerId)
        this._lockedTap = {target: evt.target, until: Date.now() + 1000}
        evt.preventDefault()
        evt.stopImmediatePropagation()
        debugLog("UI locked, finger " + evt.pointerId + " blocked (a finger is on the canvas)")
      } else {
        this._uiPointers.add(evt.pointerId)
      }
    }, {capture: true, passive: false})

    // If the window loses focus or the page is hidden we can miss the release of fingers. Start from scratch.
    window.addEventListener("blur", () => this.resetTracking())
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.resetTracking()
    })

    // We completely block these events as soon as possible (this also supports Image Hover and similar).
    // We dispatch a pointermove to the location first (not for pointerup), then we dispatch a clone of the original. Except touchstart, that one is gone.
    Array("pointerdown", "pointermove", "pointerup", "pointerleave", "touchstart").forEach(e => {
      window.addEventListener(e, evt => {
        if (evt.isTrusted && (evt instanceof TouchEvent || ["touch", "pen"].includes(evt.pointerType)) && evt.target === element) {
          evt.preventDefault()
          evt.stopPropagation()
          evt.stopImmediatePropagation()

          if (evt.type === "pointerdown" && this.shouldIgnoreNewTouch(evt)) {
            this._ignoredPointers.add(evt.pointerId)
            if (getSetting(DEBUG_MODE_SETTING)) {
              debugLog("extra touch " + evt.pointerId + " ignored, a drag is in progress")
            }
          }
          if (this._ignoredPointers.has(evt.pointerId)) {
            return false   // releases are handled earlier, in swallowIgnoredPointerEvent()
          }
          if (evt.type === "pointerdown" && evt.pointerType === "touch" && this.touchIds.length >= 1 && this.touches[evt.pointerId] == null) {
            this._gestureOnlyPointers.add(evt.pointerId)
            if (getSetting(DEBUG_MODE_SETTING)) {
              debugLog("extra touch " + evt.pointerId + " is gesture-only, not sent to Foundry")
            }
          }
          if (this._gestureOnlyPointers.has(evt.pointerId)) {
            // Moves, releases and cancels of these fingers are handled in swallowIgnoredPointerEvent(), before PIXI sees them
            if (evt.type === "pointerdown") {
              // onTouchAdded() cancels whatever the first finger had going (drag, selection box, ...) when this finger registers
              this.handleTouch(evt)
            }
            return false
          }

          if (["pointerdown", "pointermove"].includes(evt.type)) {
            dispatchModifiedEvent(evt, "pointermove", {button: -1, buttons: 0})
          }

          if (evt.type !== "touchstart" && !(evt.type == "pointerleave" && evt.pointerType != "pen")) {
            dispatchCopy(evt)
          }
          return false
        }
      }, {
        capture: true,
        passive: false,
      })
    })

    // Force hover check on every placeable in the active layer on every pointerdown/pointerup
    // Also pointermove, but only our own
    Array("pointerdown", "pointerup", "pointermove").forEach(e => {
      const mouseInteractionManager = foundry.canvas?.interaction?.MouseInteractionManager ?? MouseInteractionManager
      document.body.addEventListener(e, (evt) => {
        if (evt.touchvttTrusted || evt.type !== "pointermove" && (evt.isTrusted && (evt instanceof TouchEvent || ["touch", "pen"].includes(evt.pointerType)) && evt.target === element)) {
          const mousePos = canvas.mousePosition
          // We do all the hoverOuts first
          canvas.activeLayer.placeables.forEach(p => {
            if (!isOverPlaceable(p, mousePos)) {
              if (p.hover && p.mouseInteractionManager.state < mouseInteractionManager.INTERACTION_STATES.DRAG) {
                p._onHoverOut(new PIXI.FederatedPointerEvent())
              }
            }
          })
          canvas.activeLayer.placeables.forEach(p => {
            if (isOverPlaceable(p, mousePos)) {
              if (!p.hover) {
                p._onHoverIn(new PIXI.FederatedPointerEvent())
              }
            }
          })
        }
      }, true)
    })
  }

  // `owner` is the MouseInteractionManager that started / ended the drag: when several of them are around, one ending its drag
  // must not clear the flag of another one that is still dragging.
  setTouchDragActive(active, owner = null) {
    if (active) {
      this._touchDragOwner = owner
      this._touchDragActive = true
    } else if (!this._touchDragOwner || !owner || this._touchDragOwner === owner) {
      this._touchDragOwner = null
      this._touchDragActive = false
    }
  }

  // True if the only finger on the screen has travelled far enough to be a deliberate one-finger drag
  hasPrimaryTouchMovedFar() {
    const touch = this.touches[this.touchIds[0]]
    return !!touch && touch.maxDisplacement >= getSetting(DRAG_PROTECT_DISTANCE)
  }

  // A new finger is ignored only if a touch-driven drag is running AND the finger driving it has moved far enough that it is
  // clearly a deliberate drag. Otherwise a new finger keeps its normal meaning (pinch zoom / pan).
  shouldIgnoreNewTouch(evt) {
    return evt.pointerType === "touch"
      && this.touchIds.length === 1
      && this.touches[evt.pointerId] == null
      && this._touchDragActive
      && this.hasPrimaryTouchMovedFar()
  }

  // Elements of our own touch HUDs. Their buttons listen for pointerup/pointerdown themselves, so they must never be shielded.
  isTouchHud(target) {
    return !!target?.closest?.("#touch-waypoint-hud, #touch-measured-template-hud, #touch-placed-template-hud")
  }

  // A finger that lands on something that is not the canvas (sidebar, hotbar, controls...) while a finger is on the canvas.
  // Foundry only has one "mouse": if it saw this finger move or lift, it would drop, move or click whatever the canvas finger
  // has pressed or is dragging. So the UI is simply locked for it. `isPrimary` is false when the browser agrees that another
  // touch is active: if a release was ever missed, the next lone tap is primary and not locked, so a stale touch can't lock the UI.
  shouldLockUiTouch(evt) {
    return evt.pointerType === "touch"
      && this.touchIds.length >= 1
      && this.touches[evt.pointerId] == null
      && !this.isTouchHud(evt.target)
      && !evt.isPrimary
  }

  // Hover events of a finger that is about to be locked. pointerover/pointerenter fire BEFORE the pointerdown we classify, so
  // without this a locked button would still light up or pop up its tooltip.
  blockLockedHover(evt) {
    if (!evt.isTrusted || evt.pointerType !== "touch" || evt.target === this._canvasElement) return
    if (!this.shouldLockUiTouch(evt)) return
    evt.stopImmediatePropagation()
  }

  // The click that the browser fires after a locked tap must not reach the UI either
  blockLockedClick(evt) {
    const lock = this._lockedTap
    if (!lock || !evt.isTrusted) return
    if (Date.now() > lock.until) {
      this._lockedTap = null
      return
    }
    const t = evt.target
    const related = lock.target === t || lock.target.contains?.(t) ||
      (t !== document.body && t !== document.documentElement && t?.contains?.(lock.target))
    if (!related) return
    evt.preventDefault()
    evt.stopImmediatePropagation()
    debugLog("UI locked, " + evt.type + " blocked")
  }

  // Forget everything we know about a pointer id (it is being reused, or we missed its release)
  forgetPointer(id) {
    this._ignoredPointers.delete(id)
    this._gestureOnlyPointers.delete(id)
    this._foreignPointers.delete(id)
    this._uiPointers.delete(id)
    if (this.touches[id] != null) {
      this.cleanUpTouch({pointerId: id})
    }
  }

  // Start from scratch, e.g. when the window lost focus and we can't know which fingers are still down
  resetTracking() {
    this._ignoredPointers.clear()
    this._gestureOnlyPointers.clear()
    this._foreignPointers.clear()
    this._uiPointers.clear()
    this._lockedTap = null
    this._touchDragActive = false
    this._touchDragOwner = null
    if (this.touchIds.length > 0) {
      this.cleanUpAll()
    }
    debugLog("tracking reset")
  }

  // pointercancel only concerns the pointer it is fired for, the other fingers are still down
  handleEndAll(event) {
    this._gestureOnlyPointers.delete(event.pointerId)
    this.cleanUpTouch(event)
  }

  // Called from window listeners that touch-vtt.js registers at module load, i.e. BEFORE Foundry's PIXI event system
  // registers its own window/document-level pointer listeners (same target and phase = registration order). Without this,
  // PIXI sees an extra finger's moves and release first and turns them into "move/drop/cancel the current drag".
  swallowIgnoredPointerEvent(evt) {
    if (!evt.isTrusted) return
    if (this._gestureOnlyPointers.has(evt.pointerId)) {
      // Gesture-only fingers feed pinch/pan tracking, Foundry must not see any of it
      evt.preventDefault()
      evt.stopImmediatePropagation()
      this.handleTouch(evt)   // pointerup removes the touch, pointercancel removes only this one
      if (evt.type !== "pointermove") {
        this._gestureOnlyPointers.delete(evt.pointerId)
      }
      return
    }
    const ignored = this._ignoredPointers.has(evt.pointerId)
    const foreign = this._foreignPointers.has(evt.pointerId)
    // A UI finger that was already down when a finger touched the canvas: its release must not reach Foundry while that finger is down
    const ui = this._uiPointers.has(evt.pointerId)
    const hideFromFoundry = ignored || foreign || (ui && this.touchIds.length >= 1)
    if (ui && evt.type !== "pointermove") {
      this._uiPointers.delete(evt.pointerId)
    }
    if (!hideFromFoundry) return
    evt.stopImmediatePropagation()
    if (foreign && this._lockedTap) {
      this._lockedTap.until = Date.now() + (evt.type === "pointermove" ? 1000 : 600)
    }
    if (evt.type === "pointermove") return
    if (ignored) {
      evt.preventDefault()
    }
    this._ignoredPointers.delete(evt.pointerId)
    this._foreignPointers.delete(evt.pointerId)
    debugLog("extra touch " + evt.pointerId + " released, " + evt.type + " hidden from Foundry")
  }

  // Pinch/pan must behave the same no matter in which order the fingers were placed or lifted. Every finger remembers the
  // world point it landed on, and pan follows that anchor. A finger that has moved while the view stood still (e.g. the one
  // left over after the other finger of a pinch was lifted) would keep a stale anchor, and the canvas would jump as soon
  // as a new pan gesture activates. So whenever the set of fingers changes, re-anchor everyone to where they are now.
  anchorTouches() {
    for (const id of this.touchIds) {
      this.touches[id].world = FoundryCanvas.screenToWorld(this.touches[id].current)
      this.touches[id].anchor = {...this.touches[id].current}
    }
  }

  resetGestures() {
    this._zoomGesture = {
      status: this.GESTURE_STATUSES.NONE,
      initiatingCoords: null,
      initiatingWorldCoords: null,
      activationCoords: null,
      activationWorldCoords: null
    }
    this._panGesture = {
      status: this.GESTURE_STATUSES.NONE,
      initiatingCoords: null,
      activationCoords: null
    }
  }

  onTouchAdded(event) {
    this.anchorTouches()
    if (this.touchIds.length > 1) {
      // This is to cancel any drag-style action (usually a selection rectangle) when we start having multiple touches
      const cancelEvent = new MouseEvent("contextmenu", {clientX: 0, clientY: 0, bubbles: true, cancelable: true, view: window, button: 2})
      event.target.dispatchEvent(cancelEvent)
      canvas.mouseInteractionManager.callback("clearTimeouts")
    }
  }

  onTouchRemoved(event) {
    if (this.touchIds.length === 0) {
      this._touchDragActive = false
      this._touchDragOwner = null
      this._gestureOnlyPointers.clear()
      // Last finger up: give gestures back to whoever switched them off (measurement HUD, template tools)
      this.enableGestures()
      if (getSetting(DEBUG_MODE_SETTING)) {
        debugLog("enabled gestures")
      }
    }
    // Lifting a finger used to disable gestures until ALL fingers were up, so pinching again with a new finger while one
    // of the old ones was still down did nothing. We now restart the gestures from the remaining fingers instead: the
    // pan/zoom thresholds have to be exceeded again before anything moves, so lifting a finger doesn't cause jumps.
    canvas?.mouseInteractionManager?.callback("clearTimeouts")
    this.anchorTouches()
    this.resetGestures()
  }

  handleTouchMove(event) {
    this.updateActiveTouch(event)

    switch (this.touchIds.length) {
      case 2:
        if (this.gesturesEnabled()) {
          if (this.useSplitGestures()) {
            this.handleTwoFingerZoom()
          } else {
            this.handleTwoFingerZoomAndPan()
          }
        }
        break

      case 3:
      case 4:
        if (this.gesturesEnabled()) {
          this.handleMultiFingerPan()
        }
        break

      default:
    }
  }

  handleTwoFingerZoomAndPan() {
    this.handleTwoFingerZoom()
    this.handleMultiFingerPan()
  }

  handleTwoFingerZoom() {
    if (!FoundryCanvas.isZoomAllowed()) {
      return
    }

    const touchIds = this.touchIds
    const firstTouch = this.touches[touchIds[0]]
    const secondTouch = this.touches[touchIds[1]]

    if (this._zoomGesture.status == this.GESTURE_STATUSES.NONE) {
      this._zoomGesture.initiatingCoords = [{...firstTouch.current}, {...secondTouch.current}]
      this._zoomGesture.initiatingWorldCoords = [FoundryCanvas.screenToWorld({...firstTouch.current}), FoundryCanvas.screenToWorld({...secondTouch.current})]
      this._zoomGesture.status = this.GESTURE_STATUSES.WAITING
    }
    const initiatingDistance = Vectors.distance(this._zoomGesture.initiatingCoords[0], this._zoomGesture.initiatingCoords[1])
    const currentDistance = Vectors.distance(firstTouch.current, secondTouch.current)

    if (this._zoomGesture.status < this.GESTURE_STATUSES.ACTIVE) {
      if (Math.abs(currentDistance - initiatingDistance) > this.zoomThresholdFunction(this.getZoomThreshold())) {
        this._zoomGesture.activationCoords = [{...firstTouch.current}, {...secondTouch.current}]
        this._zoomGesture.activationWorldCoords = [FoundryCanvas.screenToWorld({...firstTouch.current}), FoundryCanvas.screenToWorld({...secondTouch.current})]
        this._zoomGesture.status = this.GESTURE_STATUSES.ACTIVE
      }
    }

    if (this._zoomGesture.status == this.GESTURE_STATUSES.ACTIVE) {
      FoundryCanvas.zoom(this.calcZoom())
    }

  }

  calcZoom() {
    const touchIds = this.touchIds
    const initiatingWorldDistance = Vectors.distance(this._zoomGesture.initiatingWorldCoords[0], this._zoomGesture.initiatingWorldCoords[1])
    const activationWorldDistance = Vectors.distance(this._zoomGesture.activationWorldCoords[0], this._zoomGesture.activationWorldCoords[1])
    const newScreenDistance = Vectors.distance(this.touches[touchIds[0]].current, this.touches[touchIds[1]].current)
    const newScale = newScreenDistance / ((initiatingWorldDistance + activationWorldDistance) / 2)
    const gain = movementGain(getSetting(ZOOM_THRESHOLD_SETTING))
    if (gain === 1) return newScale
    const startScale = Vectors.distance(this._zoomGesture.initiatingCoords[0], this._zoomGesture.initiatingCoords[1]) / initiatingWorldDistance
    return amplifyScale(startScale, newScale, gain)
  }

  zoomThresholdFunction(threshold) {
    if (threshold == 0) return Infinity
    if (threshold > 80) {
      return -threshold/2 + 50
    } else if (threshold > 30) {
      return -threshold + 90
    } else {
      return -10 * threshold + 360
    }
  }

  getZoomThreshold() {
    return startSensitivity(getSetting(ZOOM_THRESHOLD_SETTING))
  }

  getPanThreshold() {
    return startSensitivity(getSetting(PAN_THRESHOLD_SETTING))
  }

  calcPanCorrection(transform, touch) {
    const touchedPointOnWorldAfter = transform.applyInverse(touch.current)
    return Vectors.subtract(touchedPointOnWorldAfter, touch.world)
  }

  handleMultiFingerPan() {
    if (!FoundryCanvas.isPanAllowed()) {
      return
    }

    const touchIds = this.touchIds
    const adjustedTransform = FoundryCanvas.worldTransform

    const firstTouch = this.touches[touchIds[0]]
    if (this._panGesture.status == this.GESTURE_STATUSES.NONE) {
      this._panGesture.initiatingCoords = {...firstTouch.current}
      this._panGesture.status = this.GESTURE_STATUSES.WAITING
    }
    const currentDistance = Vectors.distance(firstTouch.current, this._panGesture.initiatingCoords)
    if (this._panGesture.status < this.GESTURE_STATUSES.ACTIVE) {
      if (currentDistance > this.panThresholdFunction(this.getPanThreshold())) {
        this._panGesture.status = this.GESTURE_STATUSES.ACTIVE
      }
    }

    if (this._panGesture.status == this.GESTURE_STATUSES.ACTIVE) {
      // We anchor the pan to the first finger: panning to the center between the touches is disorienting and creates unwanted movement
      const gain = movementGain(getSetting(PAN_THRESHOLD_SETTING))
      const anchor = firstTouch.anchor ?? firstTouch.current
      let panCorrection = this.calcPanCorrection(adjustedTransform, {current: amplifyPoint(anchor, firstTouch.current, gain), world: firstTouch.world})

      const centerBefore = FoundryCanvas.screenToWorld(Screen.center)
      const worldCenter = Vectors.subtract(centerBefore, panCorrection)

      FoundryCanvas.pan({ x: worldCenter.x, y: worldCenter.y })
    }
  }

  panThresholdFunction(threshold) {
    if (threshold == 0) return Infinity
    if (threshold > 50) {
      return -4/5 * threshold + 80
    } else if (threshold > 20) {
      return -2 * threshold + 140
    } else {
      return -10 * threshold + 300
    }
  }

  useSplitGestures() {
    return getSetting(GESTURE_MODE_SETTING) === GESTURE_MODE_SPLIT
  }

  useNoGestures() {
    return getSetting(GESTURE_MODE_SETTING) === GESTURE_MODE_OFF
  }

  isTouchPointerEvent(event) {
    return super.isTouchPointerEvent(event) || event.touchvttTrusted
  }

  gesturesEnabled() {
    return this._gesturesEnabled && !this.useNoGestures()
  }

}

CanvasTouchPointerEventsManager.init = function init(element) {
  return new CanvasTouchPointerEventsManager(element)
}

export default CanvasTouchPointerEventsManager
