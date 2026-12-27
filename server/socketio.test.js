import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { io as createSocket } from "socket.io-client";
import {
  NFC_ACTIVITIES,
  SILENT_KILL_HOLD_MS,
  TEST_MODE_TIMERS,
  WIRETAP_CHECKPOINTS,
} from "./consts.js";

const port = 32000 + (process.pid % 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const adminSecret = "integration-secret";
const sockets = new Set();
let serverProcess;

function waitForEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);

    function onEvent(payload) {
      clearTimeout(timeout);
      resolve(payload);
    }

    socket.once(event, onEvent);
  });
}

function emitAck(socket, event, payload = undefined, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`Timed out waiting for ${event} acknowledgement`)),
      timeoutMs
    );
    const acknowledge = (result) => {
      clearTimeout(timeout);
      resolve(result);
    };

    if (payload === undefined) socket.emit(event, acknowledge);
    else socket.emit(event, payload, acknowledge);
  });
}

async function connectSocket(url = baseUrl) {
  const socket = createSocket(url, {
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
  });
  sockets.add(socket);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`Timed out connecting to ${url}`)),
      4000
    );
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("connect", onConnect);
      socket.off("connect_error", onError);
    };
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(new Error(`Could not connect to ${url}: ${error.message}`));
    };
    socket.once("connect", onConnect);
    socket.once("connect_error", onError);
  });
  return socket;
}

