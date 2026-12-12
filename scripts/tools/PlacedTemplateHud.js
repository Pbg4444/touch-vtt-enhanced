import FoundryCanvas from "../foundryvtt/FoundryCanvas"
import {TOOL_NAME_ERASE} from "./MeasuredTemplateManagement.js"
import {
  usesRegions, templateLayer, templateLayerPath, templatePlaceablePath, templateControlsGroup, templateHook, templateContainsPoint, distanceToEdge, distanceToRegionOutline, templateModeActive, templateKind, canRotateTemplate, isPointedTemplate,
  rawTemplateColor, templateColorUpdate, rotatePlacedTemplate, regionOutline, regionOrigin, regionContainsPoint,
} from "../foundryvtt/FoundryTemplates.js"
import {debugLog} from "../logic/DebugOverlay.js"
import {getSetting, TEMPLATE_BUTTONS, TEMPLATE_BUTTONS_AT_EDGE, TEMPLATE_ROTATE_STEP} from "../config/TouchSettings.js"
import {isTap} from "../utils/TapDetection.js"
import {wrapMethod} from "../utils/Injection.js"
import {templateButtonScale} from "./UiScale.js"

const HUD_ID = "touch-placed-template-hud"
// Sizes in px that go with the stylesheet. They are multiplied by the scale of the buttons (see syncScale)
let MARGIN = 12   //< between the template and the HUD
const DEFAULT_COLOR = "#ff0000"
let BUTTONS_HEIGHT = 56
let PALETTE_WIDTH = 222   //< 4 swatches of 44px, 3 gaps of 8px, padding and border
let PALETTE_HEIGHT = 222

const SAFE = 8            //< px kept free at the edges of the screen
const ICON_HALF = 24      //< half the size of a template's control icon, when its real bounds can't be read
const SEND_WAIT = 250     //< ms in which a dropped template's update has to be sent, or the drop was refused
const MOVE_WAIT = 1500    //< ms to wait for the update of a moved template (the buttons stay away until it has arrived)
let BUTTON_SIZE = 56
let BUTTON_GAP = 12

export function syncScale() {
  const scale = templateButtonScale()
  MARGIN = 12 * scale
  BUTTONS_HEIGHT = BUTTON_SIZE = 56 * scale
  BUTTON_GAP = 12 * scale
  PALETTE_WIDTH = PALETTE_HEIGHT = 222 * scale
}

// The 16 basic colors
export const PALETTE = [
  "#000000", "#c0c0c0", "#808080", "#ffffff",
  "#800000", "#ff0000", "#800080", "#ff00ff",
  "#008000", "#00ff00", "#808000", "#ffff00",
  "#000080", "#0000ff", "#008080", "#00ffff",
]

// The color of a template as #rrggbb (the document holds a string in older versions and a Color in newer ones)
export function templateColor(document) {
  const color = rawTemplateColor(document)
  const css = typeof color === "string" ? color : color?.css
  return /^#[0-9a-f]{6}$/i.test(css ?? "") ? css : DEFAULT_COLOR
}

// Does an update move a template? v13: it has a position. v14: the position is in the shapes, which our own rotation changes too
// (that one isn't a drag, so the buttons don't have to wait for it)
let lastOwnRotation = 0
function isMove(changes) {
  if (!usesRegions()) return "x" in changes || "y" in changes
  return "shapes" in changes && Date.now() - lastOwnRotation > 1000
}

// How close a tap has to be to the one before it to count as "the same spot" (cycling through what overlaps there). A fraction of the
// double tap distance: that one is made for a finger that lands a bit off, and with it a tap beside the spot would jump to another object.
export function cycleDistance() {
  return Math.max(8, foundry.canvas.interaction.MouseInteractionManager.DOUBLE_CLICK_DISTANCE_PX / 4)
}

// How long after making a template Foundry's selection of it is still the one that selects the new template
const JUST_MADE_WAIT = 3000

const clamp = (value, min, max) => Math.min(Math.max(value, min), max)

