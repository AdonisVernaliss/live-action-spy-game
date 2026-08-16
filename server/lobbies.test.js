import assert from "node:assert/strict";
import test from "node:test";
import { Lobby } from "./lobbies.js";
import { Player, playerNameValid } from "./player.js";
import {
  BASE_LOCATIONS,
  HACKED_SECS,
  HACK_COOLDOWN,
  KILL_COOLDOWN_SECS,
  NFC_ACTIVITIES,
  NFC_ACTIVITY_TAGS,
  SILENT_KILL_CLIENT_HOLD_MS,
  SILENT_KILL_HOLD_MS,
  TASKS,
  TEST_MODE_TIMERS,
  VIRUS_SCAN_FAILED_PUNISH_SECS,
  localizeLocationName,
} from "./consts.js";

function makePlayer(color, role) {
  const player = new Player({
    name: `Player${color}`,
    connection: "connected",
    status: "alive",
    color,
  });
  player.role = role;
  return player;
}

function makeLobby(players, status, options = {}) {
  return new Lobby({
    id: "test-lobby",
    players: Object.fromEntries(players.map((player) => [player.color, player])),
    creator: players[0].name,
    status,
    ...options,
  });
}

test("a meeting interrupts active player activities and clears hacks", () => {
  const green = makePlayer("green", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  green.currentlyDoing = { activity: "task", number: 1 };

  const lobby = makeLobby([green, red], { state: "started", countDown: 0 });
  lobby.activeEffects.hacked = { affectedPlayers: ["green"], countDown: 10 };

  lobby.startMeetingCall("emergency", "green");

  assert.deepEqual(green.currentlyDoing, { activity: "nothing" });
  assert.equal(lobby.activeEffects.hacked, null);
  assert.equal(lobby.status.state, "meetingCalled");
  lobby.destroy();
});

test("a task station releases on cancel but survives a transient disconnect", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const task = {
    name: "simonsays",
    number: 0,
    description: "Test",
    status: "available",
  };
  green.tasks = [{ ...task }];
  blue.tasks = [{ ...task }];
  const lobby = makeLobby([green, blue], { state: "started", countDown: 0 });

  assert.deepEqual(lobby.startPlayerTask("green", 0, "simonsays"), [true]);
  assert.equal(lobby.serializeForPlayer("blue").taskStations.length, 1);
  assert.match(lobby.startPlayerTask("blue", 0, "simonsays")[1], /занята/);

  assert.deepEqual(lobby.clearPlayerActivity("green"), [true]);
  assert.equal(lobby.serializeForPlayer("blue").taskStations.length, 0);
  assert.deepEqual(lobby.startPlayerTask("blue", 0, "simonsays"), [true]);
  lobby.disconnectPlayer("blue");
  assert.equal(lobby.serializeForPlayer("green").taskStations.length, 1);
  assert.deepEqual(blue.currentlyDoing, { activity: "task", number: 0 });
  assert.equal(lobby.reconnectPlayer("blue", blue.id), blue);
  assert.equal(blue.finishTask(0, "simonsays"), true);
  lobby.releaseTaskStationForPlayer("blue");
  lobby.destroy();
});

test("a lobby publishes its normalized scan mode to players and persistence", () => {
  const green = makePlayer("green", { name: "crew" });
  const hybridLobby = makeLobby(
    [green],
    { state: "inLobby", readyPlayers: { green: true } },
    { scanMode: "hybrid" }
  );

  assert.equal(hybridLobby.serializeForPlayer("green").scanMode, "hybrid");
  assert.equal(hybridLobby.serializePersistence().scanMode, "hybrid");
  hybridLobby.destroy();

  const fallbackLobby = makeLobby(
    [green],
    { state: "inLobby", readyPlayers: { green: true } },
    { scanMode: "unsupported" }
  );
  assert.equal(fallbackLobby.serializeForPlayer("green").scanMode, "qr");
  fallbackLobby.destroy();
});

test("developer role switching preserves the live Player instance", () => {
  const green = makePlayer("green", { name: "crew" });
  green.tasks = [{
    name: "simonsays",
    number: 0,
    description: "Test",
    status: "available",
  }];
  const lobby = makeLobby([green], { state: "started", countDown: 0 });

  assert.deepEqual(lobby.devSetPlayerRole("green", "impostor"), [true]);
  assert.equal(lobby.players.green, green);
  assert.equal(typeof lobby.players.green.startTask, "function");
  assert.deepEqual(lobby.startPlayerTask("green", 0, "simonsays"), [true]);
  assert.deepEqual(lobby.clearPlayerActivity("green"), [true]);
  assert.deepEqual(lobby.devSetPlayerRole("green", "crew"), [true]);
  assert.equal(lobby.players.green, green);
  lobby.destroy();
});

test("cooldowns keep ticking for an agent assigned after the match starts", async () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby([host], {
    state: "settingRooms",
    readyPlayers: {},
  });

  try {
    assert.deepEqual(lobby.adminPrepareTestLobby(3), [true]);
    assert.deepEqual(lobby.adminStartTestGame(), [true]);
    assert.deepEqual(lobby.adminAdvancePhase(), [true]);

    const originalAgent = Object.values(lobby.players).find(
      (player) => player.role.name === "impostor"
    );
    const newAgent = Object.values(lobby.players).find(
      (player) => !player.isHostOnly && player.role.name === "crew"
    );
    assert.ok(originalAgent);
    assert.ok(newAgent);

    assert.deepEqual(lobby.devSetPlayerRole(originalAgent.color, "crew"), [true]);
    assert.deepEqual(lobby.devSetPlayerRole(newAgent.color, "impostor"), [true]);
    assert.deepEqual(lobby.adminResetCooldowns(), [true]);
    assert.deepEqual(
      lobby.launchSabotage(newAgent.color, { kind: "virusScan" }),
      [true]
    );
    assert.equal(
      newAgent.role.sabotageCooldown,
      TEST_MODE_TIMERS.sabotageCooldown
    );

    await new Promise((resolve) => setTimeout(resolve, 1_100));

    assert.ok(
      newAgent.role.sabotageCooldown < TEST_MODE_TIMERS.sabotageCooldown,
      "the newly assigned agent must be included in the live cooldown timer"
    );
  } finally {
    lobby.destroy();
  }
});

