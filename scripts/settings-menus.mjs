/**
 * Settings menus: the module's settings, grouped into Hero Cards, Dice Rolling, Roll Requests and Gameplay
 * Enhancements, each opened from a button in Configure Settings rather than listed there.
 */

import { MODULE_ID, getCardArtEntries, previewPlayedCard } from "./hero-cards.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * A window for one group of the module's world settings. Each subclass names its settings in `SETTINGS`.
 */
class SettingsMenu extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ["stt-settings-menu"],
    tag: "form",
    window: {
      icon: "fa-solid fa-gears",
      contentClasses: ["standard-form"]
    },
    position: { width: 520, height: "auto" },
    form: {
      handler: SettingsMenu.#onSubmit,
      closeOnSubmit: true
    }
  };

  /** @override */
  static PARTS = {
    form: { template: `modules/${MODULE_ID}/templates/settings-menu.hbs` },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  /**
   * The keys of the settings this menu shows, in order.
   * @type {string[]}
   */
  static SETTINGS = [];

  /* -------------------------------------------- */

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.settings = this.constructor.SETTINGS.map(key => {
      const setting = game.settings.settings.get(`${MODULE_ID}.${key}`);
      const value = game.settings.get(MODULE_ID, key);
      // A setting with choices is a dropdown, a number a number field, and the others are checkboxes.
      const choices = setting.choices ? Object.entries(setting.choices).map(([choice, label]) => ({
        value: choice, label: game.i18n.localize(label), selected: choice === value
      })) : null;
      return {
        key,
        id: `${this.id}-${key}`,
        label: game.i18n.localize(setting.name),
        hint: game.i18n.localize(setting.hint),
        value,
        choices,
        number: isNumber(setting)
      };
    });
    context.buttons = [{ type: "submit", icon: "fa-solid fa-floppy-disk", label: "SETTINGS.Save" }];
    return context;
  }

  /* -------------------------------------------- */

  /**
   * Save the settings that changed, so only their own onChange handlers run.
   * @this {SettingsMenu}
   * @param {SubmitEvent} event
   * @param {HTMLFormElement} form
   * @param {FormDataExtended} formData
   */
  static async #onSubmit(event, form, formData) {
    const values = formData.object;
    for ( const key of this.constructor.SETTINGS ) {
      const setting = game.settings.settings.get(`${MODULE_ID}.${key}`);
      const { choices } = setting;
      let value = choices ? values[key] : !!values[key];
      // A blank number field saves as no value at all.
      if ( isNumber(setting) ) value = Number.isNumeric(values[key]) ? Number(values[key]) : null;
      if ( choices && !(value in choices) ) continue;
      if ( value !== game.settings.get(MODULE_ID, key) ) await game.settings.set(MODULE_ID, key, value);
    }
  }
}

/* -------------------------------------------- */

/**
 * @param {SettingConfig} setting
 * @returns {boolean}  Whether the setting holds a number.
 */
function isNumber(setting) {
  return (setting.type === Number) || (setting.type instanceof foundry.data.fields.NumberField);
}

/* -------------------------------------------- */

class HeroCardsSettings extends SettingsMenu {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: "stt-settings-hero-cards",
    window: { title: "STT.Settings.Menus.HeroCards.Name", icon: "fa-solid fa-cards-blank" }
  };

  /** @override */
  static SETTINGS = ["lockNaturals", "heroicInspiration", "showPlayedCards"];
}

class DiceRollingSettings extends SettingsMenu {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: "stt-settings-dice-rolling",
    window: { title: "STT.Settings.Menus.DiceRolling.Name", icon: "fa-solid fa-dice-d20" }
  };

  /** @override */
  static SETTINGS = ["markNaturals", "naturalChecks", "naturalSaveOutcomes", "naturalSaves", "naturalRollOff",
    "naturalInitiative", "heavyWeapons", "loadingWeapons", "reloadWeapons", "lanceDisadvantage", "flanking"];
}

class RollRequestSettings extends SettingsMenu {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: "stt-settings-roll-requests",
    window: { title: "STT.Settings.Menus.RollRequests.Name", icon: "fa-solid fa-beer-mug-empty" }
  };

  /** @override */
  static SETTINGS = ["defaultDC", "showDCDefault", "teamScoring", "attachRolls", "popupPlayers", "popupGM", "deathSavePrompt"];
}

class WorldScriptSettings extends SettingsMenu {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: "stt-settings-world-scripts",
    window: { title: "STT.Settings.Menus.WorldScripts.Name", icon: "fa-solid fa-earth-europe" }
  };

  /** @override */
  static SETTINGS = ["bloodiedTint", "fadeUnprepared", "rarityColours", "oneTabActivities", "spellComponentWarnings",
    "welcomeCards"];
}

/* -------------------------------------------- */

/**
 * The art each Hero Card shows, chosen with a file picker per card. A card left on, or reset to, the module's own art
 * is not saved, so it follows any new art the module ships.
 */
