function browserOrigin() {
  return typeof window !== "undefined"
    ? window.location.origin
    : "https://protocol150.invalid";
}

/**
 * Extract a game tag only from a trusted /scan link. Plain legacy tags are
 * returned unchanged and validated separately.
 *
 * @param {string} contents
 * @param {string} [expectedOrigin]
 */
export function normalizeScanTag(contents, expectedOrigin = browserOrigin()) {
  const value = contents.trim();

  try {
    const trustedOrigin = new URL(expectedOrigin).origin;
    const url = new URL(value, trustedOrigin);
    const tag = url.searchParams.get("tag");
    if (
      tag &&
      url.origin === trustedOrigin &&
      url.pathname.replace(/\/+$/, "") === "/scan"
    ) {
      return tag.trim();
    }
  } catch {
    // Plain task/player/firewall tags are returned unchanged below.
  }

  return value;
}

/** @param {string} tag */
export function isRecognizedScanTag(tag) {
  return /^(?:meeting|task:[a-z][a-z0-9-]*|player:[a-z]+|firewall:[01])$/.test(
    tag
  );
}

/**
 * @param {string} tag
 * @param {"qr" | "nfc"} method
 */
export function buildInAppScanUrl(tag, method) {
  const params = new URLSearchParams({
    tag,
    source: method,
    context: "primary",
  });
  return `/scan?${params.toString()}`;
}
