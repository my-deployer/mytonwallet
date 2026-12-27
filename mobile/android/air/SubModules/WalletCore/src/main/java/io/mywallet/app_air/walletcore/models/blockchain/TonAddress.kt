package io.mywallet.app_air.walletcore.models.blockchain

import kotlin.io.encoding.Base64

/** A TON address in any of its spellings: raw, or friendly in either Base64 alphabet */
class TonAddress private constructor(
    private val tag: Int,
    /** The workchain and the hash, which every spelling of one address shares */
    private val account: ByteArray
) {
    /** Whether it is meant for the test network alone */
    val isTestOnly: Boolean get() = tag and TEST_FLAG != 0

    /** The spelling that the wallet uses, with the flags that the address came with */
    val friendly: String get() = friendly(tag)

    /** The spelling without the flags, one for all spellings of the address */
    val bounceable: String get() = friendly(BOUNCEABLE_TAG)

    private fun friendly(tag: Int): String {
        val payload = byteArrayOf(tag.toByte()) + account
        return Base64.UrlSafe.encode(payload + checksum(payload))
    }

    companion object {
        private const val FRIENDLY_LENGTH = 48
        private const val PAYLOAD_SIZE = 34
        private const val BOUNCEABLE_TAG = 0x11
        private const val NON_BOUNCEABLE_TAG = 0x51
        private const val TEST_FLAG = 0x80
        private val TAGS = setOf(BOUNCEABLE_TAG, NON_BOUNCEABLE_TAG)
        private const val CRC16_POLYNOMIAL = 0x11021
        private val WORKCHAINS = setOf<Byte>(0, -1)
        private val RAW = Regex("^0:[0-9a-f]{64}$", RegexOption.IGNORE_CASE)

        /** Null for a text that is no address, also because of a typo, which the checksum tells */
        fun parse(text: String): TonAddress? {
            if (RAW.matches(text)) {
                val hash = text.drop(2).hexToByteArray()
                return TonAddress(NON_BOUNCEABLE_TAG, byteArrayOf(0) + hash)
            }

            val bytes = decode(text) ?: return null
            val payload = bytes.copyOf(PAYLOAD_SIZE)
            val tag = payload[0].toInt() and 0xff
            if (tag and TEST_FLAG.inv() !in TAGS || payload[1] !in WORKCHAINS) return null
            if (!(payload + checksum(payload)).contentEquals(bytes)) return null
            return TonAddress(tag, payload.copyOfRange(1, PAYLOAD_SIZE))
        }

        private fun decode(text: String): ByteArray? {
            if (text.length != FRIENDLY_LENGTH) return null
            val urlSafeText = text.replace('+', '-').replace('/', '_')
            return runCatching { Base64.UrlSafe.decode(urlSafeText) }.getOrNull()
        }

        /** CRC-16 (XMODEM) */
        private fun checksum(payload: ByteArray): ByteArray {
            var crc = 0
            for (byte in payload) {
                crc = crc xor (byte.toInt() and 0xff shl 8)
                repeat(8) {
                    crc = crc shl 1
                    if (crc and 0x10000 != 0) crc = crc xor CRC16_POLYNOMIAL
                }
            }
            return byteArrayOf((crc shr 8).toByte(), crc.toByte())
        }
    }
}
