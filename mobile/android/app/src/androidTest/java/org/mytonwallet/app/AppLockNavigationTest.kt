package org.mytonwallet.app

import android.content.Intent
import android.graphics.Rect
import android.view.View
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.walletcontext.WalletContextManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import io.mywallet.app_air.uicomponents.R as UIComponentsR

@RunWith(AndroidJUnit4::class)
class AppLockNavigationTest {
  @Test
  fun finishingAnActionWhileLockedClosesItsScreensOnlyAfterUnlock() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    instrumentation.startActivitySync(
      Intent(instrumentation.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
    runBlocking(Dispatchers.Main) {
      withTimeout(30_000) {
        val window = awaitAppWindow()
        try {
          val original = requireNotNull(window.topNavigationController)
          val sheet = window.presentScreen()
          val confirmation = window.presentScreen()
          val lock = window.presentScreen(isLock = true)
          val completions = mutableListOf<String>()

          window.dismissNav(lock, animated = false)
          assertFalse(window.dismissLockScreen(confirmation, {}) {})
          window.dismissLastNav {
            completions += "confirmation"
            window.dismissLastNav {
              completions += "sheet"
            }
          }
          yield()
          while (window.isAnimating) delay(20)
          assertEquals(listOf(sheet, confirmation, lock), window.navigationControllers.takeLast(3))
          assertTrue(completions.isEmpty())

          val pending = window.screen()
          val presented = CompletableDeferred<Unit>()
          assertTrue(
            window.dismissLockScreen(lock, { completions += "unlock" }) {
              completions += "open link"
              window.present(pending, animated = false) { presented.complete(Unit) }
            },
          )
          presented.await()
          assertEquals(listOf("unlock", "confirmation", "sheet", "open link"), completions)
          assertEquals(listOf(original, pending), window.navigationControllers)

          val secondLock = window.presentScreen(isLock = true)
          val unlock = CompletableDeferred<Unit>()
          val closed = CompletableDeferred<Boolean>()
          pending.closeFlow {
            closed.complete(it)
            window.topViewController?.showAlert("Partial result", "4 of 5 sent")
          }
          window.dismissNav(original, animated = false)
          val next = window.screen()
          val nextPresented = CompletableDeferred<Unit>()
          window.present(next, animated = false) { nextPresented.complete(Unit) }
          yield()
          while (window.isAnimating) delay(20)
          assertEquals(listOf(original, pending, secondLock), window.navigationControllers)
          assertTrue(window.dismissLockScreen(secondLock, {}) { unlock.complete(Unit) })
          assertTrue(closed.await())
          assertEquals("4 of 5 sent", window.awaitDialogMessage())
          assertSame(original, window.topNavigationController)
          assertFalse(unlock.isCompleted)
          window.windowView.findViewById<View>(UIComponentsR.id.dialog_action).performClick()
          unlock.await()
          nextPresented.await()
          assertEquals(listOf(original, next), window.navigationControllers)

          // Two SDK restarts in the background leave the second root waiting for layout when the lock arrives.
          val root = window.screen()
          val rootLock = window.screen(isLock = true)
          val rootLockPresented = CompletableDeferred<Unit>()
          val rootUnlocked = CompletableDeferred<Unit>()
          window.replace(window.screen(), animated = false)
          window.replace(root, animated = false)
          window.present(rootLock, animated = false) { rootLockPresented.complete(Unit) }
          rootLockPresented.await()
          assertEquals(listOf(root, rootLock), window.navigationControllers)
          assertTrue(window.dismissLockScreen(rootLock, {}) { rootUnlocked.complete(Unit) })
          rootUnlocked.await()
          assertEquals(listOf(root), window.navigationControllers)
          assertTrue(root.isShown)

          // The screen under the lock still counts as visible until the lock's first layout.
          val dialogLock = window.screen(isLock = true)
          val dialogLockPresented = CompletableDeferred<Unit>()
          val dialogUnlocked = CompletableDeferred<Unit>()
          val covered = root.viewControllers.last()
          var cancelledDismissals = 0
          window.present(dialogLock, animated = false) { dialogLockPresented.complete(Unit) }
          assertFalse(covered.isDisappeared)
          covered.showAlert("Late result", "Shown after unlock")
          covered.showAlert("Late question", "Never shown").apply {
            setOnDismissListener { cancelledDismissals++ }
            dismiss()
          }
          dialogLockPresented.await()
          while (window.isAnimating) delay(20)
          assertNull(window.windowView.findViewById<View>(UIComponentsR.id.dialog_message))
          assertEquals(1, cancelledDismissals)
          dialogLock.viewControllers.last().showAlert("Lock", "Shown over the lock")
          assertEquals("Shown over the lock", window.awaitDialogMessage())
          window.closeDialog()
          assertTrue(window.dismissLockScreen(dialogLock, {}) { dialogUnlocked.complete(Unit) })
          assertEquals("Shown after unlock", window.awaitDialogMessage())
          assertFalse(dialogUnlocked.isCompleted)
          window.closeDialog()
          dialogUnlocked.await()
          assertEquals(1, cancelledDismissals)

          window.presentScreen(isLock = true)
          window.dismissToRoot { completions += "signed-out flow" }
          val intro = window.screen()
          window.replaceAfterSignOut(intro)
          while (window.isAnimating) delay(20)
          assertSame(intro, window.topNavigationController)
          assertFalse(window.isAppLocked)
          assertFalse("signed-out flow" in completions)
        } finally {
          window.finish()
        }
      }
    }
  }

  private suspend fun awaitAppWindow(): WWindow {
    val monitor = ActivityLifecycleMonitorRegistry.getInstance()
    while (true) {
      // The notification permission prompt can pause the activity on a fresh install.
      val window =
        (monitor.getActivitiesInStage(Stage.RESUMED) + monitor.getActivitiesInStage(Stage.PAUSED))
          .filterIsInstance<WWindow>()
          .singleOrNull()
      if (window != null && !window.isAnimating && WalletContextManager.delegate?.get()?.isAppUnlocked() == true) {
        return window
      }
      delay(20)
    }
  }

  private suspend fun WWindow.awaitDialogMessage(): String {
    while (true) {
      val message = windowView.findViewById<TextView>(UIComponentsR.id.dialog_message)
      if (message?.isShown == true && message.alpha == 1f && message.getGlobalVisibleRect(Rect())) {
        return message.text.toString()
      }
      delay(20)
    }
  }

  private suspend fun WWindow.closeDialog() {
    windowView.findViewById<View>(UIComponentsR.id.dialog_action).performClick()
    while (windowView.findViewById<View>(UIComponentsR.id.dialog_message) != null) delay(20)
  }

  private fun WWindow.screen(isLock: Boolean = false): WNavigationController {
    val screen =
      object : WViewController(this@screen) {
        @Suppress("ktlint:standard:property-naming")
        override val TAG = "TestScreen"
        override val isLockedScreen = isLock
      }
    return WNavigationController(this).apply { setRoot(screen) }
  }

  private suspend fun WWindow.presentScreen(isLock: Boolean = false): WNavigationController {
    val nav = screen(isLock)
    val presented = CompletableDeferred<Unit>()
    present(nav, animated = false) { presented.complete(Unit) }
    presented.await()
    return nav
  }
}
