package io.mywallet.uihome.yearRecap

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.annotation.RequiresApi
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.updateLayoutParamsIfExists
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.uihome.yearRecap.glass.GlassStudio
import java.io.File
import java.io.IOException
import java.io.OutputStream
import kotlin.coroutines.resume
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

private const val CARD_RATIO = 9f / 16
private const val CARD_CORNER_RADIUS = 24f
private val CARD_COLOR = Color.rgb(0x26, 0x47, 0xD6)
private const val CARD_GAP = 14

/** How much of the neighbours shows at each side of the chosen picture, and how much smaller they are. */
private const val NEIGHBOUR_WIDTH = 28
private const val NEIGHBOUR_SCALE = 0.92f

private const val INSET = 16
private const val BUTTON_GAP = 10

/** Over the pictures, over and under the dots, and under the buttons over the system's bar. */
private const val PAGER_TOP_GAP = 4
private const val DOTS_GAP = 8
private const val BOTTOM_GAP = 8

/** What a sheet leaves free under the status bar. */
private const val SHEET_TOP_GAP = 20

/** How long the button says that the pictures are saved, in milliseconds. */
private const val SAVED_DURATION = 2000L

/** The pages of the recap as pictures: one to choose and share, or all of them to save. */
internal class YearRecapShareVC(
    context: Context,
    private val pictures: List<YearRecapPicture>,
    /** Names a shared picture in the share sheet. */
    private val shareTitle: String,
    private val studio: GlassStudio
) : WViewController(context) {
    @Suppress("PropertyName")
    override val TAG = "YearRecapShare"

    override val shouldDisplayTopBar = false
    override val isSwipeBackAllowed = false
    override val isExpandable = false

    private val scope = MainScope()
    private val files = YearRecapPictureFiles(context.applicationContext)
    private val images = arrayOfNulls<Bitmap>(pictures.size)

    /** The pictures that are being drawn, so that none is drawn twice. */
    private val renders = arrayOfNulls<Deferred<Bitmap?>>(pictures.size)

    private val adapter = PictureAdapter()
    private val pager = PicturePager(context)
    private val dots = DotsView(context, pictures.size)
    private val shareButton = WButton(context)
    private val saveButton =
        WButton(context, WButton.Type.Secondary(WColor.Background, WColor.PrimaryText))
    private var isSharing = false
    private var isSaving = false
    private var appliedSheetHeight: Int? = null

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        setNavTitle(LocaleController.getString("\$year_recap_choose_picture"), animated = false)
        navigationBar?.addCloseButton()

        dots.setOnClickListener { showPicture(pager.currentIndex + dots.touchedStep) }
        shareButton.text = LocaleController.getString("\$year_recap_share_picture")
        shareButton.setOnClickListener { share() }
        saveButton.text = LocaleController.getString("\$year_recap_save_all")
        saveButton.setOnClickListener { saveAll() }

        view.addView(pager, ConstraintLayout.LayoutParams(0, 0))
        view.addView(dots, ConstraintLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        view.addView(shareButton, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        view.addView(saveButton, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        view.setConstraints {
            navigationBar?.let { topToBottom(pager, it, PAGER_TOP_GAP.toFloat()) } ?: toTop(pager)
            bottomToTop(pager, dots, DOTS_GAP.toFloat())
            bottomToTop(dots, shareButton, DOTS_GAP.toFloat())
            toCenterX(dots)
            bottomToTop(shareButton, saveButton, BUTTON_GAP.toFloat())
        }
        updateTheme()
        scope.launch { getImage(0) }
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        // Without a system bar at the bottom, as in a tablet's window, the gap there is as wide as at the sides
        val bottomGap =
            max((navigationController?.getSystemBars()?.bottom ?: 0) + BOTTOM_GAP.dp, INSET.dp)
        val sheetHeight = getModalHalfExpandedHeight()
        // The rest of the sheet, or of the window it shows in
        pager.updateLayoutParamsIfExists {
            height =
                sheetHeight?.let { getPagerHeight(it, bottomGap) } ?: 0
        }
        view.setConstraints {
            toStartPx(pager, systemBarStartInset)
            toEndPx(pager, systemBarEndInset)
            for (button in listOf(shareButton, saveButton)) {
                toStartPx(button, systemBarStartInset + INSET.dp)
                toEndPx(button, systemBarEndInset + INSET.dp)
            }
            toBottomPx(saveButton, bottomGap)
        }
        if (sheetHeight != null) {
            if (appliedSheetHeight != null && appliedSheetHeight != sheetHeight) {
                navigationController?.onBottomSheetHeightChanged()
            }
            appliedSheetHeight = sheetHeight
        }
    }

    /** As tall as a sheet gets, or `null` where the screen is not shown as one. */
    override fun getModalHalfExpandedHeight(): Int? {
        if (navigationController?.isBottomSheet != true) return null
        val window = window ?: return null
        val top = (window.systemBars?.top ?: 0) + SHEET_TOP_GAP.dp
        return (window.windowView.height - top).takeIf { it > 0 }
    }

    private fun getPagerHeight(sheetHeight: Int, bottomGap: Int): Int {
        val top = (navigationBar?.calculatedMinHeight ?: 0) + PAGER_TOP_GAP.dp
        val bottom =
            2 * DOTS_GAP.dp + dots.dotsHeight + 2 * shareButton.buttonHeight + BUTTON_GAP.dp +
                bottomGap
        return max(1, sheetHeight - top - bottom)
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color, ViewConstants.BLOCK_RADIUS.dp, 0f)
        dots.updateTheme()
    }

    /** The other pictures take a while, so they are drawn once the sheet has come up. */
    override fun viewDidAppear() {
        super.viewDidAppear()
        scope.launch { for (index in pictures.indices) getImage(index) }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private suspend fun getImage(index: Int): Bitmap? {
        images[index]?.let { return it }
        val render = renders[index] ?: scope.async {
            val image = pictures[index].render(context, studio)
            renders[index] = null
            images[index] = image
            adapter.updateImage(index)
            image
        }.also { renders[index] = it }
        return render.await()
    }

    // Actions

    private fun share() {
        if (isSharing) return
        isSharing = true
        shareButton.isLoading = true
        scope.launch {
            val index = pager.currentIndex
            val intent = getImage(index)?.let { files.makeShareIntent(it, index, shareTitle) }
            shareButton.isLoading = false
            isSharing = false
            val window = window ?: return@launch
            val isCovered =
                window.topViewController !== this@YearRecapShareVC || topActiveDialog != null
            if (isCovered) return@launch
            if (intent == null) {
                showSavingError()
            } else {
                window.startActivity(Intent.createChooser(intent, shareTitle))
            }
        }
    }

    private fun saveAll() {
        if (isSaving) return
        isSaving = true
        saveButton.isLoading = true
        scope.launch {
            val isSaved = saveToGallery()
            saveButton.isLoading = false
            if (isSaved) {
                Haptics.play(saveButton, HapticType.SUCCESS)
                saveButton.text = LocaleController.getString("\$year_recap_saved")
                delay(SAVED_DURATION)
                saveButton.text = LocaleController.getString("\$year_recap_save_all")
            }
            isSaving = false
        }
    }

    /** Saves all the pictures or none of them, and tells the user why where it cannot. */
    private suspend fun saveToGallery(): Boolean {
        if (!requestGalleryAccess()) {
            showAlert(
                title = LocaleController.getString("Permission Denied"),
                text = LocaleController.getString("\$year_recap_photos_denied"),
                button = LocaleController.getString("Settings"),
                buttonPressed = { openAppSettings() },
                secondaryButton = LocaleController.getString("Cancel")
            )
            return false
        }
        val drawn = pictures.indices.mapNotNull { getImage(it) }
        if (drawn.size == pictures.size && files.saveToGallery(drawn)) return true
        showSavingError()
        return false
    }

    private fun showSavingError() = showAlert(
        title = LocaleController.getString("Error"),
        text = LocaleController.getString("Could not save the image. Please try again.")
    )

    /** An app adds pictures of its own without a permission since Android 10. */
    private suspend fun requestGalleryAccess(): Boolean {
        val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(context, permission) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            return true
        }
        val window = window ?: return false
        return suspendCancellableCoroutine { continuation ->
            window.requestPermissions(arrayOf(permission)) { _, results ->
                continuation.resume(results.firstOrNull() == PackageManager.PERMISSION_GRANTED)
            }
        }
    }

    private fun openAppSettings() {
        val page = Uri.fromParts("package", context.packageName, null)
        try {
            window?.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, page))
        } catch (error: ActivityNotFoundException) {
            Logger.e(
                Logger.LogTag.HomeVM,
                "Year recap: unable to open the settings: ${error.message}"
            )
        }
    }

    // Pictures

    private fun showPicture(index: Int) {
        pager.show(index.coerceIn(pictures.indices), WGlobalStorage.getAreAnimationsActive())
    }

    /** One picture in the middle, as large as its room, and the edges of its neighbours. */
    @SuppressLint("ViewConstructor")
    private inner class PicturePager(context: Context) : FrameLayout(context) {
        private val pages = ViewPager2(context)
        private val list = pages.getChildAt(0) as RecyclerView

        /** The picture nearest to the middle. */
        var currentIndex = 0
            private set

        init {
            id = generateViewId()
            list.clipToPadding = false
            list.overScrollMode = OVER_SCROLL_NEVER
            // A drag down over the pictures moves the sheet
            list.isNestedScrollingEnabled = false
            pages.offscreenPageLimit = 1
            pages.adapter = adapter
            pages.setPageTransformer { page, position ->
                val scale = 1 - (1 - NEIGHBOUR_SCALE) * min(1f, abs(position))
                page.scaleX = scale
                page.scaleY = scale
                page.translationX = position * CARD_GAP.dp * if (LocaleController.isRTL) -1 else 1
            }
            pages.registerOnPageChangeCallback(object : ViewPager2.OnPageChangeCallback() {
                override fun onPageScrolled(
                    position: Int,
                    positionOffset: Float,
                    positionOffsetPixels: Int
                ) {
                    currentIndex = (position + positionOffset).roundToInt()
                    dots.position = position + positionOffset
                }
            })
            addView(pages, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        }

        fun show(index: Int, isAnimated: Boolean) = pages.setCurrentItem(index, isAnimated)

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            val height = MeasureSpec.getSize(heightMeasureSpec)
            val room = (width - 2 * (NEIGHBOUR_WIDTH + CARD_GAP).dp).toFloat()
            val cardWidth = max(1f, min(room, height * CARD_RATIO)).toInt()
            val inset = max(0, (width - cardWidth) / 2)
            if (list.paddingLeft != inset) {
                list.setPadding(inset, 0, inset, 0)
                // The pages are as wide as the card, so the chosen one is at another place
                (list.layoutManager as LinearLayoutManager).scrollToPositionWithOffset(
                    pages.currentItem,
                    0
                )
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        }
    }

    private inner class PictureAdapter : RecyclerView.Adapter<PictureHolder>() {
        private val holders = ArrayList<PictureHolder>()

        override fun getItemCount() = pictures.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PictureHolder {
            val holder = PictureHolder(parent.context)
            holder.card.setOnClickListener { showPicture(holder.index) }
            holders += holder
            return holder
        }

        override fun onBindViewHolder(holder: PictureHolder, position: Int) {
            holder.index = position
            holder.card.contentDescription = pictures[position].name
            holder.card.setImageBitmap(images[position])
        }

        /** Shows the picture that has just been drawn where its card is made already. */
        fun updateImage(index: Int) {
            for (holder in holders) {
                if (holder.index == index) {
                    holder.card.setImageBitmap(images[index])
                }
            }
        }
    }

    private class PictureHolder(context: Context) : RecyclerView.ViewHolder(FrameLayout(context)) {
        val card = PictureCard(context)
        var index = -1

        init {
            itemView.layoutParams = ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT)
            (itemView as FrameLayout).addView(
                card,
                FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.CENTER)
            )
        }
    }

    /** As high as its width makes it. */
    @SuppressLint("AppCompatCustomView")
    private class PictureCard(context: Context) : ImageView(context) {
        init {
            scaleType = ScaleType.CENTER_CROP
            setBackgroundColor(CARD_COLOR, CARD_CORNER_RADIUS.dp, true)
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            setMeasuredDimension(
                width,
                resolveSize((width / CARD_RATIO).roundToInt(), heightMeasureSpec)
            )
        }
    }

    /** Which of the pictures is chosen. A tap beside its dot is for the next one on that side. */
    private class DotsView(context: Context, private val count: Int) :
        View(context),
        WThemedView {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private var touchX = 0f

        /** Where the pages are, in pages. */
        var position = 0f
            set(value) {
                if (field == value) return
                field = value
                invalidate()
            }

        val dotsHeight = HEIGHT.dp

        /** How many pictures on or back the last tap was for. */
        val touchedStep: Int
            get() {
                val isAfter = touchX > getDotX(position)
                return if (isAfter == LocaleController.isRTL) -1 else 1
            }

        init {
            id = generateViewId()
            // The pages themselves tell a screen reader where it is and turn for it
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            updateTheme()
        }

        override fun updateTheme() {
            paint.color = WColor.PrimaryText.color
            invalidate()
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            setMeasuredDimension(resolveSize(count * STEP.dp, widthMeasureSpec), dotsHeight)
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            touchX = event.x
            return super.onTouchEvent(event)
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            for (index in 0 until count) {
                val share = max(0f, 1 - abs(index - position))
                paint.alpha = ((OTHERS_OPACITY + (1 - OTHERS_OPACITY) * share) * 255).roundToInt()
                canvas.drawCircle(getDotX(index.toFloat()), height / 2f, RADIUS.dp, paint)
            }
        }

        private fun getDotX(index: Float): Float {
            val offset = (index - (count - 1) / 2f) * STEP.dp
            return width / 2f + if (LocaleController.isRTL) -offset else offset
        }

        private companion object {
            const val HEIGHT = 26
            const val STEP = 16
            const val RADIUS = 3.5f
            const val OTHERS_OPACITY = 0.2f
        }
    }
}

