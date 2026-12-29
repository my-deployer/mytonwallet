package org.mytonwallet.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.core.splashscreen.SplashScreen;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import io.mywallet.app_air.airasframework.airLauncher.AirLauncher;
import io.mywallet.app_air.airasframework.airLauncher.LaunchConfig;

/*
  Application entry point.
    - Triggers AirLauncher.
    - Only passes deeplink data into active activity and finishes itself if any activities are already open.
    - Plays splash-screen for My Wallet Air (This flow may be enhanced later)
 */
public class MainActivity extends BaseActivity {
  private static final String SYSTEM_WEBVIEW_PACKAGE = "com.google.android.webview";

  @Override
  public void onCreate(Bundle savedInstanceState) {
    Log.i("WalletAirApplication", "Main Activity Created");
    boolean shouldAnimateSplash = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      Build.VERSION.SDK_INT > Build.VERSION_CODES.TIRAMISU;
    SplashScreen splashScreen = shouldAnimateSplash ? SplashScreen.installSplashScreen(this) : null;
    super.onCreate(savedInstanceState);

    if (!isWebViewAvailable()) {
      showWebViewUnavailableDialog();
      return;
    }
    // `JSWebViewBridge` does not start the SDK without it, and the app would wait for the SDK forever
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      showWebViewOutdatedDialog();
      return;
    }

    LaunchConfig.recordAppOpened(this);
    Activity activity = this;
    boolean isLaunchedByOwnPackage = AirLauncher.isLaunchedByOwnPackage(activity);

    AirLauncher airLauncher = AirLauncher.getInstance();

    // Do not let MainActivity open again if My Wallet Air is already on, just pass deeplink to handle, if required.
    if (airLauncher != null && airLauncher.getIsOnTheAir()) {
      if (!airLauncher.handle(activity, getIntent(), isLaunchedByOwnPackage)) {
        // The system can remove the task with Air's window and keep the process. Nothing is left to return to then.
        airLauncher.bringAirToFront(activity);
      }
      finish();
      return;
    }

    makeStatusBarTransparent();
    makeNavigationBarTransparent();

    // An instance may exist already, started for a widget before any window
    if (airLauncher == null) {
      airLauncher = new AirLauncher(this);
      AirLauncher.setInstance(airLauncher);
    }
    airLauncher.handle(getIntent(), isLaunchedByOwnPackage);
    if (splashScreen != null) {
      splashScreen.setKeepOnScreenCondition(() -> !AirLauncher.getInstance().getIsOnTheAir());
    }
    airLauncher.soarIntoAir(this);
  }

  @Override
  protected void onNewIntent(@NonNull Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    AirLauncher airLauncher = AirLauncher.getInstance();
    if (airLauncher != null) {
      airLauncher.handle(this, intent, AirLauncher.isLaunchedByOwnPackage(this));
    }
  }

  private boolean isWebViewAvailable() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      if (WebViewCompat.getCurrentWebViewPackage(this) == null) {
        return false;
      }
    }
    try {
      new WebView(this).destroy();
      return true;
    } catch (Throwable t) {
      Log.e("WalletAirApplication", "WebView unavailable", t);
      return false;
    }
  }

  private void showWebViewUnavailableDialog() {
    showWebViewDialog(
      "WebView not available",
      "This application needs Android System WebView to run. Please install or enable it from the Play Store, then reopen the app.",
      SYSTEM_WEBVIEW_PACKAGE
    );
  }

  private void showWebViewOutdatedDialog() {
    // Chrome provides the web view on some Android versions, so the app to update is the current provider
    PackageInfo provider = WebViewCompat.getCurrentWebViewPackage(this);
    String packageName = provider != null ? provider.packageName : SYSTEM_WEBVIEW_PACKAGE;
    CharSequence name = provider != null && provider.applicationInfo != null
      ? provider.applicationInfo.loadLabel(getPackageManager())
      : "Android System WebView";
    showWebViewDialog(
      "Update required",
      "The version of " + name + " on this device is too old to run this application. Please update it from the Play Store, then reopen the app.",
      packageName
    );
  }

  private void showWebViewDialog(String title, String message, String storePackageName) {
    new AlertDialog.Builder(this)
      .setTitle(title)
      .setMessage(message)
      .setCancelable(false)
      .setPositiveButton("Open Play Store", (dialog, which) -> {
        openInStore(storePackageName);
        finish();
      })
      .setNegativeButton("Close", (dialog, which) -> finish())
      .show();
  }

  private void openInStore(String packageName) {
    Intent intent = new Intent(Intent.ACTION_VIEW,
      Uri.parse("market://details?id=" + packageName));
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    try {
      startActivity(intent);
    } catch (ActivityNotFoundException e) {
      Intent web = new Intent(Intent.ACTION_VIEW,
        Uri.parse("https://play.google.com/store/apps/details?id=" + packageName));
      web.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      try {
        startActivity(web);
      } catch (ActivityNotFoundException ignored) {
      }
    }
  }
}