test("agent task marks are reversible and never affect real progress", () => {
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  red.tasks = [{
    name: "wiretap",
    number: 1,
    description: "Test",
    status: "available",
    completedCheckpoints: [],
  }];
  const lobby = makeLobby([red], { state: "started", countDown: 0 });
  const progressBefore = lobby.taskProgression.real;

  assert.deepEqual(lobby.toggleAgentTask("red", 1), [true, "completed"]);
  assert.equal(red.tasks[0].status, "completed");
  assert.equal(lobby.taskProgression.real, progressBefore);

  assert.deepEqual(lobby.toggleAgentTask("red", 1), [true, "available"]);
  assert.equal(red.tasks[0].status, "available");
  assert.deepEqual(red.tasks[0].completedCheckpoints, []);
  assert.equal(lobby.taskProgression.real, progressBefore);
  assert.deepEqual(lobby.startPlayerTask("red", 1, "wiretap1"), [true]);
  lobby.destroy();
});

test("an agent can scan and simulate every standard minigame", () => {
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  red.tasks = TASKS.map((task, number) => ({
    name: task.name,
    number,
    description: `Task ${number}`,
    status: "available",
    ...(task.name === "wiretap" ? { completedCheckpoints: [] } : {}),
  }));
  const lobby = makeLobby([red], { state: "started", countDown: 0 });
  const progressBefore = lobby.taskProgression.real;

  for (const task of red.tasks) {
    const taskTag = task.name === "wiretap" ? "wiretap1" : undefined;
    assert.deepEqual(
      lobby.startPlayerTask(red.color, task.number, taskTag),
      [true],
      `start fake ${task.name}`
    );
    assert.equal(red.finishTask(task.number, taskTag), true, task.name);
    lobby.releaseTaskStationForPlayer(red.color);
  }

  assert.equal(red.tasks.every((task) => task.status === "completed"), true);
  assert.equal(lobby.taskProgression.real, progressBefore);
  lobby.destroy();
});

test("wiretap checkpoints are independent physical task stations", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  for (const player of [green, blue]) {
    player.tasks = [{
      name: "wiretap",
      number: 1,
      description: "Test",
      status: "available",
      completedCheckpoints: [],
    }];
  }
  const lobby = makeLobby([green, blue], { state: "started", countDown: 0 });

  assert.deepEqual(lobby.startPlayerTask("green", 1, "wiretap1"), [true]);
  assert.deepEqual(lobby.startPlayerTask("blue", 1, "wiretap2"), [true]);
  assert.equal(lobby.serializeForPlayer("green").taskStations.length, 2);
  lobby.destroy();
});

test("all ten assigned tasks can start at a station and reach completion", () => {
  const green = makePlayer("green", { name: "crew" });
  green.tasks = TASKS.map((task, number) => ({
    name: task.name,
    number,
    description: `Task ${number}`,
    status: "available",
    ...(task.name === "wiretap" ? { completedCheckpoints: [] } : {}),
  }));
  const lobby = makeLobby([green], { state: "started", countDown: 0 });

  for (const task of green.tasks) {
    const tags = task.name === "wiretap"
      ? ["wiretap1", "wiretap2", "wiretap3"]
      : [undefined];
    for (const taskTag of tags) {
      assert.equal(
        lobby.startPlayerTask(green.color, task.number, taskTag)[0],
        true,
        `start ${task.name} ${taskTag || ""}`
      );
      assert.equal(
        green.finishTask(task.number, taskTag),
        true,
        `finish ${task.name} ${taskTag || ""}`
      );
      lobby.releaseTaskStationForPlayer(green.color);
    }
    assert.equal(task.status, "completed", task.name);
  }

  assert.equal(green.tasks.filter((task) => task.status === "completed").length, 10);
  lobby.destroy();
});

test("a held neutral interaction eliminates without charges and releases a task station", async () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const yellow = makePlayer("yellow", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  green.tasks = [{
    name: "simonsays",
    number: 0,
    description: "Test",
    status: "available",
  }];
  const lobby = makeLobby([green, blue, yellow, red], {
    state: "started",
    countDown: 0,
  });

  assert.equal(lobby.silentKillPlayer("blue", "red")[0], false);
  assert.deepEqual(lobby.startPlayerTask("green", 0, "simonsays"), [true]);
  assert.deepEqual(lobby.beginSilentEliminationHold("red", "green"), [true]);
  assert.equal(lobby.silentKillPlayer("green", "red")[0], false);
  assert.deepEqual(lobby.beginSilentEliminationHold("red", "green"), [true]);
  await new Promise((resolve) => setTimeout(resolve, SILENT_KILL_HOLD_MS + 30));
  assert.deepEqual(lobby.silentKillPlayer("green", "red"), [true]);
  assert.equal(green.status, "dead");
  assert.deepEqual(green.currentlyDoing, { activity: "nothing" });
  assert.equal(lobby.serializeForPlayer("blue").taskStations.length, 0);
  assert.equal(red.role.killCooldown, KILL_COOLDOWN_SECS);
  assert.equal("silentEliminationsLeft" in red.role, false);
  assert.equal("silentEliminationArmedUntil" in red.role, false);
  red.role.killCooldown = 0;
  assert.deepEqual(lobby.beginSilentEliminationHold("red", "blue"), [true]);
  assert.deepEqual(lobby.cancelSilentEliminationHold("red"), [true]);
  assert.equal(lobby.silentKillPlayer("blue", "red")[0], false);
  lobby.destroy();
});

