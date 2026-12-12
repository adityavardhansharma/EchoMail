package com.echomail.android.data

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID

/** Small things kept on the phone: the session (per deployment, like desktop), the device id, the dock. */
object Prefs {
  private lateinit var p: SharedPreferences

  fun init(context: Context) {
    p = context.getSharedPreferences("echomail", Context.MODE_PRIVATE)
  }

  private val host get() = Config.host

  var sessionToken: String?
    get() = p.getString("session-$host", null)
    set(v) = p.edit().apply { if (v == null) remove("session-$host") else putString("session-$host", v) }.apply()

  val deviceId: String
    get() = p.getString("deviceId", null) ?: UUID.randomUUID().toString().also { p.edit().putString("deviceId", it).apply() }

  fun string(key: String): String? = p.getString(key, null)
  fun putString(key: String, v: String?) = p.edit().apply { if (v == null) remove(key) else putString(key, v) }.apply()
  fun flag(key: String, fallback: Boolean = false): Boolean = p.getBoolean(key, fallback)
  fun putFlag(key: String, v: Boolean) = p.edit().putBoolean(key, v).apply()
}

object Config {
  val url: String = com.echomail.android.BuildConfig.CONVEX_URL.trimEnd('/')
  val host: String = url.substringAfter("://").substringBefore('/')
  const val DEVICE = "EchoMail for Android"
  val resendClientId: String = com.echomail.android.BuildConfig.RESEND_CLIENT_ID
}
