<script lang="ts">
  import { createEventDispatcher, onMount } from "svelte";
  import QrScanner from "qr-scanner";
  import { t } from "$lib/i18n";

  const dispatch = createEventDispatcher<{
    scanned: { result: string };
    close: void;
  }>();

  let video: HTMLVideoElement;
  let scanner: QrScanner | null = null;
  let starting = true;
  let error = "";
  let finished = false;

  function destroyScanner() {
    scanner?.destroy();
    scanner = null;
  }

  function closeScanner() {
    if (finished) return;
    finished = true;
    destroyScanner();
    dispatch("close");
  }

  onMount(() => {
    scanner = new QrScanner(
      video,
      (result) => {
        if (finished) return;
        finished = true;
        destroyScanner();
        dispatch("scanned", { result: result.data });
      },
      {
        preferredCamera: "environment",
        maxScansPerSecond: 10,
        highlightScanRegion: true,
        highlightCodeOutline: true,
        returnDetailedScanResult: true,
      }
    );

    void scanner.start()
      .then(() => {
        if (!finished) starting = false;
      })
      .catch(() => {
        destroyScanner();
        starting = false;
        error = $t("scan.cameraDenied");
      });

    return destroyScanner;
  });
</script>

<div class="camera-shell" role="dialog" aria-modal="true" aria-labelledby="qr-camera-title">
  <video bind:this={video} autoplay muted playsinline></video>
  <div class="camera-shade" aria-hidden="true"></div>

  <header>
    <div>
      <p>QR · CAMERA</p>
      <h2 id="qr-camera-title">{$t("scan.qrTitle")}</h2>
    </div>
    <button type="button" aria-label={$t("scan.closeCamera")} on:click={closeScanner}>×</button>
  </header>

  <div class="scan-frame" aria-hidden="true"><span></span></div>

  <footer>
    {#if error}
      <p class="error">{error}</p>
    {:else if starting}
      <p>{$t("scan.cameraStarting")}</p>
    {:else}
      <p>{$t("scan.qrHint")}</p>
    {/if}
    <button class="close-button" type="button" on:click={closeScanner}>
      {$t("scan.closeCamera")}
    </button>
  </footer>
</div>

<style>
  .camera-shell {
    position: fixed;
    z-index: 1000;
    inset: 0;
    min-height: 100dvh;
    overflow: hidden;
    background: #020403;
    color: white;
  }

  video,
  .camera-shade {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  video {
    object-fit: cover;
  }

  .camera-shade {
    background:
      linear-gradient(to bottom, rgba(0, 0, 0, 0.72), transparent 25%, transparent 68%, rgba(0, 0, 0, 0.84)),
      radial-gradient(circle at center, transparent 0 32%, rgba(0, 0, 0, 0.2) 62%, rgba(0, 0, 0, 0.55));
    pointer-events: none;
  }

  header,
  footer {
    position: absolute;
    z-index: 2;
    left: 0;
    right: 0;
    padding-left: max(18px, env(safe-area-inset-left));
    padding-right: max(18px, env(safe-area-inset-right));
  }

  header {
    top: 0;
    padding-top: max(18px, env(safe-area-inset-top));
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
  }

  header p,
  header h2,
  footer p {
    margin: 0;
  }

  header p {
    color: #86efac;
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.16em;
  }

  header h2 {
    margin-top: 4px;
    font-size: 20px;
  }

  header button {
    width: 44px;
    height: 44px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.48);
    color: white;
    font-size: 28px;
    line-height: 1;
  }

  .scan-frame {
    position: absolute;
    z-index: 2;
    top: 50%;
    left: 50%;
    width: min(72vw, 310px);
    aspect-ratio: 1;
    transform: translate(-50%, -54%);
    border: 2px solid rgba(134, 239, 172, 0.82);
    border-radius: 22px;
    box-shadow: 0 0 0 999px rgba(0, 0, 0, 0.12), 0 0 38px rgba(34, 197, 94, 0.2);
  }

  .scan-frame span {
    position: absolute;
    left: 9%;
    right: 9%;
    top: 50%;
    height: 2px;
    background: linear-gradient(90deg, transparent, #86efac, transparent);
    box-shadow: 0 0 14px #22c55e;
    animation: scan-line 1.8s ease-in-out infinite alternate;
  }

  footer {
    bottom: 0;
    padding-bottom: max(20px, calc(env(safe-area-inset-bottom) + 12px));
    display: grid;
    justify-items: center;
    gap: 14px;
    text-align: center;
  }

  footer p {
    max-width: 340px;
    color: rgba(255, 255, 255, 0.78);
    font-size: 13px;
    line-height: 1.45;
  }

  footer p.error {
    color: #fecaca;
  }

  .close-button {
    min-width: 180px;
    padding: 11px 18px;
    border: 1px solid rgba(255, 255, 255, 0.24);
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.52);
    color: white;
    font-weight: 800;
  }

  @keyframes scan-line {
    from { transform: translateY(-92px); }
    to { transform: translateY(92px); }
  }

  @media (prefers-reduced-motion: reduce) {
    .scan-frame span { animation: none; }
  }
</style>