test("client elimination hold leaves a margin beyond the server threshold", () => {
  assert.equal(typeof SILENT_KILL_CLIENT_HOLD_MS, "number");
  assert.ok(
    SILENT_KILL_CLIENT_HOLD_MS > SILENT_KILL_HOLD_MS,
    "the browser must not finalize at the exact server rejection boundary"
  );
});

test("an agent cannot begin a hidden elimination against another agent", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const maroon = makePlayer("maroon", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red, maroon], {
    state: "started",
    countDown: 0,
  });

  assert.equal(lobby.beginSilentEliminationHold("red", "maroon")[0], false);
  assert.equal(lobby.silentKillPlayer("maroon", "red")[0], false);
  assert.equal(maroon.status, "alive");
  lobby.destroy();
});

test("player hack is targeted, private, timed, and cannot overlap sabotage", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const yellow = makePlayer("yellow", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, yellow, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(
    lobby.launchSabotage("red", { kind: "hackPlayer", target: "green" }),
    [true]
  );
  assert.equal(lobby.activeEffects.hacked.countDown, HACKED_SECS);
  assert.equal(red.role.sabotageCooldown, HACK_COOLDOWN);
  assert.equal(lobby.serializeForPlayer("green").activeEffects.hacked.countDown, HACKED_SECS);
  assert.equal(lobby.serializeForPlayer("blue").activeEffects.hacked, null);
  assert.equal(lobby.serializeForPlayer("red").activeEffects.hacked.countDown, HACKED_SECS);

  red.role.sabotageCooldown = 0;
  assert.equal(lobby.launchSabotage("red", { kind: "firewallBreach" })[0], false);
  assert.deepEqual(lobby.adminClearSabotage(), [true]);
  assert.equal(lobby.launchSabotage("red", { kind: "hackPlayer", target: "red" })[0], false);
  lobby.destroy();
});

test("the last submitted vote closes voting immediately", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "meetingCalled",
    type: "emergency",
    caller: "green",
    presentPlayers: { green: true, blue: true, red: true },
    deadPlayer: null,
  });

  lobby.startMeeting();
  lobby.addVote("green", "skip");
  lobby.addVote("blue", "skip");
  lobby.addVote("red", "green");

  assert.equal(lobby.status.state, "voteResultAnnounced");
  assert.equal(lobby.status.votedOutPlayer, null);
  lobby.destroy();
});

test("a skip plurality never becomes a player ejection", () => {
  const players = [
    makePlayer("green", { name: "crew" }),
    makePlayer("blue", { name: "crew" }),
    makePlayer("yellow", { name: "crew" }),
    makePlayer("pink", { name: "crew" }),
    makePlayer("red", {
      name: "impostor",
      killCooldown: 0,
      sabotageCooldown: 0,
    }),
  ];
  const lobby = makeLobby(players, {
    state: "meetingCalled",
    type: "emergency",
    caller: "green",
    presentPlayers: Object.fromEntries(
      players.map((player) => [player.color, true])
    ),
    deadPlayer: null,
  });

  lobby.startMeeting();
  lobby.addVote("green", "skip");
  lobby.addVote("blue", "skip");
  lobby.addVote("yellow", "green");
  lobby.addVote("pink", "blue");
  lobby.addVote("red", "yellow");

  assert.equal(lobby.status.state, "voteResultAnnounced");
  assert.equal(lobby.status.votedOutPlayer, null);
  assert.equal(players.every((player) => player.status === "alive"), true);
  lobby.destroy();
});

test("impostors win as soon as they reach parity with crew", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], { state: "started", countDown: 0 });

  assert.deepEqual(lobby.killPlayer("green", "red"), [true]);
  assert.equal(lobby.status.state, "gameEnded");
  assert.equal(lobby.status.victors, "impostor");
  lobby.destroy();
});

test("mutual player scans start a private timed synchronization for both players", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const lobby = makeLobby([green, blue], { state: "started", countDown: 0 });

  assert.deepEqual(lobby.requestPlayerSync("green", "blue", "sync"), [true]);
  assert.equal(lobby.serializeForPlayer("green").playerSync.state, "waiting");
  assert.equal(lobby.serializeForPlayer("blue").playerSync.state, "incoming");

  assert.deepEqual(lobby.requestPlayerSync("blue", "green", "sync"), [true]);
  const greenSync = lobby.serializeForPlayer("green").playerSync;
  const blueSync = lobby.serializeForPlayer("blue").playerSync;
  assert.equal(greenSync.state, "active");
  assert.equal(blueSync.state, "active");
  assert.equal(greenSync.partnerColor, "blue");
  assert.equal(blueSync.partnerColor, "green");
  assert.equal("covertAction" in greenSync, false);

  assert.deepEqual(lobby.finishPlayerSync(greenSync.sessionId), [true]);
  assert.equal(green.syncTask.completed, true);
  assert.equal(blue.syncTask.completed, true);
  assert.equal(lobby.serializeForPlayer("green").playerSync.state, "completed");
  lobby.destroy();
});

test("agent synchronization is safe and exposes no elimination controls", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const yellow = makePlayer("yellow", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, yellow, red], {
    state: "started",
    countDown: 0,
  });

  assert.equal(lobby.requestPlayerSync("red", "green", "eliminate")[0], false);
  assert.deepEqual(lobby.requestPlayerSync("red", "green", "sync"), [true]);
  assert.equal(green.status, "alive");
  assert.deepEqual(lobby.requestPlayerSync("green", "red", "sync"), [true]);

  const targetView = lobby.serializeForPlayer("green").playerSync;
  const agentView = lobby.serializeForPlayer("red").playerSync;
  assert.equal(targetView.state, "active");
  assert.equal("canEliminate" in targetView, false);
  assert.equal("eliminationArmed" in targetView, false);
  assert.equal("canEliminate" in agentView, false);
  assert.equal("eliminationArmed" in agentView, false);
  assert.equal(green.status, "alive");

  assert.deepEqual(lobby.finishPlayerSync(targetView.sessionId), [true]);
  assert.equal(green.status, "alive");
  assert.equal(red.status, "alive");
  assert.equal(red.syncTask.completed, true);
  assert.equal(green.syncTask.completed, true);
  assert.equal(red.role.killCooldown, 0);
  lobby.destroy();
});

