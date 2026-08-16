<script lang="ts">
  import { onMount } from "svelte";
  import { getSocketIO } from "$lib/websocket";
  import { page } from "$app/stores";
  import MainButton from "$lib/MainButton.svelte";
  import Title from "$lib/Title.svelte";
  import NameInput from "$lib/NameInput.svelte";
  import { deviceIsSupported, gotoReplace } from "$lib/util";
  import type { Socket } from "socket.io-client";
  import { lobbyStore, playerColorStore } from "$lib/stores";
  import type { Color } from "$lib/types";
  import { language, localizeServerMessage, t } from "$lib/i18n";
  import { AUXILIARY_SESSION_KEY } from "$lib/sessionReconnect";

  let socket: Socket;
  let joinCode = "";
  let deviceSupported = false;
  let playerName = "";
  let error = "";
  let creator = "";
  let joining = false;
  let restoringSession = false;

  function navigateAfterReconnect(lobby: any, color: Color) {
    const player = lobby.players?.[color];
    if (player?.isHostOnly) {
      if (lobby.status.state === "settingRooms") gotoReplace("/setuprooms");
      else if (lobby.status.state === "inLobby") gotoReplace("/lobby");
      else gotoReplace("/admin");
      return;
    }

    switch (lobby.status.state) {
      case "settingRooms":
        gotoReplace(player?.name === lobby.creator ? "/setuprooms" : "/lobby");
        break;
      case "inLobby": gotoReplace("/lobby"); break;
      case "roleExplanation": gotoReplace("/role"); break;
      case "meetingCalled": gotoReplace("/meetingcall"); break;
      case "meeting": gotoReplace("/vote"); break;
      case "voteResultAnnounced": gotoReplace("/voteover"); break;
      case "gameEnded": gotoReplace("/gameover"); break;
      case "started":
        if (lobby.virusScan?.state === "active") gotoReplace("/dontmove");
        else if (["waiting", "incoming", "active"].includes(lobby.playerSync?.state)) gotoReplace("/sync");
        else gotoReplace(player?.status === "alive" ? "/game" : player?.status === "dead" ? "/killed" : "/dead");
        break;
      default: gotoReplace("/");
    }
  }

  function restoreSavedSessionForLobby() {
    const saved = localStorage.getItem("gameInfo");
    if (saved == null) return false;

    let gameInfo: { playerId: string; lobbyId: string; color: Color };
    try {
      gameInfo = JSON.parse(saved);
      if (!gameInfo.playerId || !gameInfo.lobbyId || !gameInfo.color) return false;
    } catch {
      return false;
    }
    if (gameInfo.lobbyId !== joinCode) return false;

    restoringSession = true;
    joining = true;
    error = "";

    socket.once("reconnected", ({ success, lobby, color }: {
      success: boolean;
      lobby: any;
      color: Color;
    }) => {
      restoringSession = false;
      if (!success) {
        localStorage.removeItem("gameInfo");
        localStorage.removeItem("currentTaskNumber");
        localStorage.removeItem("currentTaskTag");
        joining = false;
        error = $t("start.savedGone");
        return;
      }

      playerColorStore.set(color);
      lobbyStore.set(lobby);
      navigateAfterReconnect(lobby, color);
    });

    socket.emit("reconnect", gameInfo);
    return true;
  }

  function joinLobby() {
    const name = playerName.trim();

    if (!name) {
      error = "Введите ник";
      return;
    }

    if (!joinCode) {
      error = "Не указан код лобби";
      return;
    }

    if (joining) return;

    joining = true;
    error = "";

    socket.emit("joinLobby", {
      name,
      lobbyId: joinCode,
    });
  }

  onMount(() => {
    sessionStorage.removeItem(AUXILIARY_SESSION_KEY);
    deviceSupported = deviceIsSupported();

    if (!deviceSupported) return;

    const urlCode = $page.url.searchParams.get("code");

    if (urlCode == null || urlCode.trim() === "") {
      gotoReplace("/");
      return;
    }

    joinCode = urlCode;
    creator = $page.url.searchParams.get("creator") ?? "";

    socket = getSocketIO();

    socket.on("error", ({ error: err }: { error: string }) => {
      joining = false;
      error = err;
    });

    socket.once(
      "joinedLobby",
      ({
        lobby,
        color,
        id,
      }: {
        lobby: any;
        color: Color;
        id: string;
      }) => {
        playerColorStore.set(color);
        lobbyStore.set(lobby);

        localStorage.setItem(
          "gameInfo",
          JSON.stringify({
            playerId: id,
            lobbyId: lobby.id,
            color,
          })
        );

        gotoReplace("/lobby");
      }
    );

    restoreSavedSessionForLobby();

    return () => {
      socket.off("error");
      socket.off("joinedLobby");
    };
  });