// The points of a shape (PIXI.Circle, Rectangle or Polygon), in its own coordinates
export function shapePoints(shape, steps = 48) {
  if (!shape) return null
  if (Array.isArray(shape.points)) {
    const points = []
    for (let i = 0; i + 1 < shape.points.length; i += 2) points.push({x: shape.points[i], y: shape.points[i + 1]})
    return points.length > 2 ? points : null
  }
  if (typeof shape.radius === "number") {
    const {x = 0, y = 0, radius} = shape
    return Array.from({length: steps}, (_, i) => ({x: x + radius * Math.cos(2 * Math.PI * i / steps), y: y + radius * Math.sin(2 * Math.PI * i / steps)}))
  }
  if (typeof shape.width === "number" && typeof shape.height === "number") {
    const {x = 0, y = 0, width, height} = shape
    return [{x, y}, {x: x + width, y}, {x: x + width, y: y + height}, {x, y: y + height}]
  }
  return null
}

// The highest and lowest point of a polygon over a horizontal span (null if the polygon isn't there at all)
export function verticalExtent(polygon, left, right) {
  let top = Infinity
  let bottom = -Infinity
  const samples = 9
  for (let i = 0; i < samples; i++) {
    const x = left + (right - left) * i / (samples - 1)
    for (let k = 0; k < polygon.length; k++) {
      const a = polygon[k]
      const b = polygon[(k + 1) % polygon.length]
      if ((a.x <= x && x < b.x) || (b.x <= x && x < a.x) || (i === samples - 1 && a.x === x && b.x === x)) {
        const y = b.x === a.x ? a.y : a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
        if (b.x === a.x) {
          top = Math.min(top, b.y)
          bottom = Math.max(bottom, b.y)
        }
      }
    }
  }
  return top <= bottom ? {top, bottom} : null
}

/**
 * Where the buttons go: next to the template without covering it, or its source button. Above it or below it, depending on what is
 * closest to the source (cones and lines can be long and point anywhere, so their bounding box can be far from where you tapped),
 * and always on the screen. The shape's real outline is used, not its bounding box.
 *  - outline: the template's outline in screen coordinates, origin: its source, icon: the source button's rectangle
 *  - anchorX: where the buttons are centered horizontally
 * Returns the horizontal center, the vertical edge that is next to the template, and whether the buttons are below the template.
 */
export function placeButtons({outline, origin, icon, anchorX, width, height, viewWidth, viewHeight, preferNearest}) {
  const center = clamp(anchorX, width / 2 + MARGIN, viewWidth - width / 2 - MARGIN)
  const span = [center - width / 2, center + width / 2]
  let extent = outline ? verticalExtent(outline, span[0], span[1]) : null
  if (icon.left < span[1] && icon.right > span[0]) {
    extent = extent ? {top: Math.min(extent.top, icon.top), bottom: Math.max(extent.bottom, icon.bottom)} : {top: icon.top, bottom: icon.bottom}
  }
  if (!extent) extent = {top: origin.y, bottom: origin.y}
  const aboveEdge = extent.top - MARGIN
  const belowEdge = extent.bottom + MARGIN
  const fitsAbove = aboveEdge - height >= SAFE
  const fitsBelow = belowEdge + height <= viewHeight - SAFE
  let below
  if (fitsAbove && fitsBelow) {
    below = preferNearest && Math.abs(belowEdge + height / 2 - origin.y) < Math.abs(aboveEdge - height / 2 - origin.y)
  } else if (fitsAbove) {
    below = false
  } else if (fitsBelow) {
    below = true
  } else {
    below = viewHeight - belowEdge > aboveEdge   // more room below than above
  }
  const edge = below ? clamp(belowEdge, SAFE, viewHeight - SAFE - height) : clamp(aboveEdge, SAFE + height, viewHeight - SAFE)
  return {center, edge, below}
}

/**
 * Buttons for a template that is already placed (drawn by hand or pre-made, it makes no difference): select it with a single tap
 * and get a color palette and delete next to it. (While a template is still being placed, TouchMeasuredTemplateHud takes over.)
 */
