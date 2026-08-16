export type TaskCompletionRecovery = "retry" | "return";

const TERMINAL_TASK_ERRORS = new Set([
  "TASK_NOT_ACTIVE",
  "TASK_NOT_ASSIGNED",
  "TASK_ALREADY_COMPLETED",
  "PLAYER_NOT_ALIVE",
  "INVALID_GAME_STATE",
]);

export function taskCompletionRecovery(
  code: string
): TaskCompletionRecovery {
  return TERMINAL_TASK_ERRORS.has(code) ? "return" : "retry";
}
