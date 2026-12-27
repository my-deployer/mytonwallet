package io.mywallet.app_air.uibrowser.search

import java.text.Normalizer
import java.util.Locale

/** A text as the search compares it. Every phrase and word lists its spellings: the original and the Latin one. */
internal class NormalizedSearchText(
    val phrases: List<String>,
    val terms: List<List<String>>,
    /** Whether whitespace stands between two of the words */
    val hasSpacedTerms: Boolean
) {
    val isEmpty: Boolean get() = terms.isEmpty()
}

/** Uses only what every supported Android version has: the platform's ICU transliterator needs API 29 */
internal object SearchTextNormalizer {
    private const val TUGRIK_SIGN = '₮'
    private val COMBINING_MARKS = Regex("\\p{Mn}+")
    private val CYRILLIC_TO_LATIN = mapOf(
        'а' to "a", 'б' to "b", 'в' to "v", 'г' to "g", 'д' to "d", 'е' to "e", 'ё' to "e",
        'ж' to "zh", 'з' to "z", 'и' to "i", 'й' to "y", 'к' to "k", 'л' to "l", 'м' to "m",
        'н' to "n", 'о' to "o", 'п' to "p", 'р' to "r", 'с' to "s", 'т' to "t", 'у' to "u",
        'ф' to "f", 'х' to "kh", 'ц' to "ts", 'ч' to "ch", 'ш' to "sh", 'щ' to "shch",
        'ъ' to "", 'ы' to "y", 'ь' to "", 'э' to "e", 'ю' to "yu", 'я' to "ya",
        'ґ' to "g", 'є' to "ye", 'і' to "i", 'ї' to "yi", 'ў' to "u"
    )

    fun normalize(text: String): NormalizedSearchText {
        val lowercase = lowercase(text)
        val terms = ArrayList<List<String>>()
        var hasSpacedTerms = false
        var hasSpace = false
        var index = 0
        while (index < lowercase.length) {
            val start = index
            while (index < lowercase.length) {
                val codePoint = lowercase.codePointAt(index)
                if (!isWordPart(codePoint)) break
                index += Character.charCount(codePoint)
            }
            if (index == start) {
                hasSpace = hasSpace || lowercase[index].isWhitespace()
                index += Character.charCount(lowercase.codePointAt(index))
                continue
            }

            val spellings = spellings(lowercase.substring(start, index))
            if (spellings.isEmpty()) continue
            if (terms.isNotEmpty() && hasSpace) hasSpacedTerms = true
            terms.add(spellings)
            hasSpace = false
        }

        val phrase = terms.joinToString(" ") { it.first() }
        val latinPhrase = terms.joinToString(" ") { it.last() }
        return NormalizedSearchText(
            phrases = if (terms.isEmpty()) emptyList() else listOf(phrase, latinPhrase).distinct(),
            terms = terms,
            hasSpacedTerms = hasSpacedTerms
        )
    }

    /** Keeps the punctuation, which tells identifiers apart */
    fun normalizeIdentifier(text: String): String = removeMarks(lowercase(text)).trim()

    /** Case and diacritic insensitive prefix test that keeps [prefix].length characters aligned. */
    fun hasPrefix(text: String, prefix: String): Boolean {
        if (text.startsWith(prefix, ignoreCase = true)) return true
        val folded = removeMarks(lowercase(text))
        val foldedPrefix = removeMarks(lowercase(prefix))
        return folded.length == text.length &&
            foldedPrefix.length == prefix.length &&
            folded.startsWith(foldedPrefix)
    }

    /** The Latin spelling comes last. It is built before the marks are removed, so `й` stays apart from `и`. */
    private fun spellings(word: String): List<String> {
        val original = removeMarks(word)
        if (word.none { it in CYRILLIC_TO_LATIN }) {
            return if (original.isEmpty()) emptyList() else listOf(original)
        }
        val latin = removeMarks(
            buildString { word.forEach { append(CYRILLIC_TO_LATIN[it] ?: it) } }
        )
        return listOf(original, latin).filter { it.isNotEmpty() }.distinct()
    }

    /** Lowercase without character width differences, with every letter and its marks composed */
    private fun lowercase(text: String): String {
        val composed = if (isAscii(text)) text else Normalizer.normalize(text, Normalizer.Form.NFKC)
        return composed.lowercase(Locale.ROOT).replace(TUGRIK_SIGN, 't')
    }

    private fun removeMarks(text: String): String {
        if (isAscii(text)) return text
        val decomposed = Normalizer.normalize(text, Normalizer.Form.NFD)
        return Normalizer.normalize(decomposed.replace(COMBINING_MARKS, ""), Normalizer.Form.NFC)
    }

    private fun isAscii(text: String): Boolean = text.all { it.code < 128 }

    private fun isWordPart(codePoint: Int): Boolean = when (Character.getType(codePoint).toByte()) {
        Character.UPPERCASE_LETTER, Character.LOWERCASE_LETTER, Character.TITLECASE_LETTER,
        Character.MODIFIER_LETTER, Character.OTHER_LETTER,
        Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER,
        Character.NON_SPACING_MARK, Character.COMBINING_SPACING_MARK, Character.ENCLOSING_MARK
        -> true

        else -> false
    }
}