export default class PlacedTemplateHud {
  constructor({templateManager}) {
    this._templateManager = templateManager
    this._element = null
    this._template = null
    this._frame = null
  }

  init() {
    Hooks.on(templateHook("control"), (template, controlled) => {
      // One template at a time: the one that was just selected replaces the others (they could never get buttons together anyway)
      if (controlled && !this._releasing && this.interceptsSelection()) {
        this._releasing = true
        try {
          for (const other of [...templateLayer().controlled]) if (other !== template) other.release()
        } finally {
          this._releasing = false
        }
      }
      debugLog("template select: " + (controlled ? "selected " : "released ") + templateKind(template))
      this.refresh()
    })
    // While the buttons are on, templates are selected by us only (see selectAt): whatever Foundry tries to select (the template on top
    // of a press, a selection box, select all, shift-click...) is refused, so that the orange outline of another template never shows up
    const hud = this
    wrapMethod(`${templatePlaceablePath()}.prototype.control`, function(callOriginal, ...args) {
      if (hud._own || !hud.interceptsSelection()) return callOriginal(...args)
      // The template that this user has just made is the one that Foundry selects right after, and that selection is a good one
      if (hud._justMade && Date.now() - hud._justMade < JUST_MADE_WAIT) {
        hud._justMade = null
        hud._selectLater(this)
        return true
      }
      debugLog("template select: Foundry's selection of a " + templateKind(this) + " refused, the buttons choose")
      return false
    }, "MIXED")
    if (usesRegions()) {
      wrapMethod(`${templatePlaceablePath()}.prototype._onHoverIn`, function(callOriginal, ...args) {
        if (hud._refusesHover(this)) return false
        return callOriginal(...args)
      }, "MIXED")
    }
    // A template that this user makes (drawn by hand or placed) is selected by Foundry right away: that is the one selection of Foundry's
    // that we let through, as ours (the hook is before the creation, so it is always before that selection)
    Hooks.on(templateHook("preCreate"), (document, data, options, userId) => {
      if (userId === game.user.id) this._justMade = Date.now()
    })
    // A moved template keeps its old position in the document until the update has come back: the buttons wait for it
    Hooks.on(templateHook("preUpdate"), (document, changes) => {
      if (isMove(changes)) {
        this._pendingMove = {id: document.id, time: Date.now()}
        if (this._pressed?.template?.document === document) this._pressed = null   // the tapped point has moved with it
        if (this._heldClear) {
          clearTimeout(this._heldTimer)
          this._heldTimer = setTimeout(() => this._flushClear(), MOVE_WAIT)
        }
        debugLog(usesRegions()
          ? "template move: sent"
          : `template move: sent (${Math.round(document.x)},${Math.round(document.y)}) -> (${Math.round(changes.x ?? document.x)},${Math.round(changes.y ?? document.y)})`)
      }
    })
    // On a mouse drop Foundry clears the drag preview only after the update has come back: until then the preview (a clone of the
    // template) stays on the screen at its new position, and the original stays hidden. With touch the preview is cleared right away,
    // and the template is gone (or shows up at its old position) until the update arrives. We hold that clear back.
    wrapMethod(`${templateLayerPath()}.prototype.clearPreviewContainer`, function(callOriginal, ...args) {
      // A clear that comes while one is held back: the held one goes first (a new drag starts, or Foundry clears it itself)
      if (hud._heldClear) hud._flushClear()
      const touching = document.body.classList.contains("touchvtt-using-touch")
      const dragged = this.preview?.children?.some(child => child._original)
      if (!touching || !dragged) return callOriginal(...args)
      debugLog("template move: preview kept until the update arrives")
      // (What Foundry's clearPreviewContainer does: the wrapper's callOriginal is only valid while the wrapper runs, so not that)
      const layer = this
      hud._heldClear = () => {
        layer.preview?.removeChildren().forEach(child => {
          child._onDragEnd()
          child.destroy({children: true})
        })
      }
      // The update is sent a moment after the drop: if it isn't, the drop was refused and the preview can go
      clearTimeout(hud._heldTimer)
      hud._heldTimer = setTimeout(() => hud._flushClear(), SEND_WAIT)
    }, "MIXED")
    Hooks.on(templateHook("delete"), () => setTimeout(() => this.refresh(), 0))
    Hooks.on(templateHook("update"), (document, changes) => {
      if (this._pendingMove?.id === document.id && isMove(changes ?? {})) {
        debugLog(`template move: update arrived after ${Date.now() - this._pendingMove.time} ms`)
        this._pendingMove = null
        this._flushClear()
      }
      if (this._template && this._template.document === document) this._syncColor()
    })
    Hooks.on("canvasTearDown", () => {
      // Nothing is held or waited for when the scene is left
      clearTimeout(this._heldTimer)
      this._heldClear = null
      this._pendingMove = null
      this.hide()
    })
    Hooks.on("canvasReady", () => this._attachTapListeners())
    if (canvas.ready) this._attachTapListeners()
  }

