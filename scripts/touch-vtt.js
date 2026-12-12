import {MODULE_DISPLAY_NAME} from "./config/ModuleConstants.js"

import {wrapMethod} from "./utils/Injection"

import CanvasTouchPointerEventsManager from "./logic/CanvasTouchPointerEventsManager.js"
import WindowAppAdapter from "./logic/WindowAppAdapter.js"
import {initDebugOverlay, showDebugOverlay} from "./logic/DebugOverlay.js"
import PlacedTemplateHud from "./tools/PlacedTemplateHud.js"
import {dispatchModifiedEvent} from "./logic/FakeTouchEvent.js"

import "../styles/touch-vtt.css"
import {installSmallScreenWarningFilter} from "./tools/ScreenWarning.js"
import {registerTouchSettings, getSetting, CORE_FUNCTIONALITY, DEBUG_MODE_SETTING, REMOVE_HOVER_EFFECTS, CANVAS_LONG_PRESS_TIMEOUT, CANVAS_PING, DOUBLE_TAP_DISTANCE, CANVAS_RIGHT_CLICK, CANVAS_RIGHT_CLICK_TIMEOUT, DISABLE_DBLCLICK, DISABLE_DRAGDROP} from "./config/TouchSettings.js"
import {templateLayer} from "./foundryvtt/FoundryTemplates.js"
import {MeasuredTemplateManager, installMeasurementTemplateEraser} from "./tools/MeasuredTemplateManagement.js"
import {callbackForWallTools, installWallToolsControls, initWallTools} from "./tools/WallTools.js"
import {callbackForSnapToGrid, installSnapToGrid, snapShiftActive} from "./tools/SnapToGridTool.js"
import {installTokenEraser} from "./tools/TokenEraserTool.js"
import {callbackForEasyTarget} from "./logic/EasyTarget"
import {initDirectionalArrows} from "./logic/DirectionalArrows"
import {installHoverRemoval} from "./utils/RemoveHover.js"
import {installDrawingToolsControls, removeFoundryDrawingSettingsButtons} from "./tools/DrawingTools"
import DrawingHud from "./tools/DrawingHud.js"
import {initWaypointHud, initDragRulerWaypointHud} from "./tools/WaypointHud"
import {installUtilityControls} from "./tools/UtilityControls"

if (!window.TouchEvent) {
  window.TouchEvent = function() {}
  window.TouchEvent.prototype = {}
}

// Runs action after delay ms (0: right away, a moment later), unless the behavior is off
function startCanvasTimer(enabled, delay, action) {
  if (!enabled) return null
  return setTimeout(action, delay)
}

let canvasRightClickTimeout = null
let canvasLongPressTimeout = null
let canvasTouchPointerEventsManager = null
const measuredTemplateManager = MeasuredTemplateManager.init()
let windowAppAdapter = null
let _usingTouch = false

// Registered at module load, before Foundry's PIXI event system adds its own window-level listeners, so that the
// moves and release of an extra finger that must not affect a running drag can be stopped before PIXI sees them.
initDebugOverlay()
Array("pointermove", "pointerup", "pointercancel").forEach(type => {
  window.addEventListener(type, evt => canvasTouchPointerEventsManager?.swallowIgnoredPointerEvent(evt), {capture: true})
})
// Replaces what a touch does while a pre-made template is being placed (before PIXI's own window listeners can act on it)
Array("pointerdown", "pointerup", "pointermove", "pointercancel", "touchstart", "touchmove", "touchend").forEach(type => {
  window.addEventListener(type, evt => measuredTemplateManager.handleEarlyEvent(evt), {capture: true})
})
// The browser fires a click after a tap even if the pointerup was stopped, so the clicks of a locked UI tap are blocked here too
Array("pointerover", "pointerenter").forEach(type => {
  window.addEventListener(type, evt => canvasTouchPointerEventsManager?.blockLockedHover(evt), {capture: true})
})
Array("click", "dblclick", "mousedown", "mouseup", "mouseover", "mouseenter", "mousemove", "auxclick", "contextmenu").forEach(type => {
  window.addEventListener(type, evt => canvasTouchPointerEventsManager?.blockLockedClick(evt), {capture: true})
})

function findCanvas() {
  return document.querySelector("canvas#board") ||
    document.querySelector("body > canvas") ||
    document.querySelector("canvas")
}

// A finger is much less precise than a mouse: the second click of a double-click may land this far from the first one (Foundry: 5px)
let _defaultDoubleClickDistance = null

function setUsingTouch(usingTouch) {
  const mouseInteractionManager = foundry.canvas.interaction.MouseInteractionManager
  _usingTouch = usingTouch
  _defaultDoubleClickDistance ??= mouseInteractionManager.DOUBLE_CLICK_DISTANCE_PX
  mouseInteractionManager.DOUBLE_CLICK_DISTANCE_PX = usingTouch ? getSetting(DOUBLE_TAP_DISTANCE) : _defaultDoubleClickDistance
  if (usingTouch) {
    mouseInteractionManager.LONG_PRESS_DURATION_MS = 99999999
    document.body.classList.add("touchvtt-using-touch")
    
    if (getSetting(REMOVE_HOVER_EFFECTS) || false) installHoverRemoval()

  } else {
    mouseInteractionManager.LONG_PRESS_DURATION_MS = 500
    document.body.classList.remove("touchvtt-using-touch")
  }
}

