import {MODULE_NAME} from "../config/ModuleConstants"
import {wrapMethod} from "../utils/Injection"
import FoundryCanvas from "../foundryvtt/FoundryCanvas"
import Vectors from "../logic/Vectors.js"
import {getSetting, WAYPOINT_BUTTON_LEFT, WAYPOINT_BUTTON_OFF, WAYPOINT_BUTTON_SETTING} from "../config/TouchSettings.js"

class TouchWaypointHud extends Application {
  constructor({ touchPointerEventsManager }) {
    super()

    this._touchPointerEventsManager = touchPointerEventsManager
    this._worldPosition = null
    this._screenPosition = {}
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "touch-waypoint-hud",
      template: `/modules/${MODULE_NAME}/templates/waypoint-hud.hbs`,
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
    data.showWaypoint = !Vectors.isEqual(this._worldPosition ?? {}, this.lastWaypoint)
    return data
  }

  activateListeners(html) {
    const element = html[0] ?? html

    element.querySelector(".control-icon")?.addEventListener("pointerup", (evt) => {
      if (evt.target.closest(".waypoint")) {
        if (canvas.tokens._draggedToken) {
          // This is the drag ruler
          Object.values(canvas.tokens._draggedToken.mouseInteractionManager.interactionData.contexts).forEach(context => {
            context.token._addDragWaypoint(context.clonedToken.transform.position, {snap: canvas.grid.type !== CONST.GRID_TYPES.GRIDLESS})
          })
        } else {
          // Regular old ruler
          const ruler = FoundryCanvas.ruler
          if (ruler != null) {
            ruler.path = [...ruler.path.slice(0, -1), this._worldPosition, this._worldPosition]
            this.render()
          }
        }
        evt.preventDefault()
        evt.stopPropagation()
        evt.stopImmediatePropagation()
        return false
      }
    }, true)
  }

  async show(worldPosition) {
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

  get lastWaypoint() {
    return FoundryCanvas.ruler?.path.at(-2) ?? {}
  }

  calcOffsetX() {
    const offset = FoundryCanvas.worldToScreenLength(FoundryCanvas.gridSize) * 0.75
    if (getSettingValue() === WAYPOINT_BUTTON_LEFT) {
      return `calc(-100% - ${offset}px)`
    } else {
      return `${offset}px`
    }
  }
}

export function initDragRulerWaypointHud() {
    wrapMethod("foundry.canvas.placeables.Token.prototype._onDragLeftMove", function (wrapped, ...args) {
      if (isEnabled() && document.body.classList.contains("touchvtt-using-touch")) {
        const event = args[0]
        const {destination} = event.interactionData
        canvas.hud.touchWaypoint.show(this.document.getSnappedPosition(destination))
      }
      else {
        canvas.hud.touchWaypoint.clear()
      }
      return wrapped.call(this, ...args)
    }, "MIXED")
    wrapMethod("foundry.canvas.placeables.Token.prototype._onDragLeftCancel", function (wrapped, ...args) {
      canvas.hud.touchWaypoint.clear()
      return wrapped.call(this, ...args)
    }, "MIXED")
}

export function initWaypointHud({ touchPointerEventsManager }) {
  if (canvas.hud.touchWaypoint == null) {
    canvas.hud.touchWaypoint = new TouchWaypointHud({ touchPointerEventsManager })
    const rulerPath = "foundry.canvas.interaction.Ruler"

    wrapMethod(`${rulerPath}.prototype._onPathChange`, function (wrapped, ...args) {
      if (this.path.length > 0 && isOwnRuler(this) && isEnabled() && document.body.classList.contains("touchvtt-using-touch")) {
        canvas.hud.touchWaypoint.show(this.destination)
      } else {
        canvas.hud.touchWaypoint.clear()
      }
      return wrapped.call(this, ...args)
    })

    wrapMethod(`${rulerPath}.prototype.clear`, function (wrapped, ...args) {
      const superResult = wrapped.call(this, ...args)
      if (isOwnRuler(this)) {
        canvas.hud.touchWaypoint.clear()
      }
      return superResult
    })
  }
}

function isOwnRuler(ruler) {
  return FoundryCanvas.ruler === ruler
}

function getSettingValue() {
  return getSetting(WAYPOINT_BUTTON_SETTING)
}

function isEnabled() {
  return getSettingValue() !== WAYPOINT_BUTTON_OFF
}
