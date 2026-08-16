import assert from "node:assert/strict";
import test from "node:test";

test("terminal task completion errors offer a route back to the task list", async () => {
  let recovery = {};
  try {
    recovery = await import("../src/lib/gameActionRecovery.ts");
  } catch {
    // The first TDD run intentionally reaches this branch before the helper exists.
  }

  assert.equal(typeof recovery.taskCompletionRecovery, "function");
  assert.equal(recovery.taskCompletionRecovery("TASK_NOT_ACTIVE"), "return");
  assert.equal(recovery.taskCompletionRecovery("TASK_NOT_ASSIGNED"), "return");
  assert.equal(recovery.taskCompletionRecovery("TASK_ALREADY_COMPLETED"), "return");
  assert.equal(recovery.taskCompletionRecovery("PLAYER_HACKED"), "retry");
  assert.equal(recovery.taskCompletionRecovery("ACTION_TIMEOUT"), "retry");
});
