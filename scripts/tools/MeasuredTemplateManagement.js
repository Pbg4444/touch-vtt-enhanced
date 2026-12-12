import {MODULE_NAME} from "../config/ModuleConstants"
import FoundryCanvas from "../foundryvtt/FoundryCanvas"
import {injectMethodCondition, wrapMethod} from "../utils/Injection.js"
import {dispatchModifiedEvent} from "../logic/FakeTouchEvent.js"
import {getSetting, WAYPOINT_BUTTON_LEFT, WAYPOINT_BUTTON_SETTING, TEMPLATE_ROTATE_STEP} from "../config/TouchSettings.js"
import {addSceneControlButton} from "../foundryvtt/FoundryUtils"
import {
  usesRegions, templateLayer, templateLayerPath, templatePlaceablePath, templateControlsGroup,
  isPlacementPreview, regionOrigin, canRotateTemplate,
} from "../foundryvtt/FoundryTemplates.js"

export const TOOL_NAME_ERASE = "erase"

// Circles and rectangles don't need to be turned around, so they don't get the rotate button
export {canRotateTemplate}

import {debugLog} from "../logic/DebugOverlay.js"

class TouchMeasuredTemplateHud extends Application {
  constructor({ touchPointerEventsManager, templateManager }) {
    super()

    this._touchPointerEventsManager = touchPointerEventsManager
    this._templateManager = templateManager
    this._worldPosition = null
    this._screenPosition = {}
    this._currentTemplate = null
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "touch-measured-template-hud",
      template: `/modules/${MODULE_NAME}/templates/measured-template-hud.hbs`,
      popOut: false,
      width: 200,
      height: 100,
      left: 150,
      top: 80,
      scale: 1,
      minimizable: false,
      resizable: false,
      dragDrop: [],
      tabs: [],
      scrollY: [],
    })
  }

  getData(...args) {
    const data = super.getData(...args)
    data.id = this.options.id
    data.top = this._screenPosition.top
    data.left = this._screenPosition.left
    data.offsetX = this.calcOffsetX()
    data.showRotate = canRotateTemplate(this._currentTemplate)
    data.showConfirm = true
    data.showCancel = true
    return data
  }

  activateListeners(html) {
    html.find(".rotate").on("pointerdown", () => {
      debugLog("template placement: rotate tapped")
      if (usesRegions()) {
        this._templateManager.rotatePlacementPreview()
      } else {
        this._currentTemplate.document.updateSource({direction: this._currentTemplate.document.direction + getSetting(TEMPLATE_ROTATE_STEP)})
        this._currentTemplate.refresh()
      }
    })
    
    html.find(".confirm").on("pointerdown", () => {
      debugLog("template placement: confirm tapped")
      this._templateManager.toggleMeasuredTemplateTouchManagementListeners(false)
      this._templateManager._touchMode = false
      // We send mousedown/mouseup events to be as close as possible to the expected behavior
      canvas.app.view.dispatchEvent(new PointerEvent("pointerdown", {pointerType: "mouse", isPrimary: true, clientX: this._screenPosition.left, clientY: this._screenPosition.top, button: 0, buttons: 1}))
      canvas.app.view.dispatchEvent(new PointerEvent("pointerup", {pointerType: "mouse", isPrimary: true, clientX: this._screenPosition.left, clientY: this._screenPosition.top, button: 0, buttons: 1}))
      canvas.hud.touchMeasuredTemplate.clear()
    })

    html.find(".cancel").on("pointerdown", () => {
      debugLog("template placement: cancel tapped")
      this._templateManager.toggleMeasuredTemplateTouchManagementListeners(false)
      this._templateManager._touchMode = false
      canvas.app.view.dispatchEvent(new MouseEvent("contextmenu", {clientX: 0, clientY: 0, bubbles: true, cancelable: true, view: window, button: 2}))
      canvas.hud.touchMeasuredTemplate.clear()
    })
  }

  async show(template) {
    this._currentTemplate = template
    if (!this._templateManager._touchMode && !this._loggedNoTouchMode) {
      this._loggedNoTouchMode = true
      debugLog("template placement: moved, but touch mode is off, so no buttons")
    }
    const worldPosition = usesRegions() ? regionOrigin(template) : {x: template.document.x, y: template.document.y}
    if (this._templateManager._touchMode) {
      if (this._state <= this.constructor.RENDER_STATES.NONE) debugLog("template placement: showing the buttons")
      this._worldPosition = worldPosition
      const screenPosition = FoundryCanvas.worldToScreen(worldPosition)
      this.setScreenPosition({
        left: screenPosition.x,
        top: screenPosition.y,
      })

      const states = this.constructor.RENDER_STATES
      await this.render(this._state <= states.NONE)

      this._touchPointerEventsManager.disableGestures()
    }
  }

  clear() {
    const states = this.constructor.RENDER_STATES
    if (this._state <= states.NONE) return
    this._state = states.CLOSING

    this.element.hide()
    this._state = states.NONE

    this._touchPointerEventsManager.enableGestures()
  }

  setScreenPosition({top, left}) {
    this._screenPosition = { top, left }
  }

  calcOffsetX() {
    const offset = FoundryCanvas.worldToScreenLength(FoundryCanvas.gridSize) * 0.75
    if (getSetting(WAYPOINT_BUTTON_SETTING) === WAYPOINT_BUTTON_LEFT) {
      return `calc(-100% - ${offset}px)`
    } else {
      return `${offset}px`
    }
  }
}

