import FoundryCanvas from "../foundryvtt/FoundryCanvas"
import {debugLog} from "../logic/DebugOverlay.js"
import {getSetting, DRAWING_BUTTONS} from "../config/TouchSettings.js"
import {isTap} from "../utils/TapDetection.js"
import {wrapMethod} from "../utils/Injection.js"
import {placeButtons, syncScale, cycleDistance} from "./PlacedTemplateHud.js"
import {templateButtonScale} from "./UiScale.js"
import DrawingPanel from "./DrawingPanel.js"
import PreviewClearHold from "../utils/PreviewClearHold.js"
import {stateFromData, updateFor, readDrawingDefaults, writeDrawingDefaults, distanceToDrawingOutline} from "../foundryvtt/FoundryDrawings.js"

const HUD_ID = "touch-drawing-hud"
const SAFE = 8

/**
 * Buttons for the drawings that are selected (Foundry selects them as usual): settings and delete next to them. The settings are a panel
 * with the line, the fill and the text of the drawings, and a change applies to all the selected drawings.
 */
export default class DrawingHud {
  constructor() {
    this._element = null
    this._panel = null
    this._window = null
    this._frame = null
    this._own = 0
    this._hold = new PreviewClearHold()
  }

  init() {
    const refresh = () => this.refresh()
    Hooks.on("controlDrawing", refresh)
    Hooks.on("deleteDrawing", () => setTimeout(refresh, 0))
    Hooks.on("updateDrawing", document => {
      // What changed from elsewhere (another player, an undo) shows in the open panel. Our own changes are already there.
      if (this._own === 0 && this._panel && this._selected().some(drawing => drawing.document === document)) this._syncPanel()
    })
    Hooks.on("canvasTearDown", () => {
      this._hold.cancel()
      this.hide()
    })
    // Whatever way a drawing got hovered, with the buttons on it doesn't look it (the wrapper of _onHoverIn is for the usual way)
    Hooks.on("refreshDrawing", drawing => {
      if (drawing.hover && !drawing.controlled && this.interceptsSelection()) drawing.hover = false
    })
    // A dragged drawing is gone from the screen (or back at its old place) until the update has come back: the preview stays till then
    Hooks.on("preUpdateDrawing", (document, changes) => {
      if ("x" in changes || "y" in changes) this._hold.moveSent()
    })
    Hooks.on("updateDrawing", (document, changes) => {
      if ("x" in changes || "y" in changes) this._hold.updateArrived()
    })

    Hooks.on("canvasReady", () => this._attachTapListeners())
    if (canvas.ready) this._attachTapListeners()
  }

  /**
   * The wrappers, made at "init": Foundry hands a placeable's methods to its mouse interaction manager when the placeable is drawn,
   * and the drawings of the first scene are drawn before "ready" (a wrapper made then would only be there for drawings drawn later,
   * and the first hover of a session would get through).
   */
  installWrappers() {
    const hud = this
    // While the buttons are on, drawings are selected by us only (see selectAt): one at a time, only by a tap, and never because they were
    // just drawn. Whatever Foundry tries to select (the drawing on top of a press, a selection box, select all, the new drawing...) is refused.
    wrapMethod("foundry.canvas.placeables.Drawing.prototype.control", function(callOriginal, ...args) {
      if (hud._ownSelection || !hud.interceptsSelection()) return callOriginal(...args)
      debugLog("drawing select: Foundry's selection of a drawing refused, the buttons choose")
      return false
    }, "MIXED")
    // A hovered drawing gets a grey outline that looks like half a selection: with the buttons on, drawings are not shown as hovered
    // (the hover itself is left alone, it's what lets Foundry drag a drawing)
    wrapMethod("foundry.canvas.placeables.Drawing.prototype._onHoverIn", function(callOriginal, ...args) {
      const result = callOriginal(...args)
      if (hud.interceptsSelection() && !this.controlled) this.hover = false
      return result
    }, "MIXED")

    // Held back clear of the drag preview, see PreviewClearHold
    wrapMethod("foundry.canvas.layers.DrawingsLayer.prototype.clearPreviewContainer", function(callOriginal, ...args) {
      hud._hold.release()   // a clear that comes while one is held back: the held one goes first
      const dragged = this.preview?.children?.some(child => child._original)
      if (!document.body.classList.contains("touchvtt-using-touch") || !dragged) return callOriginal(...args)
      hud._hold.hold(this)
    }, "MIXED")
  }

