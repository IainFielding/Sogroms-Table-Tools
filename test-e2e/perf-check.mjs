/**
 * Measure what the module costs a session, in a real Foundry: the same world is timed with the module off and on.
 *
 *   npm run test:perf          # 2 rounds of off/on
 *   npm run test:perf -- 4     # 4 rounds
 *
 * Uses the end-to-end harness (see README.md), as the GM, who owns every actor and so sees every card button: the
 * most work the module's chat hooks do. Every optional feature is turned on. The world is given a chat log of roll
 * messages and roll requests, a character with a full sheet, and a combat, then each round loads the world, renders
 * the chat log, the sheet and the combat tracker, rolls, updates an actor, and sits idle. Rounds alternate off and on,
 * and each figure is the median over the rounds, so drift in the machine falls on both sides.
 *
 * A CPU profile taken while the module is on shows how much of the work ran in the module's own code.
 */

import { GM_USER, MODULE_ID, WORLD } from "./config.mjs";
import { startFoundry } from "./lib/server.mjs";
import { Session } from "./lib/session.mjs";
import { enableModules, ensureWorld, resetFixtures, resetWorld } from "./lib/world.mjs";

const ROUNDS = Number(process.argv.slice(2).find(a => /^\d+$/.test(a))) || 2;
const ROLL_MESSAGES = 200;
const REQUESTS = 10;
const IDLE_MS = 10_000;

/**
 * Opt-in features, on for the measurement so their hooks run. The GM's request pop-ups stay off: ten windows opening
 * at load is what the setting asks for, not overhead.
 */
const FEATURES = ["deathSavePrompt", "bloodiedTint", "fadeUnprepared", "rarityColours", "oneTabActivities",
  "spellComponentWarnings", "flanking"];

/* -------------------------------------------- */

/**
 * Turn the module on or off, reloading if that changed anything.
 * @param {Session} gm
 * @param {boolean} active
 */
async function setModule(gm, active) {
  const changed = await gm.eval(async ({ id, active }) => {
    const config = { ...game.settings.get("core", "moduleConfiguration") };
    if ( !!config[id] === active ) return false;
    config[id] = active;
    await game.settings.set("core", "moduleConfiguration", config);
    return true;
  }, { id: MODULE_ID, active });
  if ( changed ) await gm.reload();
  const now = await gm.eval(id => !!game.modules.get(id)?.active, MODULE_ID);
  if ( now !== active ) throw new Error(`The module did not turn ${active ? "on" : "off"}.\n${gm.tail()}`);
}

/* -------------------------------------------- */

/**
 * Give the world the documents every round measures: a chat log, a full sheet and a combat.
 * @param {Session} gm
 * @param {{ aria: string, borin: string, goblin: string }} ids
 */
