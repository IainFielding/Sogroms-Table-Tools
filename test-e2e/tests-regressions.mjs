/**
 * Bugs once found by review rather than by a test, each checked in a real Foundry so it stays fixed.
 */

import { MODULE_ID } from "./config.mjs";
import { assert, assertEqual, forceDice, test, waitFor } from "./lib/harness.mjs";

test("regressions: an unidentified item's rarity isn't coloured for players", async ({ gm, player }) => {
  const id = await gm.eval(async moduleId => {
    await game.settings.set(moduleId, "rarityColours", true);
    const [item] = await game.actors.getName("Aria").createEmbeddedDocuments("Item", [{
      name: "Holy Avenger", type: "weapon",
      system: { rarity: "legendary", identified: false, unidentified: { name: "Old Sword" } }
    }]);
    return item.id;
  }, MODULE_ID);
  const coloured = session => session.eval(async id => {
    const { sheet } = game.actors.getName("Aria");
    await sheet.render({ force: true });
    const rows = [...sheet.element.querySelectorAll(`.item[data-item-id="${id}"]`)];
    const result = rows.map(r => r.classList.contains("rarity-color-legendary"));
    await sheet.close();
    return result.length ? result.some(Boolean) : null;
  }, id);
  try {
    await waitFor(player, id => game.actors.getName("Aria").items.has(id), id, "the item to reach the player");
    assertEqual(await coloured(player), false, "the player's row for an unidentified item is coloured");
    assertEqual(await coloured(gm), true, "the GM's row for an unidentified item is coloured");
    await gm.eval(id => game.actors.getName("Aria").items.get(id).update({ "system.identified": true }), id);
    await waitFor(player, id => game.actors.getName("Aria").items.get(id).system.identified, id, "it to be identified");
    assertEqual(await coloured(player), true, "the player's row for an identified item is coloured");
  } finally {
    await gm.eval(id => game.actors.getName("Aria").deleteEmbeddedDocuments("Item", [id]), id);
  }
});

test("regressions: a death save's natural 1 that meets the DC is a success in chat too", async ({ gm, player }) => {
  await gm.eval(async () => {
    const aria = game.actors.getName("Aria");
    globalThis.__sttHP ??= {};
    globalThis.__sttHP[aria.id] ??= foundry.utils.deepClone(aria._source.system.attributes.hp);
    await aria.update({ "system.attributes.hp.max": 10, "system.attributes.hp.value": 0,
      "system.attributes.death.roll.bonus": "9" });
  });
  try {
    await forceDice(gm, [[1, 20]]);
    const id = await gm.eval(async () => {
      const [roll] = await game.actors.getName("Aria").rollDeathSave({}, { configure: false });
      return roll.parent.id;
    });
    // Read back from the message, as chat draws it, and as another client has it.
    await waitFor(player, id => game.messages.has(id), id, "the save to reach the player");
    for ( const session of [gm, player] ) {
      const [total, success, failure] = await session.eval(id => {
        const [roll] = game.messages.get(id).rolls;
        return [roll.total, roll.isSuccess, roll.isFailure];
      }, id);
      assertEqual([total, success, failure], [10, true, false], `${session.user}'s death save`);
    }
    assertEqual(await gm.eval(() => game.actors.getName("Aria").system.attributes.death.success), 1, "successes");
  } finally {
    await gm.eval(() => game.actors.getName("Aria").update({ "system.attributes.death.roll.bonus": "" }));
  }
});

test("regressions: everyone on scene ticks a group's members, and no vehicle", async ({ gm }) => {
  const names = await gm.eval(async moduleId => {
    const { getQuickPicks } = await import(`/modules/${moduleId}/scripts/roll-request-config.mjs`);
    const created = await Actor.createDocuments([
      { name: "Wanderers", type: "group", system: { members: [{ actor: game.actors.getName("Borin").id }] } },
      { name: "Cart", type: "vehicle" }
    ]);
    const tokens = await game.scenes.active.createEmbeddedDocuments("Token", created.map((a, i) => (
      { name: a.name, actorId: a.id, actorLink: true, x: 300 + (i * 200), y: 300 })));
    const names = getQuickPicks().find(p => p.id === "scene").uuids.map(uuid => fromUuidSync(uuid).name);
    await game.scenes.active.deleteEmbeddedDocuments("Token", tokens.map(t => t.id));
    await Actor.deleteDocuments(created.map(a => a.id));
    return names;
  }, MODULE_ID);
  assertEqual(names.sort(), ["Borin", "Goblin"], "who everyone on scene ticks");
});