test("a meeting cancels synchronization before its delayed result", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "started",
    countDown: 0,
  });

  lobby.requestPlayerSync("red", "green", "sync");
  lobby.requestPlayerSync("green", "red", "sync");
  const sessionId = lobby.serializeForPlayer("green").playerSync.sessionId;

  lobby.startMeetingCall("emergency", "blue");
  assert.equal(lobby.status.state, "meetingCalled");
  assert.equal(lobby.finishPlayerSync(sessionId)[0], false);
  assert.equal(green.status, "alive");
  lobby.destroy();
});

test("a meeting cancels a pending elimination hold", async () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(lobby.beginSilentEliminationHold("red", "green"), [true]);
  lobby.startMeetingCall("emergency", "blue");
  assert.equal(lobby.status.state, "meetingCalled");
  await new Promise((resolve) => setTimeout(resolve, SILENT_KILL_HOLD_MS + 30));
  assert.equal(lobby.silentKillPlayer("green", "red")[0], false);
  assert.equal(green.status, "alive");
  lobby.destroy();
});

test("player snapshots hide other roles while admin snapshots reveal them", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 10,
    sabotageCooldown: 20,
  });
  const lobby = makeLobby([green, blue, red], { state: "started", countDown: 0 });

  const crewView = lobby.serializeForPlayer("green");
  assert.equal(crewView.players.green.role.name, "crew");
  assert.equal(crewView.players.red.role.name, "undecided");
  assert.equal(crewView.players.blue.role.name, "undecided");

  const adminView = lobby.serializeAdmin();
  assert.equal(adminView.players.red.role.name, "impostor");
  assert.equal(adminView.players.blue.role.name, "crew");
  lobby.destroy();
});

test("Russian and mixed Unicode nicknames are accepted", () => {
  assert.equal(playerNameValid("Агент Мария")[0], true);
  assert.equal(playerNameValid("Иван-150")[0], true);
  assert.equal(playerNameValid("Spy_Алекс")[0], true);
  assert.equal(playerNameValid("!!!")[0], false);
});

test("cycling tasks selects real task numbers outside the previous batch", () => {
  const player = makePlayer("green", { name: "crew" });
  player.tasks = [0, 1, 2].map((number) => ({ number }));
  const activities = Object.fromEntries(
    NFC_ACTIVITIES.map((name, index) => [
      name,
      { id: index + 1, name, room: `Room ${index + 1}` },
    ])
  );
  const originalRandom = Math.random;

  try {
    Math.random = () => 0;
    player.assignTasks(activities);
  } finally {
    Math.random = originalRandom;
  }

  assert.deepEqual(
    player.tasks.map((task) => task.number),
    [3, 4, 5]
  );
  assert.ok(player.tasks.every((task) => task.description.includes("Room")));
});

test("wiretap requires three unique physical checkpoints", () => {
  const player = makePlayer("green", { name: "crew" });
  player.tasks = [{
    name: "wiretap",
    number: 1,
    status: "available",
    completedCheckpoints: [],
  }];

  assert.equal(player.startTask(1, "wiretap"), false);
  assert.equal(player.startTask(1, "wiretap1"), true);
  assert.equal(player.finishTask(1, "wiretap2"), false);
  assert.equal(player.finishTask(1, "wiretap1"), true);
  assert.equal(player.tasks[0].status, "available");
  assert.deepEqual(player.tasks[0].completedCheckpoints, ["wiretap1"]);

  assert.equal(player.startTask(1, "wiretap1"), false);
  assert.equal(player.startTask(1, "wiretap2"), true);
  assert.equal(player.finishTask(1, "wiretap2"), true);
  assert.equal(player.tasks[0].status, "available");

  assert.equal(player.startTask(1, "wiretap3"), true);
  assert.equal(player.finishTask(1, "wiretap3"), true);
  assert.equal(player.tasks[0].status, "completed");
  assert.deepEqual(player.tasks[0].completedCheckpoints, [
    "wiretap1",
    "wiretap2",
    "wiretap3",
  ]);
});

test("standard venue names and task descriptions follow the selected language", () => {
  for (const location of BASE_LOCATIONS) {
    assert.equal(localizeLocationName(location.ru, "en"), location.en);
    assert.equal(localizeLocationName(location.en, "ru"), location.ru);
  }
  assert.equal(localizeLocationName("Custom room", "ru"), "Custom room");
  assert.equal(localizeLocationName("Своя комната", "en"), "Своя комната");

  const activities = Object.fromEntries(
    NFC_ACTIVITIES.map((name, index) => [
      name,
      {
        id: index + 1,
        name,
        room: index % 2 === 0 ? BASE_LOCATIONS[0].ru : BASE_LOCATIONS[0].en,
      },
    ])
  );

  for (const task of TASKS) {
    assert.match(task.makeDescription(activities), /Контрольная точка/);
    assert.match(task.makeDescriptionEn(activities), /Checkpoint/);
  }
});

test("venue setup normalizes rooms and rejects malformed imports", () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby([host], { state: "settingRooms", readyPlayers: {} });
  const activities = Object.fromEntries(
    NFC_ACTIVITIES.map((name, index) => [
      name,
      { id: 999, name: "untrusted", room: `  Room ${index + 1}  ` },
    ])
  );

  const malformed = structuredClone(activities);
  malformed.meeting.room = 150;
  assert.equal(lobby.setActivities(malformed)[0], false);
  assert.equal(lobby.status.state, "settingRooms");
  assert.equal(lobby.activities, null);

  assert.deepEqual(lobby.setActivities(activities), [true]);
  assert.equal(lobby.status.state, "inLobby");
  assert.deepEqual(lobby.activities.meeting, {
    id: 1,
    name: "meeting",
    room: "Room 1",
  });
  lobby.destroy();
});

