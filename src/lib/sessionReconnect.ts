import type { Color } from "./types";

export type StoredGameSession = {
  playerId: string;
  lobbyId: string;
  color: Color;
};

export const AUXILIARY_SESSION_KEY = "protocol150AuxiliarySession";
const SCAN_RECONNECT_TIMEOUT_MS = 10_000;

type ScanReconnectResponse = {
  success: boolean;
  lobby?: any;
  color?: Color;
};

type ScanReconnectSocket = {
  connected: boolean;
  on: (event: string, handler: (payload?: any) => void) => unknown;
  off: (event: string, handler: (payload?: any) => void) => unknown;
  emit: (event: string, payload: any) => unknown;
};

export type ScanReconnectResult =
  | { status: "success"; lobby: any; color: Color }
  | { status: "rejected" }
  | { status: "timeout" };

export function routeOwnsSessionReconnect(routeId: string | null) {
  return routeId === "/adminlinks" || routeId === "/scan";
}

export function routeNeedsSessionReconnect(routeId: string | null) {
  return ![
    "/",
    "/join",
    "/scan",
    "/rules",
    "/adminlinks",
    "/admin",
    "/testNfc",
  ].includes(routeId ?? "");
}

export function buildScanReconnectPayload(gameInfo: StoredGameSession) {
  return { ...gameInfo, purpose: "scan" as const };
}

export function scanRouteUsesAuxiliarySession(context: string | null) {
  return context !== "primary";
}

export function reconnectScanSession(
  socket: ScanReconnectSocket,
  gameInfo: StoredGameSession,
  timeoutMs = SCAN_RECONNECT_TIMEOUT_MS
): Promise<ScanReconnectResult> {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (result: ScanReconnectResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.off("connect", sendReconnect);
      socket.off("reconnected", onReconnect);
      resolve(result);
    };

    const onReconnect = (response?: ScanReconnectResponse) => {
      if (
        response?.success === true &&
        response.lobby != null &&
        response.color != null
      ) {
        finish({
          status: "success",
          lobby: response.lobby,
          color: response.color,
        });
      } else {
        finish({ status: "rejected" });
      }
    };

    const sendReconnect = () => {
      if (!socket.connected || settled) return;
      socket.off("connect", sendReconnect);
      socket.on("reconnected", onReconnect);
      socket.emit("reconnect", buildScanReconnectPayload(gameInfo));
    };

    const timeout = setTimeout(
      () => finish({ status: "timeout" }),
      timeoutMs
    );

    if (socket.connected) sendReconnect();
    else socket.on("connect", sendReconnect);
  });
}

export function buildSessionReconnectPayload(
  gameInfo: StoredGameSession,
  auxiliary: boolean,
  forcePrimary = false
) {
  return auxiliary && !forcePrimary
    ? buildScanReconnectPayload(gameInfo)
    : gameInfo;
}

export function canRestoreReplacedSession(connectionState: string) {
  return connectionState === "replaced";
}

export function isReversePlayerSyncConfirmation(
  playerSync: { state?: string; partnerColor?: Color | null } | null | undefined,
  targetColor: Color
) {
  return (
    playerSync?.state === "incoming" &&
    playerSync.partnerColor === targetColor
  );
}
