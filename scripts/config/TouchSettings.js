import {MODULE_NAME} from "./ModuleConstants.js"
import {toggleUtilityControls} from "../tools/UtilityControls.js"
import {applyUiScale} from "../tools/UiScale.js"
import {GM_SETTINGS, ALLOW_OUT_OF_RANGE, sanitizeEntries, migrateOverrides, needsMigration, withVersion} from "./GmSettings.js"
import {createGmSettingsMenu, replaceRangePicker, recheckOnAllowChange, createAdvancedSection, followSearch} from "./GmSettingsMenu.js"

export const CORE_FUNCTIONALITY = "core"

export const GESTURE_MODE_SETTING = "gestureMode"
export const GESTURE_MODE_OFF = "off"
export const GESTURE_MODE_COMBINED = "combined"
export const GESTURE_MODE_SPLIT = "split"

export const DIRECTIONAL_ARROWS_SETTING = "directionalArrows"
export const DIRECTIONAL_ARROWS_OFF = "off"
export const DIRECTIONAL_ARROWS_ON = "on"


export const PAUSE_BUTTON_SETTING = "pauseButton"

export const REMOVE_HOVER_EFFECTS = "removeHover"

export const DISABLE_DBLCLICK = "disableDblclick"
export const DISABLE_DRAGDROP = "disableDragDrop"

export const EASY_TARGET_SETTING = "easyTarget"
export const EASY_TARGET_OFF = "off"
export const EASY_TARGET_SINGLE = "single"
export const EASY_TARGET_MULTIPLE = "multiple"

// (The key is the one of the old "Measurement HUD" setting, so that what was chosen stays chosen)
export const WAYPOINT_BUTTON_SETTING = "measurementHud"
export const WAYPOINT_BUTTON_OFF = "off"
export const WAYPOINT_BUTTON_RIGHT = "right"
export const WAYPOINT_BUTTON_LEFT = "left"

export const CANVAS_RIGHT_CLICK = "canvasRightClick"
export const CANVAS_RIGHT_CLICK_TIMEOUT = "canvasRightClickTimeout"
export const CANVAS_PING = "canvasPing"
export const CANVAS_LONG_PRESS_TIMEOUT = "canvasLongPressTimeout"

export const ZOOM_THRESHOLD_SETTING = "zoomThreshold"
export const PAN_THRESHOLD_SETTING = "panThreshold"

// Advanced
export const UI_SCALE_SETTING = "uiScale"
export const HIDE_SMALL_SCREEN_WARNING = "hideSmallScreenWarning"
export const TEMPLATE_BUTTONS = "templateButtons"
export const TEMPLATE_BUTTONS_AT_EDGE = "templateButtonsAtEdge"
export const TEMPLATE_BUTTON_SIZE = "templateButtonSize"
export const DRAWING_BUTTONS = "drawingButtons"
export const DOUBLE_TAP_DISTANCE = "doubleTapDistance"
export const DRAG_PROTECT_DISTANCE = "dragProtectDistance"
export const TEMPLATE_ROTATE_STEP = "templateRotateStep"
export const TEMPLATE_TAP_DISTANCE = "templateTapDistance"
export const DEBUG_MODE_SETTING = "debugMode"
export const DEBUG_OVERLAY_SETTING = "debugOverlay"

// The number settings can only go above the end of their slider if that is allowed (the GM can force that too)
const sliderEnds = {}
// What a number can't go below: the start of its slider, or the lowest value that the setting names (a timer of 0 is right away)
const lowestValues = {}

// What the GM has chosen for all players (see GmSettings.js). Read once, and again whenever it changes.
let gmEntries = {}

function outOfRangeAllowed() {
  const entry = gmEntries[ALLOW_OUT_OF_RANGE]
  return (entry?.force ? entry.value : game.settings.get(MODULE_NAME, ALLOW_OUT_OF_RANGE)) === true
}

export function getSetting(settingName) {
  const entry = gmEntries[settingName]
  const value = entry?.force ? entry.value : game.settings.get(MODULE_NAME, settingName)
  const end = sliderEnds[settingName]
  if (end !== undefined && value > end && !outOfRangeAllowed()) return end
  const lowest = lowestValues[settingName]
  if (lowest !== undefined && value < lowest) return lowest
  return value
}

export function isForced(settingName) {
  return gmEntries[settingName]?.force === true
}