async function seed(gm, ids) {
  await gm.eval(async ({ moduleId, features, ids, rollMessages, requests }) => {
    for ( const key of features ) await game.settings.set(moduleId, key, true);
    const aria = await fromUuid(ids.aria);
    const borin = await fromUuid(ids.borin);

    // A sheet with something to mark on every row: spells to fade and items to colour by rarity.
    const spells = (await game.packs.get("dnd5e.spells").getDocuments()).slice(0, 40);
    const items = (await game.packs.get("dnd5e.items").getDocuments()).slice(0, 40);
    await aria.createEmbeddedDocuments("Item", [...spells, ...items].map(i => {
      const data = game.items.fromCompendium(i);
      if ( data.type === "spell" ) foundry.utils.setProperty(data, "system.prepared", 0);
      return data;
    }));

    // A combat of all three, initiative rolled, as the combat tracker shows one.
    const scene = game.scenes.active;
    await scene.createEmbeddedDocuments("Token", [
      { name: "Aria", actorId: aria.id, actorLink: true, x: 200, y: 100 },
      { name: "Borin", actorId: borin.id, actorLink: true, x: 300, y: 100 }
    ]);
    const combat = await Combat.create({ scene: scene.id, active: true });
    await combat.createEmbeddedDocuments("Combatant", scene.tokens.map(t => ({ tokenId: t.id, actorId: t.actorId })));
    await combat.rollAll();

    // A chat log of the rolls a session makes: checks, saves and a dagger's attacks and damage.
    const dagger = aria.items.find(i => i.name === "Dagger");
    const attack = dagger.system.activities.getByType("attack")[0];
    const quiet = { configure: false };
    for ( let i = 0; i < rollMessages; i++ ) {
      const actor = i % 2 ? aria : borin;
      switch ( i % 5 ) {
        case 0: await actor.rollSkill({ skill: "ath" }, quiet); break;
        case 1: await actor.rollSavingThrow({ ability: "dex" }, quiet); break;
        case 2: await actor.rollAbilityCheck({ ability: "wis" }, quiet); break;
        case 3: await attack.rollAttack({}, quiet); break;
        case 4: await attack.rollDamage({}, quiet); break;
      }
    }
    const { postRequest } = await import(`/modules/${moduleId}/scripts/roll-requests.mjs`);
    for ( let i = 0; i < requests; i++ ) {
      await postRequest({
        mode: "standard", parts: [{ type: "skill", key: "prc", dc: 12 }], actors: [ids.aria, ids.borin],
        successes: 2, showDC: true, rollMode: "public"
      }, { revealed: false });
    }
  }, { moduleId: MODULE_ID, features: FEATURES, ids, rollMessages: ROLL_MESSAGES, requests: REQUESTS });
}

/* -------------------------------------------- */

/**
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/* -------------------------------------------- */

/**
 * Time the world's work in the browser.
 * @param {Session} gm
 * @param {string} ariaUuid
 * @returns {Promise<Record<string, number>>}  Milliseconds, each a median over several tries.
 */
function timeWork(gm, ariaUuid) {
  return gm.eval(async ariaUuid => {
    const median = values => {
      const s = [...values].sort((a, b) => a - b);
      const m = s.length >> 1;
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    };
    const time = async (tries, fn) => {
      const times = [];
      for ( let i = 0; i < tries; i++ ) {
        const start = performance.now();
        await fn(i);
        times.push(performance.now() - start);
      }
      return median(times);
    };
    const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r)));
    const aria = await fromUuid(ariaUuid);
    const messages = game.messages.contents;
    const result = {};

    // Every message drawn, as the chat log draws them: each runs the render hooks.
    result["chat: draw every message"] = await time(5, async () => {
      for ( const m of messages ) await m.renderHTML();
    });
    result["chat: redraw the log"] = await time(5, async () => {
      await ui.chat.render({ force: true });
      await frame();
    });

    await aria.sheet.render({ force: true });
    await frame();
    result["actor sheet render"] = await time(10, async () => {
      await aria.sheet.render();
      await frame();
    });
    await aria.sheet.close();

    result["combat tracker render"] = await time(20, () => ui.combat.render());

    result["skill roll (no message)"] = await time(30, () => aria.rollSkill({ skill: "ath" }, { configure: false },
      { create: false }));
    result["skill roll to chat"] = await time(15, () => aria.rollSkill({ skill: "ath" }, { configure: false }));

    const hp = aria.system.attributes.hp;
    result["actor update"] = await time(15, i => aria.update({ "system.attributes.hp.value": hp.max - (i % 2) }));
    return result;
  }, ariaUuid);
}

/* -------------------------------------------- */

/**
 * What the browser holds once garbage is collected, and what it does sitting idle.
 * @param {Session} gm
 * @returns {Promise<Record<string, number>>}
 */