class CardArtSettings extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: "stt-settings-card-art",
    classes: ["stt-settings-menu", "stt-card-art-menu"],
    tag: "form",
    window: {
      title: "STT.Settings.Menus.CardArt.Name",
      icon: "fa-solid fa-image",
      contentClasses: ["standard-form"]
    },
    position: { width: 600, height: "auto" },
    form: {
      handler: CardArtSettings.#onSubmit,
      closeOnSubmit: true
    },
    actions: {
      showCard: CardArtSettings.#onShowCard,
      resetCard: CardArtSettings.#onResetCard,
      resetAll: CardArtSettings.#onResetAll
    }
  };

  /** @override */
  static PARTS = {
    form: { template: `modules/${MODULE_ID}/templates/card-art-menu.hbs` },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  /* -------------------------------------------- */

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.cards = getCardArtEntries().map(card => ({
      ...card,
      id: `${this.id}-${card.key}`,
      showLabel: game.i18n.format("STT.Settings.CardArt.ShowCard", { card: card.label }),
      resetLabel: game.i18n.format("STT.Settings.CardArt.ResetCard", { card: card.label })
    }));
    context.buttons = [
      { type: "button", action: "resetAll", icon: "fa-solid fa-arrow-rotate-left", label: "STT.Settings.CardArt.Reset" },
      { type: "submit", icon: "fa-solid fa-floppy-disk", label: "SETTINGS.Save" }
    ];
    return context;
  }

  /* -------------------------------------------- */

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    // Show each card's new art beside its field as soon as it's chosen or typed.
    this.element.addEventListener("change", event => {
      const row = event.target.closest?.(".stt-card-art");
      if ( row ) CardArtSettings.#showArt(row);
    });
  }

  /* -------------------------------------------- */

  /**
   * Draw a card's preview from its field, or from the module's own art when the field is blank.
   * @param {HTMLElement} row  The card's .stt-card-art row.
   */
  static #showArt(row) {
    const value = row.querySelector("file-picker").value?.trim();
    row.querySelector(".stt-card-art-preview").src = value || row.dataset.default;
  }

  /* -------------------------------------------- */

  /**
   * Put the module's own art back in a card's field.
   * @param {HTMLElement} row  The card's .stt-card-art row.
   */
  static #reset(row) {
    row.querySelector("file-picker").value = row.dataset.default;
    CardArtSettings.#showArt(row);
  }

  /* -------------------------------------------- */

  /**
   * Show the art in a card's field, saved or not, on the GM's screen as it looks when the card is played.
   * @this {CardArtSettings}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onShowCard(event, target) {
    const row = target.closest(".stt-card-art");
    const img = row.querySelector("file-picker").value?.trim() || row.dataset.default;
    previewPlayedCard(img, row.querySelector("label").textContent.trim());
  }

  /* -------------------------------------------- */

  /**
   * @this {CardArtSettings}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onResetCard(event, target) {
    CardArtSettings.#reset(target.closest(".stt-card-art"));
  }

  /* -------------------------------------------- */

  /**
   * @this {CardArtSettings}
   */
  static #onResetAll() {
    this.element.querySelectorAll(".stt-card-art").forEach(row => CardArtSettings.#reset(row));
  }

  /* -------------------------------------------- */

  /**
   * Save the art chosen for each card, leaving out any card that shows the module's own.
   * @this {CardArtSettings}
   * @param {SubmitEvent} event
   * @param {HTMLFormElement} form
   * @param {FormDataExtended} formData
   */
  static async #onSubmit(event, form, formData) {
    const values = formData.object;
    const art = {};
    for ( const card of getCardArtEntries() ) {
      const value = String(values[card.key] ?? "").trim();
      if ( value && (value !== card.default) ) art[card.key] = value;
    }
    const current = game.settings.get(MODULE_ID, "cardArt") ?? {};
    if ( !foundry.utils.objectsEqual(art, current) ) await game.settings.set(MODULE_ID, "cardArt", art);
  }
}

/* -------------------------------------------- */

Hooks.once("init", registerMenus);

/**
 * Register a Configure Settings button for each group of settings.
 */
function registerMenus() {
  const menus = {
    heroCards: [HeroCardsSettings, "HeroCards"],
    cardArt: [CardArtSettings, "CardArt"],
    diceRolling: [DiceRollingSettings, "DiceRolling"],
    rollRequests: [RollRequestSettings, "RollRequests"],
    worldScripts: [WorldScriptSettings, "WorldScripts"]
  };
  for ( const [key, [type, lang]] of Object.entries(menus) ) {
    game.settings.registerMenu(MODULE_ID, key, {
      name: `STT.Settings.Menus.${lang}.Name`,
      label: `STT.Settings.Menus.${lang}.Label`,
      hint: `STT.Settings.Menus.${lang}.Hint`,
      icon: type.DEFAULT_OPTIONS.window.icon,
      type,
      restricted: true
    });
  }
}
