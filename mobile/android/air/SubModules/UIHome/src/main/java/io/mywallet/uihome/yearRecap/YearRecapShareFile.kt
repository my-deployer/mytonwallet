package io.mywallet.uihome.yearRecap

import java.io.File
import java.io.IOException
import java.util.UUID

/** How long a picture lent to another app is kept, in milliseconds. */
internal const val YEAR_RECAP_SHARE_LIFETIME = 24 * 60 * 60 * 1000L

/**
 * Returns a file named [name] to lend a picture to another app from, in a new folder inside [shares].
 *
 * The app that is lent a file can read it for as long as its screen lives, also once another picture
 * is shared. So no file is written twice: the next picture in the same file, which may be of another
 * wallet, would be read by an app the user did not share it with. The pictures lent longer than
 * [YEAR_RECAP_SHARE_LIFETIME] before [now] are removed.
 */
internal fun makeYearRecapShareFile(shares: File, name: String, now: Long): File {
    shares.listFiles()?.forEach { share ->
        if (share.lastModified() < now - YEAR_RECAP_SHARE_LIFETIME) share.deleteRecursively()
    }
    val folder = File(shares, UUID.randomUUID().toString())
    if (!folder.mkdirs()) throw IOException("No place for a picture")
    return File(folder, name)
}
