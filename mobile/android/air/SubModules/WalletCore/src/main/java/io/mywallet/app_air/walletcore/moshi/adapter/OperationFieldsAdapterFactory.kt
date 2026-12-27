package io.mywallet.app_air.walletcore.moshi.adapter

import com.squareup.moshi.JsonAdapter
import com.squareup.moshi.JsonReader
import com.squareup.moshi.JsonWriter
import com.squareup.moshi.Moshi
import com.squareup.moshi.Types
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_PERPS_ORDER
import java.lang.reflect.Type

/**
 * Reads an [MApiOperation] together with its [MApiOperation.fields]. Another kind may have an `order` of its own shape,
 * so only a Futures order fills [MApiOperation.order], and the rest read theirs from the fields.
 */
object OperationFieldsAdapterFactory : JsonAdapter.Factory {
    override fun create(type: Type, annotations: Set<Annotation>, moshi: Moshi): JsonAdapter<*>? {
        if (annotations.isNotEmpty() ||
            Types.getRawType(type) != MApiOperation::class.java
        ) {
            return null
        }
        val delegate = moshi.nextAdapter<MApiOperation>(this, type, annotations)
        return object : JsonAdapter<MApiOperation>() {
            override fun fromJson(reader: JsonReader): MApiOperation? {
                val value = reader.readJsonValue() ?: return null

                @Suppress("UNCHECKED_CAST")
                val fields = value as? Map<String, Any?>
                val isPerpsOrder = fields?.get("kind") == OPERATION_KIND_PERPS_ORDER
                val known = if (fields == null || isPerpsOrder) value else fields - "order"
                val operation = delegate.fromJsonValue(known) ?: return null
                return operation.copy(fields = fields.orEmpty())
            }

            override fun toJson(writer: JsonWriter, value: MApiOperation?) {
                delegate.toJson(writer, value)
            }
        }
    }
}