test("regressions: flanking and the Lance's reach count height, and metres", async ({ gm }) => {
  const results = await gm.eval(async moduleId => {
    const { getFeetBetween, isFlanking } = await import(`/modules/${moduleId}/scripts/weapon-properties.mjs`);
    const [aria, borin, goblin] = ["Aria", "Borin", "Goblin"].map(n => game.actors.getName(n).id);
    const scene = await Scene.create({ name: "Metres", width: 2000, height: 2000,
      grid: { type: 1, size: 100, distance: 1.5, units: "m" } });
    const [a, g, b, far] = await Promise.all([
      { name: "a", actorId: aria, x: 500, disposition: 1 }, { name: "g", actorId: goblin, x: 600, disposition: -1 },
      { name: "b", actorId: borin, x: 700, disposition: 1 }, { name: "far", actorId: goblin, x: 800, disposition: -1 }
    ].map(async t => (await scene.createEmbeddedDocuments("Token", [{ y: 500, ...t }]))[0]));
    const out = { near: getFeetBetween(a, g), far: getFeetBetween(a, far), level: isFlanking(a, g, scene.tokens) };
    await b.update({ elevation: 18 });
    out.above = isFlanking(a, g, scene.tokens);
    await scene.delete();
    return out;
  }, MODULE_ID);
  assertEqual(results, { near: 5, far: 15, level: true, above: false }, "distances and flanking");
});

test("regressions: the welcome card's buttons work in a detached chat window", async ({ gm }) => {
  const id = await gm.eval(async moduleId => {
    await game.settings.set(moduleId, "welcomeVersion", "");
    const { postWelcomeIfDue } = await import(`/modules/${moduleId}/scripts/welcome.mjs`);
    await postWelcomeIfDue();
    return game.messages.find(m => m.getFlag(moduleId, "welcome")).id;
  }, MODULE_ID);
  try {
    const opened = gm.page.context().waitForEvent("page", { timeout: 10_000 });
    await gm.eval(async () => {
      await ui.chat.renderPopout();
      await ui.chat.popout.detachWindow();
    });
    const page = await opened;
    await page.locator(`[data-message-id="${id}"] [data-stt-settings-menu="diceRolling"]`).click({ timeout: 10_000 });
    const menu = await waitFor(gm, () => !!foundry.applications.instances.get("stt-settings-dice-rolling")?.rendered,
      null, "the Dice Rolling menu to open");
    assert(menu, "The Dice Rolling menu didn't open.");
  } finally {
    await gm.eval(async () => {
      await foundry.applications.instances.get("stt-settings-dice-rolling")?.close();
      await ui.chat.popout?.close();
    });
  }
});

test("regressions: saving card art redraws only the messages the log shows", async ({ gm, player }) => {
  await gm.eval(async () => {
    const content = i => ({ content: `Message ${i}` });
    await ChatMessage.createDocuments(Array.from({ length: 150 }, (_, i) => content(i)));
  });
  await waitFor(player, () => game.messages.size >= 150, null, "the messages to reach the player");
  try {
    // Reloaded, so the log starts with only its latest messages, as it does when someone joins.
    await player.reload();
    await player.eval(() => { ui.sidebar.expand(); ui.sidebar.changeTab("chat", "primary"); });
    const drawn = () => player.eval(() => document.querySelectorAll("#chat .chat-log .message[data-message-id]").length);
    const before = await drawn();
    assert(before < 150, `The log already shows every message: ${before}.`);
    await gm.eval(id => game.settings.set(id, "cardArt", { lucky: "icons/svg/d20.svg" }), MODULE_ID);
    await waitFor(player, id => !!game.settings.get(id, "cardArt").lucky, MODULE_ID, "the art to reach the player");
    await player.page.waitForTimeout(1500);
    assertEqual(await drawn(), before, "messages drawn after the art changed");
  } finally {
    await gm.eval(id => game.settings.set(id, "cardArt", {}), MODULE_ID);
  }
});