async function startServer(serverPort, overrides = {}) {
  const environment = { ...process.env, ...overrides, PORT: String(serverPort) };
  if (overrides.NODE_TEST_CONTEXT === null) {
    delete environment.NODE_TEST_CONTEXT;
  }
  const child = spawn(process.execPath, ["server/index.js"], {
    cwd: process.cwd(),
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.testOutput = () => output;

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`Server did not start. Output:\n${output}`)),
      5000
    );
    const collect = (chunk) => {
      output += chunk.toString();
      if (output.includes(`Listening on http://localhost:${serverPort}`)) {
        clearTimeout(timeout);
        resolve();
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with ${code}. Output:\n${output}`));
    });
  });

  return child;
}

async function stopServer(child) {
  if (child == null || child.exitCode != null) return;
  await new Promise((resolve) => {
    const forceTimer = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.once("exit", () => {
      clearTimeout(forceTimer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function createLobby(socket, name, hostParticipates = true, scanMode = "qr") {
  const joined = waitForEvent(socket, "joinedLobby");
  const acknowledged = emitAck(socket, "createLobby", {
    name,
    hostParticipates,
    scanMode,
    secret: adminSecret,
  });
  const [session, result] = await Promise.all([joined, acknowledged]);
  assert.equal(result.success, true);
  return session;
}

async function joinLobby(socket, name, lobbyId) {
  const joined = waitForEvent(socket, "joinedLobby");
  socket.emit("joinLobby", { name, lobbyId });
  return joined;
}

test.before(async () => {
  serverProcess = await startServer(port, {
      NODE_ENV: "test",
      DEV_MODE: "true",
      MIN_PLAYERS: "2",
      ADMIN_SECRET: adminSecret,
      ALLOWED_ORIGINS: baseUrl,
  });
});

test.after(async () => {
  for (const socket of sockets) socket.disconnect();
  await stopServer(serverProcess);
});

test("only one secret-authorized lobby exists and its host can be transferred or delete it", async () => {
  const isolatedPort = port + 2000;
  const isolatedUrl = `http://127.0.0.1:${isolatedPort}`;
  const isolatedServer = await startServer(isolatedPort, {
    NODE_ENV: "test",
    DEV_MODE: "true",
    MIN_PLAYERS: "2",
    ADMIN_SECRET: adminSecret,
    ALLOWED_ORIGINS: isolatedUrl,
  });
  const isolatedSockets = [];

  try {
    const unauthorized = await connectSocket(isolatedUrl);
    isolatedSockets.push(unauthorized);
    const deniedEvent = Promise.race([
      waitForEvent(unauthorized, "error").then((payload) => ({
        type: "error",
        payload,
      })),
      waitForEvent(unauthorized, "joinedLobby").then((payload) => ({
        type: "joinedLobby",
        payload,
      })),
    ]);
    unauthorized.emit("createLobby", {
      name: "Unauthorized",
      secret: "wrong",
    });
    assert.equal((await deniedEvent).type, "error");

    const host = await connectSocket(isolatedUrl);
    isolatedSockets.push(host);
    const hostSession = await createLobby(host, "Primary Host", false);

    const rival = await connectSocket(isolatedUrl);
    isolatedSockets.push(rival);
    const rivalResult = await emitAck(rival, "createLobby", {
      name: "Second Host",
      secret: adminSecret,
    });
    assert.equal(rivalResult.success, false);

    const guest = await connectSocket(isolatedUrl);
    isolatedSockets.push(guest);
    const guestSession = await joinLobby(
      guest,
      "Next Host",
      hostSession.lobby.id
    );
    const disabledScanAction = await emitAck(guest, "gameAction", {
      action: "playerReady",
      scanMethod: "nfc",
    });
    assert.equal(disabledScanAction.success, false);
    assert.equal(disabledScanAction.code, "SCAN_METHOD_DISABLED");
    assert.equal(
      (
        await emitAck(guest, "adminAction", {
          lobbyId: hostSession.lobby.id,
          action: "transferHost",
          color: guestSession.color,
        })
      ).success,
      false
    );

    assert.equal(
      (
        await emitAck(host, "hostAuthenticate", {
          gameInfo: {
            playerId: hostSession.id,
            lobbyId: hostSession.lobby.id,
            color: hostSession.color,
          },
        })
      ).success,
      true
    );
    const oldHostPanel = await connectSocket(isolatedUrl);
    isolatedSockets.push(oldHostPanel);
    assert.equal(
      (
        await emitAck(oldHostPanel, "hostAuthenticate", {
          gameInfo: {
            playerId: hostSession.id,
            lobbyId: hostSession.lobby.id,
            color: hostSession.color,
          },
        })
      ).success,
      true
    );
    let oldHostSnapshotCount = 0;
    oldHostPanel.on("adminSnapshot", () => {
      oldHostSnapshotCount += 1;
    });
    const transferred = await emitAck(host, "adminAction", {
      lobbyId: hostSession.lobby.id,
      action: "transferHost",
      color: guestSession.color,
    });
    assert.equal(transferred.success, true);
    assert.deepEqual(transferred.lobbies, []);
    assert.equal((await emitAck(host, "adminRefresh")).success, false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(oldHostSnapshotCount, 0);

    const nextHostAuthentication = await emitAck(guest, "hostAuthenticate", {
      gameInfo: {
        playerId: guestSession.id,
        lobbyId: guestSession.lobby.id,
        color: guestSession.color,
      },
    });
    assert.equal(nextHostAuthentication.success, true);
    assert.equal(nextHostAuthentication.lobbies[0].creator, "Next Host");
    const refreshedHostPanel = await connectSocket(isolatedUrl);
    isolatedSockets.push(refreshedHostPanel);
    assert.equal(
      (
        await emitAck(refreshedHostPanel, "hostAuthenticate", {
          gameInfo: {
            playerId: guestSession.id,
            lobbyId: guestSession.lobby.id,
            color: guestSession.color,
          },
        })
      ).success,
      true
    );
    const hostDeleted = waitForEvent(host, "lobbyDeleted");
    const guestDeleted = waitForEvent(guest, "lobbyDeleted");
    const refreshedPanelDeleted = waitForEvent(refreshedHostPanel, "lobbyDeleted");
    const deleted = await emitAck(guest, "adminAction", {
      lobbyId: guestSession.lobby.id,
      action: "deleteLobby",
    });
    assert.equal(deleted.success, true);
    assert.deepEqual(deleted.lobbies, []);
    assert.equal((await hostDeleted).lobbyId, guestSession.lobby.id);
    assert.equal((await guestDeleted).lobbyId, guestSession.lobby.id);
    assert.equal((await refreshedPanelDeleted).lobbyId, guestSession.lobby.id);

    const deletedSessionAction = await emitAck(host, "gameAction", {
      action: "playerReady",
    });
    assert.equal(deletedSessionAction.success, false);
    assert.equal(deletedSessionAction.code, "STALE_SESSION");

    const reconnectResult = waitForEvent(host, "reconnected");
    host.emit("reconnect", {
      playerId: hostSession.id,
      lobbyId: hostSession.lobby.id,
      color: hostSession.color,
    });
    assert.equal((await reconnectResult).success, false);
  } finally {
    for (const socket of isolatedSockets) socket.disconnect();
    await stopServer(isolatedServer);
  }
});

test("a lobby stays active when durable deletion cannot be written", async () => {
  const isolatedPort = port + 3000;
  const isolatedUrl = `http://127.0.0.1:${isolatedPort}`;
  const isolatedServer = await startServer(isolatedPort, {
    NODE_ENV: "production",
    NODE_TEST_CONTEXT: null,
    ADMIN_SECRET: adminSecret,
    ALLOWED_ORIGINS: isolatedUrl,
    LOBBY_STATE_FILE: "/dev/null/lobbies.json",
  });
  const isolatedSockets = [];

  try {
    const host = await connectSocket(isolatedUrl);
    isolatedSockets.push(host);
    const hostSession = await createLobby(host, "Durable Host", false);
    assert.equal(
      (
        await emitAck(host, "hostAuthenticate", {
          gameInfo: {
            playerId: hostSession.id,
            lobbyId: hostSession.lobby.id,
            color: hostSession.color,
          },
        })
      ).success,
      true
    );

    const deletion = await emitAck(host, "adminAction", {
      lobbyId: hostSession.lobby.id,
      action: "deleteLobby",
    });
    assert.equal(deletion.success, false);
    assert.equal((await emitAck(host, "adminRefresh")).lobbies.length, 1);
  } finally {
    for (const socket of isolatedSockets) socket.disconnect();
    await stopServer(isolatedServer);
  }
});

test("production HTTP routes and full Socket.IO session flow stay operational", async () => {
  const appRoutes = [
    "/",
    "/join/",
    "/setuprooms/",
    "/lobby/",
    "/role/",
    "/game/",
    "/scan?tag=task:value.with.dot",
    "/sync/",
    "/dontmove/",
    "/meetingbutton/",
    "/meetingcall/",
    "/awaitMeeting/",
    "/vote/",
    "/voteover/",
    "/killed/",
    "/dead/",
    "/gameover/",
    "/admin/",
    "/adminlinks/",
    "/testNfc/",
    "/minigame/",
    ...Array.from({ length: 10 }, (_, index) => `/minigame/${index}/`),
    "/minigame/secret/",
    "/minigamedone/",
  ];

  for (const route of appRoutes) {
    const response = await fetch(`${baseUrl}${route}`);
    assert.equal(response.status, 200, route);
    assert.match(await response.text(), /Протокол 150|Protocol 150/);
  }

  const socketEndpoint = `${baseUrl}/socket.io/?EIO=4&transport=polling`;
  const allowedCors = await fetch(socketEndpoint, {
    method: "OPTIONS",
    headers: { Origin: baseUrl, "Access-Control-Request-Method": "GET" },
  });
  assert.equal(allowedCors.headers.get("access-control-allow-origin"), baseUrl);
  const deniedCors = await fetch(socketEndpoint, {
    method: "OPTIONS",
    headers: {
      Origin: "https://untrusted.example",
      "Access-Control-Request-Method": "GET",
    },
  });
  assert.equal(deniedCors.headers.get("access-control-allow-origin"), null);

  const malformed = await connectSocket();
  const malformedError = waitForEvent(malformed, "error");
  malformed.emit("createLobby");
  assert.equal((await malformedError).error, "Введите ник.");
  const nullPayloadError = waitForEvent(malformed, "error");
  malformed.emit("createLobby", null);
  assert.equal((await nullPayloadError).error, "Введите ник.");
  malformed.emit("startGame", { unexpected: true });

  const host = await connectSocket();
  const hostSession = await createLobby(host, "Host Tester", true, "hybrid");
  assert.equal(hostSession.lobby.scanMode, "hybrid");
  const guest = await connectSocket();
  const guestSession = await joinLobby(guest, "Guest Тест", hostSession.lobby.id);

  const guestSetup = await emitAck(guest, "setActivities", { activities: {} });
  assert.equal(guestSetup.success, false);
  assert.equal(guestSetup.message, "Только ведущий может настраивать площадку.");

  const invalidActivities = Object.fromEntries(
    NFC_ACTIVITIES.map((name) => [name, { room: `Room ${name}` }])
  );
  invalidActivities.meeting.room = 150;
  const invalidSetup = await emitAck(host, "setActivities", {
    activities: invalidActivities,
  });
  assert.equal(invalidSetup.success, false);
  assert.match(invalidSetup.message, /Локация для meeting/);

  const activities = Object.fromEntries(
    NFC_ACTIVITIES.map((name, index) => [name, { room: `Room ${index + 1}` }])
  );
  assert.deepEqual(
    await emitAck(host, "setActivities", { activities }),
    { success: true }
  );

  const earlyStart = await emitAck(host, "startGame");
  assert.equal(earlyStart.success, false);
  assert.equal(
    earlyStart.message,
    "Перед стартом все игроки должны подтвердить готовность."
  );

  assert.equal(
    (await emitAck(guest, "gameAction", { action: "playerReady" })).success,
    true
  );

  const deniedHostPanel = await emitAck(guest, "hostAuthenticate", {
    gameInfo: {
      playerId: guestSession.id,
      lobbyId: guestSession.lobby.id,
      color: guestSession.color,
    },
  });
  assert.equal(deniedHostPanel.success, false);

  const hostAuthentication = await emitAck(host, "hostAuthenticate", {
    gameInfo: {
      playerId: hostSession.id,
      lobbyId: hostSession.lobby.id,
      color: hostSession.color,
    },
  });
  assert.equal(hostAuthentication.success, true);

  const preflight = await emitAck(guest, "preflightCheck", {
    tag: "task:wiretap1",
    method: "qr",
  });
  assert.equal(preflight.success, true);
  assert.equal(
    (await emitAck(host, "adminRefresh")).lobbies[0].preflightChecks[
      "task:wiretap1"
    ].qr.playerName,
    "Guest Тест"
  );
  assert.equal(
    (
      await emitAck(guest, "preflightCheck", {
        tag: "task:unknown",
        method: "qr",
      })
    ).success,
    false
  );
  assert.equal(
    (
      await emitAck(host, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "clearPreflightChecks",
      })
    ).success,
    true
  );

  let mainSessionWasReplaced = false;
  guest.once("sessionReplaced", () => {
    mainSessionWasReplaced = true;
  });
  const scanSocket = await connectSocket();
  const scanReconnected = waitForEvent(scanSocket, "reconnected");
  scanSocket.emit("reconnect", {
    playerId: guestSession.id,
    lobbyId: guestSession.lobby.id,
    color: guestSession.color,
    purpose: "scan",
  });
  assert.equal((await scanReconnected).success, true);
  assert.equal(
    (
      await emitAck(scanSocket, "preflightCheck", {
        tag: "meeting",
        method: "nfc",
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(scanSocket, "gameAction", {
        action: "cancelSilentEliminationHold",
      })
    ).success,
    true,
    "the auxiliary tab must be able to perform an action used by the scan flow"
  );
  const repeatedReadyFromAuxiliary = await emitAck(scanSocket, "gameAction", {
    action: "playerReady",
  });
  assert.equal(repeatedReadyFromAuxiliary.success, false);
  assert.equal(repeatedReadyFromAuxiliary.code, "ACTION_REJECTED");
  assert.equal(repeatedReadyFromAuxiliary.message, "Игрок уже готов");
  assert.equal(
    (
      await emitAck(guest, "preflightCheck", {
        tag: "meeting",
        method: "qr",
      })
    ).success,
    true,
    "opening a QR/NFC scan tab must not replace the player's main session"
  );
  assert.equal(mainSessionWasReplaced, false);
  scanSocket.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(
    (await emitAck(host, "adminRefresh")).lobbies[0].players[
      guestSession.color
    ].connection,
    "connected",
    "closing the QR/NFC tab must not disconnect the main player tab"
  );

  const reloadedScanSocket = await connectSocket();
  const reloadedScanReconnected = waitForEvent(
    reloadedScanSocket,
    "reconnected"
  );
  reloadedScanSocket.emit("reconnect", {
    playerId: guestSession.id,
    lobbyId: guestSession.lobby.id,
    color: guestSession.color,
    purpose: "scan",
  });
  assert.equal((await reloadedScanReconnected).success, true);
  assert.equal(
    (
      await emitAck(reloadedScanSocket, "preflightCheck", {
        tag: "meeting",
        method: "qr",
      })
    ).success,
    true,
    "a reloaded QR/NFC tab must reconnect as an auxiliary session"
  );
  assert.equal(
    (
      await emitAck(guest, "preflightCheck", {
        tag: "meeting",
        method: "qr",
      })
    ).success,
    true
  );
  assert.equal(mainSessionWasReplaced, false);
  reloadedScanSocket.disconnect();

  assert.equal(
    (
      await emitAck(host, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "setTestMode",
        enabled: true,
      })
    ).success,
    true
  );

  assert.equal((await emitAck(host, "startGame")).success, true);
  const adminSnapshot = await emitAck(host, "adminRefresh");
  assert.equal(adminSnapshot.success, true);
  assert.ok(
    Object.values(adminSnapshot.lobbies[0].players).every(
      (player) => player.role.name !== "undecided"
    )
  );

  assert.equal(
    (
      await emitAck(host, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "advancePhase",
      })
    ).success,
    true
  );

  const playersByColor = adminSnapshot.lobbies[0].players;
  const impostor = Object.values(playersByColor).find(
    (player) => player.role.name === "impostor"
  );
  const operative = Object.values(playersByColor).find(
    (player) => player.role.name === "crew"
  );
  assert.ok(impostor);
  assert.ok(operative);

  const socketByColor = {
    [hostSession.color]: host,
    [guestSession.color]: guest,
  };
  const impostorSocket = socketByColor[impostor.color];
  const operativeSocket = socketByColor[operative.color];
  assert.ok(impostorSocket);
  assert.ok(operativeSocket);

  const taskBeforeSync = operative.tasks[0];
  const taskBeforeSyncTag = taskBeforeSync.number === 1 ? "wiretap1" : undefined;
  assert.equal(
    (
      await emitAck(operativeSocket, "gameAction", {
        action: "startTask",
        taskNumber: taskBeforeSync.number,
        ...(taskBeforeSyncTag ? { taskTag: taskBeforeSyncTag } : {}),
      })
    ).success,
    true,
    "tasks must be available before player synchronization"
  );
  assert.equal(
    (
      await emitAck(operativeSocket, "gameAction", {
        action: "clearCurrentActivity",
      })
    ).success,
    true
  );

  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "requestPlayerSync",
        targetColor: operative.color,
        mode: "sync",
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(operativeSocket, "gameAction", {
        action: "requestPlayerSync",
        targetColor: impostor.color,
        mode: "sync",
      })
    ).success,
    true
  );
  await new Promise((resolve) => setTimeout(resolve, 3300));

  assert.equal(
    (
      await emitAck(host, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "resetCooldowns",
      })
    ).success,
    true
  );

  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "beginSilentEliminationHold",
        targetColor: operative.color,
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "cancelSilentEliminationHold",
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "silentKillPlayer",
        targetColor: operative.color,
      })
    ).success,
    false
  );
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "beginSilentEliminationHold",
        targetColor: operative.color,
      })
    ).success,
    true
  );

  const progressionBeforeFakeTask = (
    await emitAck(host, "adminRefresh")
  ).lobbies[0].taskProgression.real;
  const fakeTaskNumber = impostor.tasks[0].number;
  const fakeTaskTag = fakeTaskNumber === 1 ? "wiretap1" : undefined;
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "startTask",
        taskNumber: fakeTaskNumber,
        ...(fakeTaskTag ? { taskTag: fakeTaskTag } : {}),
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "taskCompleted",
        taskNumber: fakeTaskNumber,
        ...(fakeTaskTag ? { taskTag: fakeTaskTag } : {}),
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "silentKillPlayer",
        targetColor: operative.color,
      })
    ).success,
    false
  );
  assert.equal(
    (await emitAck(host, "adminRefresh")).lobbies[0].taskProgression.real,
    progressionBeforeFakeTask
  );

  const operativeTaskNumber = operative.tasks[0].number;
  const operativeTaskTags =
    operativeTaskNumber === 1
      ? ["wiretap1", "wiretap2", "wiretap3"]
      : [undefined];

  for (const taskTag of operativeTaskTags) {
    assert.equal(
      (
        await emitAck(operativeSocket, "gameAction", {
          action: "startTask",
          taskNumber: operativeTaskNumber,
          ...(taskTag ? { taskTag } : {}),
        })
      ).success,
      true
    );
    const completion = await emitAck(operativeSocket, "gameAction", {
      action: "taskCompleted",
      taskNumber: operativeTaskNumber,
      ...(taskTag ? { taskTag } : {}),
    });
    assert.equal(completion.success, true);
  }
  assert.ok(
    (await emitAck(host, "adminRefresh")).lobbies[0].taskProgression.real >
      progressionBeforeFakeTask
  );

  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "beginSilentEliminationHold",
        targetColor: operative.color,
      })
    ).success,
    true
  );

  assert.equal(
    (
      await emitAck(host, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "setPaused",
        active: true,
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(host, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "setPaused",
        active: false,
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(impostorSocket, "gameAction", {
        action: "silentKillPlayer",
        targetColor: operative.color,
      })
    ).success,
    false
  );

  const replacement = await connectSocket();
  const replaced = waitForEvent(guest, "sessionReplaced");
  const reconnected = waitForEvent(replacement, "reconnected");
  replacement.emit("reconnect", {
    playerId: guestSession.id,
    lobbyId: guestSession.lobby.id,
    color: guestSession.color,
  });
  assert.equal((await reconnected).success, true);
  await replaced;

  const staleAction = await emitAck(guest, "gameAction", {
    action: "callMeeting",
  });
  assert.equal(staleAction.success, false);
  assert.equal(staleAction.code, "STALE_SESSION");

  replacement.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const stillStaleAfterReplacementDisconnect = await emitAck(
    guest,
    "gameAction",
    { action: "callMeeting" }
  );
  assert.equal(stillStaleAfterReplacementDisconnect.success, false);
  assert.equal(stillStaleAfterReplacementDisconnect.code, "STALE_SESSION");

  const restored = await connectSocket();
  const restoredEvent = waitForEvent(restored, "reconnected");
  restored.emit("reconnect", {
    playerId: guestSession.id,
    lobbyId: guestSession.lobby.id,
    color: guestSession.color,
  });
  assert.equal((await restoredEvent).success, true);

  const globalAdmin = await connectSocket();
  assert.equal(
    (await emitAck(globalAdmin, "adminAuthenticate", { secret: "wrong" }))
      .success,
    false
  );
  assert.equal(
    (
      await emitAck(globalAdmin, "adminAuthenticate", {
        secret: adminSecret,
      })
    ).success,
    true
  );

  const restartResult = await emitAck(globalAdmin, "restartLobby");
  assert.equal(restartResult.success, false);
  assert.equal((await emitAck(globalAdmin, "adminRefresh")).success, true);
  assert.equal(
    (
      await emitAck(globalAdmin, "adminAction", {
        lobbyId: hostSession.lobby.id,
        action: "deleteLobby",
      })
    ).success,
    true
  );
});

