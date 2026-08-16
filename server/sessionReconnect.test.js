import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import * as sessionReconnect from "../src/lib/sessionReconnect.ts";

const {
  buildScanReconnectPayload,
  reconnectScanSession,
  routeOwnsSessionReconnect,
  scanRouteUsesAuxiliarySession,
} = sessionReconnect;

const layoutSource = fs.readFileSync(
  new URL("../src/routes/+layout.svelte", import.meta.url),
  "utf8"
);

test("QR/NFC helper pages own their reconnect flow", () => {
  assert.equal(routeOwnsSessionReconnect("/adminlinks"), true);
  assert.equal(routeOwnsSessionReconnect("/scan"), true);
  assert.equal(routeOwnsSessionReconnect("/game"), false);
  assert.equal(routeOwnsSessionReconnect(null), false);
});

test("scan reconnects as an auxiliary player session", () => {
  assert.deepEqual(
    buildScanReconnectPayload({
      playerId: "player-id",
      lobbyId: "LOBBY1",
      color: "blue",
    }),
    {
      playerId: "player-id",
      lobbyId: "LOBBY1",
      color: "blue",
      purpose: "scan",
    }
  );
});

test("scan waits for a slow mobile socket before restoring the session", async () => {
  assert.equal(typeof reconnectScanSession, "function");
  const listeners = new Map();
  let reconnectPayload = null;
  const socket = {
    connected: false,
    on(event, handler) {
      listeners.set(event, handler);
    },
    off(event, handler) {
      if (listeners.get(event) === handler) listeners.delete(event);
    },
    emit(event, payload) {
      if (event !== "reconnect") return;
      reconnectPayload = payload;
      queueMicrotask(() =>
        listeners.get("reconnected")?.({
          success: true,
          lobby: { id: "LOBBY1" },
          color: "blue",
        })
      );
    },
  };

  const reconnecting = reconnectScanSession(
    socket,
    { playerId: "player-id", lobbyId: "LOBBY1", color: "blue" },
    100
  );
  setTimeout(() => {
    socket.connected = true;
    listeners.get("connect")?.();
  }, 25);

  assert.deepEqual(await reconnecting, {
    status: "success",
    lobby: { id: "LOBBY1" },
    color: "blue",
  });
  assert.deepEqual(reconnectPayload, {
    playerId: "player-id",
    lobbyId: "LOBBY1",
    color: "blue",
    purpose: "scan",
  });
  assert.equal(listeners.size, 0);
});

test("a transient scan reconnect timeout remains retryable", async () => {
  assert.equal(typeof reconnectScanSession, "function");
  const listeners = new Map();
  const socket = {
    connected: false,
    on(event, handler) {
      listeners.set(event, handler);
    },
    off(event, handler) {
      if (listeners.get(event) === handler) listeners.delete(event);
    },
    emit() {
      throw new Error("a disconnected socket must not receive reconnect yet");
    },
  };

  assert.deepEqual(
    await reconnectScanSession(
      socket,
      { playerId: "player-id", lobbyId: "LOBBY1", color: "blue" },
      20
    ),
    { status: "timeout" }
  );
  assert.equal(listeners.size, 0);
});

test("only a separately opened scan page becomes an auxiliary session", () => {
  assert.equal(typeof scanRouteUsesAuxiliarySession, "function");
  assert.equal(scanRouteUsesAuxiliarySession("primary"), false);
  assert.equal(scanRouteUsesAuxiliarySession(null), true);
});

test("a QR tab remains auxiliary after navigating back to the game", () => {
  const gameInfo = {
    playerId: "player-id",
    lobbyId: "LOBBY1",
    color: "blue",
  };
  assert.equal(typeof sessionReconnect.buildSessionReconnectPayload, "function");
  assert.deepEqual(sessionReconnect.buildSessionReconnectPayload(gameInfo, true), {
    ...gameInfo,
    purpose: "scan",
  });
  assert.deepEqual(sessionReconnect.buildSessionReconnectPayload(gameInfo, false), gameInfo);
});

test("a replaced mobile tab can explicitly reclaim the primary session", () => {
  const gameInfo = {
    playerId: "player-id",
    lobbyId: "LOBBY1",
    color: "blue",
  };

  assert.equal(
    sessionReconnect.canRestoreReplacedSession("replaced"),
    true
  );
  assert.equal(
    sessionReconnect.canRestoreReplacedSession("reconnecting"),
    false
  );
  assert.deepEqual(
    sessionReconnect.buildSessionReconnectPayload(gameInfo, true, true),
    gameInfo,
    "an explicit recovery action must promote this tab instead of keeping it auxiliary"
  );
});

test("reloading a live minigame restores the saved player session", () => {
  assert.equal(
    typeof sessionReconnect.routeNeedsSessionReconnect,
    "function"
  );
  assert.equal(sessionReconnect.routeNeedsSessionReconnect("/minigame/8"), true);
  assert.equal(sessionReconnect.routeNeedsSessionReconnect("/minigamedone"), true);
  assert.equal(sessionReconnect.routeNeedsSessionReconnect("/game"), true);
  assert.equal(sessionReconnect.routeNeedsSessionReconnect("/scan"), false);
  assert.equal(sessionReconnect.routeNeedsSessionReconnect("/"), false);
});

test("a dropped mobile reconnect attempt can be retried", () => {
  assert.match(layoutSource, /function resetReconnectAttempt\(\)/);
  assert.match(
    layoutSource,
    /const onDisconnect = \(\) => \{\s*connectionWasLost = true;\s*resetReconnectAttempt\(\);/s
  );
  assert.match(
    layoutSource,
    /reconnectRetryTimeout = setTimeout\(\(\) => \{\s*resetReconnectAttempt\(\);\s*if \(socket\.connected\) tryReconnect\(\);/s
  );
});

test("an incoming reverse player scan is recognized before busy-state handling", () => {
  assert.equal(
    typeof sessionReconnect.isReversePlayerSyncConfirmation,
    "function"
  );
  assert.equal(
    sessionReconnect.isReversePlayerSyncConfirmation(
      { state: "incoming", partnerColor: "blue" },
      "blue"
    ),
    true
  );
  assert.equal(
    sessionReconnect.isReversePlayerSyncConfirmation(
      { state: "incoming", partnerColor: "green" },
      "blue"
    ),
    false
  );
  assert.equal(
    sessionReconnect.isReversePlayerSyncConfirmation(
      { state: "waiting", partnerColor: "blue" },
      "blue"
    ),
    false
  );
});