  // Are drawings selected by us? Whenever the buttons are on. (The text tool is left alone: Foundry selects the text it has just made to be typed in.)
  interceptsSelection() {
    return !!canvas.ready && !!canvas.drawings?.active && !!getSetting(DRAWING_BUTTONS) && game.activeTool !== "text"
  }

  // In the select tool a press selects (the drag that follows moves the selected drawing). With a drawing tool a press is the start of
  // a shape, so only a tap selects.
  _attachTapListeners() {
    const view = canvas.app?.view
    if (!view || this._tapView === view) return
    this._tapView = view
    let down = null
    view.addEventListener("pointerdown", evt => {
      down = evt.button === 0 ? {id: evt.pointerId, x: evt.clientX, y: evt.clientY, time: Date.now()} : null
      if (down) this.selectAt(this._toCanvasPoint(evt.clientX, evt.clientY), {press: true})
    }, true)
    view.addEventListener("pointerup", evt => {
      const start = down
      down = null
      if (!start || evt.button !== 0 || evt.pointerId !== start.id) return
      if (!isTap(start, evt)) return
      const point = this._toCanvasPoint(evt.clientX, evt.clientY)
      setTimeout(() => this.selectAt(point), 0)
    }, true)
  }

  _toCanvasPoint(x, y) {
    const point = {x, y}
    const events = canvas.app?.renderer?.events
    if (events?.mapPositionToPoint) {
      events.mapPositionToPoint(point, x, y)
      return point
    }
    const rect = canvas.app.view.getBoundingClientRect()
    return {x: x - rect.left, y: y - rect.top}
  }

  // The drawings that a press at a point of the canvas can mean, the smallest first: a small drawing inside a big one can't be reached any other way
  _candidatesAt(world) {
    const result = []
    for (const drawing of canvas.drawings.placeables) {
      if (drawing.destroyed || !drawing.document?.id || drawing.visible === false) continue
      const document = drawing.document
      if (!document.canUserModify?.(game.user, "update") && !document.canUserModify?.(game.user, "delete")) continue
      // A little more than the drawing itself: a line is thinner than a finger
      const pad = Math.max(Number(document.strokeWidth) / 2 || 0, 12)
      const bounds = drawing.bounds.clone().pad(pad, pad)
      if (bounds.contains(world.x, world.y)) result.push({drawing, size: bounds.width * bounds.height, edge: distanceToDrawingOutline(drawing, world)})
    }
    return result.sort((a, b) => a.size - b.size)   // (also the order of the cycling)
  }

  /**
   * Selects what a press or a tap at a point of the screen means. Drawings overlap, so a tap on the same spot again, while one is selected,
   * moves on to the next bigger one, and after the last one back to the first ("the same spot" is a small part of the double tap distance).
   * A tap on another spot selects the drawing whose edge is the nearest, and a tap where there is none selects nothing.
   */
  selectAt(point, {press = false} = {}) {
    const layer = canvas.drawings
    if (!this.interceptsSelection()) return
    if (press && game.activeTool !== "select") return
    const candidates = this._candidatesAt(FoundryCanvas.screenToWorld(point))
    const controlled = layer.controlled
    if (candidates.length === 0) {
      // A tap on nothing lets go of the selection (in the select tool Foundry does that itself)
      if (!press && controlled.length > 0) layer.releaseAll()
      return
    }
    const current = controlled.length === 1 ? candidates.findIndex(c => c.drawing === controlled[0]) : -1
    // The pick of a press or a tap that isn't a repeat: the drawing whose edge is the nearest (the smallest, if that is a tie)
    let index = candidates.reduce((best, c, i) => c.edge < candidates[best].edge ? i : best, 0)
    if (press) {
      if (current >= 0) return   // pressing the selected drawing is for dragging it
    } else {
      const nearSame = this._lastTap && Math.hypot(point.x - this._lastTap.x, point.y - this._lastTap.y) <= cycleDistance()
      if (current >= 0 && nearSame) index = (current + 1) % candidates.length
      this._lastTap = {x: point.x, y: point.y}
    }
    const target = candidates[index].drawing
    if (controlled.length === 1 && controlled[0] === target) return
    debugLog(`drawing select: ${index + 1} of ${candidates.length} here (edges at ${candidates.map(c => Math.round(c.edge)).join("/")}), selecting that one`)
    this._ownControl(target)
  }

