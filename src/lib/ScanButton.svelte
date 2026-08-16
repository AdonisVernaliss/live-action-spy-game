<script lang="ts">
  import { createEventDispatcher, onDestroy } from "svelte";
  import { scanNfc } from "./util";
  import { isRecognizedScanTag, normalizeScanTag } from "./scanTag.js";
  import QrCameraScanner from "./QrCameraScanner.svelte";
  import { devNotiStore } from "./stores";
  import { t } from "$lib/i18n";
  import type { ScanMode } from "$lib/types";
  import { scanModeAllows } from "../../server/consts";

  const dispatch = createEventDispatcher<{
    scanned: { result: string; method: "qr" | "nfc" };
  }>();
  const NFC_SCAN_TIMEOUT = 8;

  export let disabled = false;
  export let mode: ScanMode = "qr";

  let qrOpen = false;
  let nfcScanning = false;
  let cancelNfcScan: (() => void) | null = null;
  let scanAttempt = 0;
  let msg = "";

  $: qrEnabled = scanModeAllows(mode, "qr");
  $: nfcEnabled = scanModeAllows(mode, "nfc");

  function dispatchScan(contents: string, method: "qr" | "nfc") {
    const normalizedTag = normalizeScanTag(contents);
    if (!isRecognizedScanTag(normalizedTag)) {
      msg = $t("scan.unknown");
      return;
    }
    devNotiStore.set(`Dispatching ${method.toUpperCase()} scan result ${normalizedTag}`);
    dispatch("scanned", { result: normalizedTag, method });
  }

  function openQrScanner() {
    if (disabled || !qrEnabled) return;
    msg = "";
    qrOpen = true;
  }

  function handleQrScanned(event: CustomEvent<{ result: string }>) {
    qrOpen = false;
    dispatchScan(event.detail.result, "qr");
  }

  function webNfcSupported() {
    return typeof window !== "undefined" && "NDEFReader" in window;
  }

  async function toggleNfcScan() {
    if (disabled || !nfcEnabled) return;
    if (nfcScanning) {
      cancelNfcScanning();
      return;
    }
    if (!webNfcSupported()) {
      msg = $t("scan.nfcUnsupported");
      return;
    }

    const attempt = ++scanAttempt;
    msg = "";
    nfcScanning = true;
    const [cancel, scanPromise] = scanNfc({ timeOutSecs: NFC_SCAN_TIMEOUT });
    cancelNfcScan = cancel;
    const result = await scanPromise;
    if (attempt !== scanAttempt) return;

    nfcScanning = false;
    cancelNfcScan = null;
    if (result != null) dispatchScan(result, "nfc");
  }

  function cancelNfcScanning() {
    cancelNfcScan?.();
    cancelNfcScan = null;
    scanAttempt += 1;
    nfcScanning = false;
  }

  onDestroy(() => {
    cancelNfcScanning();
    qrOpen = false;
  });
</script>

<div class:hybrid={qrEnabled && nfcEnabled} class="scan-controls">
  {#if nfcEnabled}
    <button
      type="button"
      data-scan-button="nfc"
      class:scanning={nfcScanning}
      disabled={disabled}
      aria-pressed={nfcScanning}
      on:click={toggleNfcScan}
    >
      {$t("scan.nfcAction")}
      {#if nfcScanning}<small>{$t("scan.scanning")}</small>{/if}
    </button>
  {/if}

  {#if qrEnabled}
    <button
      type="button"
      data-scan-button="qr"
      disabled={disabled}
      on:click={openQrScanner}
    >
      {$t("scan.qrAction")}
    </button>
  {/if}
</div>

{#if msg}<p class="scan-message" role="status">{msg}</p>{/if}

{#if qrOpen}
  <QrCameraScanner
    on:scanned={handleQrScanned}
    on:close={() => (qrOpen = false)}
  />
{/if}

<style>
  .scan-controls {
    width: min(100%, 22rem);
    display: flex;
    justify-content: center;
    gap: 10px;
  }

  button {
    width: min(100%, 18rem);
    min-width: min(12rem, 100%);
    min-height: 64px;
    padding: 0 20px;
    border: 1px solid rgb(22, 163, 74);
    border-radius: 12px;
    background: rgba(0, 0, 0, 0.24);
    color: white;
    font-size: 16px;
    font-weight: 850;
    touch-action: manipulation;
    user-select: none;
    -webkit-touch-callout: none;
  }

  .hybrid button {
    min-width: 0;
    padding-inline: 12px;
  }

  button small {
    display: block;
    margin-top: 3px;
    color: rgba(255, 255, 255, 0.68);
    font-size: 10px;
  }

  button:disabled {
    color: #9ca3af;
    opacity: 0.58;
  }

  button.scanning {
    background-image: linear-gradient(
      to right,
      rgb(34, 197, 94),
      rgb(21, 128, 61),
      rgb(20, 83, 45)
    );
    background-size: 300% 100%;
    animation: gradient-animation 2s linear infinite;
  }

  .scan-message {
    max-width: min(100%, 22rem);
    margin: 8px auto 0;
    color: rgba(255, 255, 255, 0.66);
    font-size: 11px;
    line-height: 1.4;
    text-align: center;
  }

  @keyframes gradient-animation {
    from { background-position: 0 0; }
    to { background-position: 200% 0; }
  }

  @media (max-width: 380px) {
    .scan-controls.hybrid {
      width: 100%;
      gap: 7px;
    }

    .hybrid button {
      font-size: 14px;
    }
  }
</style>
