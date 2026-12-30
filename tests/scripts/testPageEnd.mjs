// Ends a test page that starts with `<body hidden>`
export const TEST_PAGE_END = `<p id="tick" style="position:absolute;color:transparent"></p>
<script>
// iOS WebKit ignores a tap that began before the first frame of a page
requestAnimationFrame(() => requestAnimationFrame(() => { document.body.hidden = false; }));

// Android WebView before 150 can read a page as empty until the children of a node change. It builds the tree of the
// page when a case first reads the screen, so a single change could come too early.
if (/Android/.test(navigator.userAgent)) {
  const tick = document.getElementById('tick');
  setInterval(() => { tick.textContent = tick.textContent ? '' : '.'; }, 1000);
}
</script>`;