</script>

<div class="join-page">
  {#if deviceSupported}
    <Title />

    <section class="join-card">
      <div class="join-header">
        <h1>{$t("join.title")}</h1>

        {#if restoringSession}
          <p>{$t("join.restoring")}</p>
        {:else if creator}
          <p>{$t("join.byHost", { creator })}</p>
        {:else}
          <p>{$t("join.subtitle")}</p>
        {/if}
      </div>

      {#if restoringSession}
        <div class="restore-box" role="status">
          <span class="session-spinner" aria-hidden="true"></span>
          <strong>{$t("join.restoring")}</strong>
        </div>
      {:else}
        <div class="name-section">
          <NameInput bind:playerName />

          <p class:invisible={error === ""} class="error-text">
            {localizeServerMessage(error, $language)}&nbsp;
          </p>
        </div>
      {/if}

      <div class="code-box">
        <span>{$t("join.code")}</span>
        <strong>{joinCode}</strong>
      </div>

      {#if !restoringSession}
        <div class="main-action">
          <MainButton disabled={joining} on:click={joinLobby}>
            {joining ? $t("join.connecting") : $t("join.action")}
          </MainButton>
        </div>
      {/if}
    </section>
  {:else}
    <div class="unsupported-box">
      {$t("common.unsupported")}<br />
      {$t("common.browserHint")}
    </div>
  {/if}
</div>

<style>
  .join-page {
    min-height: var(--app-height);
    width: 100%;
    padding:
      max(16px, var(--safe-top))
      max(var(--page-gutter), var(--safe-right))
      max(16px, var(--safe-bottom))
      max(var(--page-gutter), var(--safe-left));
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    background: #000;
    color: white;
  }

  .join-card {
    width: 100%;
    max-width: 440px;
    margin-bottom: clamp(12px, 7vh, 64px);
    padding: clamp(18px, 5vw, 28px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 24px;
    background: rgba(255, 255, 255, 0.08);
    box-shadow: 0 24px 80px rgba(0, 0, 0, 0.4);
  }

  .join-header {
    margin-bottom: 24px;
    text-align: center;
  }

  .join-header h1 {
    margin: 0;
    font-size: 28px;
    font-weight: 800;
  }

  .join-header p {
    margin: 8px 0 0;
    color: rgba(255, 255, 255, 0.65);
    font-size: 14px;
  }

  .name-section {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    margin-top: 8px;
  }

  .restore-box {
    margin: 8px 0 4px;
    padding: 18px;
    display: grid;
    justify-items: center;
    gap: 12px;
    border: 1px solid rgba(74, 222, 128, 0.32);
    border-radius: 18px;
    background: rgba(34, 197, 94, 0.1);
    color: white;
    text-align: center;
  }

  .session-spinner {
    width: 34px;
    height: 34px;
    border: 3px solid rgba(134, 239, 172, 0.2);
    border-top-color: #86efac;
    border-radius: 50%;
    animation: session-spin 0.85s linear infinite;
  }

  @keyframes session-spin {
    to { transform: rotate(360deg); }
  }

  .error-text {
    margin-top: 12px;
    font-size: 14px;
    color: #f87171;
  }

  .code-box {
    margin-top: 16px;
    padding: 14px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.07);
    border: 1px solid rgba(255, 255, 255, 0.1);
    text-align: center;
  }

  .code-box span {
    display: block;
    color: rgba(255, 255, 255, 0.5);
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .code-box strong {
    display: block;
    margin-top: 6px;
    color: #86efac;
    font-size: 15px;
    overflow-wrap: anywhere;
  }

  .main-action {
    display: flex;
    justify-content: center;
    margin-top: 24px;
  }

  .unsupported-box {
    max-width: 360px;
    margin-top: 120px;
    padding: 20px;
    border: 1px solid rgba(248, 113, 113, 0.35);
    border-radius: 18px;
    background: rgba(239, 68, 68, 0.12);
    color: #fecaca;
    text-align: center;
  }

  @media (max-height: 620px) {
    .join-page {
      justify-content: flex-start;
      gap: 16px;
      overflow-y: auto;
    }

    .join-card {
      margin-bottom: 0;
    }

    .join-header {
      margin-bottom: 14px;
    }
  }
</style>