  // Selects a drawing ourselves, and only that one (the others are released). With a drawing tool Foundry may not allow it: then the
  // select tool is switched on for the moment of the selection, and the drawing tool right back on (if the selection doesn't survive
  // that, the select tool stays on).
  _ownControl(drawing) {
    this._ownSelection = true
    try {
      drawing.control({releaseOthers: true})
      if (drawing.controlled) return
      const tool = game.activeTool
      const controls = ui.controls
      if (!tool || tool === "select" || typeof controls?.activate !== "function") return
      const control = controls.control?.name ?? "drawings"
      controls.activate({control, tool: "select"})
      drawing.control({releaseOthers: true})
      if (!drawing.controlled) return debugLog(`drawing select: not selected, with the "${tool}" tool or the select tool`)
      controls.activate({control, tool})
      if (!drawing.controlled) {
        debugLog(`drawing select: the selection doesn't survive the "${tool}" tool, the select tool stays on`)
        controls.activate({control, tool: "select"})
        drawing.control({releaseOthers: true})
      }
    } catch (e) {
      debugLog("drawing select: switching tools failed: " + e.message)
    } finally {
      this._ownSelection = false
    }
  }

  // The drawings that these buttons are for: the selected ones that the user may change
  _selected() {
    const layer = canvas.drawings
    if (!canvas.ready || !layer?.active || !getSetting(DRAWING_BUTTONS)) return []
    // (Only something that is dragged or edited counts: a drawing tool leaves a preview of the shape that was not drawn after a tap)
    if (layer.preview?.children?.some(child => child._original || child.previewType === "controls")) return []
    return layer.controlled.filter(drawing => !drawing.destroyed && drawing.document?.id && drawing.document.canUserModify?.(game.user, "update"))
  }

  refresh() {
    const selected = this._selected()
    if (selected.length === 0) {
      this._hideButtons()
    } else {
      this._ensureElement()
      const deletable = selected.some(drawing => drawing.document.canUserModify?.(game.user, "delete"))
      this._element.querySelector(".delete").hidden = !deletable
      if (this._element.hidden) debugLog(`drawing buttons: shown (${selected.length} selected)`)
      this._element.hidden = false
      if (this._panel) this._syncPanel()
      this.updatePosition()
    }
    this._watch()
  }

  _hideButtons() {
    this._closePanel()
    if (this._element && !this._element.hidden) debugLog("drawing buttons: hidden")
    if (this._element) this._element.hidden = true
  }

  hide() {
    this._hideButtons()
    if (this._frame != null) {
      cancelAnimationFrame(this._frame)
      this._frame = null
    }
  }

  // Follows the drawings while the canvas is panned or zoomed, as long as there is something selected
  _watch() {
    if (canvas.ready && canvas.drawings?.controlled?.length > 0) {
      if (this._frame == null) {
        this._frame = requestAnimationFrame(() => {
          this._frame = null
          const selected = this._selected()
          if (selected.length === 0) this._hideButtons()
          else if (this._element?.hidden) this.refresh()
          else this.updatePosition()
          this._watch()
        })
      }
    } else if (this._frame != null) {
      cancelAnimationFrame(this._frame)
      this._frame = null
    }
  }