// The client settings that the GM can set for everybody
function settingDefinitions() {
  const definitions = [
    {
      key: CORE_FUNCTIONALITY, type: "boolean", default: true, requiresReload: true,
      name: "Core Functionality",
      hint: "Caution: disabling this option will remove all TouchVTT functionality, and other options will be ignored",
    },
    {
      key: GESTURE_MODE_SETTING, type: "choice", default: GESTURE_MODE_COMBINED,
      name: "Zoom / Pan Gestures",
      hint: "Select the gesture to use for zooming & panning the game canvas",
      choices: {
        [GESTURE_MODE_COMBINED]: "Zoom & Pan with 2 fingers",
        [GESTURE_MODE_SPLIT]: "Zoom with 2 fingers, pan with 3 fingers",
        [GESTURE_MODE_OFF]: "No zoom or pan gestures",
      },
    },
    {
      key: ZOOM_THRESHOLD_SETTING, type: "number", default: 100, range: {min: 0, max: 200, step: 10},
      name: "Zoom Sensitivity",
      hint: "Higher starts the gesture sooner, 0 turns it off. Above 100 the movement also counts for more (150: 1.5 times)",
    },
    {
      key: PAN_THRESHOLD_SETTING, type: "number", default: 100, range: {min: 0, max: 200, step: 10},
      name: "Pan Sensitivity",
      hint: "Higher starts the gesture sooner, 0 turns it off. Above 100 the movement also counts for more (150: 1.5 times)",
    },
    {
      key: DIRECTIONAL_ARROWS_SETTING, type: "choice", default: DIRECTIONAL_ARROWS_ON,
      name: "Direction arrows in Token HUD",
      hint: "Enables / disables the addition of arrow buttons used to rotate a token in the token's right-click menu",
      choices: {[DIRECTIONAL_ARROWS_ON]: "On", [DIRECTIONAL_ARROWS_OFF]: "Off"},
    },
    {
      key: EASY_TARGET_SETTING, type: "choice", default: EASY_TARGET_SINGLE,
      name: "Targeting behavior",
      hint: "Controls if and how unowned tokens can be targeted via the touch interface",
      choices: {
        [EASY_TARGET_OFF]: "Disabled",
        [EASY_TARGET_SINGLE]: "Allow single target",
        [EASY_TARGET_MULTIPLE]: "Allow multiple targets",
      },
    },
    {
      key: WAYPOINT_BUTTON_SETTING, type: "choice", default: WAYPOINT_BUTTON_RIGHT,
      name: "Waypoint button",
      hint: "Shows a button next to the ruler or a dragged token that sets a waypoint where it is now. (Also the side where the buttons of a template that is being placed are shown.)",
      choices: {
        [WAYPOINT_BUTTON_OFF]: "Disabled",
        [WAYPOINT_BUTTON_RIGHT]: "Show right",
        [WAYPOINT_BUTTON_LEFT]: "Show left",
      },
    },
  ]

  definitions.push(
    {
      key: PAUSE_BUTTON_SETTING, type: "boolean", default: true,
      name: "Show a play/pause button",
      hint: "Adds a play/pause button to the UI controls",
      onChange: enabled => toggleUtilityControls(enabled),
    },
    {
      key: REMOVE_HOVER_EFFECTS, type: "boolean", default: false, requiresReload: true,
      name: "Remove hover effects",
      hint: "Disable hover effects on touch devices",
    },
    {
      key: DISABLE_DBLCLICK, type: "boolean", default: false, requiresReload: true,
      name: "Disable Double Clicks",
      hint: "Disable double clicks on the canvas. This might help with accidental opening of actor sheets on IR frames",
    },
    {
      key: DISABLE_DRAGDROP, type: "boolean", default: false, requiresReload: true,
      name: "Disable Drag and Drop",
      hint: "Disable touch drag and drop. This might help with accidental copying of items",
    },
  )

  // The advanced ones: a section of their own in the settings window
  definitions.push(
    {
      key: ALLOW_OUT_OF_RANGE, type: "boolean", default: false, advanced: true,
      name: "Allow values beyond the sliders",
      hint: "Lets number fields go above the end of their slider (never below the start)",
    },
    {
      key: CANVAS_RIGHT_CLICK, type: "boolean", default: true, advanced: true,
      name: "Right click with a long touch",
      hint: "A long touch on the canvas sends a right click",
    },
    {
      key: CANVAS_RIGHT_CLICK_TIMEOUT, type: "number", default: 500, range: {min: 100, max: 2500, step: 100}, lowest: 0, advanced: true,
      name: "Right click timer (ms)",
      hint: "Time until the right click (0: right away)",
    },
    {
      key: CANVAS_PING, type: "boolean", default: true, advanced: true,
      name: "Ping with a long touch",
      hint: "A long touch on the canvas sends a ping",
    },
    {
      key: CANVAS_LONG_PRESS_TIMEOUT, type: "number", default: 1000, range: {min: 100, max: 2500, step: 100}, lowest: 0, advanced: true,
      name: "Ping timer (ms)",
      hint: "Time until the ping (0: right away)",
    },
    {
      key: HIDE_SMALL_SCREEN_WARNING, type: "boolean", default: true, advanced: true,
      name: "Hide the small screen warning",
      hint: "Hides Foundry's warning that the window is too small",
    },
    {
      key: UI_SCALE_SETTING, type: "number", default: 1, range: {min: 1, max: 2.5, step: 0.1}, advanced: true,
      onChange: () => applyUiScale(),
      name: "UI Scale",
      hint: "EXPERIMENTAL (to be used with Hide Player UI on a big enough screen): scales TouchVTT's UI and Foundry's interface, not its windows. Foundry may hide a sidebar that gets too big",
    },
    {
      key: DRAWING_BUTTONS, type: "boolean", default: true, advanced: true,
      name: "Show the buttons for selected drawings",
      hint: "The buttons for the settings (line, fill, text) and delete of the selected drawings",
    },
    {
      key: TEMPLATE_BUTTONS, type: "boolean", default: true, advanced: true,
      name: "Show the buttons for placed templates",
      hint: "The buttons to rotate, color and delete a selected template",
    },
    {
      key: TEMPLATE_BUTTONS_AT_EDGE, type: "boolean", default: false, advanced: true,
      name: "Template buttons at the edge of the area",
      hint: "Off: the buttons are next to the source of the template (in Foundry 14, where it was tapped). On: they are at the edge of its area",
    },
    {
      key: TEMPLATE_BUTTON_SIZE, type: "number", default: 36, range: {min: 24, max: 96, step: 4}, advanced: true,
      onChange: () => applyUiScale(),
      name: "Template button size (px)",
      hint: "Size of the template buttons (default: Foundry's button size). The UI Scale applies on top",
    },
    {
      key: DOUBLE_TAP_DISTANCE, type: "number", default: 50, range: {min: 0, max: 200, step: 5}, advanced: true,
      name: "Double tap distance (px)",
      hint: "Maximum distance between the two taps of a double tap",
    },
    {
      key: DRAG_PROTECT_DISTANCE, type: "number", default: 100, range: {min: 10, max: 500, step: 10}, advanced: true,
      name: "Drag protection distance (px)",
      hint: "A finger that dragged this far on the canvas ignores other fingers",
    },
    {
      key: TEMPLATE_ROTATE_STEP, type: "number", default: 15, range: {min: 5, max: 90, step: 5}, advanced: true,
      name: "Template rotation step (degrees)",
      hint: "Degrees that a tap on a rotate button turns a template",
    },
    {
      key: TEMPLATE_TAP_DISTANCE, type: "number", default: 12, range: {min: 2, max: 50, step: 1}, advanced: true,
      name: "Template button tap distance (px)",
      hint: "Maximum finger movement in a tap on a template's source button (Foundry 13 only)",
    },
    {
      key: DEBUG_MODE_SETTING, type: "boolean", default: false, advanced: true, clientOnly: true, requiresReload: true,
      name: "Enable Debug Mode",
      hint: "Sends additional log messages to the developer console",
    },
    {
      key: DEBUG_OVERLAY_SETTING, type: "boolean", default: true, advanced: true, clientOnly: true,
      name: "Show the debug overlay",
      hint: "Also shows the log on the screen (needs debug mode)",
    },
  )
  // The tap distance is for the source buttons of Foundry 13's templates: in 14 a template is tapped anywhere on its area
  return definitions.filter(definition => definition.key !== TEMPLATE_TAP_DISTANCE || game.release.generation < 14)
}