export class MeasuredTemplateManager {

  constructor() {
    this._touchMode = false
  }

  initMeasuredTemplateHud(touchPointerEventsManager) {
    this._touchPointerEventsManager = touchPointerEventsManager
    if (canvas.hud.touchMeasuredTemplate == null) {
      canvas.hud.touchMeasuredTemplate = new TouchMeasuredTemplateHud({ touchPointerEventsManager, templateManager: this })

      // v13: the position of the template changes while it's moved around. v14: the preview region is redrawn
      wrapMethod(`${templatePlaceablePath()}.prototype._applyRenderFlags`, function(originalMethod, flags) {
        if (usesRegions()) {
          const result = originalMethod.call(this, flags)
          if (this.isPreview && isPlacementPreview(this)) canvas.hud.touchMeasuredTemplate.show(this)
          return result
        }
        if (flags.refreshPosition) {
          canvas.hud.touchMeasuredTemplate.show(this)
        }
        return originalMethod.call(this, flags)
      })
    }
  }

  touchEventReplacer(evt) {
    // An event gets here if the listeners have been activated; we replace them all with pointermove until the template is confirmed
    if (evt.isTrusted || evt.touchvttTrusted) {
      if (evt instanceof TouchEvent || evt instanceof PointerEvent && (["touch", "pen"].includes(evt.pointerType) || evt.touchvttTrusted)) {
        if (!this._touchMode) debugLog("template placement: touch mode on (" + evt.type + ")")
        this._touchMode = true
      } else {
        if (this._touchMode) debugLog("template placement: touch mode off (" + evt.type + " from a mouse)")
        this._touchMode = false
        return this.toggleMeasuredTemplateTouchManagementListeners(false)
      }
    }
    if (this._touchMode && (evt.isTrusted || evt.touchvttTrusted) && evt.target.tagName == "CANVAS") {
      evt.preventDefault()
      evt.stopImmediatePropagation()
      if (evt instanceof PointerEvent) {
        dispatchModifiedEvent(evt, "pointermove", {trusted: false, button: -1, buttons: 0})
      }
      return false
    } else {
      return true
    }
  }

  toggleMeasuredTemplateTouchManagementListeners(activate = true) {
    // While active, handleEarlyEvent() looks at the pointer events to see if they need to be replaced
    if (activate && canvas.hud?.touchMeasuredTemplate) canvas.hud.touchMeasuredTemplate._loggedNoTouchMode = false
    this._listenersActive = activate
  }

  // Called from window listeners that touch-vtt.js registers at module load. That's before PIXI registers its own: PIXI listens for
  // pointerup on the window, so a listener on the document (as we had) can't stop the release of a touch from confirming the template.
  handleEarlyEvent(evt) {
    if (!this._listenersActive) return
    // The original touches are turned into touchVTT's own events first (CanvasTouchPointerEventsManager), and those are what we replace
    const touchOriginal = evt.isTrusted && (evt instanceof TouchEvent || evt instanceof PointerEvent && ["touch", "pen"].includes(evt.pointerType))
    if (touchOriginal) return
    this.touchEventReplacer(evt)
  }

  onTemplatePreviewCreated(template) {
    // v14: the preview is added to the layer a moment before RegionLayer#placeRegion says what kind of preview it is
    if (usesRegions()) {
      setTimeout(() => this._checkPreview(template), 0)
    } else {
      this._checkPreview(template)
    }
  }