  // The buttons sit next to the selection (all of it, if there are several), (the settings are in a window of Foundry's, see openPanelWindow)
  updatePosition() {
    syncScale()
    const element = this._element
    const selected = this._selected()
    if (!element || selected.length === 0) return
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const drawing of selected) {
      const bounds = drawing.bounds
      left = Math.min(left, bounds.x)
      top = Math.min(top, bounds.y)
      right = Math.max(right, bounds.x + bounds.width)
      bottom = Math.max(bottom, bounds.y + bounds.height)
    }
    const a = FoundryCanvas.worldToScreen({x: left, y: top})
    const b = FoundryCanvas.worldToScreen({x: right, y: bottom})
    const outline = [a, {x: b.x, y: a.y}, b, {x: a.x, y: b.y}]
    const origin = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}
    const scale = templateButtonScale()
    const width = element.offsetWidth || 2 * 56 * scale + 12 * scale
    const height = element.offsetHeight || 56 * scale
    const {center, edge, below} = placeButtons({
      outline, origin, icon: {left: 0, right: 0, top: 0, bottom: 0}, width, height,
      anchorX: origin.x, viewWidth: window.innerWidth, viewHeight: window.innerHeight, preferNearest: false,
    })
    element.style.left = `${Math.round(center)}px`
    element.style.top = `${Math.round(edge)}px`
    element.classList.toggle("below", below)
  }

  _ensureElement() {
    if (this._element) return
    const element = document.createElement("div")
    element.id = HUD_ID
    element.hidden = true
    element.innerHTML = `
      <div class="buttons placeable-hud">
        <div class="control-icon settings" title="Drawing settings"><i class="fas fa-palette"></i></div>
        <div class="control-icon delete" title="Delete drawings"><i class="fas fa-trash"></i></div>
      </div>`
    element.querySelector(".settings").addEventListener("pointerdown", evt => {
      evt.preventDefault()
      debugLog("drawing buttons: settings tapped")
      this._panel ? this._closePanel() : this._openPanel()
    })
    element.querySelector(".delete").addEventListener("pointerdown", evt => {
      evt.preventDefault()
      debugLog("drawing buttons: delete tapped")
      this.delete()
    })
    document.body.append(element)
    this._element = element
  }

  // The values that the panel shows for the selection: those of the first selected drawing
  _syncPanel() {
    const first = this._selected()[0]
    if (first) this._panel?.setState(stateFromData(first.document))
  }

  // The settings open in a window of Foundry's, next to the button that was tapped
  async _openPanel() {
    const first = this._selected()[0]
    if (!first || this._panel) return
    const count = this._selected().length
    const panel = new DrawingPanel({
      state: stateFromData(first.document),
      onChange: (keys, state) => this.apply(updateFor(keys, state)),
      framed: false,
    })
    this._panel = panel
    this._element.querySelector(".settings").classList.add("active")
    this._window = await openPanelWindow({
      id: "touch-vtt-drawing-settings",
      title: count > 1 ? `${count} Drawings` : "Drawing",
      panel,
      anchor: this._element.querySelector(".settings"),
      onClosed: () => {
        // (the window was closed by its own button, or by us)
        panel.destroy()
        if (this._panel === panel) this._panel = null
        this._window = null
        this._element?.querySelector(".settings")?.classList.remove("active")
      },
    })
    // The selection can be gone while the window was opening
    if (this._panel !== panel) this._window?.close()
  }

  _closePanel() {
    // The window is only closed, like its own close button does: its content stays until it has been closed (onClosed removes it),
    // or Foundry's closing animation would play on an empty window
    const window = this._window
    this._window = null
    this._panel?.flush()
    this._panel = null
    this._element?.querySelector(".settings")?.classList.remove("active")
    window?.close()
  }

  // The same change for all the selected drawings, in one update
  async apply(update) {
    const updates = this._selected().map(drawing => ({_id: drawing.id, ...update}))
    if (updates.length === 0 || Object.keys(update).length === 0) return
    this._own++
    try {
      await canvas.scene.updateEmbeddedDocuments("Drawing", updates)
    } finally {
      this._own--
    }
  }

  delete() {
    const ids = canvas.drawings.controlled.filter(drawing => drawing.document.canUserModify?.(game.user, "delete")).map(drawing => drawing.id)
    if (ids.length === 0) return
    this.hide()
    canvas.scene.deleteEmbeddedDocuments("Drawing", ids)
  }
}