test("every physical activity has one unique stable scan tag", () => {
  assert.deepEqual(Object.keys(NFC_ACTIVITY_TAGS), NFC_ACTIVITIES);
  assert.equal(
    new Set(Object.values(NFC_ACTIVITY_TAGS)).size,
    NFC_ACTIVITIES.length
  );
});

test("preflight checks accept known QR and NFC tags only", () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby(
    [host],
    { state: "inLobby", readyPlayers: {} },
    { scanMode: "hybrid" }
  );

  assert.equal(
    lobby.recordPreflightCheck(NFC_ACTIVITY_TAGS.wiretap1, "qr", host)[0],
    true
  );
  assert.equal(
    lobby.recordPreflightCheck("player:green", "nfc", host)[0],
    true
  );
  assert.equal(lobby.recordPreflightCheck("task:unknown", "qr", host)[0], false);
  assert.equal(
    lobby.recordPreflightCheck(NFC_ACTIVITY_TAGS.meeting, "camera", host)[0],
    false
  );

  const checks = lobby.serializeAdmin().preflightChecks;
  assert.equal(checks[NFC_ACTIVITY_TAGS.wiretap1].qr.playerColor, "green");
  assert.equal(checks["player:green"].nfc.playerName, host.name);
  assert.deepEqual(lobby.clearPreflightChecks(), [true]);
  assert.deepEqual(lobby.serializeAdmin().preflightChecks, {});
  lobby.destroy();
});

test("preflight rejects a scan method disabled for the lobby", () => {
  const host = makePlayer("green", { name: "undecided" });
  const qrLobby = makeLobby(
    [host],
    { state: "inLobby", readyPlayers: {} },
    { scanMode: "qr" }
  );
  const nfcLobby = makeLobby(
    [host],
    { state: "inLobby", readyPlayers: {} },
    { scanMode: "nfc" }
  );

  assert.equal(
    qrLobby.recordPreflightCheck(NFC_ACTIVITY_TAGS.meeting, "nfc", host)[0],
    false
  );
  assert.equal(
    nfcLobby.recordPreflightCheck(NFC_ACTIVITY_TAGS.meeting, "qr", host)[0],
    false
  );
  qrLobby.destroy();
  nfcLobby.destroy();
});

test("every venue point can be verified through both QR and NFC", () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby(
    [host],
    { state: "inLobby", readyPlayers: {} },
    { scanMode: "hybrid" }
  );

  for (const tag of Object.values(NFC_ACTIVITY_TAGS)) {
    assert.equal(lobby.recordPreflightCheck(tag, "qr", host)[0], true, tag);
    assert.equal(lobby.recordPreflightCheck(tag, "nfc", host)[0], true, tag);
  }

  const checks = lobby.serializeAdmin().preflightChecks;
  assert.equal(Object.keys(checks).length, NFC_ACTIVITIES.length);
  for (const tag of Object.values(NFC_ACTIVITY_TAGS)) {
    assert.equal(checks[tag].qr.playerColor, host.color, `${tag} QR`);
    assert.equal(checks[tag].nfc.playerColor, host.color, `${tag} NFC`);
  }
  lobby.destroy();
});

test("firewall sabotage requires an impostor and both matching terminals", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const yellow = makePlayer("yellow", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, yellow, red], {
    state: "started",
    countDown: 0,
  });

  assert.equal(lobby.launchSabotage("green", { kind: "firewallBreach" })[0], false);
  assert.deepEqual(lobby.launchSabotage("red", { kind: "firewallBreach" }), [true]);
  assert.ok(lobby.activeEffects.firewallBreach);

  assert.equal(typeof lobby.recordFirewallTerminalScan, "function");
  assert.deepEqual(lobby.recordFirewallTerminalScan("green", 0), [true]);
  assert.equal(lobby.activeEffects.firewallBreach.terminalScans.firewallbutton1.playerColor, "green");
  assert.equal(
    lobby.recordFirewallTerminalScan("green", 1)[0],
    false,
    "one player cannot activate both terminals"
  );

  lobby.activeEffects.firewallBreach.terminalScans.firewallbutton1.scannedAt =
    Date.now() - 5_001;
  assert.equal(
    lobby.recordFirewallTerminalScan("blue", 1)[0],
    false,
    "a second scan outside the five-second window must reset the pair"
  );
  assert.deepEqual(lobby.activeEffects.firewallBreach.terminalScans, {
    firewallbutton1: null,
    firewallbutton2: null,
  });

  assert.deepEqual(lobby.recordFirewallTerminalScan("green", 0), [true]);
  assert.deepEqual(lobby.recordFirewallTerminalScan("blue", 1), [true]);
  assert.equal(lobby.activeEffects.firewallBreach, null);
  lobby.destroy();
});

test("task progress rescales from completed work and unfinished tasks of living crew", () => {
  const crew = ["green", "blue", "yellow", "pink"].map((color) =>
    makePlayer(color, { name: "crew" })
  );
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([...crew, red], { state: "started", countDown: 0 });
  for (const player of crew) {
    player.tasks = [0, 1, 2].map((number) => ({
      name: `task-${number}`,
      number,
      status: "available",
    }));
  }
  crew[1].tasks[0].status = "completed";

  assert.equal(typeof lobby.recalculateTaskProgression, "function");
  lobby.recalculateTaskProgression();
  assert.equal(lobby.tasksToWin, 12);
  assert.ok(Math.abs(lobby.taskProgression.real - 100 / 12) < 0.001);

  assert.deepEqual(lobby.killPlayer("green", "red"), [true]);
  assert.equal(lobby.tasksToWin, 9);
  assert.ok(Math.abs(lobby.taskProgression.real - 100 / 9) < 0.001);

  crew[2].tasks[0].status = "completed";
  lobby.recalculateTaskProgression();
  assert.equal(lobby.tasksToWin, 9);
  assert.ok(Math.abs(lobby.taskProgression.real - 200 / 9) < 0.001);

  red.role.killCooldown = 0;
  assert.deepEqual(lobby.killPlayer("yellow", "red"), [true]);
  assert.equal(lobby.tasksToWin, 7);
  assert.ok(Math.abs(lobby.taskProgression.real - 200 / 7) < 0.001);

  for (const player of [crew[1], crew[3]]) {
    for (const task of player.tasks) task.status = "completed";
  }
  lobby.recalculateTaskProgression();
  assert.equal(lobby.taskProgression.real, 100);
  assert.equal(lobby.status.state, "gameEnded");
  assert.equal(lobby.status.victors, "crew");
  lobby.destroy();
});

