package org.mytonwallet.app

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.mywallet.app_air.walletcore.WalletCore
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** The SDK web view holds only its bundled page, and only that page's main frame reaches native calls */
@RunWith(AndroidJUnit4::class)
class SdkPageBoundaryTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val context = instrumentation.targetContext

  // One test, because the runner closes the activity after each test, which takes the SDK web view with it
  @Test
  fun sdkPageKeepsNativeCallsToItself() {
    startWallet()
    val frameCall =
      runSdk(
        """
            const callbacks = window.airBridge.nativeCallCallbacks;
            let isFrameAnswered = false;
            callbacks[-100] = () => { isFrameAnswered = true; };
            // The frame holds the object as the page does, and reports so once it has posted
            const frameBridge = new Promise(resolve => {
              window.addEventListener('message', event => resolve(event.data.frameBridge), { once: true });
            });
            const frame = document.createElement('iframe');
            frame.srcdoc = '<script>androidApp.postMessage(JSON.stringify(["nativeCall", -100, "airStorageKeys"]));'
              + 'parent.postMessage({ frameBridge: typeof androidApp }, "*")</script>';
            document.body.append(frame);
            const frameBridgeType = await frameBridge;
            // Native calls are served in order, so the frame's call, had it been taken, would be answered first
            const answer = await new Promise(resolve => {
              callbacks[-101] = resolve;
              androidApp.postMessage(JSON.stringify(['nativeCall', -101, 'airStorageKeys']));
            });
            await new Promise(resolve => setTimeout(resolve, 1000));
            delete callbacks[-100];
            delete callbacks[-101];
            return { frameBridgeType, isFrameAnswered, isPageAnswered: answer.ok };
        """,
      )
    assertEquals("object", frameCall.getString("frameBridgeType"))
    assertTrue(frameCall.getBoolean("isPageAnswered"))
    assertFalse("A frame of the SDK page reached a native call", frameCall.getBoolean("isFrameAnswered"))

    runSdk("window.boundaryMarker = 'loaded once'; return {};")
    assertStaysOnPage("location.href = 'index.html?navigated';")
    assertStaysOnPage("location.reload();")
    // The web view does not ask `shouldOverrideUrlLoading` about a POST
    assertStaysOnPage(postTo("https://example.com/"))

    // A POST that makes no request replaces the page, and the SDK goes with it as after a renderer crash
    val replacedBridge = requireNotNull(WalletCore.bridge)
    instrumentation.runOnMainSync { replacedBridge.evaluateJavascript(postTo("about:blank"), null) }
    waitFor("The SDK bridge was not replaced") { WalletCore.bridge !== replacedBridge && WalletCore.isBridgeReady }
    assertTrue(replacedBridge.isRenderProcessGone)
    assertEquals("file:///android_asset/js/index.html", runSdk("return { href: location.href };").getString("href"))
  }

  private fun postTo(url: String) =
    """
        const form = document.createElement('form');
        form.method = 'post';
        form.action = '$url';
        document.body.append(form);
        form.submit();
    """

  private fun assertStaysOnPage(navigation: String) {
    runSdk("$navigation return {};")
    // A page of the app's own assets loads at once, and a request without a network fails as fast
    Thread.sleep(2000)
    val page = runSdk("return { marker: window.boundaryMarker, href: location.href };")
    assertEquals("The SDK page navigated away: $navigation", "loaded once", page.optString("marker"))
    assertEquals("file:///android_asset/js/index.html", page.getString("href"))
  }

  private fun waitFor(
    message: String,
    ready: () -> Boolean,
  ) {
    repeat(300) {
      if (ready()) return
      Thread.sleep(100)
    }
    error(message)
  }

  private fun startWallet() {
    instrumentation.startActivitySync(
      Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
    waitFor("SDK bridge did not start") { WalletCore.isBridgeReady }
  }

  private fun runSdk(body: String): JSONObject {
    val result = CompletableFuture<String>().orTimeout(30, TimeUnit.SECONDS)
    val bridge = requireNotNull(WalletCore.bridge)

    fun poll(): Unit =
      bridge.evaluateJavascript("window.boundaryProbe") {
        if (it == "null" && !result.isDone) bridge.postDelayed({ poll() }, 100) else result.complete(it)
      }
    instrumentation.runOnMainSync {
      bridge.evaluateJavascript(
        """
                window.boundaryProbe = null;
                (async () => {
                  try {
                    window.boundaryProbe = await (async () => { $body })();
                  } catch (error) {
                    window.boundaryProbe = { error: String(error?.stack ?? error) };
                  }
                })();
            """,
        null,
      )
    }
    bridge.post { poll() }
    return JSONObject(result.get()).also { assertFalse(it.toString(), it.has("error")) }
  }
}