// The class of a window is made when it is needed: the base class is Foundry's
function windowClass(id) {
  const {ApplicationV2} = foundry.applications.api
  return class DrawingPanelWindow extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id,
      classes: ["touch-vtt-drawing-window"],
      window: {title: "Drawing", resizable: false, minimizable: false},
      position: {width: 440, height: "auto"},
    }

    constructor(options, panel, onClosed) {
      super(options)
      this.panel = panel
      this._onClosed = onClosed
    }

    async _renderHTML() {
      return this.panel.element
    }

    _replaceHTML(result, content) {
      content.replaceChildren(result)
    }

    // The window is a window like any other: moved by its title, closed by its button
    _onClose(options) {
      super._onClose?.(options)
      this._onClosed?.()
    }

    // Kept on the screen: once it has its height, and whenever a section is opened or closed (the window grows or shrinks)
    _onRender(context, options) {
      super._onRender?.(context, options)
      if (!this._toggleWired) {
        this._toggleWired = true
        // (the toggle event of a section doesn't bubble, but it can be caught on the way down)
        this.element.addEventListener("toggle", () => requestAnimationFrame(() => this.keepOnScreen()), true)
      }
      this.keepOnScreen()
    }

    keepOnScreen() {
      // (The position that Foundry holds, and the size of the element without any transform: the bounding rectangle is not right
      // before the window has been placed, or while it is animating)
      const {top, left} = this.position
      const width = this.element?.offsetWidth
      const height = this.element?.offsetHeight
      if (![top, left, width, height].every(Number.isFinite) || !width || !height) return
      const newTop = Math.min(Math.max(top, 8), Math.max(8, window.innerHeight - height - 8))
      const newLeft = Math.min(Math.max(left, 8), Math.max(8, window.innerWidth - width - 8))
      if (Math.abs(newTop - top) >= 1 || Math.abs(newLeft - left) >= 1) this.setPosition({top: newTop, left: newLeft})
    }
  }
}

// Opens next to the button that was pressed: on its right (the controls are on the left of the screen), or on its left if there is no room.
// (A button of the buttons next to a drawing can be anywhere: the window never covers it, and is kept on the screen.)
function positionNextTo(button, width) {
  const rect = button?.getBoundingClientRect()
  if (!rect || rect.width === 0) return {left: Math.max(8, (window.innerWidth - width) / 2), top: 80}
  const left = rect.right + 8 + width <= window.innerWidth - 8 ? rect.right + 8 : Math.max(8, rect.left - 8 - width)
  return {left, top: Math.max(8, rect.top)}
}

/**
 * Shows a DrawingPanel in a window of Foundry's, next to an element. onClosed() is called when the window has been closed.
 * Returns the window.
 */
export async function openPanelWindow({id, title, panel, anchor, onClosed}) {
  const width = Math.min(440, window.innerWidth - 16)
  const PanelWindow = windowClass(id)
  const panelWindow = new PanelWindow({window: {title}, position: {...positionNextTo(anchor, width), width}}, panel, onClosed)
  await panelWindow.render({force: true})
  return panelWindow
}

/**
 * The settings for new drawings, in the same panel: Foundry 13's "Drawing Configuration" and Foundry 14's palette have the same job.
 */
let defaultsWindow = null
let lastDefaultsCall = 0

export async function openDrawingDefaults() {
  // (A scene control button can call both onClick and onChange, depending on the version: that is one tap)
  if (Date.now() - lastDefaultsCall < 400) return
  lastDefaultsCall = Date.now()
  if (defaultsWindow) {
    defaultsWindow.close()
    return
  }
  const panel = new DrawingPanel({
    state: stateFromData(readDrawingDefaults()),
    onChange: (keys, state) => writeDrawingDefaults(updateFor(keys, state)),
    framed: false,
  })
  defaultsWindow = await openPanelWindow({
    id: "touch-vtt-drawing-defaults",
    title: "Drawing Defaults",
    panel,
    anchor: document.querySelector('#scene-controls [data-tool="touchDrawingDefaults"]'),
    onClosed: () => {
      panel.destroy()
      defaultsWindow = null
    },
  })
}