test("virus sabotage cannot overlap and movement locks tasks on the server", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const yellow = makePlayer("yellow", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, yellow, red], {
    state: "started",
    countDown: 0,
  });

  assert.equal(lobby.launchSabotage("red", null)[0], false);
  assert.deepEqual(lobby.launchSabotage("red", { kind: "virusScan" }), [true]);

  red.role.sabotageCooldown = 0;
  assert.equal(lobby.launchSabotage("red", { kind: "firewallBreach" })[0], false);
  assert.deepEqual(lobby.applyVirusPenalty("green"), [true]);
  assert.equal(green.isTaskLocked(), true);
  assert.equal(lobby.applyVirusPenalty("green")[0], false);

  green.tasks = [
    { name: "test", number: 0, description: "Тест", status: "available" },
  ];
  assert.equal(green.startTask(0), false);
  lobby.destroy();
});

test("global sabotage pacing scales for a ten-player apartment game", () => {
  const expected = {
    easy: { cooldown: 150, firewallTime: 180 },
    normal: { cooldown: 135, firewallTime: 165 },
    hard: { cooldown: 120, firewallTime: 150 },
  };

  for (const [difficulty, timing] of Object.entries(expected)) {
    const green = makePlayer("green", { name: "crew" });
    const red = makePlayer("red", {
      name: "impostor",
      killCooldown: 0,
      sabotageCooldown: 0,
    });
    const lobby = makeLobby(
      [green, red],
      { state: "started", countDown: 0 },
      { difficulty }
    );

    assert.deepEqual(lobby.launchSabotage("red", { kind: "virusScan" }), [true]);
    assert.equal(red.role.sabotageCooldown, timing.cooldown);
    assert.deepEqual(lobby.adminClearSabotage(), [true]);

    red.role.sabotageCooldown = 0;
    assert.deepEqual(
      lobby.launchSabotage("red", { kind: "firewallBreach" }),
      [true]
    );
    assert.equal(red.role.sabotageCooldown, timing.cooldown);
    assert.equal(
      lobby.activeEffects.firewallBreach.countDown,
      timing.firewallTime
    );
    lobby.destroy();
  }
});

test("virus scan completion is server-timed and tracked per target", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(lobby.launchSabotage("red", { kind: "virusScan" }), [true]);
  assert.equal(lobby.serializeForPlayer("green").virusScan.state, "active");
  assert.equal(lobby.completeVirusScan("green")[0], false);

  lobby._virusScanScanUntil = Date.now() - 1;
  assert.deepEqual(lobby.completeVirusScan("green"), [true]);
  assert.equal(lobby.serializeForPlayer("green").virusScan.state, "inactive");
  assert.equal(lobby.serializeForPlayer("blue").virusScan.state, "active");
  assert.equal(green.isTaskLocked(), false);
  lobby.destroy();
});

test("abandoning a virus scan applies the penalty from the server deadline", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(lobby.launchSabotage("red", { kind: "virusScan" }), [true]);
  lobby._virusScanActiveUntil = Date.now() - 1;
  assert.equal(lobby.resolveVirusScanTimeout(), true);
  assert.equal(green.isTaskLocked(), true);
  assert.equal(blue.isTaskLocked(), true);
  assert.ok(green.taskLockedUntil >= Date.now() + VIRUS_SCAN_FAILED_PUNISH_SECS * 1000 - 50);
  assert.equal(lobby.serializeForPlayer("green").virusScan.state, "inactive");
  lobby.destroy();
});

test("pausing freezes virus deadlines and active task penalties", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(lobby.launchSabotage("red", { kind: "virusScan" }), [true]);
  green.lockTasks(10);
  const prepareUntil = lobby._virusScanPrepareUntil;
  const scanUntil = lobby._virusScanScanUntil;
  const activeUntil = lobby._virusScanActiveUntil;
  const taskLockedUntil = green.taskLockedUntil;

  assert.deepEqual(lobby.adminSetPaused(true), [true]);
  assert.equal(lobby.serializeForPlayer("green").virusScan.paused, true);
  assert.equal(lobby._virusScanTimer, null);
  lobby.pause.startedAt = Date.now() - 5_000;
  assert.deepEqual(lobby.adminSetPaused(false), [true]);

  assert.ok(lobby._virusScanPrepareUntil >= prepareUntil + 4_950);
  assert.ok(lobby._virusScanScanUntil >= scanUntil + 4_950);
  assert.ok(lobby._virusScanActiveUntil >= activeUntil + 4_950);
  assert.ok(green.taskLockedUntil >= taskLockedUntil + 4_950);
  assert.equal(lobby.serializeForPlayer("green").virusScan.paused, false);
  lobby.destroy();
});

