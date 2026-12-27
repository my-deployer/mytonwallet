package org.mytonwallet.app

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.mywallet.app_air.walletcontext.secureStorage.WSecureStorage
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.api.resetAccounts
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** A reset made while no SDK bridge is ready wipes the wallets only after the writes a closed bridge still makes */
@RunWith(AndroidJUnit4::class)
class AccountResetOrderTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val context = instrumentation.targetContext

  @Test
  fun closedBridgeWriteDoesNotBringWalletsBackAfterReset() {
    startWallet()
    val reset = CompletableFuture<Boolean?>()
    instrumentation.runOnMainSync {
      WalletCore.destroyBridge()
      assertFalse(WalletCore.isBridgeReady)
      val closed = JSWebViewBridge.JsWebInterface(JSWebViewBridge(context))
      // Writes that keep the bridge worker busy, then the one that would bring a wallet back
      repeat(200) { closed.receive(storageWrite(it, "resetProbe$it", "x".repeat(2048))) }
      closed.receive(storageWrite(200, "accounts", """{"restored":{}}"""))
      closed.dispose()
      WalletCore.resetAccounts { didReset, _ -> reset.complete(didReset) }
    }
    assertEquals(true, reset.get(30, TimeUnit.SECONDS))
    // The queued writes take about a second; a write landing after the wipe would show up well within this time
    repeat(100) {
      assertEquals("A closed bridge's write landed after the reset", "", WSecureStorage.getSecValue("accounts"))
      Thread.sleep(100)
    }
  }

  private fun startWallet() {
    instrumentation.startActivitySync(
      Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
    repeat(300) {
      if (WalletCore.isBridgeReady) return
      Thread.sleep(100)
    }
    error("SDK bridge did not start")
  }

  private fun storageWrite(
    requestNumber: Int,
    key: String,
    value: String,
  ) = JSONArray(listOf("nativeCall", requestNumber, "airStorageSetItem", key)).toString() + "\n" + value
}
