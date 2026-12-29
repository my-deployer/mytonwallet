package io.mywallet.app_air.walletcore

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.squareup.moshi.JsonAdapter
import com.squareup.moshi.JsonReader
import com.squareup.moshi.Moshi
import io.mywallet.app_air.native_enclave.EnclaveManager
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.toJSONString
import io.mywallet.app_air.walletbasecontext.utils.toUriOrNull
import io.mywallet.app_air.walletcontext.installationStorage.WInstallationStorage
import io.mywallet.app_air.walletcontext.sdkStorage.WSdkInstallationStorage
import io.mywallet.app_air.walletcontext.sdkStorage.WSdkStorage
import io.mywallet.app_air.walletcontext.secureStorage.WSecureStorage
import io.mywallet.app_air.walletcontext.utils.ensureMainThread
import io.mywallet.app_air.walletcore.addons.CoreAddon
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.readToken
import io.mywallet.app_air.walletcore.moshi.api.ApiTokenUpdateKind
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.stores.AuthStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.EnvironmentStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.io.ByteArrayInputStream
import java.lang.reflect.Type
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okio.Buffer
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal suspend fun <T> consumeBridgeQueue(
    channel: ReceiveChannel<T>,
    process: suspend (T) -> Unit,
    onFailure: (T, Throwable) -> Unit
) {
    for (item in channel) {
        try {
            process(item)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            onFailure(item, e)
        }
    }
}

internal class SerialBridgeEventQueue<T>(
    dispatcher: CoroutineDispatcher = Dispatchers.Default,
    process: suspend (T) -> Unit,
    onFailure: (T, Throwable) -> Unit
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val channel = Channel<T>(Channel.UNLIMITED)

    init {
        scope.launch {
            consumeBridgeQueue(channel, process, onFailure)
        }
    }

    fun trySend(item: T): Boolean = channel.trySend(item).isSuccess

    fun dispose() {
        channel.close()
        scope.cancel()
    }
}

/**
 * `MyWallet/26.9.9 (66330)` - the version name a person reads and the version code that
 * identifies one build, in the same shape the iOS web view appends.
 */
private fun clientUserAgentToken(context: Context): String {
    val packages = context.packageManager
    val info = packages.getPackageInfo(context.packageName, 0)
    val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        info.longVersionCode
    } else {
        info.versionCode.toLong()
    }
    val name = context.applicationInfo.loadLabel(packages).toString().replace(" ", "")
    return name + "/" + (info.versionName ?: "0") + " (" + code + ")"
}

// The `WebView` constructor can call the `post` and `removeCallbacks` overrides of
// `JSWebViewBridge` before its instance fields are initialized. The handler is created on first
// use, so JVM tests of this file's top-level functions, such as `parseBridgeResult`, never reach
// the main `Looper`, which the test stub of `android.jar` does not implement.
private val detachedHandler by lazy { Handler(Looper.getMainLooper()) }

// The web view hands each message over on the main thread. One serial worker takes the messages of every SDK web view
// in that order, as the one Java bridge thread did: a native call runs off the main thread and never waits behind
// update decoding, and a replaced web view's writes are stored before anything its successor sends later.
private val bridgeInbox by lazy {
    SerialBridgeEventQueue<() -> Unit>(
        dispatcher = Dispatchers.IO,
        process = { it() },
        onFailure = { _, error ->
            Logger.w(
                Logger.LogTag.JS_WEBVIEW_BRIDGE,
                "bridge message rejected error=${error.javaClass.simpleName}"
            )
        }
    )
}

/**
 * Runs [action] on the main thread once every message the SDK web views have sent so far is handled, the storage
 * writes a closed bridge still makes included, so a wipe in [action] stays a wipe
 */
internal fun afterBridgeMessages(action: () -> Unit) {
    bridgeInbox.trySend { detachedHandler.post(action) }
}

/** The bundled SDK page, the only document the web view loads */
private const val SDK_PAGE_URL = "file:///android_asset/js/index.html"
private const val SDK_PAGE_ORIGIN_RULE = "file://"

/** The page's object for messages to native code */
private const val BRIDGE_OBJECT_NAME = "androidApp"

@SuppressLint("SetJavaScriptEnabled")
class JSWebViewBridge(context: Context) : WebView(context) {
    init {
        id = generateViewId()
    }

    // `View.post` holds runnables until the view is attached, and the bridge also runs without a
    // window when the app starts in the background
    override fun post(action: Runnable?): Boolean =
        if (isAttachedToWindow) super.post(action) else detachedHandler.post(requireNotNull(action))

    override fun postDelayed(action: Runnable?, delayMillis: Long): Boolean =
        if (isAttachedToWindow) {
            super.postDelayed(action, delayMillis)
        } else {
            detachedHandler.postDelayed(requireNotNull(action), delayMillis)
        }

    override fun removeCallbacks(action: Runnable?): Boolean {
        action?.let(detachedHandler::removeCallbacks)
        return super.removeCallbacks(action)
    }