test("a dedicated host can run a complete five-player operation", async () => {
  const host = await connectSocket();
  const hostSession = await createLobby(host, "Mission Control", false);
  const actors = [];

  for (const name of ["Алекс", "Morgan", "Рин", "Taylor", "Саша"]) {
    const socket = await connectSocket();
    const session = await joinLobby(socket, name, hostSession.lobby.id);
    actors.push({ socket, session });
  }

  assert.equal(
    (
      await emitAck(host, "hostAuthenticate", {
        gameInfo: {
          playerId: hostSession.id,
          lobbyId: hostSession.lobby.id,
          color: hostSession.color,
        },
      })
    ).success,
    true
  );

  const adminAction = (action, details = {}) =>
    emitAck(host, "adminAction", {
      lobbyId: hostSession.lobby.id,
      action,
      ...details,
    });
  const currentLobby = async () => {
    const snapshot = await emitAck(host, "adminRefresh");
    assert.equal(snapshot.success, true);
    assert.equal(snapshot.lobbies.length, 1);
    return snapshot.lobbies[0];
  };
  const activities = Object.fromEntries(
    NFC_ACTIVITIES.map((name, index) => [
      name,
      { room: `Simulation point ${index + 1}` },
    ])
  );

  assert.deepEqual(
    await emitAck(host, "setActivities", { activities }),
    { success: true }
  );
  assert.equal(
    (await adminAction("setTestMode", { enabled: true })).success,
    true
  );

  for (const { socket } of actors) {
    assert.equal(
      (await emitAck(socket, "gameAction", { action: "playerReady" })).success,
      true
    );
  }

  assert.equal((await emitAck(host, "startGame")).success, true);
  assert.equal((await adminAction("advancePhase")).success, true);

  let lobby = await currentLobby();
  const hostPlayer = lobby.players[hostSession.color];
  const participants = Object.values(lobby.players).filter(
    (player) => !player.isHostOnly
  );
  const agents = participants.filter(
    (player) => player.role.name === "impostor"
  );
  const operatives = participants.filter(
    (player) => player.role.name === "crew"
  );
  const socketByColor = Object.fromEntries(
    actors.map(({ socket, session }) => [session.color, socket])
  );
  const sessionByColor = Object.fromEntries(
    actors.map(({ session }) => [session.color, session])
  );
  const connectAuxiliaryPlayer = async (color) => {
    const session = sessionByColor[color];
    const auxiliary = await connectSocket();
    const reconnected = waitForEvent(auxiliary, "reconnected");
    auxiliary.emit("reconnect", {
      playerId: session.id,
      lobbyId: session.lobby.id,
      color,
      purpose: "scan",
    });
    assert.equal((await reconnected).success, true);
    return auxiliary;
  };

  assert.equal(hostPlayer.isHostOnly, true);
  assert.equal(hostPlayer.role.name, "undecided");
  assert.equal(hostPlayer.tasks.length, 0);
  assert.equal(agents.length, 1);
  assert.equal(operatives.length, 4);

  const agent = agents[0];
  const agentSocket = socketByColor[agent.color];
  const agentScanSocket = await connectAuxiliaryPlayer(agent.color);
  const synchronizedOperative = operatives[0];
  const synchronizedSocket = socketByColor[synchronizedOperative.color];

  const roleSwitchOperative = operatives.at(-1);
  const roleSwitchSocket = socketByColor[roleSwitchOperative.color];
  let roleUpdate = waitForEvent(roleSwitchSocket, "lobbyUpdate");
  roleSwitchSocket.emit("devSetPlayerRole", { role: "impostor" });
  await roleUpdate;
  assert.equal(
    (await currentLobby()).players[roleSwitchOperative.color].role.name,
    "impostor"
  );
  roleUpdate = waitForEvent(roleSwitchSocket, "lobbyUpdate");
  roleSwitchSocket.emit("devSetPlayerRole", { role: "crew" });
  await roleUpdate;
  lobby = await currentLobby();
  assert.equal(lobby.players[roleSwitchOperative.color].role.name, "crew");
  const roleSwitchPartner = operatives.at(-2);
  const roleSwitchPartnerSocket = socketByColor[roleSwitchPartner.color];
  assert.equal(
    (
      await emitAck(roleSwitchSocket, "gameAction", {
        action: "requestPlayerSync",
        targetColor: roleSwitchPartner.color,
        mode: "sync",
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(roleSwitchPartnerSocket, "gameAction", {
        action: "requestPlayerSync",
        targetColor: roleSwitchOperative.color,
        mode: "sync",
      })
    ).success,
    true
  );
  await new Promise((resolve) =>
    setTimeout(resolve, TEST_MODE_TIMERS.playerSyncDurationMs + 250)
  );
  lobby = await currentLobby();
  assert.equal(lobby.players[roleSwitchOperative.color].syncTask.completed, true);
  assert.equal(lobby.players[roleSwitchPartner.color].syncTask.completed, true);
  const roleSwitchTask = lobby.players[roleSwitchOperative.color].tasks[0];
  const roleSwitchTaskDetails = {
    taskNumber: roleSwitchTask.number,
    ...(roleSwitchTask.number === 1 ? { taskTag: "wiretap1" } : {}),
  };
  assert.equal(
    (
      await emitAck(roleSwitchSocket, "gameAction", {
        action: "startTask",
        ...roleSwitchTaskDetails,
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(roleSwitchSocket, "gameAction", {
        action: "clearCurrentActivity",
      })
    ).success,
    true
  );

  assert.equal(
    (
      await emitAck(agentSocket, "gameAction", {
        action: "requestPlayerSync",
        targetColor: synchronizedOperative.color,
        mode: "sync",
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(synchronizedSocket, "gameAction", {
        action: "requestPlayerSync",
        targetColor: agent.color,
        mode: "sync",
      })
    ).success,
    true
  );
  await new Promise((resolve) =>
    setTimeout(resolve, TEST_MODE_TIMERS.playerSyncDurationMs + 250)
  );

  lobby = await currentLobby();
  assert.equal(lobby.players[agent.color].status, "alive");
  assert.equal(lobby.players[synchronizedOperative.color].status, "alive");
  assert.equal(lobby.players[agent.color].syncTask.completed, true);
  assert.equal(
    lobby.players[synchronizedOperative.color].syncTask.completed,
    true
  );

  const completeFirstTask = async (socket, player) => {
    const task = player.tasks[0];
    let tags = [undefined];
    if (task.name === "wiretap") {
      tags = player.role.name === "impostor"
        ? [WIRETAP_CHECKPOINTS[0]]
        : WIRETAP_CHECKPOINTS;
    }
    for (const taskTag of tags) {
      const details = {
        taskNumber: task.number,
        ...(taskTag ? { taskTag } : {}),
      };
      assert.equal(
        (
          await emitAck(socket, "gameAction", {
            action: "startTask",
            ...details,
          })
        ).success,
        true
      );
      assert.equal(
        (
          await emitAck(socket, "gameAction", {
            action: "taskCompleted",
            ...details,
          })
        ).success,
        true
      );
    }
  };

  const progressBeforeTask = lobby.taskProgression.real;
  await completeFirstTask(synchronizedSocket, synchronizedOperative);
  lobby = await currentLobby();
  assert.ok(lobby.taskProgression.real > progressBeforeTask);

  const progressBeforeFakeTask = lobby.taskProgression.real;
  await completeFirstTask(agentSocket, agent);
  lobby = await currentLobby();
  assert.equal(lobby.players[agent.color].tasks[0].status, "completed");
  assert.equal(lobby.taskProgression.real, progressBeforeFakeTask);

  assert.equal(
    (
      await emitAck(agentSocket, "gameAction", {
        action: "toggleAgentTask",
        taskNumber: agent.tasks[0].number,
      })
    ).success,
    true
  );
  lobby = await currentLobby();
  assert.equal(lobby.players[agent.color].tasks[0].status, "available");
  assert.equal(lobby.taskProgression.real, progressBeforeFakeTask);

  assert.equal(
    (
      await emitAck(agentSocket, "gameAction", {
        action: "toggleAgentTask",
        taskNumber: agent.tasks[0].number,
      })
    ).success,
    true
  );
  lobby = await currentLobby();
  assert.equal(lobby.players[agent.color].tasks[0].status, "completed");
  assert.equal(lobby.taskProgression.real, progressBeforeFakeTask);

  assert.equal((await adminAction("resetCooldowns")).success, true);
  const interruptedTask = lobby.players[synchronizedOperative.color].tasks.find(
    (task) => task.status !== "completed"
  );
  assert.ok(interruptedTask);
  const interruptedTaskDetails = {
    taskNumber: interruptedTask.number,
    ...(interruptedTask.number === 1 ? { taskTag: "wiretap1" } : {}),
  };
  const interruptedTaskStart = await emitAck(
    synchronizedSocket,
    "gameAction",
    {
      action: "startTask",
      ...interruptedTaskDetails,
    }
  );
  assert.equal(
    interruptedTaskStart.success,
    true,
    interruptedTaskStart.message
  );
  assert.equal(
    (
      await emitAck(agentScanSocket, "gameAction", {
        action: "launchSabotage",
        sabotage: {
          kind: "hackPlayer",
          target: synchronizedOperative.color,
        },
      })
    ).success,
    true
  );
  lobby = await currentLobby();
  assert.deepEqual(lobby.activeEffects.hacked.affectedPlayers, [
    synchronizedOperative.color,
  ]);
  const hackedAction = await emitAck(synchronizedSocket, "gameAction", {
    action: "taskCompleted",
    ...interruptedTaskDetails,
  });
  assert.equal(hackedAction.success, false);
  assert.equal(hackedAction.code, "PLAYER_HACKED");
  synchronizedSocket.disconnect();

  const synchronizedSession = sessionByColor[synchronizedOperative.color];
  const resumedSynchronizedSocket = await connectSocket();
  const synchronizedReconnected = waitForEvent(
    resumedSynchronizedSocket,
    "reconnected"
  );
  resumedSynchronizedSocket.emit("reconnect", {
    playerId: synchronizedSession.id,
    lobbyId: synchronizedSession.lobby.id,
    color: synchronizedOperative.color,
  });
  assert.equal((await synchronizedReconnected).success, true);
  socketByColor[synchronizedOperative.color] = resumedSynchronizedSocket;
  await new Promise((resolve) =>
    setTimeout(resolve, TEST_MODE_TIMERS.hack * 1000 + 250)
  );
  lobby = await currentLobby();
  assert.equal(lobby.activeEffects.hacked, null);
  assert.equal(lobby.players[agent.color].role.sabotageCooldown, 0);
  assert.equal(
    (
      await emitAck(resumedSynchronizedSocket, "gameAction", {
        action: "taskCompleted",
        ...interruptedTaskDetails,
      })
    ).success,
    true,
    "a task interrupted by a hack and mobile reconnect must remain completable"
  );
  assert.equal(
    (
      await emitAck(agentScanSocket, "gameAction", {
        action: "launchSabotage",
        sabotage: { kind: "firewallBreach" },
      })
    ).success,
    true
  );
  const firstRepair = socketByColor[operatives[1].color];
  const secondRepair = socketByColor[operatives[2].color];
  assert.equal(
    (
      await emitAck(firstRepair, "gameAction", {
        action: "scanFirewallTerminal",
        number: 0,
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(secondRepair, "gameAction", {
        action: "scanFirewallTerminal",
        number: 1,
      })
    ).success,
    true
  );
  assert.equal((await currentLobby()).activeEffects.firewallBreach, null);

  assert.equal((await adminAction("resetCooldowns")).success, true);
  const virusNotifications = operatives.map((operative) =>
    waitForEvent(socketByColor[operative.color], "virusScan")
  );
  assert.equal(
    (
      await emitAck(agentSocket, "gameAction", {
        action: "launchSabotage",
        sabotage: { kind: "virusScan" },
      })
    ).success,
    true
  );
  await Promise.all(virusNotifications);
  for (const operative of operatives) {
    assert.equal(
      (
        await emitAck(socketByColor[operative.color], "gameAction", {
          action: "virusScanFailed",
        })
      ).success,
      true
    );
  }
  lobby = await currentLobby();
  assert.equal(lobby.adminState.virusScanActive, false);
  assert.ok(
    lobby.players[synchronizedOperative.color].taskLockedUntil > Date.now()
  );

  assert.equal((await adminAction("resetCooldowns")).success, true);
  assert.equal(
    (
      await emitAck(agentScanSocket, "gameAction", {
        action: "beginSilentEliminationHold",
        targetColor: synchronizedOperative.color,
      })
    ).success,
    true
  );
  assert.equal(
    (
      await emitAck(agentScanSocket, "gameAction", {
        action: "silentKillPlayer",
        targetColor: synchronizedOperative.color,
      })
    ).success,
    false
  );
  assert.equal(
    (
      await emitAck(agentScanSocket, "gameAction", {
        action: "beginSilentEliminationHold",
        targetColor: synchronizedOperative.color,
      })
    ).success,
    true
  );
  await new Promise((resolve) =>
    setTimeout(resolve, SILENT_KILL_HOLD_MS + 50)
  );
  assert.equal(
    (
      await emitAck(agentScanSocket, "gameAction", {
        action: "silentKillPlayer",
        targetColor: synchronizedOperative.color,
      })
    ).success,
    true
  );

  lobby = await currentLobby();
  assert.equal(lobby.players[synchronizedOperative.color].status, "dead");
  assert.equal(
    lobby.players[agent.color].role.killCooldown,
    TEST_MODE_TIMERS.killCooldown
  );
  assert.equal(
    (
      await emitAck(agentSocket, "gameAction", {
        action: "beginSilentEliminationHold",
        targetColor: operatives[1].color,
      })
    ).success,
    false
  );

  const reporter = operatives[1];
  const reporterScanSocket = await connectAuxiliaryPlayer(reporter.color);
  assert.equal(
    (
      await emitAck(reporterScanSocket, "gameAction", {
        action: "reportDeadBody",
        bodyColor: synchronizedOperative.color,
      })
    ).success,
    true
  );
  lobby = await currentLobby();
  assert.equal(lobby.status.state, "meetingCalled");
  assert.equal(lobby.status.type, "bodyFound");

  const alivePlayers = Object.values(lobby.players).filter(
    (player) => !player.isHostOnly && player.status === "alive"
  );
  for (const player of alivePlayers) {
    const meetingSocket = player.color === reporter.color
      ? reporterScanSocket
      : socketByColor[player.color];
    assert.equal(
      (
        await emitAck(meetingSocket, "gameAction", {
          action: "enterMeeting",
        })
      ).success,
      true
    );
  }
  assert.equal((await currentLobby()).status.state, "meeting");

  for (const player of alivePlayers) {
    const meetingSocket = player.color === reporter.color
      ? reporterScanSocket
      : socketByColor[player.color];
    assert.equal(
      (
        await emitAck(meetingSocket, "gameAction", {
          action: "vote",
          vote: agent.color,
        })
      ).success,
      true
    );
  }

  lobby = await currentLobby();
  assert.equal(lobby.status.state, "gameEnded");
  assert.equal(lobby.status.victors, "crew");
  assert.equal(lobby.players[agent.color].status, "foundDead");
  assert.equal(lobby.players[hostSession.color].role.name, "undecided");
  const eventTypes = new Set(lobby.eventLog.map(({ type }) => type));
  for (const type of [
    "player_sync_completed",
    "sabotage",
    "player_killed",
    "meeting_called",
    "vote_cast",
    "game_ended",
  ]) {
    assert.equal(eventTypes.has(type), true, type);
  }
  assert.equal((await adminAction("deleteLobby")).success, true);
});

test("lobby state survives a graceful production server restart", async () => {
  const persistencePort = port + 1000;
  const persistenceUrl = `http://127.0.0.1:${persistencePort}`;
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "protocol-150-persistence-")
  );
  const stateFile = path.join(temporaryDirectory, "lobbies.json");
  const environment = {
    NODE_ENV: "production",
    NODE_TEST_CONTEXT: null,
    ADMIN_SECRET: adminSecret,
    ALLOWED_ORIGINS: persistenceUrl,
    LOBBY_STATE_FILE: stateFile,
  };
  let processUnderTest = await startServer(persistencePort, environment);

  try {
    let creatorSocket;
    try {
      creatorSocket = await connectSocket(persistenceUrl);
    } catch (error) {
      throw new Error(`${error.message}\nServer output:\n${processUnderTest.testOutput()}`);
    }
    const creatorSession = await createLobby(
      creatorSocket,
      "Persistent Host",
      false,
      "hybrid"
    );
    assert.equal(
      (
        await emitAck(creatorSocket, "preflightCheck", {
          tag: "meeting",
          method: "nfc",
        })
      ).success,
      true
    );
    creatorSocket.disconnect();

    await stopServer(processUnderTest);
    assert.equal(fs.existsSync(stateFile), true);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).version, 1);

    processUnderTest = await startServer(persistencePort, environment);
    let admin;
    try {
      admin = await connectSocket(persistenceUrl);
    } catch (error) {
      throw new Error(`${error.message}\nServer output:\n${processUnderTest.testOutput()}`);
    }
    const authentication = await emitAck(admin, "adminAuthenticate", {
      secret: adminSecret,
    });
    assert.equal(authentication.success, true);
    assert.equal(authentication.lobbies.length, 1);
    assert.equal(authentication.lobbies[0].creator, "Persistent Host");
    assert.equal(authentication.lobbies[0].scanMode, "hybrid");
    assert.ok(authentication.lobbies[0].preflightChecks.meeting.nfc.checkedAt);

    const restoredCreator = await connectSocket(persistenceUrl);
    const restored = waitForEvent(restoredCreator, "reconnected");
    restoredCreator.emit("reconnect", {
      playerId: creatorSession.id,
      lobbyId: creatorSession.lobby.id,
      color: creatorSession.color,
    });
    assert.equal((await restored).success, true);

    const deletion = await emitAck(admin, "adminAction", {
      lobbyId: creatorSession.lobby.id,
      action: "deleteLobby",
    });
    assert.equal(deletion.success, true);
    await stopServer(processUnderTest);
    processUnderTest = await startServer(persistencePort, environment);
    const verificationAdmin = await connectSocket(persistenceUrl);
    const verification = await emitAck(verificationAdmin, "adminAuthenticate", {
      secret: adminSecret,
    });
    assert.equal(verification.success, true);
    assert.deepEqual(verification.lobbies, []);
  } finally {
    await stopServer(processUnderTest);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