  // A press on a source button, or a tap anywhere on a template's area, selects THAT template. Foundry gives the press to whatever is on
  // top at that spot, which can be another template overlapping it, so it's refused (see init) and we choose (see selectAt).
  _attachTapListeners() {
    const view = canvas.app?.view
    if (!view || this._tapView === view) return
    this._tapView = view
    let down = null
    view.addEventListener("pointerdown", evt => {
      down = evt.button === 0 ? {id: evt.pointerId, x: evt.clientX, y: evt.clientY, time: Date.now()} : null
      // Pressing a source button is the start of dragging that template around: it has to be selected before the drag starts
      if (down) this.selectAt(this._toCanvasPoint(evt.clientX, evt.clientY), {iconOnly: true})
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

  // Lets the held back clear of the drag preview go (the update has arrived, or we have waited long enough)
  _flushClear() {
    clearTimeout(this._heldTimer)
    const clear = this._heldClear
    this._heldClear = null
    if (clear) clear()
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

  // Are templates selected by us? That's whenever the buttons are on, and nothing else (the eraser, placing a template) needs the selection
  interceptsSelection() {
    return !!canvas.ready && !!templateLayer() && !!getSetting(TEMPLATE_BUTTONS) && templateModeActive()
      && game.activeTool !== TOOL_NAME_ERASE && !this._templateManager?._touchMode
  }

  // v14: hovering a region changes its look like selecting does, so while the buttons are on only the selected one is hovered
  _refusesHover(template) {
    return usesRegions() && !this._own && !template.controlled && this.interceptsSelection()
  }

  // The template that was just made isn't ready to be selected at the very moment Foundry selects it: a moment later it is
  _selectLater(template) {
    setTimeout(() => {
      if (!template.destroyed && !template.controlled) this._ownControl(template)
    }, 0)
  }

  // Selects a template ourselves, and only that one (the others are released)
  _ownControl(template) {
    this._own = true
    try {
      template.control({releaseOthers: true})
      if (!template.controlled && usesRegions()) this._controlWithSelectTool(template)
    } finally {
      this._own = false
    }
  }

  // v14: with a drawing tool active Foundry doesn't let a region be selected. So the select tool is switched on for the moment of the
  // selection, and the drawing tool right back on. If the selection doesn't survive that, the select tool stays on: the buttons
  // are more use than the drawing tool.
  _controlWithSelectTool(template) {
    const tool = game.activeTool
    const controls = ui.controls
    if (!tool || tool === "select" || typeof controls?.activate !== "function") return
    const control = controls.control?.name ?? templateControlsGroup()
    try {
      controls.activate({control, tool: "select"})
      template.control({releaseOthers: true})
      if (!template.controlled) return debugLog(`template select: not selected, with the "${tool}" tool or the select tool`)
      controls.activate({control, tool})
      if (!template.controlled) {
        debugLog(`template select: the selection doesn't survive the "${tool}" tool, the select tool stays on`)
        controls.activate({control, tool: "select"})
        template.control({releaseOthers: true})
      }
    } catch (e) {
      debugLog("template select: switching tools failed: " + e.message)
    }
  }

  // Is a point of the screen on the source button of a template?
  _iconDistance(template, point) {
    const icon = template.controlIcon
    if (!icon?.visible) return null
    const b = icon.getBounds?.()
    if (!b || !(b.width > 0) || point.x < b.x || point.x > b.x + b.width || point.y < b.y || point.y > b.y + b.height) return null
    return Math.hypot(point.x - (b.x + b.width / 2), point.y - (b.y + b.height / 2))
  }

  // The templates that a press at a point of the screen can mean, in the order of preference:
  //  - those whose source button is under it, the nearest button first (that is what the press means for Foundry too)
  //  - then (v14 only) those whose area holds it, the smallest first (that is also the order of the cycling: the pick of a tap that
  //    isn't a repeat is the one with the nearest edge, see selectAt)
  _candidatesAt(point, {iconOnly = false} = {}) {
    const layer = templateLayer()
    const world = FoundryCanvas.screenToWorld(point)
    const result = []
    for (const template of layer.placeables) {
      if (template.destroyed || !template.document?.id || template.visible === false) continue
      const permissions = this.permissions(template)
      if (!permissions.modify && !permissions.delete) continue
      const iconDistance = this._iconDistance(template, point)
      if (iconDistance == null && (iconOnly || !templateContainsPoint(template, world))) continue
      const bounds = template.bounds
      result.push({
        template, iconDistance, size: (bounds?.width ?? 0) * (bounds?.height ?? 0),
        edge: usesRegions() ? distanceToRegionOutline(template, world) : bounds ? distanceToEdge(bounds, world) : Infinity,
      })
    }
    result.sort((a, b) => {
      if (a.iconDistance != null || b.iconDistance != null) {
        return (a.iconDistance ?? Infinity) - (b.iconDistance ?? Infinity)
      }
      return a.size - b.size
    })
    return {world, candidates: result}
  }

  /**
   * Selects what a press (or tap) at a point of the screen means, see _candidatesAt. Areas overlap all the time (a big spell's area with
   * a small one inside, a token's aura...), so a tap on the same spot again, while the smallest one is selected, moves on to the next
   * bigger one, and after the last one back to the first. "The same spot" is a small part of the double tap distance (see
   * cycleDistance). A source button is always itself.
   */
  selectAt(point, {iconOnly = false} = {}) {
    const layer = templateLayer()
    if (!this.interceptsSelection() || !layer?.active) return
    // (With a drawing tool a tap leaves a preview of the shape that wasn't drawn: that is not something that is dragged or drawn)
    const busy = layer.preview?.children?.some(child => !usesRegions() || child._previewType !== "creation")
    if (busy) return this._why("selecting: something is dragged or drawn")
    const {candidates, world} = this._candidatesAt(point, {iconOnly})
    if (candidates.length === 0) return
    const controlled = layer.controlled
    let index = 0
    if (candidates[0].iconDistance == null) {
      const current = controlled.length === 1 ? candidates.findIndex(c => c.template === controlled[0]) : -1
      const nearSame = this._lastTap && Math.hypot(point.x - this._lastTap.x, point.y - this._lastTap.y) <= cycleDistance()
      if (current >= 0 && nearSame) {
        index = (current + 1) % candidates.length
      } else {
        // A tap that isn't a repeat is for the one whose edge is the nearest (the smallest, if that is a tie)
        index = candidates.reduce((best, c, i) => c.edge < candidates[best].edge ? i : best, 0)
      }
    }
    if (!iconOnly) this._lastTap = {x: point.x, y: point.y}
    const target = candidates[index].template
    // Where the template was tapped: the buttons go there (a source button is its own place, and has no tapped point)
    this._pressed = iconOnly || candidates[index].iconDistance != null ? null : {template: target, x: world.x, y: world.y}
    if (controlled.length === 1 && controlled[0] === target) return
    debugLog(`template buttons: ${candidates[index].iconDistance != null ? "source button" : "area"} of a ${templateKind(target)} (${index + 1} of ${candidates.length} here, edges at ${candidates.map(c => Math.round(c.edge)).join("/")}), selecting that one`)
    this._ownControl(target)
    // v14: Foundry has hovered the region that is on top of the press, which looks just like a selection (its opacity changes), and it
    // stays that way until the pointer moves. The one we selected is the only one that may look selected.
    if (usesRegions()) {
      for (const other of layer.placeables) {
        if (other !== target && other.hover) other.hover = false
      }
    }
  }

  _why(reason) {
    if (reason !== this._lastReason) {
      this._lastReason = reason
      if (reason) debugLog("template buttons: not shown, " + reason)
    }
    return null
  }

  // The one template this HUD is for right now, or null
  currentTemplate() {
    if (!canvas.ready || !templateLayer()) return null
    if (!getSetting(TEMPLATE_BUTTONS)) return this._why("switched off in the settings")
    if (!templateModeActive()) return this._why("Measured Template Mode is off")
    if (game.activeTool === TOOL_NAME_ERASE) return this._why("eraser tool")                      // the eraser deletes on tap
    if (this._templateManager?._touchMode) return this._why("a template is being placed")       // a pre-made template is being placed
    if (templateLayer().preview?.children?.length > 0) return this._why("something is dragged or drawn")
    const controlled = templateLayer().controlled
    if (controlled.length !== 1) return this._why(controlled.length + " templates selected")
    const template = controlled[0]
    if (!template || template.destroyed || !template.document?.id) return this._why("no saved template")
    const pending = this._pendingMove
    if (pending && pending.id === template.document.id) {
      if (Date.now() - pending.time < MOVE_WAIT) return this._why("waiting for the move to arrive")
      this._pendingMove = null
    }
    this._lastReason = null
    return template
  }

  permissions(template) {
    const document = template.document
    return {
      modify: !!document.canUserModify?.(game.user, "update"),
      delete: !!document.canUserModify?.(game.user, "delete"),
    }
  }

  refresh() {
    const template = this.currentTemplate()
    const permissions = template && this.permissions(template)
    if (!template || (!permissions.modify && !permissions.delete)) {
      this._hideButtons()
      this._watch()
      return
    }
    if (template !== this._template) this._showPalette(false)
    this._template = template
    this._ensureElement()
    this._element.querySelector(".color").hidden = !permissions.modify
    this._element.querySelector(".rotate").hidden = !(permissions.modify && canRotateTemplate(template))
    if (!permissions.modify) this._showPalette(false)
    this._element.querySelector(".delete").hidden = !permissions.delete
    this._syncColor()
    if (this._element.hidden) {
      debugLog("template buttons: shown (" + templateKind(template) + ")")
    }
    this._element.hidden = false
    this.updatePosition()
    this._watch()
  }

  // Takes the buttons away for now (the template is dragged, the eraser is selected...); they come back by themselves
  _hideButtons() {
    this._showPalette(false)
    this._template = null
    this._lock = null
    if (this._element && !this._element.hidden) debugLog("template buttons: hidden")
    if (this._element) this._element.hidden = true
  }

  // Takes the buttons away and stops looking
  hide() {
    this._hideButtons()
    if (this._frame != null) {
      cancelAnimationFrame(this._frame)
      this._frame = null
    }
  }

  // As long as a template is selected we keep looking, also while the buttons are away: when it has been moved, there is no event
  // to tell us that it is done and that the buttons can come back. Nothing selected: nothing to look at.
  _watch() {
    if (templateLayer()?.controlled?.length > 0) {
      if (this._frame == null) this._schedule()
    } else if (this._frame != null) {
      cancelAnimationFrame(this._frame)
      this._frame = null
    }
  }

  // Follows the template while the canvas is panned, zoomed or the template changes
  _schedule() {
    this._frame = requestAnimationFrame(() => {
      this._frame = null
      const template = this.currentTemplate()
      if (!template) {
        this._hideButtons()
      } else if (template !== this._template || this._element?.hidden) {
        this.refresh()
      } else {
        this.updatePosition()
      }
      this._watch()
    })
  }

  // The buttons sit next to the source of the template, or at the edge of its area (see placeButtons). They never move when the palette opens: the palette is a popup attached
  // to them, on whichever side has room, and it never changes their size.
  updatePosition() {
    syncScale()
    const template = this._template
    const element = this._element
    if (!template || !element) return
    const document = template.document
    const bounds = template.bounds
    const toScreen = point => FoundryCanvas.worldToScreen(point)
    const topLeft = toScreen({x: bounds.x, y: bounds.y})
    const bottomRight = toScreen({x: bounds.x + bounds.width, y: bounds.y + bounds.height})
    let origin, outline
    if (usesRegions()) {
      // v14: the outline is the area of the region itself, and it starts at the origin of its first shape
      origin = toScreen(regionOrigin(template))
      outline = regionOutline(template)?.map(toScreen) ?? null
    } else {
      const hasOrigin = Number.isFinite(document.x) && Number.isFinite(document.y)
      origin = hasOrigin ? toScreen({x: document.x, y: document.y}) : {x: (topLeft.x + bottomRight.x) / 2, y: (topLeft.y + bottomRight.y) / 2}
      const local = shapePoints(template.shape)
      outline = hasOrigin && local ? local.map(point => toScreen({x: document.x + point.x, y: document.y + point.y})) : null
    }
    outline ??= [topLeft, {x: bottomRight.x, y: topLeft.y}, bottomRight, {x: topLeft.x, y: bottomRight.y}]
    const iconBounds = template.controlIcon?.getBounds?.()
    const icon = iconBounds && iconBounds.width > 0 && iconBounds.height > 0
      ? {left: iconBounds.x, right: iconBounds.x + iconBounds.width, top: iconBounds.y, bottom: iconBounds.y + iconBounds.height}
      : {left: origin.x - ICON_HALF, right: origin.x + ICON_HALF, top: origin.y - ICON_HALF, bottom: origin.y + ICON_HALF}
    const pointed = isPointedTemplate(template)   // these start at their source, and can point anywhere
    const buttons = [...element.querySelectorAll(".buttons > .control-icon")].filter(button => !button.hidden).length || 2
    const width = element.offsetWidth || buttons * BUTTON_SIZE + (buttons - 1) * BUTTON_GAP
    const height = element.offsetHeight || BUTTONS_HEIGHT
    // By default the buttons are next to the source of the template: its source button, or in v14 the point that was tapped. With the
    // setting on they are at the edge of its area instead.
    const atEdge = !!getSetting(TEMPLATE_BUTTONS_AT_EDGE)
    const tapped = !atEdge && this._pressed?.template === template ? toScreen(this._pressed) : null
    let {center, edge, below} = placeButtons({
      outline: atEdge ? outline : null,
      origin: tapped ?? origin,
      icon: tapped ? {left: tapped.x - ICON_HALF, right: tapped.x + ICON_HALF, top: tapped.y - ICON_HALF, bottom: tapped.y + ICON_HALF} : icon,
      width, height,
      anchorX: atEdge ? (pointed ? origin.x : (topLeft.x + bottomRight.x) / 2) : (tapped ?? origin).x,
      viewWidth: window.innerWidth, viewHeight: window.innerHeight, preferNearest: atEdge ? pointed : true,
    })
    if (this._lock?.template === template) {
      // While a cone or a ray is being turned, the buttons stay where they are (relative to the map), so the same spot can be tapped again
      const locked = toScreen(this._lock)
      center = locked.x
      edge = locked.y
      below = this._lock.below
    } else {
      this._lock = null
      this._placement = {center, edge, below}
    }
    const top = edge   //< the edge of the buttons next to the template
    element.style.left = `${Math.round(center)}px`
    element.style.top = `${Math.round(top)}px`
    element.classList.toggle("below", below)

    // Palette: above the buttons if it fits there, otherwise below them (over the template), otherwise where there is more room
    const buttonsTop = below ? top : top - height
    const buttonsBottom = buttonsTop + height
    const roomAbove = buttonsTop - MARGIN
    const roomBelow = window.innerHeight - buttonsBottom - MARGIN
    const need = PALETTE_HEIGHT + MARGIN
    const paletteBelow = roomAbove >= need ? false : roomBelow >= need ? true : roomBelow > roomAbove
    element.classList.toggle("palette-below", paletteBelow)
    // ...and kept inside the screen sideways
    const halfPalette = PALETTE_WIDTH / 2
    const paletteCenter = Math.min(Math.max(center, halfPalette + MARGIN), window.innerWidth - halfPalette - MARGIN)
    element.querySelector(".palette").style.marginLeft = `${Math.round(paletteCenter - center)}px`
  }

  _syncColor() {
    if (!this._element || !this._template) return
    const current = templateColor(this._template.document).toLowerCase()
    this._element.querySelectorAll(".swatch").forEach(swatch => swatch.classList.toggle("selected", swatch.dataset.color === current))
  }

  _showPalette(show) {
    if (!this._element) return
    const palette = this._element.querySelector(".palette")
    if (palette.hidden === !show) return
    palette.hidden = !show
    debugLog("template buttons: palette " + (show ? "opened" : "closed"))
    this._element.querySelector(".color").classList.toggle("active", show)
  }

  _ensureElement() {
    if (this._element) return
    const element = document.createElement("div")
    element.id = HUD_ID
    element.hidden = true
    const swatches = PALETTE.map(color => `<div class="swatch" data-color="${color}" style="background:${color}"></div>`).join("")
    element.innerHTML = `
      <div class="buttons placeable-hud">
        <div class="control-icon rotate" title="Rotate"><i class="fas fa-rotate-right"></i></div>
        <div class="control-icon color" title="Change color"><i class="fas fa-palette"></i></div>
        <div class="control-icon delete" title="Delete template"><i class="fas fa-trash"></i></div>
      </div>
      <div class="palette" hidden>${swatches}</div>`
    element.querySelector(".rotate").addEventListener("pointerdown", evt => {
      evt.preventDefault()
      debugLog("template buttons: rotate tapped")
      this._showPalette(false)
      this.rotate()
    })
    element.querySelector(".color").addEventListener("pointerdown", evt => {
      evt.preventDefault()
      debugLog("template buttons: color tapped")
      this._showPalette(element.querySelector(".palette").hidden)
    })
    element.querySelector(".delete").addEventListener("pointerdown", evt => {
      evt.preventDefault()
      debugLog("template buttons: delete tapped")
      this.delete()
    })
    element.querySelectorAll(".swatch").forEach(swatch => swatch.addEventListener("pointerdown", evt => {
      evt.preventDefault()
      this.setColor(swatch.dataset.color)
      this._showPalette(false)
    }))
    document.body.append(element)
    this._element = element
  }

  // Cones and rays point somewhere: turn them (circles and rectangles don't need it)
  rotate() {
    const document = this._template?.document
    if (!document) return
    if (!this._lock && this._placement) {
      const {x, y} = FoundryCanvas.screenToWorld({x: this._placement.center, y: this._placement.edge})
      this._lock = {template: this._template, x, y, below: this._placement.below}
    }
    lastOwnRotation = Date.now()
    rotatePlacedTemplate(document, getSetting(TEMPLATE_ROTATE_STEP))
  }

  delete() {
    const template = this._template
    if (!template) return
    this.hide()
    template.document.delete()
  }

  setColor(color) {
    if (!this._template || !/^#[0-9a-f]{6}$/i.test(color)) return
    this._template.document.update(templateColorUpdate(color))
  }
}