    internal fun setupBridge(onBridgeReady: () -> Unit) {
        setWebContentsDebuggingEnabled(DEBUG_MODE)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccessFromFileURLs = false
        settings.allowUniversalAccessFromFileURLs = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        // `window.open` asks `onCreateWindow`, which refuses, instead of loading into this web view
        settings.setSupportMultipleWindows(true)

        settings.setRenderPriority(WebSettings.RenderPriority.LOW)
        // Every request the SDK makes says which app made it. The web view's default agent
        // string names Chrome and the device and nothing else, so a request arriving at our own
        // logs could not be told from any other Android phone's, and answering "which build is
        // this device running" took a device log export.
        settings.userAgentString = settings.userAgentString + " " + clientUserAgentToken(context)
        val webViewVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WebViewCompat.getCurrentWebViewPackage(context)?.versionName
        } else {
            ""
        }

        Logger.d(
            Logger.LogTag.JS_WEBVIEW_BRIDGE,
            "setupBridge: bridgeId=$id WebViewVersion=$webViewVersion"
        )

        webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                Logger.w(Logger.LogTag.JS_WEBVIEW_BRIDGE, "onCreateWindow: refused bridgeId=$id")
                return false
            }

            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                val message = consoleMessage.message()
                when (consoleMessage.messageLevel()) {
                    ConsoleMessage.MessageLevel.ERROR -> Logger.e(Logger.LogTag.CONSOLE, message)
                    ConsoleMessage.MessageLevel.WARNING -> Logger.w(Logger.LogTag.CONSOLE, message)
                    else -> Logger.i(Logger.LogTag.CONSOLE, message)
                }
                return true
            }
        }
        webViewClient = object : WebViewClient() {
            // `loadUrl` does not ask here, so this refuses only what the page starts: links, scripts and the
            // frames of other schemes. The web view never calls it for POST requests or for http(s) frames, which
            // still cannot reach the bridge.
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                Logger.w(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "shouldOverrideUrlLoading: refused bridgeId=$id " +
                        "mainFrame=${request?.isForMainFrame} scheme=${request?.url?.scheme} " +
                        "host=${request?.url?.host}"
                )
                return true
            }

            // Asked about each request that goes out, a POST included. A navigation answered "204 No Content" ends
            // without replacing the page.
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                if (request?.isForMainFrame != true ||
                    request.url.toString() == SDK_PAGE_URL
                ) {
                    return null
                }
                Logger.w(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "shouldInterceptRequest: refused bridgeId=$id method=${request.method} " +
                        "scheme=${request.url?.scheme} host=${request.url?.host}"
                )
                return WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    204,
                    "No Content",
                    emptyMap(),
                    ByteArrayInputStream(ByteArray(0))
                )
            }

            // A POST that makes no request, such as one to about:blank or to a file: page, gets past both checks
            // above. The web view keeps a frame of another origin from navigating the page, so only the page's own
            // documents can start one, but the SDK is gone with the document it ran in: the bridge goes as it does
            // after a renderer crash, once this callback has returned, since that destroys the web view.
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!isPageStarted && url == SDK_PAGE_URL) {
                    isPageStarted = true
                    return
                }
                Logger.e(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "onPageStarted: page replaced bridgeId=$id scheme=${url?.substringBefore(':')}"
                )
                post { onSdkGone() }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                post {
                    injectIfNeeded(onBridgeReady)
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                val didCrash = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    detail?.didCrash()
                } else {
                    null
                }
                val rendererPriorityAtExit =
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        detail?.rendererPriorityAtExit()
                    } else {
                        null
                    }
                Logger.e(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "onRenderProcessGone: bridgeId=$id didCrash=$didCrash " +
                        "rendererPriorityAtExit=$rendererPriorityAtExit injecting=$injecting " +
                        "injected=$injected pendingCallbacks=${callbackRegistry.pendingCount} " +
                        getMemoryStateForLog()
                )
                onSdkGone()
                return true
            }
        }

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // Web views without it are older than the Chrome syntax the SDK is built with
            Logger.e(
                Logger.LogTag.JS_WEBVIEW_BRIDGE,
                "setupBridge: no message listener bridgeId=$id"
            )
            return
        }
        val jsWebInterface = JsWebInterface(this).also { jsWebInterface = it }
        // Only documents of the file scheme, the page and the frames it creates itself, get the object, so a remote
        // frame never does. A file page's origin is opaque, reported as "null", so a message is told apart by what
        // the web view reports besides: only the main frame showing the bundled page is heard.
        WebViewCompat.addWebMessageListener(
            this,
            BRIDGE_OBJECT_NAME,
            setOf(SDK_PAGE_ORIGIN_RULE)
        ) { view, message, sourceOrigin, isMainFrame, _ ->
            // Disposed. The listener is not removed: see `TonConnectInjectedInterface.close`
            if (this.jsWebInterface !== jsWebInterface) return@addWebMessageListener
            // `data` throws for a message that is not a string, so it is read only once the type is known
            val isFromPage = isMainFrame && view.url == SDK_PAGE_URL
            val data = if (isFromPage &&
                message.type == WebMessageCompat.TYPE_STRING
            ) {
                message.data
            } else {
                null
            }
            if (data == null) {
                Logger.w(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "message refused bridgeId=$id mainFrame=$isMainFrame origin=$sourceOrigin"
                )
                return@addWebMessageListener
            }
            jsWebInterface.receive(data)
        }
        loadUrl(SDK_PAGE_URL)
    }

    /** The SDK is gone for good: its renderer ended, or the main frame left the bundled page */
    var isRenderProcessGone: Boolean = false
        private set

    private var isDisposed: Boolean = false
    private var isPageStarted = false
    private var jsWebInterface: JsWebInterface? = null
    private var injecting: Boolean = false
    private val installChannelDeliveryRetry = Runnable(::deliverInstallChannelIfNeeded)
    var injected: Boolean = false
        private set

    /**
     * Runs [expression] only in the bundled page, so a document that replaced it gets neither a call with its
     * arguments nor a reply such as an exported secret. The page checks its own address as it runs the script,
     * which holds even if a navigation commits while the script is on its way.
     */
    internal fun evaluateInPage(expression: String, onResult: ValueCallback<String>? = null) {
        if (isDisposed || isRenderProcessGone) return
        evaluateJavascript("location.href === '$SDK_PAGE_URL' && ($expression)", onResult)
    }

    private fun injectIfNeeded(onBridgeReady: () -> Unit) {
        if (isRenderProcessGone || isDisposed || injecting || injected) return
        injecting = true

        // Inject the init script
        evaluateInPage(initScript()) { res ->
            if (isRenderProcessGone || isDisposed) {
                Logger.e(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "injectIfNeeded: ignored completion for unavailable bridgeId=$id"
                )
                return@evaluateInPage
            }
            if (res.equals("null")) {
                injected = true
                onBridgeReady()
                EnvironmentStore.loadEnvVariable()
                deliverInstallChannelIfNeeded()
            } else {
                injecting = false
                Handler(context.mainLooper).postDelayed({
                    injectIfNeeded(onBridgeReady)
                }, 500)
            }
        }
    }

    private fun onSdkGone() {
        if (isRenderProcessGone) return
        isRenderProcessGone = true
        DictationModels.invalidate()
        injecting = false
        injected = false
        disposeJsWebInterface()
        failPendingCallbacks(MBridgeError.Type.BRIDGE_INTERRUPTED)
        WalletCore.onBridgeRenderProcessGone(this)
    }

    private fun deliverInstallChannelIfNeeded() {
        if (isDisposed || isRenderProcessGone) return
        val delivered = InstallReferrerChannel.deliver(context, this)
        if (!delivered) postDelayed(installChannelDeliveryRetry, 500)
    }

    private fun initScript(): String = buildInitScript(
        LocaleController.activeLanguage.langCode,
        WalletCore.baseCurrency,
        ConfigStore.isTransportEnabled
    )

    internal fun dispose() {
        if (isDisposed) return
        isDisposed = true
        DictationModels.invalidate()
        injecting = false
        injected = false
        removeCallbacks(installChannelDeliveryRetry)
        disposeJsWebInterface()
        failPendingCallbacks(MBridgeError.Type.BRIDGE_INTERRUPTED)
        (parent as? ViewGroup)?.removeView(this)
        destroy()
    }

    private fun disposeJsWebInterface() {
        val jsWebInterface = jsWebInterface ?: return
        this.jsWebInterface = null
        jsWebInterface.dispose()
    }

    private fun getMemoryStateForLog(): String {
        return try {
            val activityManager =
                context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                    ?: return "systemMemory=unavailable"
            val memoryInfo = ActivityManager.MemoryInfo()
            activityManager.getMemoryInfo(memoryInfo)
            val bytesPerMegabyte = 1024L * 1024L
            "systemLowMemory=${memoryInfo.lowMemory} " +
                "availableMemoryMb=${memoryInfo.availMem / bytesPerMegabyte} " +
                "lowMemoryThresholdMb=${memoryInfo.threshold / bytesPerMegabyte}"
        } catch (e: Exception) {
            "systemMemory=unavailable error=${e.javaClass.simpleName}"
        }
    }

    private var callIdentifier: Int = 0
    private val callbackRegistry = BridgeCallbackRegistry()

    private fun failPendingCallbacks(error: MBridgeError) {
        callbackRegistry.failAll(error)
    }

    internal fun callApi(
        methodName: String,
        args: String,
        callback: (result: String?, error: MBridgeError?) -> Unit
    ) = callApiWithQuotedArgs(methodName, JSONObject.quote(args), callback)

    private fun callApiWithQuotedArgs(
        methodName: String,
        quotedArgs: String,
        callback: (result: String?, error: MBridgeError?) -> Unit
    ) {
        callIdentifier += 1
        val thisCallIdentifier = callIdentifier
        callbackRegistry.register(thisCallIdentifier, callback)
        // `result` may be `undefined`, which the message carries as the text "undefined"
        val script = "(() => {" +
            "const reply = (success, result) => $BRIDGE_OBJECT_NAME.postMessage(" +
            "JSON.stringify(['callback', $thisCallIdentifier, success]) + '\\n' + result);" +
            "if (!window.airBridge?.callApi) {" +
            "   reply(false, 'airBridge not working!');" +
            "   return;" +
            "}" +
            "let call = window.airBridge.callApi('$methodName',...JSON.parse(" +
            "$quotedArgs, window.airBridge.bigintReviver));" +
            "if (call?.then) {" +
            "   call.then((res) => {" +
            "       if (res?.error || res?.err) {" +
            "           reply(false, JSON.stringify(res))" +
            "       } else {" +
            "           reply(true, JSON.stringify(res))" +
            "   }})" +
            "   .catch((e) => {" +
            "console.log(e);" +
            "reply(false, JSON.stringify(e instanceof Error ? { ...e, message: e.message } : e))" +
            "})" +
            "} else {" +
            "   reply(true, JSON.stringify(call))" +
            "}" +
            "})()"
        evaluateInPage(script)
    }

    class JsWebInterface(val bridge: JSWebViewBridge) {
        private sealed interface BridgeEvent {
            data class Callback(val identifier: Int, val success: Boolean, val result: String) :
                BridgeEvent

            data class Update(val type: String, val value: String) : BridgeEvent
        }

        private companion object {
            val STORAGE_WRITES =
                setOf("airStorageSetItem", "airStorageRemoveItem", "airStorageClear")
        }

        @Volatile
        private var isClosed = false

        fun receive(message: String) {
            bridgeInbox.trySend { dispatch(message) }
        }

        /**
         * A message is a JSON array that names the call and holds its short arguments, then, after a line break,
         * a payload passed on unparsed: an update, a result, or the second argument of a native call, which can be
         * a whole stored value
         */
        private fun dispatch(message: String) {
            val headerEnd = message.indexOf('\n').takeIf { it >= 0 } ?: message.length
            val header = JSONArray(message.substring(0, headerEnd))
            val payload = if (headerEnd < message.length) message.substring(headerEnd + 1) else null
            val kind = header.getString(0)
            // What a closed bridge's page asked to store is stored, as when each write returned before the page went
            // on. Nothing else it sent runs: no Ledger exchange, link or secret export starts for a page that is gone.
            if (isClosed && !(kind == "nativeCall" && header.getString(2) in STORAGE_WRITES)) {
                if (kind == "nativeCall") {
                    Logger.w(
                        Logger.LogTag.JS_WEBVIEW_BRIDGE,
                        "dispatch: dropped for a closed bridge method=${header.getString(2)}"
                    )
                }
                return
            }
            when (kind) {
                "nativeCall" -> nativeCall(
                    header.getInt(1),
                    header.getString(2),
                    header.stringOrNull(3),
                    payload
                )

                "callback" -> callback(header.getInt(1), header.getBoolean(2), payload.orEmpty())

                "onUpdate" -> onUpdate(header.getString(1), payload.orEmpty())

                "logDebugError" -> logDebugError(header.getString(1), payload.orEmpty())

                else -> Logger.w(Logger.LogTag.JS_WEBVIEW_BRIDGE, "dispatch: unknown kind=$kind")
            }
        }

        private fun JSONArray.stringOrNull(index: Int) =
            if (isNull(index)) null else getString(index)

        private fun logDebugError(tag: String, args: String) {
            Logger.e(Logger.LogTag.JS_DEBUG_ERROR, "[$tag] $args")
        }

        private fun callback(identifier: Int, success: Boolean, result: String) {
            if (!eventQueue.trySend(BridgeEvent.Callback(identifier, success, result))) {
                Logger.w(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "callback: bridge queue is closed identifier=$identifier"
                )
            }
        }

        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        private val eventQueue = SerialBridgeEventQueue(
            process = ::processEvent,
            onFailure = { event, error ->
                val updateType = (event as? BridgeEvent.Update)?.type
                Logger.w(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "bridge event rejected type=$updateType " +
                        "error=${error.javaClass.simpleName}"
                )
            }
        )

        fun dispose() {
            isClosed = true
            eventQueue.dispose()
            scope.cancel()
        }

        private val installationValues = WSdkInstallationStorage.values

        private fun getStorageValue(key: String): String = when (AirStorageRouting.routeOf(key)) {
            AirStorageRoute.SECURE -> WSecureStorage.getSecValue(key)
            AirStorageRoute.SDK -> getSdkValue(key)
            AirStorageRoute.INSTALLATION -> installationValues.read(key)
        }

        private fun setStorageValue(key: String, value: String) {
            when (AirStorageRouting.routeOf(key)) {
                AirStorageRoute.SECURE -> WSecureStorage.setSecValue(key, value)
                AirStorageRoute.SDK -> setSdkValue(key, value)
                AirStorageRoute.INSTALLATION -> installationValues.write(key, value)
            }
        }

        private fun removeStorageValue(key: String) = when (AirStorageRouting.routeOf(key)) {
            AirStorageRoute.SECURE -> WSecureStorage.setSecValue(key, "")
            AirStorageRoute.SDK -> removeSdkValue(key)
            AirStorageRoute.INSTALLATION -> installationValues.remove(key)
        }

        private fun getSdkValue(key: String): String {
            val sdkValue = WSdkStorage.getValue(key)
            if (sdkValue.isNotEmpty() || WSdkStorage.contains(key)) return sdkValue

            val legacyValue = WSecureStorage.getSecValue(key)
            if (legacyValue.isNotEmpty() && WSdkStorage.migrateValue(key, legacyValue)) {
                WSecureStorage.removeSecValue(key)
            }
            return legacyValue
        }

        private fun setSdkValue(key: String, value: String) {
            WSdkStorage.setValue(key, value)
            WSecureStorage.removeSecValue(key)
        }

        private fun removeSdkValue(key: String) {
            WSdkStorage.removeValue(key)
            WSecureStorage.removeSecValue(key)
        }

        private fun readTokenIds(reader: JsonReader, into: MutableCollection<String>) {
            if (reader.peek() != JsonReader.Token.BEGIN_ARRAY) {
                reader.skipValue()
                return
            }
            reader.beginArray()
            while (reader.hasNext()) {
                if (reader.peek() == JsonReader.Token.STRING) {
                    into.add(reader.nextString())
                } else {
                    reader.skipValue()
                }
            }
            reader.endArray()
        }

        private fun streamUpdateTokens(updateString: String) {
            val reader = JsonReader.of(Buffer().writeUtf8(updateString))
            val tokens = LinkedHashMap<String, MToken>()
            val presentTokenIds = HashSet<String>()
            val removedTokenIds = ArrayList<String>()
            val unpricedTokenIds = HashSet<String>()
            var isIncomplete = false
            var kind: ApiTokenUpdateKind? = null
            var hasTokens = false
            try {
                reader.beginObject()
                while (reader.hasNext()) {
                    when (reader.nextName()) {
                        "kind" -> {
                            kind = if (reader.peek() == JsonReader.Token.STRING) {
                                when (reader.nextString()) {
                                    "fromCache" -> ApiTokenUpdateKind.FROM_CACHE
                                    "full" -> ApiTokenUpdateKind.FULL
                                    "partial" -> ApiTokenUpdateKind.PARTIAL
                                    else -> null
                                }
                            } else {
                                reader.skipValue()
                                null
                            }
                        }

                        "tokens" -> {
                            if (reader.peek() != JsonReader.Token.BEGIN_OBJECT) {
                                reader.skipValue()
                                continue
                            }
                            hasTokens = true
                            reader.beginObject()
                            while (reader.hasNext()) {
                                val tokenId = reader.nextName()
                                presentTokenIds.add(tokenId)
                                try {
                                    tokens[tokenId] = readToken(reader)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    Logger.w(
                                        Logger.LogTag.JS_WEBVIEW_BRIDGE,
                                        "updateTokens: skipped invalid token tokenId=$tokenId error=${e.javaClass.simpleName}"
                                    )
                                }
                            }
                            reader.endObject()
                        }

                        "removedTokenIds" -> readTokenIds(reader, removedTokenIds)

                        "unpricedTokenIds" -> readTokenIds(reader, unpricedTokenIds)

                        "isIncomplete" -> {
                            isIncomplete = if (reader.peek() == JsonReader.Token.BOOLEAN) {
                                reader.nextBoolean()
                            } else {
                                reader.skipValue()
                                false
                            }
                        }

                        else -> reader.skipValue()
                    }
                }
                reader.endObject()
                if (kind == null) {
                    Logger.e(
                        Logger.LogTag.JS_WEBVIEW_BRIDGE,
                        "updateTokens: missing or invalid kind"
                    )
                    return
                }
                if (!hasTokens) {
                    Logger.e(Logger.LogTag.JS_WEBVIEW_BRIDGE, "updateTokens: missing tokens")
                    return
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Logger.e(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "updateTokens: failed to parse update error=${e.javaClass.simpleName}"
                )
                return
            } finally {
                try {
                    reader.close()
                } catch (_: Exception) {
                }
            }
            TokenStore.applyTokenUpdate(
                tokens,
                presentTokenIds,
                kind,
                removedTokenIds,
                isIncomplete,
                unpricedTokenIds
            )
            TokenStore.updateTokensCache()
            BalanceStore.resetBalanceInBaseCurrency()
            Handler(Looper.getMainLooper()).post {
                WalletCore.notifyEvent(WalletEvent.TokensChanged)
            }
        }

        private fun streamUpdateSwapTokens(updateString: String) {
            val reader = JsonReader.of(Buffer().writeUtf8(updateString))
            val tokens = ArrayList<MToken>()
            try {
                reader.beginObject()
                while (reader.hasNext()) {
                    if (reader.nextName() != "tokens") {
                        reader.skipValue()
                        continue
                    }
                    if (reader.peek() != JsonReader.Token.BEGIN_OBJECT) {
                        reader.skipValue()
                        continue
                    }
                    reader.beginObject()
                    while (reader.hasNext()) {
                        reader.nextName()
                        try {
                            tokens.add(readToken(reader))
                        } catch (e: Exception) {
                            Logger.w(
                                Logger.LogTag.JS_WEBVIEW_BRIDGE,
                                "updateSwapTokens: skipped invalid token error=${e.javaClass.simpleName}"
                            )
                        }
                    }
                    reader.endObject()
                }
            } catch (e: Exception) {
                Logger.e(
                    Logger.LogTag.JS_WEBVIEW_BRIDGE,
                    "updateSwapTokens: failed to parse update error=${e.javaClass.simpleName}"
                )
                return
            } finally {
                try {
                    reader.close()
                } catch (_: Exception) {
                }
            }
            TokenStore.setSwapAssets(tokens)
            TokenStore.updateSwapCache()
            Handler(Looper.getMainLooper()).post {
                WalletCore.notifyEvent(WalletEvent.TokensChanged)
            }
        }

        private fun streamTokenUpdates(updateType: String, updateString: String) {
            when (updateType) {
                "updateTokens" -> streamUpdateTokens(updateString)
                "updateSwapTokens" -> streamUpdateSwapTokens(updateString)
            }
        }

        private fun onUpdate(updateType: String, updateString: String) {
            if (!eventQueue.trySend(BridgeEvent.Update(updateType, updateString))) {
                Logger.w(Logger.LogTag.JS_WEBVIEW_BRIDGE, "onUpdate: bridge queue is closed")
            }
        }

        private suspend fun processEvent(event: BridgeEvent) {
            when (event) {
                is BridgeEvent.Callback -> withContext(Dispatchers.Main) {
                    bridge.callbackRegistry.complete(
                        event.identifier,
                        event.success,
                        event.result
                    )
                }

                is BridgeEvent.Update -> processUpdate(event.type, event.value)
            }
        }

        private suspend fun processUpdate(updateType: String, updateString: String) {
            streamTokenUpdates(updateType, updateString)
            if (updateType == "updateSwapTokens") return

            val adapter = WalletCore.moshi.adapter(ApiUpdate::class.java)
            val update = adapter.fromJson(updateString)
            val isPerpsStream = update is ApiUpdate.ApiUpdatePerpsPrices ||
                update is ApiUpdate.ApiUpdatePerpsPositions
            if (update != null && (update is ApiUpdate.ApiUpdateAgentV2 || isPerpsStream)) {
                // A queued stream update must not outlive the bridge that received it.
                withContext(Dispatchers.Main) {
                    if (isPerpsStream && WalletCore.bridge !== bridge) {
                        return@withContext
                    }
                    WalletCore.notifyApiUpdate(update)
                }
            } else if (update != null) {
                WalletCore.notifyApiUpdate(update)
            }
            // After the shared stores, so an addon reacting to a config sees it already applied
            CoreAddon.all.forEach { it.onUpdate(updateType, updateString) }
        }

        private fun nativeCall(
            requestNumber: Int,
            methodName: String,
            arg0: String?,
            arg1: String?
        ) {
            try {
                handleNativeCall(requestNumber, methodName, arg0 ?: "", arg1)
            } catch (_: Exception) {
                bridge.post {
                    bridge.evaluateInPage(
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok:false})"
                    )
                }
            }
        }

        private fun handleNativeCall(
            requestNumber: Int,
            methodName: String,
            arg0: String,
            arg1: String?
        ) {
            when (methodName) {
                "prepareLocalDictation", "cancelLocalDictation" -> bridge.post {
                    if (!bridge.isDisposed && !bridge.isRenderProcessGone) {
                        if (methodName == "prepareLocalDictation") {
                            DictationModels.prepare(
                                bridge.context.applicationContext,
                                arg0.ifEmpty {
                                    null
                                }
                            )
                        } else {
                            DictationModels.invalidate(arg0)
                        }
                        bridge.evaluateInPage(
                            "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok:true})"
                        )
                    }
                }

                "airInstallationGetPending",
                "airInstallationSyncWalletAttribution",
                "airInstallationAcknowledge" -> {
                    require(arg0.length <= 2048 && (arg1?.length ?: 0) <= 2048)
                    enqueueNative(requestNumber) {
                        when (methodName) {
                            "airInstallationGetPending" -> {
                                require(arg0.isEmpty() && arg1 == null)
                                if (WInstallationStorage.ensureOpen(
                                        bridge.context.applicationContext
                                    )
                                ) {
                                    InstallReferrerChannel.notifyBridges()
                                }
                                WInstallationStorage.getPending().toString()
                            }

                            "airInstallationSyncWalletAttribution" -> {
                                require(arg1 == null)
                                WInstallationStorage.ensureOpen(bridge.context.applicationContext)
                                WInstallationStorage.syncWalletAttribution(
                                    bridge.context.applicationContext,
                                    arg0
                                ).toString()
                            }

                            else -> {
                                require(arg0 == "play" || arg0 == "deeplink")
                                WInstallationStorage.acknowledge(
                                    arg0,
                                    JSONObject(requireNotNull(arg1))
                                ).also { accepted ->
                                    if (accepted) InstallReferrerChannel.notifyBridges()
                                }.toString()
                            }
                        }
                    }
                }

                "airStorageGetItem" -> {
                    val result = getStorageValue(arg0)
                    val resultInJs =
                        if (result.isEmpty()) "null" else JSONObject.quote(result)
                    val script =
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $resultInJs})"
                    bridge.post {
                        bridge.evaluateInPage(script)
                    }
                }

                "airStorageSetItem" -> {
                    setStorageValue(arg0, arg1 ?: "")
                    val script =
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true})"
                    bridge.post {
                        bridge.evaluateInPage(script)
                    }
                }

                "airStorageRemoveItem" -> {
                    removeStorageValue(arg0)
                    val script =
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true})"
                    bridge.post {
                        bridge.evaluateInPage(script)
                    }
                }

                "airStorageClear" -> {
                    WSdkStorage.clearStorage()
                    WSecureStorage.clearStorage()
                    val script =
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true})"
                    bridge.post {
                        bridge.evaluateInPage(script)
                    }
                }

                "airStorageKeys" -> {
                    val resultInJs = (
                        WSecureStorage.getKeys() + WSdkStorage.getKeys() +
                            WSdkInstallationStorage.getKeys()
                        )
                        .distinct()
                        .toTypedArray()
                        .toJSONString
                    val script =
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $resultInJs})"
                    bridge.post {
                        bridge.evaluateInPage(script)
                    }
                }

                "openWalletConnectUrl" -> {
                    val didOpen = arg0.toUriOrNull()
                        ?.takeIf { it.scheme?.lowercase() == "https" }
                        ?.let { uri ->
                            runCatching {
                                bridge.context.startActivity(
                                    Intent(Intent.ACTION_VIEW, uri)
                                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                )
                            }.isSuccess
                        } == true
                    val script =
                        "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $didOpen})"
                    bridge.post {
                        bridge.evaluateInPage(script)
                    }
                }

                "getLedgerDeviceModel" -> {
                    WalletCore.notifyEvent(
                        WalletEvent.LedgerDeviceModelRequest { responseJsonObject ->
                            val script =
                                "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $responseJsonObject})"
                            bridge.post {
                                bridge.evaluateInPage(script)
                            }
                        }
                    )
                }

                "exchangeWithLedger" -> {
                    WalletCore.notifyEvent(
                        WalletEvent.LedgerWriteRequest(arg0) { response ->
                            val quotedResponse = JSONObject.quote(response)
                            val script =
                                "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $quotedResponse})"
                            bridge.post {
                                bridge.evaluateInPage(script)
                            }
                        }
                    )
                }

                "exportSecret" -> {
                    try {
                        val token = arg1 ?: throw IllegalArgumentException("Missing token")
                        val secret = EnclaveManager.sharedInstance.exportSecret(arg0, token)
                        val quotedResult = JSONObject.quote(secret)
                        val script =
                            "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $quotedResult})"
                        bridge.post {
                            bridge.evaluateInPage(script)
                        }
                    } catch (e: Exception) {
                        val errMsg = JSONObject.quote("exportSecret failed: ${e.message}")
                        val script =
                            "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: false, error: $errMsg})"
                        bridge.post {
                            bridge.evaluateInPage(script)
                        }
                    }
                }

                "exportSecrets" -> {
                    // The ids and the secrets travel as JSON: the bridge passes only strings
                    try {
                        // Only the migration reads every account at once,
                        // so the bulk read exists only during a run the app has started
                        if (!AuthStore.isSecretMigrationRunning()) {
                            throw IllegalStateException("No migration needs the secrets")
                        }
                        val token = arg1 ?: throw IllegalArgumentException("Missing token")
                        val idsJson = JSONArray(arg0)
                        val ids = List(idsJson.length()) { idsJson.getString(it) }
                        val secrets = EnclaveManager.sharedInstance.exportSecrets(ids, token)
                        val secretsJson = JSONObject(secrets as Map<*, *>).toString()
                        val quotedResult = JSONObject.quote(secretsJson)
                        val script =
                            "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: true, result: $quotedResult})"
                        bridge.post {
                            bridge.evaluateInPage(script)
                        }
                    } catch (e: Exception) {
                        val errMsg = JSONObject.quote("exportSecrets failed: ${e.message}")
                        val script =
                            "window.airBridge.nativeCallCallbacks[$requestNumber]?.({ok: false, error: $errMsg})"
                        bridge.post {
                            bridge.evaluateInPage(script)
                        }
                    }
                }

                else -> {
                    throw RuntimeException("nativeCall $methodName not defined.")
                }
            }
        }

        private fun enqueueNative(requestNumber: Int, operation: () -> String) {
            fun respond(response: String) {
                bridge.post {
                    if (!bridge.isDisposed && !bridge.isRenderProcessGone) {
                        bridge.evaluateInPage(
                            "window.airBridge.nativeCallCallbacks[$requestNumber]?.($response)"
                        )
                    }
                }
            }
            val accepted = WInstallationStorage.enqueue {
                val result = runCatching(operation)
                respond(result.fold({ "{ok:true,result:$it}" }, { "{ok:false}" }))
            }
            if (!accepted) respond("{ok:false}")
        }
    }

    class ApiError(
        val methodName: String,
        val raw: String?,
        val parsed: MBridgeError,
        val exception: Throwable? = null,
        val parsedResult: Any? = null
    ) : Exception("ApiError: $methodName", exception) {
        val thrownCode: String?
            get() = runCatching {
                raw?.let { raw ->
                    JsonReader.of(Buffer().writeUtf8(raw)).use { reader ->
                        (reader.readJsonValue() as? Map<*, *>)?.get("code") as? String
                    }
                }
            }.getOrNull()

        /** Message of an `Error` the SDK threw, such as a perps validation code. */
        val thrownMessage: String?
            get() = try {
                raw?.let { JSONObject(it).optString("message").takeIf(String::isNotEmpty) }
            } catch (_: JSONException) {
                null
            }
    }

    suspend fun <T> callApiAsync(methodName: String, args: String, clazz: Type): T {
        val result = callApiAsyncRaw(methodName, args, clazz)
        return parseResult(methodName, args, result, clazz)
    }

    private suspend fun callApiAsyncRaw(methodName: String, args: String, clazz: Type): String {
        // Long arguments take time to quote, which stays on the calling thread
        val quotedArgs = JSONObject.quote(args)
        return suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { }
            ensureMainThread {
                callApiWithQuotedArgs(methodName, quotedArgs) { res, err ->
                    if (continuation.isActive) {
                        if (err != null) {
                            continuation.resumeWith(
                                Result.failure(
                                    ApiError(
                                        methodName = methodName,
                                        raw = res,
                                        parsed = err,
                                        parsedResult = res?.let {
                                            try {
                                                parseResult(methodName, args, it, clazz)
                                            } catch (e: CancellationException) {
                                                continuation.cancel(e)
                                                return@callApiWithQuotedArgs
                                            } catch (_: Exception) {
                                                null
                                            }
                                        }
                                    )
                                )
                            )
                        } else {
                            continuation.resumeWith(Result.success(res ?: ""))
                        }
                    }
                }
            }
        }
    }

    fun <T> callApi(
        methodName: String,
        args: String,
        clazz: Type,
        callback: (String?, T?, ApiError?) -> Unit
    ) {
        callApi(methodName, args) { res, err ->
            if (err != null) {
                callback.invoke(
                    res,
                    null,
                    ApiError(
                        methodName = methodName,
                        raw = res,
                        parsed = err,
                        parsedResult = try {
                            parseResult<T>(methodName, args, res ?: "", clazz)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            null
                        }
                    )
                )
            } else {
                val parsed = try {
                    parseResult<T>(methodName, args, res ?: "", clazz)
                } catch (e: ApiError) {
                    callback.invoke(res, null, e)
                    return@callApi
                }
                callback.invoke(res, parsed, null)
            }
        }
    }

    private fun <T> parseResult(methodName: String, args: String, result: String, clazz: Type): T =
        parseBridgeResult(methodName, result, clazz, WalletCore.moshi)
}

internal fun <T> parseBridgeResult(
    methodName: String,
    result: String,
    clazz: Type,
    moshi: Moshi
): T {
    if (result == "undefined") {
        return null as T
    }

    val adapter: JsonAdapter<T> = moshi.adapter(clazz)

    val parsed = try {
        adapter.fromJson(result) as T
    } catch (e: Exception) {
        if (e is CancellationException) {
            throw e
        }
        throw JSWebViewBridge.ApiError(
            methodName = methodName,
            raw = result,
            parsed = MBridgeError.Type.PARSE_ERROR,
            exception = e
        )
    }

    return parsed
}

/** [isTransportEnabled]: the SDK makes its first requests through the source the app chose */
internal fun buildInitScript(
    langCode: String,
    baseCurrency: MBaseCurrency,
    isTransportEnabled: Boolean
) = "window.airBridge.initApi((data) => {" +
    "$BRIDGE_OBJECT_NAME.postMessage(" +
    "JSON.stringify(['onUpdate', data.type]) + '\\n' + JSON.stringify(data))}, {" +
    "isAndroidApp: true, " +
    "baseCurrency: '${baseCurrency.currencyCode}', " +
    "isTransportEnabled: $isTransportEnabled, " +
    "langCode: '$langCode'})"