async function measureIdle(gm) {
  const cdp = gm.cdp ??= await gm.page.context().newCDPSession(gm.page);
  await cdp.send("Performance.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  await gm.page.waitForTimeout(500);
  await cdp.send("HeapProfiler.collectGarbage");
  const metric = (metrics, name) => metrics.find(m => m.name === name).value;
  const before = (await cdp.send("Performance.getMetrics")).metrics;
  await gm.page.waitForTimeout(IDLE_MS);
  const after = (await cdp.send("Performance.getMetrics")).metrics;
  const busy = name => (metric(after, name) - metric(before, name)) * 1000;
  return {
    "heap (MB)": metric(before, "JSHeapUsedSize") / 1024 / 1024,
    "DOM nodes": metric(before, "Nodes"),
    "listeners": metric(before, "JSEventListeners"),
    [`idle: script ms per ${IDLE_MS / 1000}s`]: busy("ScriptDuration"),
    [`idle: task ms per ${IDLE_MS / 1000}s`]: busy("TaskDuration")
  };
}

/* -------------------------------------------- */

/**
 * One measurement of the world.
 * @param {Session} gm
 * @param {string} ariaUuid
 * @returns {Promise<Record<string, number>>}
 */
async function measureRound(gm, ariaUuid) {
  const loads = [];
  for ( let i = 0; i < 3; i++ ) {
    const start = performance.now();
    await gm.reload();
    loads.push(performance.now() - start);
  }
  await gm.eval(() => { ui.sidebar.expand(); ui.sidebar.changeTab("chat", "primary"); });
  const idle = await measureIdle(gm);
  const work = await timeWork(gm, ariaUuid);
  return { "world load to ready": median(loads), ...work, ...idle };
}

/* -------------------------------------------- */

/**
 * Profile the work with the module on, and sum the time spent in each script.
 * @param {Session} gm
 * @param {string} ariaUuid
 * @returns {Promise<{ total: number, module: number, files: [string, number][], functions: [string, number][] }>}
 */
async function profile(gm, ariaUuid) {
  const cdp = gm.cdp ??= await gm.page.context().newCDPSession(gm.page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
  await cdp.send("Profiler.start");
  await timeWork(gm, ariaUuid);
  const { profile } = await cdp.send("Profiler.stop");

  // Each sample lands in one node, its self time; the time between samples is spread by the deltas.
  const self = new Map();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const marker = `/modules/${MODULE_ID}/`;
  const files = new Map();
  const functions = new Map();
  let total = 0;
  let module = 0;
  for ( const node of profile.nodes ) {
    const us = self.get(node.id) ?? 0;
    const { url, functionName, lineNumber } = node.callFrame;
    if ( ["(idle)", "(program)", "(garbage collector)"].includes(functionName) ) continue;
    total += us;
    if ( !url.includes(marker) ) continue;
    module += us;
    const file = url.slice(url.indexOf(marker) + marker.length);
    files.set(file, (files.get(file) ?? 0) + us);
    const fn = `${functionName || "(anonymous)"} ${file}:${lineNumber + 1}`;
    functions.set(fn, (functions.get(fn) ?? 0) + us);
  }
  // Inclusive time: a sample with any of the module's code on its stack is work the module caused, though the time is
  // spent in Foundry's or dnd5e's code it called. Each is charged to the module's outermost function on the stack.
  const nodes = new Map(profile.nodes.map(n => [n.id, n]));
  const parents = new Map();
  for ( const node of profile.nodes ) for ( const child of node.children ?? [] ) parents.set(child, node.id);
  const label = node => {
    const { url, functionName, lineNumber } = node.callFrame;
    if ( !url.includes(marker) ) return null;
    return `${functionName || "(anonymous)"} ${url.slice(url.indexOf(marker) + marker.length)}:${lineNumber + 1}`;
  };
  const outermost = new Map();
  const outermostOf = id => {
    if ( outermost.has(id) ) return outermost.get(id);
    const parent = parents.get(id);
    const result = ((parent !== undefined) && outermostOf(parent)) || label(nodes.get(id));
    outermost.set(id, result);
    return result;
  };
  const inclusive = new Map();
  const callees = new Map();
  let caused = 0;
  for ( const [id, us] of self ) {
    const { functionName } = nodes.get(id).callFrame;
    if ( ["(idle)", "(program)", "(garbage collector)"].includes(functionName) ) continue;
    const fn = outermostOf(id);
    if ( !fn ) continue;
    caused += us;
    inclusive.set(fn, (inclusive.get(fn) ?? 0) + us);
    // Which of Foundry's or dnd5e's functions the time went to, named with the module's call that reached it.
    const node = nodes.get(id);
    if ( label(node) ) continue;
    let caller = id;
    while ( !label(nodes.get(caller)) ) caller = parents.get(caller);
    const callee = `${functionName || "(anonymous)"} ${node.callFrame.url.split("/").pop()} ← ${label(nodes.get(caller))}`;
    callees.set(callee, (callees.get(callee) ?? 0) + us);
  }

  const top = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => [k, v / 1000]);
  return { total: total / 1000, module: module / 1000, files: top(files), functions: top(functions),
    caused: caused / 1000, inclusive: top(inclusive), callees: top(callees) };
}

/* -------------------------------------------- */

ensureWorld();
console.log(`Starting Foundry with "${WORLD.title}"…`);
const server = await startFoundry(WORLD.id);
let gm;
try {
  gm = await Session.open(GM_USER);
  await enableModules(gm);
  const ids = await resetFixtures(gm);
  // resetWorld needs a player session only to close its windows; the GM's is enough here.
  await resetWorld(gm, gm);
  console.log(`Seeding ${ROLL_MESSAGES} roll messages, ${REQUESTS} requests, a full sheet and a combat…`);
  await seed(gm, ids);

  const samples = { off: [], on: [] };
  for ( let round = 1; round <= ROUNDS; round++ ) {
    for ( const state of ["off", "on"] ) {
      console.log(`Round ${round} of ${ROUNDS}, module ${state}…`);
      await setModule(gm, state === "on");
      samples[state].push(await measureRound(gm, ids.aria));
    }
  }

  console.log("Profiling with the module on…");
  await setModule(gm, true);
  await gm.eval(() => { ui.sidebar.expand(); ui.sidebar.changeTab("chat", "primary"); });
  const prof = await profile(gm, ids.aria);

  const fmt = v => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2));
  console.log(`\nMedian of ${ROUNDS} rounds (ms unless stated)\n`);
  console.log(`  ${"".padEnd(30)}${"off".padStart(10)}${"on".padStart(10)}${"change".padStart(10)}${"%".padStart(8)}`);
  for ( const key of Object.keys(samples.off[0]) ) {
    const off = median(samples.off.map(s => s[key]));
    const on = median(samples.on.map(s => s[key]));
    const pct = off ? ((on - off) / off) * 100 : 0;
    console.log(`  ${key.padEnd(30)}${fmt(off).padStart(10)}${fmt(on).padStart(10)}${fmt(on - off).padStart(10)}`
      + `${`${pct.toFixed(1)}%`.padStart(8)}`);
  }

  console.log(`\nCPU profile of the same work, module on: ${fmt(prof.total)} ms of script, ${fmt(prof.module)} ms `
    + `(${((prof.module / prof.total) * 100).toFixed(2)}%) in the module's own code.`);
  console.log("\n  By file:");
  for ( const [file, ms] of prof.files ) console.log(`    ${fmt(ms).padStart(8)}  ${file}`);
  console.log("\n  Busiest functions:");
  for ( const [fn, ms] of prof.functions ) console.log(`    ${fmt(ms).padStart(8)}  ${fn}`);
  console.log(`\n  With the Foundry and dnd5e code they call: ${fmt(prof.caused)} ms `
    + `(${((prof.caused / prof.total) * 100).toFixed(2)}%), by outermost module function:`);
  for ( const [fn, ms] of prof.inclusive ) console.log(`    ${fmt(ms).padStart(8)}  ${fn}`);
  console.log("\n  Busiest Foundry and dnd5e functions the module calls, with the module's function that called them:");
  for ( const [fn, ms] of prof.callees ) console.log(`    ${fmt(ms).padStart(8)}  ${fn}`);
} catch ( err ) {
  console.error(err);
  if ( gm ) console.error(`--- GM console ---\n${gm.tail(30)}`);
  process.exitCode = 1;
} finally {
  // Leave the module on, as the other harness scripts expect it.
  if ( gm ) await setModule(gm, true).catch(() => {});
  await gm?.close({ shutDownWorld: true });
  await server.stop();
}
