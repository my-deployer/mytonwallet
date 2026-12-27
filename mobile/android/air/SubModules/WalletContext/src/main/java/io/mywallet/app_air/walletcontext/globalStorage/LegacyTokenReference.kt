package io.mywallet.app_air.walletcontext.globalStorage

import android.content.Context
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

const val TOKEN_IDENTITY_MIGRATION_PREFS = "tokenIdentityMigration"

object LegacyTokenReference {
    fun resolve(identifier: String): String {
        if (identifier.contains(':')) return identifier
        return loadAliases().optString(identifier, identifier)
    }

    fun loadAliases(): JSONObject {
        val data = ApplicationContextHolder.applicationContext
            .getSharedPreferences(TOKEN_IDENTITY_MIGRATION_PREFS, Context.MODE_PRIVATE)
            .getString("aliases", null) ?: return JSONObject()
        return try {
            JSONObject(data)
        } catch (_: JSONException) {
            JSONObject()
        }
    }

    fun discardAccountMigrationData(accountId: String? = null) {
        val journal = ApplicationContextHolder.applicationContext
            .getSharedPreferences(TOKEN_IDENTITY_MIGRATION_PREFS, Context.MODE_PRIVATE)
        val pending = JSONArray(journal.getString("pending", "[]") ?: "[]")
        val retained = JSONArray()
        if (accountId != null) {
            for (index in 0 until pending.length()) {
                val entry = pending.getJSONObject(index)
                val path = entry.getJSONArray("path")
                val ownsEntry = (0 until path.length()).any {
                    path.getString(it) == accountId || path.getString(it).endsWith(".$accountId")
                }
                if (!ownsEntry) retained.put(entry)
            }
        }
        check(journal.edit().putString("pending", retained.toString()).commit())
    }
}