/** Writes pictures for other apps and for the gallery. */
private class YearRecapPictureFiles(private val context: Context) {
    /** Lends [image] to the app that the user chooses, under the name [title]. */
    suspend fun makeShareIntent(image: Bitmap, index: Int, title: String): Intent? {
        val uri = withContext(Dispatchers.IO) {
            attempt("share a picture") {
                val file = makeYearRecapShareFile(
                    File(context.cacheDir, SHARED_FOLDER),
                    "$FILE_NAME-${index + 1}.$FILE_EXTENSION",
                    System.currentTimeMillis()
                )
                file.outputStream().use { write(image, it) }
                FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            }
        } ?: return null
        return Intent(Intent.ACTION_SEND).apply {
            type = MIME_TYPE
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_TITLE, title)
            // The share sheet shows a preview of what the clip holds
            clipData = ClipData.newRawUri(title, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    /** Returns whether all the [images] are in the gallery. Where one cannot be saved, none is. */
    suspend fun saveToGallery(images: List<Bitmap>): Boolean = withContext(Dispatchers.IO) {
        val time = System.currentTimeMillis()
        val names = images.indices.map { "$FILE_NAME-$time-${it + 1}.$FILE_EXTENSION" }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveToMediaStore(images, names)
        } else {
            saveToPicturesFolder(images, names)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveToMediaStore(images: List<Bitmap>, names: List<String>): Boolean {
        val resolver = context.contentResolver
        val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val uris = ArrayList<Uri>()
        val isSaved = attempt("save the pictures") {
            for ((index, image) in images.withIndex()) {
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, names[index])
                    put(MediaStore.MediaColumns.MIME_TYPE, MIME_TYPE)
                    put(
                        MediaStore.MediaColumns.RELATIVE_PATH,
                        "${Environment.DIRECTORY_PICTURES}/$appName"
                    )
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri =
                    resolver.insert(collection, values)
                        ?: throw IOException("No place for a picture")
                uris += uri
                val stream =
                    resolver.openOutputStream(uri) ?: throw IOException("No access to a picture")
                stream.use { write(image, it) }
            }
            // The gallery shows none of them until all are written
            val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            uris.forEach { resolver.update(it, values, null, null) }
        } != null
        if (!isSaved) {
            attempt("remove unfinished pictures") {
                uris.forEach { resolver.delete(it, null, null) }
            }
        }
        return isSaved
    }

    @Suppress("DEPRECATION")
    private fun saveToPicturesFolder(images: List<Bitmap>, names: List<String>): Boolean {
        val pictures = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
        val folder = File(pictures, appName)
        val files = names.map { File(folder, it) }
        val isSaved = attempt("save the pictures") {
            folder.mkdirs()
            for ((index, image) in images.withIndex()) {
                files[index].outputStream().use {
                    write(image, it)
                }
            }
        } != null
        if (isSaved) {
            val paths = files.map { it.absolutePath }.toTypedArray()
            MediaScannerConnection.scanFile(context, paths, Array(paths.size) { MIME_TYPE }, null)
        } else {
            files.forEach { it.delete() }
        }
        return isSaved
    }

    private val appName get() = context.getString(BaseR.string.app_locale_name_key)

    private fun write(image: Bitmap, stream: OutputStream) {
        if (!image.compress(
                Bitmap.CompressFormat.JPEG,
                QUALITY,
                stream
            )
        ) {
            throw IOException("No room for a picture")
        }
    }

    /** Returns `null` where [action] fails. Storage is full, taken out or closed to the app then. */
    private inline fun <T : Any> attempt(step: String, action: () -> T): T? = try {
        action()
    } catch (error: IOException) {
        logFailure(step, error)
        null
    } catch (error: RuntimeException) {
        logFailure(step, error)
        null
    }

    private fun logFailure(step: String, error: Exception) {
        Logger.e(Logger.LogTag.HomeVM, "Year recap: unable to $step: ${error.message}")
    }

    private companion object {
        /** In the app's cache. It holds nothing but the pictures of the recap. */
        const val SHARED_FOLDER = "sharing/year-recap"
        const val FILE_NAME = "year-recap"
        const val FILE_EXTENSION = "jpg"
        const val MIME_TYPE = "image/jpeg"
        const val QUALITY = 95
    }
}