test("virus sabotage is rejected when no operative is available", () => {
  const green = makePlayer("green", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  green.currentlyDoing = { activity: "task", number: 1 };
  const lobby = makeLobby([green, red], {
    state: "started",
    countDown: 0,
  });

  assert.equal(lobby.launchSabotage("red", { kind: "virusScan" })[0], false);
  assert.equal(red.role.sabotageCooldown, 0);
  lobby.destroy();
});

test("a meeting cancels virus deadlines without applying a late penalty", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(lobby.launchSabotage("red", { kind: "virusScan" }), [true]);
  lobby.startMeetingCall("emergency", "green");
  assert.equal(lobby._virusScanTimer, null);
  assert.equal(lobby.serializeForPlayer("green").virusScan.state, "inactive");
  assert.equal(lobby.resolveVirusScanTimeout(), false);
  assert.equal(green.isTaskLocked(), false);
  assert.equal(blue.isTaskLocked(), false);
  lobby.destroy();
});

test("a kill can be reported once and starts a body meeting", () => {
  const green = makePlayer("green", { name: "crew" });
  const blue = makePlayer("blue", { name: "crew" });
  const yellow = makePlayer("yellow", { name: "crew" });
  const red = makePlayer("red", {
    name: "impostor",
    killCooldown: 0,
    sabotageCooldown: 0,
  });
  const lobby = makeLobby([green, blue, yellow, red], {
    state: "started",
    countDown: 0,
  });

  assert.deepEqual(lobby.killPlayer("green", "red"), [true]);
  assert.equal(green.status, "dead");
  assert.deepEqual(lobby.reportDeadBody("blue", "green"), [true]);
  assert.equal(green.status, "foundDead");
  assert.equal(lobby.status.state, "meetingCalled");
  assert.equal(lobby.reportDeadBody("yellow", "green")[0], false);
  lobby.destroy();
});

test("the host can prepare and start an isolated fast test lobby", () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby([host], {
    state: "settingRooms",
    readyPlayers: {},
  });

  assert.deepEqual(lobby.adminPrepareTestLobby(3), [true]);
  assert.equal(lobby.testMode.enabled, true);
  assert.equal(lobby.status.state, "inLobby");
  assert.equal(Object.keys(lobby.players).length, 4);
  assert.equal(
    Object.values(lobby.players).filter((player) => player.isSimulated).length,
    3
  );
  assert.ok(lobby.activities.firewallbutton1);

  assert.deepEqual(lobby.adminStartTestGame(), [true]);
  assert.equal(lobby.status.state, "roleExplanation");
  assert.equal(lobby.status.countDown, TEST_MODE_TIMERS.roleDisplay);

  assert.deepEqual(lobby.adminAdvancePhase(), [true]);
  assert.equal(lobby.status.state, "started");
  assert.equal(lobby.status.countDown, TEST_MODE_TIMERS.meetingButton);

  const impostor = Object.values(lobby.players).find(
    (player) => player.role.name === "impostor"
  );
  assert.ok(impostor);
  assert.equal(impostor.role.killCooldown, TEST_MODE_TIMERS.killCooldown);
  assert.equal(impostor.role.sabotageCooldown, TEST_MODE_TIMERS.sabotageCooldown);

  assert.deepEqual(lobby.adminResetCooldowns(), [true]);
  assert.equal(impostor.role.killCooldown, 0);
  assert.deepEqual(lobby.adminLaunchSabotage("firewallBreach"), [true]);
  assert.equal(
    lobby.activeEffects.firewallBreach.countDown,
    TEST_MODE_TIMERS.firewall
  );
  assert.deepEqual(lobby.adminClearSabotage(), [true]);
  assert.equal(lobby.activeEffects.firewallBreach, null);
  assert.deepEqual(lobby.adminResetCooldowns(), [true]);
  assert.deepEqual(lobby.adminLaunchSabotage("hackPlayer"), [true]);
  assert.equal(lobby.activeEffects.hacked.countDown, TEST_MODE_TIMERS.hack);
  assert.deepEqual(lobby.adminClearSabotage(), [true]);
  lobby.destroy();
});

test("resetting a test match returns everyone alive and test bots stay removable", () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby([host], {
    state: "settingRooms",
    readyPlayers: {},
  });

  lobby.adminPrepareTestLobby(2);
  lobby.adminStartTestGame();
  lobby.adminAdvancePhase();
  const simulated = Object.values(lobby.players).find(
    (player) => player.isSimulated
  );
  simulated.status = "dead";

  assert.deepEqual(lobby.adminResetGame(), [true]);
  assert.equal(lobby.status.state, "inLobby");
  assert.ok(
    Object.values(lobby.players).every(
      (player) => player.status === "alive" && player.role.name === "undecided"
    )
  );
  assert.deepEqual(lobby.adminRemoveTestPlayers(), [true]);
  assert.equal(Object.keys(lobby.players).length, 1);
  assert.deepEqual(lobby.adminSetTestMode(false), [true]);
  assert.equal(lobby.testMode.enabled, false);
  lobby.destroy();
});

test("a host-only creator stays outside roles, readiness, meetings, and balance", () => {
  const host = makePlayer("green", { name: "undecided" });
  host.isHostOnly = true;
  const lobby = makeLobby([host], {
    state: "settingRooms",
    readyPlayers: {},
  });

  assert.deepEqual(lobby.adminPrepareTestLobby(3), [true]);
  assert.equal(Object.keys(lobby.players).length, 4);
  assert.equal(lobby.nParticipatingPlayers(), 3);
  assert.equal(lobby.status.readyPlayers[host.color], undefined);

  assert.deepEqual(lobby.adminStartTestGame(), [true]);
  assert.equal(host.role.name, "undecided");
  assert.deepEqual(host.tasks, []);
  assert.ok(
    lobby.participatingPlayers().every(
      (player) => player.role.name !== "undecided" && player.tasks.length > 0
    )
  );

  assert.deepEqual(lobby.adminSetPlayerStatus(host.color, "dead")[0], false);
  assert.deepEqual(lobby.adminSetPlayerRole(host.color, "crew")[0], false);

  assert.deepEqual(lobby.adminAdvancePhase(), [true]);
  const impostor = lobby
    .participatingPlayers()
    .find((player) => player.role.name === "impostor");
  assert.ok(impostor);
  impostor.role.killCooldown = 0;
  assert.equal(lobby.killPlayer(host.color, impostor.color)[0], false);

  assert.deepEqual(lobby.adminCallMeeting(), [true]);
  assert.deepEqual(lobby.adminAdvancePhase(), [true]);
  assert.equal(lobby.status.state, "meeting");
  assert.equal(lobby.status.nVoters, 3);
  assert.equal(lobby.status.votes[host.color], undefined);

  assert.deepEqual(lobby.adminResetGame(), [true]);
  assert.equal(lobby.status.readyPlayers[host.color], false);
  lobby.destroy();
});

