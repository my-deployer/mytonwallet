package io.mywallet.app_air.walletbasecontext.utils

private const val HEADER_SIZE = 12
private const val SIZE_OFFSET = 4
private const val UNCOUNTED_SIZE = 8

/** `BitmapFactory` opens a cut file with its lower part blank, so the size the file names is compared first. */
internal fun isWholeWebp(bytes: ByteArray): Boolean {
    if (bytes.size < HEADER_SIZE) return false
    val isWebp = String(bytes, 0, SIZE_OFFSET, Charsets.US_ASCII) == "RIFF" &&
        String(bytes, UNCOUNTED_SIZE, SIZE_OFFSET, Charsets.US_ASCII) == "WEBP"
    val namedSize = (0 until SIZE_OFFSET).fold(0L) { size, index ->
        size or ((bytes[SIZE_OFFSET + index].toLong() and 0xFF) shl (8 * index))
    }
    return isWebp && bytes.size >= namedSize + UNCOUNTED_SIZE
}