console.log(`${MODULE_DISPLAY_NAME} booting ...`)

Hooks.on("getSceneControlButtons", (controls) => {
  if (getSetting(CORE_FUNCTIONALITY) || false) {
    installMeasurementTemplateEraser(controls)
    installWallToolsControls(controls)
    installDrawingToolsControls(controls)
    installSnapToGrid(controls)
    installTokenEraser(controls)
  }
})

Hooks.on("renderSceneControls", (controls) => {
  if (getSetting(CORE_FUNCTIONALITY) || false) {
    installUtilityControls()
    removeFoundryDrawingSettingsButtons()
  }
})

let drawingHud = null

Hooks.once("init", () => {
  registerTouchSettings()

  if (getSetting(CORE_FUNCTIONALITY) || false) {
    installSmallScreenWarningFilter()

    try {
      drawingHud = new DrawingHud()
      drawingHud.installWrappers()
    } catch (e) {
      console.warn(`${MODULE_DISPLAY_NAME}: the buttons for selected drawings are unavailable`, e)
    }

    if (!getSetting(DISABLE_DRAGDROP)) {
      ["renderDocumentDirectory", "renderDirectoryApplication", "changeSidebarTab"].forEach(hook => {
        Hooks.on(hook, function(directory) {
          windowAppAdapter.fixDirectoryScrolling(directory, _usingTouch)
        })
      })
    }

    initDirectionalArrows()
    measuredTemplateManager.initMeasuredTemplateManagement()
    initWallTools()
    initDragRulerWaypointHud()

    // This wrap gives us control over every MouseInteractionManager
    const mouseInteractionManagerPath = "foundry.canvas.interaction.MouseInteractionManager"
    wrapMethod(`${mouseInteractionManagerPath}.prototype.callback`, function (originalMethod, event, ...args) {
      if (event == "clearTimeouts") {
        clearTimeout(canvasRightClickTimeout)
        clearTimeout(canvasLongPressTimeout)
        return
      }
      
      if (!args[0]) {
        return originalMethod.call(this, event, ...args)
      }

      // A long press on the canvas sends a right click (see below). Dragging on after it would be a right-drag, which pans the
      // canvas with one finger: panning takes two (or three), so a touch can't start it
      if (event === "dragRightStart" && this === canvas.mouseInteractionManager && (args[0].pointerType === "touch" || args[0].nativeEvent?.touchvttTrusted)) {
        return false
      }

      // Let the touch manager know when a touch-driven drag (token, selection box, ...) starts and ends
      if (canvasTouchPointerEventsManager && args[0]) {
        if (event === "dragLeftStart" && (args[0].pointerType === "touch" || args[0].nativeEvent?.touchvttTrusted)) {
          canvasTouchPointerEventsManager.setTouchDragActive(true, this)
        } else if (event === "dragLeftDrop" || event === "dragLeftCancel") {
          canvasTouchPointerEventsManager.setTouchDragActive(false, this)
        }
      }

      if (getSetting(DEBUG_MODE_SETTING)) {
        console.log(
          "TouchVTT: MIM:", this.object.constructor.name, event,
          "; PIXI event:", args[0].constructor.name, args[0].pointerType, args[0].type, "target=" + args[0].target.constructor.name,
          "; native event:", args[0].nativeEvent?.constructor.name, args[0].nativeEvent?.pointerType, args[0].nativeEvent?.type, args[0].nativeEvent?.touchvttTrusted, "defaultPrevented=" + args[0].nativeEvent?.defaultPrevented,
        )
      }
      
      if (["touch", "pen"].includes(args[0].pointerType) || args[0].nativeEvent?.touchvttTrusted) {
      
        if (args[0].pointerType === "touch" || args[0].nativeEvent.touchvttTrusted) {

          if (event === "dragLeftMove") {
            // Prevent movement when using a different pointer id than the initiating one
            // Avoids issues with the ruler waypoints (and probably others too)
            args[0].interactionData.pointerId ??= args[0].pointerId
            if (args[0].pointerId !== args[0].interactionData.pointerId) {
              return
            }
          }

          if (event === "clickLeft2" && getSetting(DISABLE_DBLCLICK)) {
            return
          }
      
          // The right-click timeout is to send a right click on long press (doesn't happen by default on the canvas)
          // The long press timeout is to send a long press event, mostly used for pinging
          if (event === "clickLeft") {
            clearTimeout(canvasRightClickTimeout)
            clearTimeout(canvasLongPressTimeout)
            canvasRightClickTimeout = startCanvasTimer(getSetting(CANVAS_RIGHT_CLICK), getSetting(CANVAS_RIGHT_CLICK_TIMEOUT), () => {
              if (canvasTouchPointerEventsManager.touchIds.length < 2) {
                dispatchModifiedEvent(args[0], "pointerdown", {button: 2, buttons: 2})
              }
            })
            canvasLongPressTimeout = startCanvasTimer(getSetting(CANVAS_PING), getSetting(CANVAS_LONG_PRESS_TIMEOUT), () => {
              if (canvasTouchPointerEventsManager.touchIds.length < 2) {
                canvas.currentMouseManager = this
                this.callbacks["longPress"](args[0], args[0].interactionData.origin)
              }
            })
          } else if (!["clickRight"].includes(event)) {
            clearTimeout(canvasRightClickTimeout)
            clearTimeout(canvasLongPressTimeout)
          }
          
          callbackForSnapToGrid(event, args)
      
        }
      
        callbackForEasyTarget(event, args)
      
        // For some reason we receive an empty origin for a touch/pen longPress, but we can get it from the event itself
        if (event === "longPress" && !args[1]) {
          args[1] = args[0].interactionData.origin
        }

        // Fix for v13 ruler throwing an error on dragLeftCancel when contexts is not there
        if (event === "dragLeftCancel" && !args[0].interactionData?.contexts) {
          foundry.utils.setProperty(args[0], "interactionData.contexts", {})
        }
        
      }
      
      return originalMethod.call(this, event, ...args)

    }, "MIXED")

    // This wrap is used for wall chaining (when the chain button is active, pretend we are holding Ctrl) and for dragging tokens without
    // snapping (pretend we are holding Shift)
    wrapMethod("game.keyboard.isModifierActive", function(originalMethod, modifier) {
      let result = originalMethod.call(this, modifier)
      result ||= callbackForWallTools(modifier)
      result ||= snapShiftActive(modifier)
      return result
    }, "MIXED")

    // Adapter for various touch events in windows
    windowAppAdapter = WindowAppAdapter.init()

  } else {
    console.info(`${MODULE_DISPLAY_NAME} is active, but core functionality has been disabled in the settings.`)
  }

})

