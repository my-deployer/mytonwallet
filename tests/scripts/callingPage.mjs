// A page for the in-app browser that never stops calling the wallet: each of its frames sends the Android bridge
// object the first message of a new document, then reloads. A frame names the page once it has sent one.
export function renderCallingPage() {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>No wallet to call</title>
${'<iframe src="/calling-page/frame"></iframe>\n'.repeat(12)}`;
}

export function renderCallingFrame() {
  return `<!doctype html><meta charset="utf-8">
<script>
if (window._mywalletAirBridge) {
  window._mywalletAirBridge.postMessage('{}');
  parent.document.title = 'Calling page';
}
setTimeout(() => location.reload(), 1);
</script>`;
}
