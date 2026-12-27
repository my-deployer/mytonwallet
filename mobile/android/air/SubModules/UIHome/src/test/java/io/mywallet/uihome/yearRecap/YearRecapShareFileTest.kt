package io.mywallet.uihome.yearRecap

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val NAME = "year-recap-1.jpg"
private const val MINUTE = 60 * 1000L

class YearRecapShareFileTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    @Test
    fun pictureIsNotWrittenOverTheOneLentBefore() {
        val shares = File(temporaryFolder.root, "shares")
        val now = System.currentTimeMillis()

        val first = makeYearRecapShareFile(shares, NAME, now).apply { writeText("wallet A") }
        val second = makeYearRecapShareFile(shares, NAME, now).apply { writeText("wallet B") }

        assertNotEquals(first, second)
        assertEquals("wallet A", first.readText())
        assertEquals(NAME, first.name)
        assertEquals(NAME, second.name)
    }

    @Test
    fun onlyPicturesLentLongAgoAreRemoved() {
        val shares = File(temporaryFolder.root, "shares")
        val now = System.currentTimeMillis()
        val old = makeYearRecapShareFile(shares, NAME, now).apply { writeText("old") }
        old.parentFile!!.setLastModified(now - YEAR_RECAP_SHARE_LIFETIME - MINUTE)
        val recent = makeYearRecapShareFile(shares, NAME, now).apply { writeText("recent") }
        recent.parentFile!!.setLastModified(now - YEAR_RECAP_SHARE_LIFETIME + MINUTE)

        makeYearRecapShareFile(shares, NAME, now)

        assertFalse(old.exists())
        assertFalse(old.parentFile!!.exists())
        assertTrue(recent.exists())
    }
}
