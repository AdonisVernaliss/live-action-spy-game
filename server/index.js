import { io, server } from "./socketio.js";
import {
  createLobby,
  deleteLobby,
  getAdminSnapshot,
  flushLobbiesToDisk,
  getHostAdminRoom,
  getLobby,
  hasActiveLobby,
  joinLobby,
} from "./lobbies.js";
import { playerNameValid } from "./player.js";
import { config } from "./config.js";
import {
  TEST_MODE_MIN_PLAYERS,
  TEST_MODE_TIMERS,
  scanModeAllows,
} from "./consts.js";

io.on("connection", (client) => {
  console.debug(`Client connected ${client.id}`);

  let currentPlayer = null;
  let playerLobby = null;
  let isAuxiliaryPlayerSession = false;

  const objectPayload = (value) =>
    value != null && typeof value === "object" ? value : {};
  const acknowledgement = (value) =>
    typeof value === "function" ? value : () => {};

  function markPlayerSession(role, lobby, player) {
    client.data.playerSessionRole = role;
    client.data.playerSessionLobbyId = lobby.id;
    client.data.playerSessionPlayerId = player.id;
  }

  function replaceOtherPlayerSessions(lobby, player) {
    const socketIds = new Set(
      io.sockets.adapter.rooms.get(player.id) ?? []
    );
    if (player.socketId != null) socketIds.add(player.socketId);

    for (const socketId of socketIds) {
      if (socketId === client.id) continue;
      const socket = io.sockets.sockets.get(socketId);
      if (socket == null) continue;

      socket.data.playerSessionRole = "replaced";
      socket.leave(lobby.id);
      socket.leave(player.id);
      socket.emit("sessionReplaced");
    }
  }

  function attachPlayerToSocket(lobby, player) {
    replaceOtherPlayerSessions(lobby, player);

    playerLobby = lobby;
    currentPlayer = player;
    isAuxiliaryPlayerSession = false;
    markPlayerSession("primary", lobby, player);

    currentPlayer.socketId = client.id;
    currentPlayer.connection = "connected";

    client.join(lobby.id);
    client.join(player.id);
  }

  function attachAuxiliaryPlayerToSocket(lobby, player) {
    playerLobby = lobby;
    currentPlayer = player;
    isAuxiliaryPlayerSession = true;
    markPlayerSession("auxiliary", lobby, player);

    const activePrimary = io.sockets.sockets.get(currentPlayer.socketId);
    if (activePrimary?.data.playerSessionRole === "replaced" || activePrimary == null) {
      currentPlayer.socketId = client.id;
    }
    currentPlayer.connection = "connected";

    client.join(lobby.id);
    client.join(player.id);
  }

  function emitJoinedLobby(lobby, player) {
    client.emit("joinedLobby", {
      lobby: lobby.serializeForPlayer(player.color),
      color: player.color,
      id: player.id,
    });
  }

  function emitReconnected(lobby, player) {
    client.emit("reconnected", {
      success: true,
      lobby: lobby.serializeForPlayer(player.color),
      color: player.color,
    });
  }

  function isStaleSocket({ allowAuxiliary = false } = {}) {
    return (
      currentPlayer != null &&
      (client.data.playerSessionRole === "replaced" ||
        playerLobby == null ||
        getLobby(playerLobby.id) !== playerLobby ||
        playerLobby.players[currentPlayer.color] !== currentPlayer ||
        (isAuxiliaryPlayerSession
          ? !allowAuxiliary
          : currentPlayer.socketId !== client.id))
    );
  }

  function visibleAdminLobbies() {
    if (client.data.isAdmin) return getAdminSnapshot();
    const hostLobby = authenticatedHostLobby();
    return hostLobby == null ? [] : [hostLobby.serializeAdmin()];
  }

  function authenticatedHostLobby() {
    const lobby = getLobby(client.data.hostLobbyId);
    const player = lobby?.players?.[client.data.hostColor];
    const authorized =
      lobby != null &&
      player != null &&
      player.id === client.data.hostPlayerId &&
      player.name === lobby.creator;
    return authorized ? lobby : null;
  }

  function clearHostAuthorization() {
    if (client.data.hostLobbyId) {
      client.leave(getHostAdminRoom(client.data.hostLobbyId));
    }
    client.data.hostLobbyId = null;
    client.data.hostPlayerId = null;
    client.data.hostColor = null;
  }

  function canManageLobby(lobbyId) {
    return client.data.isAdmin || authenticatedHostLobby()?.id === lobbyId;
  }

  client.on("createLobby", (payload = {}, acknowledge = () => {}) => {
    const { name, hostParticipates, difficulty, scanMode, secret } = objectPayload(payload);
    acknowledge = acknowledgement(acknowledge);
    const rejectCreation = (error) => {
      client.emit("error", { error });
      acknowledge({ success: false, message: error });
    };

    const normalizedName = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : name;
    const [nameValid, error] = playerNameValid(normalizedName);
    if (!nameValid) {
      rejectCreation(error);
      return;
    }

    if (!config.adminSecret) {
      rejectCreation("Создание лобби отключено. Настройте ADMIN_SECRET.");
      return;
    }
    if (typeof secret !== "string" || secret !== config.adminSecret) {
      rejectCreation("Неверный секрет ведущего.");
      return;
    }
    if (hasActiveLobby()) {
      rejectCreation("Сначала удалите активное лобби.");
      return;
    }

    const { lobby, player } = createLobby(normalizedName, {
      // Old/stale clients that omit the flag keep the previous behaviour.
      hostParticipates: hostParticipates !== false,
      difficulty,
      scanMode,
    });

    attachPlayerToSocket(lobby, player);
    emitJoinedLobby(lobby, player);
    acknowledge({ success: true, lobbyId: lobby.id });

    console.debug(`${player.name} created lobby ${lobby.id}`);
  });

  client.on("joinLobby", (payload = {}) => {
    const { name, lobbyId } = objectPayload(payload);
    const normalizedName = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : name;
    const [nameValid, error] = playerNameValid(normalizedName);

    if (!nameValid) {
      client.emit("error", { error });
      return;
    }

    const [joinSuccess, joinResult] = joinLobby(lobbyId, normalizedName);

    if (!joinSuccess) {
      client.emit("error", { error: joinResult });
      return;
    }

    const { lobby, player } = joinResult;

    attachPlayerToSocket(lobby, player);
    emitJoinedLobby(lobby, player);

    lobby.synchronize();

    console.debug(`${player.name} joined lobby ${lobby.id}`);
  });

  client.on("reconnect", (payload = {}) => {
    const { color, playerId, lobbyId, purpose } = objectPayload(payload);
    const lobby = getLobby(lobbyId);

    if (lobby == null) {
      console.debug(`Lobby ${lobbyId} does not exist anymore, can't reconnect`);
      client.emit("reconnected", { success: false });
      return;
    }

    const isScanSession = purpose === "scan";
    const player = lobby.reconnectPlayer(color, playerId, client);

    if (player == null) {
      console.debug(
        `Reconnect failed for player ${playerId} in lobby ${lobbyId}`
      );
      client.emit("reconnected", { success: false });
      return;
    }

    if (isScanSession) attachAuxiliaryPlayerToSocket(lobby, player);
    else attachPlayerToSocket(lobby, player);
    emitReconnected(lobby, player);

    if (!isScanSession) lobby.synchronize();

    console.debug(`Client reconnected ${player.name}`);
    console.debug(`Player ${player.name} reconnected successfully`);
  });

  client.on("setActivities", (payload = {}, acknowledge = () => {}) => {
    const { activities } = objectPayload(payload);
    acknowledge = acknowledgement(acknowledge);
    if (currentPlayer == null || playerLobby == null) {
      console.error(`Cannot set activities as one of these is null`, {
        currentPlayer,
        playerLobby,
      });
      acknowledge({ success: false, message: "Активная сессия лобби не найдена." });
      return;
    }

    if (isStaleSocket()) {
      console.debug(`Rejected setActivities from stale socket`);
      acknowledge({ success: false, message: "Эта сессия заменена новым подключением." });
      return;
    }

    if (playerLobby.creator !== currentPlayer.name) {
      acknowledge({ success: false, message: "Только ведущий может настраивать площадку." });
      return;
    }

    const result = playerLobby.setActivities(activities);
    acknowledge(
      result[0]
        ? { success: true }
        : { success: false, message: result[1] }
    );
  });

  client.on("preflightCheck", (payload = {}, acknowledge = () => {}) => {
    const { tag, method } = objectPayload(payload);
    acknowledge = acknowledgement(acknowledge);
    if (currentPlayer == null || playerLobby == null) {
      acknowledge({ success: false, message: "Активная сессия игрока не найдена. Вернитесь в лобби." });
      return;
    }
    if (isStaleSocket({ allowAuxiliary: true })) {
      acknowledge({ success: false, message: "Игровая сессия заменена новым подключением." });
      return;
    }

    const result = playerLobby.recordPreflightCheck(tag, method, currentPlayer);
    acknowledge(
      result[0]
        ? { success: true, check: result[1] }
        : { success: false, message: result[1] }
    );
  });

  client.on("startGame", (acknowledge = () => {}) => {
    acknowledge = acknowledgement(acknowledge);
    console.log("startGame requested", {
      player: currentPlayer?.name,
      lobby: playerLobby?.id,
      creator: playerLobby?.creator,
      status: playerLobby?.status?.state,
      socketId: client.id,
      currentSocketId: currentPlayer?.socketId,
    });

    if (playerLobby == null || currentPlayer == null) {
      console.debug("Rejected startGame: no player or lobby attached to socket");
      acknowledge({ success: false, message: "Активная сессия лобби не найдена." });
      return;
    }

    if (isStaleSocket()) {
      console.debug(
        `Rejected startGame from stale socket for ${currentPlayer.name}`
      );
      acknowledge({ success: false, message: "Эта сессия заменена новым подключением." });
      return;
    }

    if (playerLobby.creator !== currentPlayer.name) {
      console.debug(
        `Rejected startGame: ${currentPlayer.name} is not creator ${playerLobby.creator}`
      );
      acknowledge({ success: false, message: "Только ведущий может начать игру." });
      return;
    }

    if (playerLobby.status.state !== "inLobby") {
      acknowledge({ success: false, message: "Игру можно начать только из лобби." });
      return;
    }

    const playerCount = playerLobby.nParticipatingPlayers();

    const testModeEnabled = playerLobby.testMode?.enabled === true;
    const minimumPlayers = testModeEnabled
      ? TEST_MODE_MIN_PLAYERS
      : config.minimumPlayers;

    if (playerCount < minimumPlayers) {
      console.error(
        `Cannot start game with ${playerCount} players. Minimum is ${minimumPlayers}.`
      );
      acknowledge({
        success: false,
        message: `Для старта требуется минимум игроков: ${minimumPlayers}.`,
      });
      return;
    }

    const disconnectedPlayers = playerLobby
      .participatingPlayers()
      .filter((player) => player.connection === "disconnected");

    if (disconnectedPlayers.length > 0) {
      acknowledge({
        success: false,
        message: `Отключены игроки: ${disconnectedPlayers
          .map((player) => player.name)
          .join(", ")}. Верните их в лобби или удалите через пульт.`,
      });
      return;
    }

    // Clicking "Start game" is the participating creator's own readiness
    // confirmation. Every other participating player must still be ready.
    const allPlayersReady = playerLobby.allParticipatingPlayersReadyExcept(
      currentPlayer.color
    );

    if (!testModeEnabled && !allPlayersReady) {
      acknowledge({
        success: false,
        message: "Перед стартом все игроки должны подтвердить готовность.",
      });
      return;
    }

    playerLobby.startGame();
    acknowledge({ success: true });
  });

  client.on("gameAction", (payload = {}, acknowledge = () => {}) => {
    const { action, ...info } = objectPayload(payload);
    acknowledge = acknowledgement(acknowledge);
    let acknowledged = false;

    const accept = (details = {}) => {
      if (acknowledged) return;
      acknowledged = true;
      acknowledge({ success: true, action, ...details });
    };

    const reject = (code, message) => {
      if (acknowledged) return;
      acknowledged = true;
      console.debug(`Rejected gameAction ${action}: ${message}`);
      acknowledge({ success: false, action: action || "unknown", code, message });
    };

    const applyResult = (result, fallbackMessage) => {
      if (result?.[0] === true) accept();
      else reject("ACTION_REJECTED", result?.[1] || fallbackMessage);
    };

    console.debug("gameAction", {
      player: currentPlayer?.name,
      action,
      ...info,
    });

    if (currentPlayer == null || playerLobby == null) {
      reject("NO_SESSION", "Активная сессия игрока не найдена. Вернитесь в лобби.");
      return;
    }

    if (isStaleSocket({ allowAuxiliary: true })) {
      reject("STALE_SESSION", "Игровая сессия заменена новым подключением.");
      return;
    }

    if (
      info.scanMethod != null &&
      !scanModeAllows(playerLobby.scanMode, info.scanMethod)
    ) {
      reject(
        "SCAN_METHOD_DISABLED",
        "Этот способ сканирования отключён ведущим для текущего лобби."
      );
      return;
    }

    if (playerLobby.pause?.active) {
      reject("GAME_PAUSED", "Матч поставлен на паузу ведущим.");
      return;
    }

    if (currentPlayer.isHostOnly) {
      reject(
        "HOST_ONLY",
        "Ведущий управляет матчем через панель и не участвует в игровых действиях."
      );
      return;
    }

    if (playerLobby.isPlayerHacked(currentPlayer.color)) {
      reject(
        "PLAYER_HACKED",
        "Управление временно заблокировано взломом. Дождитесь окончания помех."
      );
      return;
    }

    switch (action) {
      case "callMeeting": {
        if (playerLobby.status.state !== "started") {
          reject("INVALID_GAME_STATE", "Собрание можно созвать только во время раунда.");
        } else if (currentPlayer.status !== "alive") {
          reject("PLAYER_NOT_ALIVE", "Погибшие игроки не могут созывать собрания.");
        } else if (playerLobby.status.countDown > 0) {
          reject("MEETING_COOLDOWN", `Точка собрания станет доступна через ${playerLobby.status.countDown} сек.`);
        } else if (currentPlayer.emergencyMeetingsLeft <= 0) {
          reject("NO_MEETINGS_LEFT", "У вас не осталось экстренных собраний.");
        } else {
          currentPlayer.emergencyMeetingsLeft -= 1;
          playerLobby.startMeetingCall("emergency", currentPlayer.color);
          accept();
        }

        break;
      }

      case "clearCurrentActivity":
        if (currentPlayer.currentlyDoing.activity === "fixFirewall") {
          reject(
            "FIREWALL_REPAIR_ACTIVE",
            "Завершите восстановление на том же терминале защиты."
          );
          break;
        }
        if (
          currentPlayer.currentlyDoing.activity === "awaitingSync" ||
          currentPlayer.currentlyDoing.activity === "playerSync"
        ) {
          reject(
            "SYNC_ACTIVE",
            "Сначала завершите или отмените синхронизацию."
          );
          break;
        }
        applyResult(
          playerLobby.clearPlayerActivity(currentPlayer.color),
          "Не удалось освободить игровую точку."
        );
        break;

      case "enterMeeting":
        applyResult(playerLobby.addPlayerToMeeting(currentPlayer.color), "Не удалось войти на собрание.");
        break;

      case "playerReady":
        applyResult(playerLobby.addReady(currentPlayer.color), "Не удалось подтвердить готовность.");
        break;

      case "vote":
        applyResult(playerLobby.addVote(currentPlayer.color, info.vote), "Не удалось отправить голос.");
        break;

      case "reportDeadBody":
        applyResult(playerLobby.reportDeadBody(currentPlayer.color, info.bodyColor), "Не удалось сообщить о теле.");
        break;

      case "killPlayer":
        if (!config.devMode) {
          reject(
            "DIRECT_KILL_DISABLED",
            "Прямое устранение доступно только в режиме разработки."
          );
          break;
        }
        applyResult(playerLobby.killPlayer(info.targetColor, currentPlayer.color), "Не удалось устранить игрока.");
        break;

      case "silentKillPlayer":
        applyResult(
          playerLobby.silentKillPlayer(info.targetColor, currentPlayer.color),
          "Не удалось скрыто устранить игрока."
        );
        break;

      case "beginSilentEliminationHold":
        applyResult(
          playerLobby.beginSilentEliminationHold(
            currentPlayer.color,
            info.targetColor
          ),
          "Не удалось начать скрытое взаимодействие."
        );
        break;

      case "cancelSilentEliminationHold":
        applyResult(
          playerLobby.cancelSilentEliminationHold(currentPlayer.color),
          "Не удалось отменить скрытое взаимодействие."
        );
        break;

      case "requestPlayerSync":
        applyResult(
          playerLobby.requestPlayerSync(
            currentPlayer.color,
            info.targetColor,
            info.mode
          ),
          "Не удалось начать синхронизацию."
        );
        break;

      case "cancelPlayerSync":
        applyResult(
          playerLobby.cancelPlayerSync(currentPlayer.color),
          "Не удалось отменить синхронизацию."
        );
        break;

      case "startTask": {
        if (playerLobby.status.state !== "started") {
          reject("INVALID_GAME_STATE", "Задания доступны только во время активного раунда.");
          break;
        }

        if (currentPlayer.status !== "alive") {
          reject("PLAYER_NOT_ALIVE", "Погибшие игроки не могут начинать задания.");
          break;
        }

        if (
          currentPlayer.role.name !== "crew" &&
          currentPlayer.role.name !== "impostor"
        ) {
          reject("INVALID_ROLE", "Роль игрока ещё не определена.");
          break;
        }

        if (currentPlayer.isTaskLocked()) {
          const secondsLeft = Math.max(
            1,
            Math.ceil((currentPlayer.taskLockedUntil - Date.now()) / 1000)
          );
          reject(
            "TASKS_LOCKED",
            `После вирусной проверки задания заблокированы ещё на ${secondsLeft} сек.`
          );
          break;
        }

        const taskStarted = playerLobby.startPlayerTask(
          currentPlayer.color,
          info.taskNumber,
          info.taskTag
        );

        if (taskStarted[0]) {
          playerLobby.synchronize();
          accept();
        } else {
          reject(
            "TASK_NOT_AVAILABLE",
            taskStarted[1] || "Задание недоступно или уже выполняется другое действие."
          );
        }

        break;
      }

      case "toggleAgentTask":
        applyResult(
          playerLobby.toggleAgentTask(currentPlayer.color, info.taskNumber),
          "Не удалось изменить отметку задания."
        );
        break;

      case "taskCompleted": {
        if (playerLobby.status.state !== "started") {
          reject("INVALID_GAME_STATE", "Задания можно завершать только во время активного раунда.");
          break;
        }

        if (currentPlayer.status !== "alive") {
          reject("PLAYER_NOT_ALIVE", "Погибшие игроки не могут завершать задания.");
          break;
        }

        const completedTask = currentPlayer.tasks.find(
          (task) => task.number === info.taskNumber
        );

        if (completedTask == null) {
          console.debug(
            `Rejected taskCompleted: task ${info.taskNumber} is not assigned to ${currentPlayer.name}`
          );
          reject("TASK_NOT_ASSIGNED", "Это задание вам не назначено.");
          break;
        }

        if (completedTask.status === "completed") {
          console.debug(
            `Rejected taskCompleted: task ${info.taskNumber} was already completed by ${currentPlayer.name}`
          );
          reject("TASK_ALREADY_COMPLETED", "Это задание уже выполнено.");
          break;
        }

        if (currentPlayer.role.name === "impostor") {
          const wasDoingTask = currentPlayer.currentlyDoing.activity === "task";
          if (!currentPlayer.finishTask(info.taskNumber)) {
            if (currentPlayer.currentlyDoing.activity === "nothing") {
              playerLobby.releaseTaskStationForPlayer(currentPlayer.color);
            }
            reject("TASK_NOT_AVAILABLE", "Не удалось сымитировать выполнение задания.");
            break;
          }
          if (wasDoingTask) {
            playerLobby.releaseTaskStationForPlayer(currentPlayer.color);
          }
          playerLobby.synchronize();
          accept();
          break;
        }

        if (currentPlayer.role.name !== "crew") {
          reject("INVALID_ROLE", "Роль игрока ещё не определена.");
          break;
        }

        const taskWasCompleted = currentPlayer.finishTask(
          info.taskNumber,
          info.taskTag
        );

        if (!taskWasCompleted) {
          if (currentPlayer.currentlyDoing.activity === "nothing") {
            playerLobby.releaseTaskStationForPlayer(currentPlayer.color);
          }
          console.debug(
            `Rejected taskCompleted: task ${info.taskNumber} was not actually active for ${currentPlayer.name}`
          );
          reject("TASK_NOT_ACTIVE", "Задание не было запущено. Снова отсканируйте точку.");
          break;
        }

        playerLobby.releaseTaskStationForPlayer(currentPlayer.color);

        const taskComplete = completedTask.status === "completed";

        if (taskComplete && completedTask.isExtraTask !== true) {
          playerLobby.increaseTaskBar();
        }

        if (taskComplete && currentPlayer.hasCompletedAllRegularTasks()) {
          const secretTaskAssigned = currentPlayer.assignSecretExtraTask();

          if (secretTaskAssigned) {
            console.debug(`Secret extra task assigned to ${currentPlayer.name}`);
          }
        }

        playerLobby.synchronize();
        accept({
          taskComplete,
          wiretapProgress: completedTask.completedCheckpoints?.length,
        });
        break;
      }

      case "scanFirewallTerminal": {
        if (playerLobby.status.state !== "started") {
          reject("INVALID_GAME_STATE", "Защиту можно восстанавливать только во время раунда.");
        } else if (currentPlayer.status !== "alive") {
          reject("PLAYER_NOT_ALIVE", "Погибшие игроки не могут восстанавливать защиту.");
        } else if (playerLobby.activeEffects.firewallBreach == null) {
          reject("NO_FIREWALL_BREACH", "Активного взлома защиты нет.");
        } else if (info.number !== 0 && info.number !== 1) {
          reject("INVALID_FIREWALL", "Неизвестный терминал защиты.");
        } else {
          applyResult(
            playerLobby.recordFirewallTerminalScan(
              currentPlayer.color,
              info.number
            ),
            "Не удалось подтвердить терминал защиты."
          );
        }
        break;
      }

      case "launchSabotage":
        applyResult(playerLobby.launchSabotage(currentPlayer.color, info.sabotage), "Не удалось запустить саботаж.");
        break;

      case "virusScanFailed":
        applyResult(
          playerLobby.applyVirusPenalty(currentPlayer.color),
          "Не удалось применить наказание вирусной проверки."
        );
        break;

      case "virusScanCompleted":
        applyResult(
          playerLobby.completeVirusScan(currentPlayer.color),
          "Не удалось завершить вирусную проверку."
        );
        break;

      default:
        reject("UNKNOWN_ACTION", `Unknown game action: ${action || "missing"}`);
        break;
    }
  });

  client.on("disconnect", () => {
    console.debug(
      `Client disconnected ${currentPlayer ? currentPlayer.name : ""} ${client.id}`
    );

    if (currentPlayer == null || playerLobby == null) {
      return;
    }

    const otherPlayerSockets = Array.from(
      io.sockets.adapter.rooms.get(currentPlayer.id) ?? []
    )
      .map((socketId) => io.sockets.sockets.get(socketId))
      .filter(
        (socket) =>
          socket != null &&
          socket.data.playerSessionRole !== "replaced" &&
          socket.data.playerSessionLobbyId === playerLobby.id &&
          socket.data.playerSessionPlayerId === currentPlayer.id
      );
    if (otherPlayerSockets.length > 0) {
      if (
        currentPlayer.socketId === client.id ||
        io.sockets.sockets.get(currentPlayer.socketId)?.data
          .playerSessionRole === "replaced" ||
        !io.sockets.sockets.has(currentPlayer.socketId)
      ) {
        currentPlayer.socketId = otherPlayerSockets[0].id;
      }
      currentPlayer.connection = "connected";
      return;
    }

    if (!isAuxiliaryPlayerSession && currentPlayer.socketId !== client.id) {
      console.debug(
        `Ignoring stale disconnect for ${currentPlayer.name}: old socket ${client.id}, current socket ${currentPlayer.socketId}`
      );
      return;
    }

    playerLobby.disconnectPlayer(currentPlayer.color);
  });

  client.on("devSetLobby", (payload = {}) => {
    const { lobby } = objectPayload(payload);
    if (!config.devMode) {
      client.emit("error", { error: "Действия разработчика отключены." });
      return;
    }
    if (playerLobby == null || currentPlayer == null) {
      console.error(`Cannot set a lobby; must join a lobby first`);
      return;
    }

    if (isStaleSocket()) {
      console.debug(`Rejected devSetLobby from stale socket`);
      return;
    }

    console.debug(`DEV: lobby`);

    if (lobby == null || typeof lobby !== "object") return;

    for (const key of Object.keys(playerLobby)) {
      if (lobby[key] !== undefined) {
        playerLobby[key] = lobby[key];

        console.debug(
          `DEV: Changed lobby.${key} to ${JSON.stringify(lobby[key])}`
        );
      }
    }

    playerLobby.synchronize();
  });

  client.on("devChangeTasks", () => {
    if (!config.devMode) {
      client.emit("error", { error: "Действия разработчика отключены." });
      return;
    }
    if (currentPlayer == null || playerLobby == null) return;

    if (isStaleSocket()) {
      console.debug(`Rejected devChangeTasks from stale socket`);
      return;
    }

    currentPlayer.assignTasks(playerLobby.activities);
    playerLobby.synchronize();
  });

  client.on("devSetPlayerRole", (payload = {}) => {
    if (!config.devMode) {
      client.emit("error", { error: "Действия разработчика отключены." });
      return;
    }
    if (currentPlayer == null || playerLobby == null) return;
    if (isStaleSocket()) {
      console.debug("Rejected devSetPlayerRole from stale socket");
      return;
    }

    const { role } = objectPayload(payload);
    const result = playerLobby.devSetPlayerRole(currentPlayer.color, role);
    if (!result[0]) client.emit("error", { error: result[1] });
  });

  client.on("restartLobby", (acknowledge = () => {}) => {
    if (typeof acknowledge === "function") {
      acknowledge({
        success: false,
        message: "Перезапуск лобби этой командой не поддерживается.",
      });
    }
  });

  client.on(
    "hostAuthenticate",
    (payload = {}, acknowledge = () => {}) => {
      const { gameInfo } = objectPayload(payload);
      acknowledge = acknowledgement(acknowledge);
      const lobby = getLobby(gameInfo?.lobbyId);
      const player = lobby?.players?.[gameInfo?.color];
      const isCreatorSession =
        lobby != null &&
        player != null &&
        player.id === gameInfo?.playerId &&
        player.name === lobby.creator;

      if (!isCreatorSession) {
        acknowledge({
          success: false,
          message: "Панель доступна только создателю текущего лобби.",
        });
        return;
      }

      client.data.hostLobbyId = lobby.id;
      client.data.hostPlayerId = player.id;
      client.data.hostColor = player.color;
      client.join(getHostAdminRoom(lobby.id));
      acknowledge({
        success: true,
        mode: "host",
        lobbies: [lobby.serializeAdmin()],
      });
    }
  );

  client.on("adminAuthenticate", (payload = {}, acknowledge = () => {}) => {
    const { secret } = objectPayload(payload);
    acknowledge = acknowledgement(acknowledge);
    if (!config.adminSecret) {
      acknowledge({ success: false, message: "Панель ведущего отключена. Настройте ADMIN_SECRET." });
      return;
    }
    if (typeof secret !== "string" || secret !== config.adminSecret) {
      acknowledge({ success: false, message: "Неверный секрет ведущего." });
      return;
    }
    client.data.isAdmin = true;
    client.join("protocol-150-admins");
    acknowledge({ success: true, mode: "global", lobbies: getAdminSnapshot() });
  });

  client.on("adminRefresh", (acknowledge = () => {}) => {
    acknowledge = acknowledgement(acknowledge);
    if (!client.data.isAdmin && authenticatedHostLobby() == null) {
      clearHostAuthorization();
      acknowledge({ success: false, message: "Требуется вход в панель ведущего." });
      return;
    }
    acknowledge({ success: true, lobbies: visibleAdminLobbies() });
  });

  client.on("adminLogout", () => {
    client.leave("protocol-150-admins");
    client.data.isAdmin = false;
    clearHostAuthorization();
  });

  client.on("adminAction", (payload = {}, acknowledge = () => {}) => {
    const { lobbyId, action, ...info } = objectPayload(payload);
    acknowledge = acknowledgement(acknowledge);
    if (!canManageLobby(lobbyId)) {
      acknowledge({ success: false, message: "Нет прав на управление этим лобби." });
      return;
    }
    const lobby = getLobby(lobbyId);
    if (lobby == null) {
      acknowledge({ success: false, message: "Лобби не найдено." });
      return;
    }

    let result;
    switch (action) {
      case "setPlayerStatus":
        result = lobby.adminSetPlayerStatus(info.color, info.status);
        break;
      case "applyVenue":
        result = lobby.setActivities(info.activities);
        break;
      case "markPreflightCheck":
        result = lobby.recordPreflightCheck(info.tag, info.method, null);
        break;
      case "clearPreflightChecks":
        result = lobby.clearPreflightChecks();
        break;
      case "setPlayerRole":
        result = lobby.adminSetPlayerRole(info.color, info.role);
        break;
      case "setPaused":
        result = lobby.adminSetPaused(info.active);
        break;
      case "removeDisconnectedPlayer":
        result = lobby.adminRemoveDisconnectedPlayer(info.color);
        break;
      case "transferHost":
        result = lobby.adminTransferHost(info.color);
        if (result[0] && !client.data.isAdmin) clearHostAuthorization();
        break;
      case "deleteLobby":
        result = deleteLobby(lobby.id);
        if (result[0]) {
          io.to(lobby.id)
            .to(getHostAdminRoom(lobby.id))
            .emit("lobbyDeleted", { lobbyId: lobby.id });
          if (!client.data.isAdmin) clearHostAuthorization();
        }
        break;
      case "advancePhase":
        result = lobby.adminAdvancePhase();
        break;
      case "clearFirewall":
        result = lobby.adminClearFirewall();
        break;
      case "clearSabotage":
        result = lobby.adminClearSabotage();
        break;
      case "setTestMode":
        result = lobby.adminSetTestMode(info.enabled);
        break;
      case "prepareTestLobby":
        result = lobby.adminPrepareTestLobby(info.botCount);
        break;
      case "addTestPlayers":
        result = lobby.adminAddTestPlayers(info.count);
        break;
      case "removeTestPlayers":
        result = lobby.adminRemoveTestPlayers();
        break;
      case "startTestGame":
        result = lobby.adminStartTestGame();
        break;
      case "resetGame":
        result = lobby.adminResetGame();
        break;
      case "resetCooldowns":
        result = lobby.adminResetCooldowns();
        break;
      case "addTaskProgress":
        result = lobby.adminAddTaskProgress();
        break;
      case "callMeeting":
        result = lobby.adminCallMeeting();
        break;
      case "launchSabotage":
        result = lobby.adminLaunchSabotage(info.kind);
        break;
      case "endGame":
        result = lobby.forceEndGame(info.victors, "Игра завершена ведущим");
        break;
      default:
        result = [false, "Неизвестное действие ведущего"];
    }
    acknowledge(
      result[0]
        ? { success: true, lobbies: visibleAdminLobbies() }
        : { success: false, message: result[1] }
    );
  });
});

server.listen(config.port, () => {
  console.debug(`Listening on http://localhost:${config.port}`);
});

function flushAndExit() {
  flushLobbiesToDisk();
  process.exit(0);
}

process.once("SIGINT", flushAndExit);
process.once("SIGTERM", flushAndExit);