  // The previews are gone (placed, cancelled, dismissed...): touch placement is over, whatever the buttons did or didn't see of it.
  // Otherwise the touches stay replaced by pointermoves and nothing can be selected or tapped any more.
  onTemplatePreviewRemoved() {
    const layer = templateLayer()
    if (layer?.preview?.children?.length > 0) return
    if (this._listenersActive || this._touchMode) {
      debugLog("template placement: the previews are gone, touch mode off")
      this.toggleMeasuredTemplateTouchManagementListeners(false)
      this._touchMode = false
      canvas.hud?.touchMeasuredTemplate?.clear()
    }
  }

  _checkPreview(template) {
    const premade = this.isPremade(template)
    debugLog(usesRegions()
      ? `region preview added (${template._previewType ?? "no type"}): ${premade ? "pre-made, waiting for a touch" : "not pre-made, no buttons"}`
      : `template preview added: id ${template.id ?? "none"}, distance ${template.document.distance}, grid ${canvas.grid.distance}: ${premade ? "pre-made, waiting for a touch" : "not pre-made, no buttons"}`)
    if (premade) {
      // This is a pre-made template that we want to place, so we activate our listeners
      this.toggleMeasuredTemplateTouchManagementListeners(true)
    }
  }

  initMeasuredTemplateManagement() {
    const isEraserActive = () => game.activeTool === TOOL_NAME_ERASE
    const shouldIgnoreEvent = () => !isEraserActive() && !this._touchMode 

    injectMethodCondition(`${templateLayerPath()}.prototype._onDragLeftStart`, shouldIgnoreEvent)
    injectMethodCondition(`${templateLayerPath()}.prototype._onDragLeftMove`, shouldIgnoreEvent)
    injectMethodCondition(`${templateLayerPath()}.prototype._onDragLeftDrop`, shouldIgnoreEvent)
    injectMethodCondition(`${templateLayerPath()}.prototype._onDragLeftCancel`, shouldIgnoreEvent)

    wrapMethod(`${templatePlaceablePath()}.prototype._onClickLeft`, function(callOriginal, ...args) {
      if (isEraserActive()) {
        this.document.delete()
      } else {
        callOriginal(...args)
      }
    }, "MIXED")
  }

  isPremade(template) {
    if (usesRegions()) {
      // v14: pre-made templates are placed with RegionLayer#placeRegion, which makes a preview of its own kind. A region that is
      // dragged out by hand, or a placed one that is moved, is a different kind of preview and gets no buttons.
      if (canvas.regions?._placementContext?.preview === template) return true
      if (!isPlacementPreview(template)) return false
      // (Not enough to be of that kind: a finger that is on the canvas right now is drawing this one by hand)
      return (this._touchPointerEventsManager?.touchIds.length ?? 0) === 0
    }
    // Explaining the condition here for future reference:
    // A pre-made template doesn't have an id, and has a distance already set, usually larger than half a square.
    // A template created by dragging triggers two draws: on dragStart, it doesn't have an id and has distance half a square; on confirmation, it has an id, and has a set distance
    // When you move an existing template, it doesn't have an id, and it has a set distance
    const gridSize = canvas.grid.distance
    // (If no finger is on the canvas, nobody is dragging this one out: it comes from an item or a spell, whatever its size)
    const fingerOnCanvas = (this._touchPointerEventsManager?.touchIds.length ?? 1) > 0
    return !template.id && (template.document.distance > gridSize || !fingerOnCanvas)
  }

  // v14 only: turns the region that is being placed. Foundry rotates it with the mouse wheel, so that's what we do (the step is
  // Foundry's own: the setting for the rotate step is for the templates that are already placed)
  rotatePlacementPreview() {
    const layer = canvas.regions
    const wheel = new WheelEvent("wheel", {deltaY: 100, deltaMode: WheelEvent.DOM_DELTA_PIXEL, bubbles: true, cancelable: true})
    try {
      if (layer?._placementContext && typeof layer._onMouseWheel === "function") {
        layer._onMouseWheel(wheel)
        return
      }
    } catch (e) {
      debugLog("template placement: rotating through the layer failed, trying the canvas (" + e.message + ")")
    }
    canvas.app.view.dispatchEvent(wheel)
  }

}

MeasuredTemplateManager.init = function init() {
  return new MeasuredTemplateManager()
}

export function installMeasurementTemplateEraser(menuStructure) {
  // v13: next to the template tools. v14: templates are regions, so it's in the controls of the Region layer
  addSceneControlButton(menuStructure, templateControlsGroup(), {
    name: TOOL_NAME_ERASE,
    title: usesRegions() ? "Erase Region" : "Erase",
    icon: "fas fa-eraser",
    visible: true,
  })
}