// Older versions kept the forced value of each setting in a world setting of its own
function readOldOverride(key) {
  const stored = game.settings.storage.get("world")?.getSetting?.(`${MODULE_NAME}.${key}`)?.value
  if (typeof stored !== "string") return stored
  try {
    return JSON.parse(stored)
  } catch {
    return stored
  }
}

// Reads what the GM has chosen. Returns true if it comes from the old overrides, which still have to be taken over.
function loadGmEntries(definitions) {
  const stored = game.settings.get(MODULE_NAME, GM_SETTINGS)
  if (needsMigration(stored)) {
    gmEntries = migrateOverrides(definitions, readOldOverride)
    return Object.keys(gmEntries).length > 0
  }
  gmEntries = sanitizeEntries(definitions, stored)
  return false
}

export function registerTouchSettings() {
  const definitions = settingDefinitions()
  const gmDefinitions = definitions.filter(definition => !definition.clientOnly)
  for (const definition of definitions) {
    if (definition.type !== "number") continue
    sliderEnds[definition.key] = definition.range.max
    lowestValues[definition.key] = definition.lowest ?? definition.range.min
  }

  game.settings.register(MODULE_NAME, GM_SETTINGS, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: () => loadGmEntries(gmDefinitions),
  })
  const migrated = loadGmEntries(gmDefinitions)
  if (migrated) {
    // The GM's client takes the old overrides over for everybody (the others use them in the meantime, the same way)
    Hooks.once("ready", () => {
      if (game.user.isGM) game.settings.set(MODULE_NAME, GM_SETTINGS, withVersion(gmEntries))
    })
  }

  // Client settings. What the GM has chosen is their default, and applies to everybody if it is forced.
  for (const definition of definitions) {
    const options = {
      name: definition.name + (isForced(definition.key) ? " *" : ""),
      hint: definition.hint,
      scope: "client",
      config: true,
      type: {boolean: Boolean, number: Number, choice: String}[definition.type],
      default: gmEntries[definition.key] ? gmEntries[definition.key].value : definition.default,
    }
    if (definition.choices) options.choices = definition.choices
    // No range here: Foundry would hold the saved value to it, and our slider (see wireRange) takes what the range can't
    if (definition.requiresReload) options.requiresReload = true
    if (definition.onChange) options.onChange = definition.onChange
    game.settings.register(MODULE_NAME, definition.key, options)
  }

  // The GM's panel
  game.settings.registerMenu(MODULE_NAME, "GmSettingsMenu", {
    name: "Settings for all players",
    label: "Configure",
    hint: "Set the defaults of these settings for all players, and force the ones that nobody should change.",
    icon: "fas fa-sliders",
    type: createGmSettingsMenu(gmDefinitions, () => gmEntries),
    restricted: true,
  })

  Hooks.once("ready", () => applyUiScale())

  Hooks.on("renderSettingsConfig", (settingsConfig, settingsElem) => {
    settingsElem = settingsElem.get?.(0) ?? settingsElem
    if (settingsElem.querySelector("details.touch-vtt-advanced")) return   // already done (a partial render)
    const inputOf = definition => settingsElem.querySelector(`[name="${MODULE_NAME}.${definition.key}"]`)

    // The advanced settings go in a section of their own, at the end, that starts closed
    const groups = definitions.filter(definition => definition.advanced).map(definition => inputOf(definition)?.closest(".form-group")).filter(Boolean)
    let advanced = null
    if (groups.length) {
      advanced = createAdvancedSection("Advanced")
      groups[0].parentElement.append(advanced)
      advanced.append(...groups)
    }

    // The number fields take what their sliders can't (see wireRange)
    const allowBox = settingsElem.querySelector(`[name="${MODULE_NAME}.${ALLOW_OUT_OF_RANGE}"]`)
    const isAllowed = () => allowBox ? allowBox.checked : outOfRangeAllowed()
    for (const definition of definitions) {
      if (definition.type === "number") replaceRangePicker(inputOf(definition), definition, isAllowed)
    }
    recheckOnAllowChange(allowBox, settingsElem)

    // Settings that are forced can't be changed: they are shown as they apply
    let forcedPresent = false
    for (const definition of definitions) {
      if (!isForced(definition.key)) continue
      const input = settingsElem.querySelector(`[name="${MODULE_NAME}.${definition.key}"]`)
      if (!input) continue
      forcedPresent = true
      input.disabled = true
      input.closest(".touch-vtt-range")?.querySelectorAll("input").forEach(part => { part.disabled = true })
      const value = gmEntries[definition.key].value
      if (input.type === "checkbox") input.checked = value === true
      else input.value = value
      input.dispatchEvent(new Event("input"))
    }
    let small = null
    if (forcedPresent) {
      small = document.createElement("small")
      small.innerHTML = "Settings marked * are forced by the GM and can't be changed."
      const target = settingsElem.querySelector(`[data-tab="${MODULE_NAME}"] h2`)
      if (target) {
        target.after(small)
      } else {
        settingsElem.querySelector(`section[data-tab="${MODULE_NAME}"]`)?.prepend(small)
      }
    }

    try {
      const forcedGroups = definitions.filter(definition => isForced(definition.key)).map(definition => inputOf(definition)?.closest(".form-group")).filter(Boolean)
      if (advanced) followSearch(settingsElem, advanced, groups, small, forcedGroups)
    } catch (e) {
      console.warn("TouchVTT: the advanced settings don't follow the search", e)
    }
  })
}
