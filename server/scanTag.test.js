import assert from "node:assert/strict";
import test from "node:test";
import * as scanTags from "../src/lib/scanTag.js";

const { buildInAppScanUrl, isRecognizedScanTag, normalizeScanTag } = scanTags;

const origin = "https://p150.a-vernalis.com";

test("plain game tags and same-origin scan links are accepted", () => {
  assert.equal(normalizeScanTag("player:green", origin), "player:green");
  assert.equal(
    normalizeScanTag(`${origin}/scan?tag=task%3Awiretap1&source=qr`, origin),
    "task:wiretap1"
  );
  assert.equal(isRecognizedScanTag("meeting"), true);
  assert.equal(isRecognizedScanTag("firewall:1"), true);
});

test("foreign and unrelated QR links cannot masquerade as game tags", () => {
  const foreign = "https://example.com/scan?tag=player%3Agreen";
  const unrelated = `${origin}/offer?tag=meeting`;

  assert.equal(normalizeScanTag(foreign, origin), foreign);
  assert.equal(normalizeScanTag(unrelated, origin), unrelated);
  assert.equal(isRecognizedScanTag(foreign), false);
  assert.equal(isRecognizedScanTag("task:"), false);
});

test("the in-app scanner keeps the primary player tab primary", () => {
  assert.equal(typeof buildInAppScanUrl, "function");
  assert.equal(
    buildInAppScanUrl("task:wiretap1", "qr"),
    "/scan?tag=task%3Awiretap1&source=qr&context=primary"
  );
});