Hooks.on("canvasReady", function() {
  if (getSetting(CORE_FUNCTIONALITY) || false) {
    // This (together with the hud init in the ready hook) gives the user a touch-friendly UI for pre-made templates (like from an automatic "Place Measured Template" chat button, or MidiQOL)
    // In v14 templates are regions, and the previews are those of the Region layer
    templateLayer()?.preview?.on("childAdded", measuredTemplateManager.onTemplatePreviewCreated.bind(measuredTemplateManager))
    templateLayer()?.preview?.on("childRemoved", measuredTemplateManager.onTemplatePreviewRemoved.bind(measuredTemplateManager))
  }
})

Hooks.on("ready", function () {
  if (getSetting(CORE_FUNCTIONALITY) || false) {
    try {
      const canvasElem = findCanvas()
      if (canvasElem) {
        // This sets up the main listener on the canvas
        // It keeps track of touches and handles pan/zoom gestures
        canvasTouchPointerEventsManager = CanvasTouchPointerEventsManager.init(canvasElem)
        initWaypointHud({ touchPointerEventsManager: canvasTouchPointerEventsManager })

        // The measured template hud mentioned in the canvasReady hook
        measuredTemplateManager.initMeasuredTemplateHud(canvasTouchPointerEventsManager)

        try {
          new PlacedTemplateHud({templateManager: measuredTemplateManager}).init()
        } catch (e) {
          console.warn(`${MODULE_DISPLAY_NAME}: the buttons for placed templates are unavailable`, e)
        }

        try {
          drawingHud?.init()
        } catch (e) {
          console.warn(`${MODULE_DISPLAY_NAME}: the buttons for selected drawings are unavailable`, e)
        }

        console.info(`${MODULE_DISPLAY_NAME} started successfully.`)
        showDebugOverlay()
      } else {
        console.warn(`Failed to find canvas element. ${MODULE_DISPLAY_NAME} will not be available.`)
      }

      ["pointerdown", "pointerup"].forEach(e => {
        document.body.addEventListener(e, evt => {
          if (evt.isTrusted && evt.pointerType === "mouse") {
            setUsingTouch(false)
          } else if(["touch", "pen"].includes(evt.pointerType) || evt.touchvttTrusted) {
            setUsingTouch(true)
          }
        }, true)
      })

    } catch (e) {
      console.error(`Failed to initialize ${MODULE_DISPLAY_NAME}: `, e)
    }
  }

  if (getSetting(DEBUG_MODE_SETTING)) {
    [
      "pointerdown", "pointerup", "pointermove", "pointercancel", "pointerenter", "pointerleave", "pointerover", "pointerout",
      "touchstart", "touchmove", "touchend",
      "mousedown", "mouseup", "mousemove", "mouseenter", "mouseleave", "mouseover", "mouseout"
    ].forEach(e => {
      document.body.addEventListener(e, evt => {
        console.log(MODULE_DISPLAY_NAME + ": " + evt.target.tagName, evt.type, evt.pointerType, evt.pointerId, "trusted:" + evt.isTrusted + "," + evt.touchvttTrusted, "buttons:" + evt.button + "," + evt.buttons, evt.clientX, evt.clientY)
      }, true)
    })
  }

})