test("a participating creator confirms readiness by starting the game", () => {
  const host = makePlayer("green", { name: "undecided" });
  const readyGuest = makePlayer("blue", { name: "undecided" });
  const waitingGuest = makePlayer("red", { name: "undecided" });
  const lobby = makeLobby([host, readyGuest, waitingGuest], {
    state: "inLobby",
    readyPlayers: { green: false, blue: true, red: false },
  });

  assert.equal(lobby.allParticipatingPlayersReadyExcept(host.color), false);
  lobby.status.readyPlayers[waitingGuest.color] = true;
  assert.equal(lobby.allParticipatingPlayersReadyExcept(host.color), true);
  assert.equal(lobby.allParticipatingPlayersReadyExcept(null), false);
  lobby.destroy();
});

test("role assignment avoids consecutive impostor streaks when alternatives exist", () => {
  const host = makePlayer("green", { name: "undecided" });
  const blue = makePlayer("blue", { name: "undecided" });
  const yellow = makePlayer("yellow", { name: "undecided" });
  const pink = makePlayer("pink", { name: "undecided" });
  const lobby = makeLobby([host, blue, yellow, pink], {
    state: "inLobby",
    readyPlayers: { green: true, blue: true, yellow: true, pink: true },
  });
  lobby.activities = Object.fromEntries(
    NFC_ACTIVITIES.map((name, index) => [
      name,
      { id: index + 1, name, room: `Room ${index + 1}` },
    ])
  );

  lobby.startGame();
  const firstImpostor = lobby
    .participatingPlayers()
    .find((player) => player.role.name === "impostor")?.color;
  assert.ok(firstImpostor);

  lobby.adminResetGame();
  lobby.startGame();
  const secondImpostor = lobby
    .participatingPlayers()
    .find((player) => player.role.name === "impostor")?.color;

  assert.ok(secondImpostor);
  assert.notEqual(secondImpostor, firstImpostor);
  assert.deepEqual(lobby.serializePersistence().lastImpostorColors, [
    secondImpostor,
  ]);
  lobby.destroy();
});

test("pausing a match blocks timed test actions and resumes without changing phase", () => {
  const host = makePlayer("green", { name: "undecided" });
  const lobby = makeLobby([host], {
    state: "settingRooms",
    readyPlayers: {},
  });

  lobby.adminPrepareTestLobby(2);
  lobby.adminStartTestGame();
  lobby.adminAdvancePhase();
  assert.equal(lobby.status.state, "started");

  assert.deepEqual(lobby.adminSetPaused(true), [true]);
  assert.equal(lobby.pause.active, true);
  assert.equal(lobby.adminAddTaskProgress()[0], false);
  assert.equal(lobby.adminCallMeeting()[0], false);
  assert.equal(lobby.adminLaunchSabotage("firewallBreach")[0], false);
  assert.equal(lobby.adminAdvancePhase()[0], false);

  const persisted = lobby.serializePersistence();
  assert.equal(persisted.pause.active, true);
  assert.ok(
    Object.values(persisted.players).every((player) => player.socketId == null)
  );

  assert.deepEqual(lobby.adminSetPaused(false), [true]);
  assert.equal(lobby.pause.active, false);
  assert.equal(lobby.status.state, "started");
  lobby.destroy();
});

test("host transfer is limited to a connected real player before the match", () => {
  const host = makePlayer("green", { name: "undecided" });
  const guest = makePlayer("blue", { name: "undecided" });
  host.isHostOnly = true;
  const lobby = makeLobby([host, guest], {
    state: "inLobby",
    readyPlayers: { green: true, blue: true },
  });

  assert.equal(typeof lobby.adminTransferHost, "function");
  assert.deepEqual(lobby.adminTransferHost("blue"), [true]);
  assert.equal(lobby.creator, guest.name);
  assert.equal(host.isHostOnly, false);
  assert.equal(guest.isHostOnly, true);
  assert.equal(lobby.status.readyPlayers.green, undefined);
  assert.equal(lobby.status.readyPlayers.blue, undefined);

  lobby.status.state = "started";
  assert.equal(lobby.adminTransferHost("green")[0], false);
  lobby.status.state = "inLobby";
  host.connection = "disconnected";
  assert.equal(lobby.adminTransferHost("green")[0], false);
  host.connection = "connected";
  host.isSimulated = true;
  assert.equal(lobby.adminTransferHost("green")[0], false);
  lobby.destroy();
});

test("the host can remove only disconnected non-creator players before start", () => {
  const host = makePlayer("green", { name: "undecided" });
  const guest = makePlayer("blue", { name: "undecided" });
  const lobby = makeLobby([host, guest], {
    state: "inLobby",
    readyPlayers: { green: true, blue: true },
  });

  assert.equal(lobby.adminRemoveDisconnectedPlayer("blue")[0], false);
  guest.connection = "disconnected";
  assert.deepEqual(lobby.adminRemoveDisconnectedPlayer("blue"), [true]);
  assert.equal(lobby.players.blue, undefined);
  assert.equal(lobby.status.readyPlayers.blue, undefined);

  host.connection = "disconnected";
  assert.equal(lobby.adminRemoveDisconnectedPlayer("green")[0], false);
  lobby.destroy();
});
