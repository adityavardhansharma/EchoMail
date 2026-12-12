package com.echomail.android.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

// Convex values arrive as JSON trees. These read them without a class per function: the phone calls ~150
// functions and most screens show a few fields of each.

val JsonCodec = Json { ignoreUnknownKeys = true; explicitNulls = false }

val JsonElement?.obj: JsonObject? get() = this as? JsonObject
val JsonElement?.arr: List<JsonElement> get() = (this as? JsonArray) ?: emptyList()
val JsonElement?.objs: List<JsonObject> get() = arr.mapNotNull { it as? JsonObject }

fun JsonObject?.str(key: String): String? = (this?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
fun JsonObject?.s(key: String, fallback: String = ""): String = str(key) ?: fallback
fun JsonObject?.num(key: String): Double? = (this?.get(key) as? JsonPrimitive)?.doubleOrNull
fun JsonObject?.long(key: String, fallback: Long = 0): Long = num(key)?.toLong() ?: fallback
fun JsonObject?.int(key: String, fallback: Int = 0): Int = num(key)?.toInt() ?: fallback
fun JsonObject?.bool(key: String, fallback: Boolean = false): Boolean = (this?.get(key) as? JsonPrimitive)?.booleanOrNull ?: fallback
fun JsonObject?.o(key: String): JsonObject? = this?.get(key) as? JsonObject
fun JsonObject?.a(key: String): List<JsonElement> = this?.get(key).arr
fun JsonObject?.os(key: String): List<JsonObject> = this?.get(key).objs
fun JsonObject?.strs(key: String): List<String> = a(key).mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
fun JsonObject?.has(key: String): Boolean = this?.get(key).let { it != null && it !is JsonNull }

/** The text of a primitive, or null. */
val JsonElement?.text: String? get() = (this as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

/**
 * Builds Convex arguments. A Kotlin null is left out (an optional argument not sent);
 * pass [JsonNull] to send an explicit null.
 */
fun args(vararg pairs: Pair<String, Any?>): JsonObject =
  JsonObject(pairs.mapNotNull { (k, v) -> if (v == null) null else k to toJson(v) }.toMap())

fun toJson(v: Any?): JsonElement = when (v) {
  null -> JsonNull
  is JsonElement -> v
  is String -> JsonPrimitive(v)
  is Boolean -> JsonPrimitive(v)
  // Whole numbers stay whole: the sync protocol's ids and versions must be integers ("0", never "0.0"),
  // or the server drops the socket. Convex reads either as a number in function arguments.
  is Int -> JsonPrimitive(v)
  is Long -> JsonPrimitive(v)
  is Number -> JsonPrimitive(v.toDouble())
  is Map<*, *> -> JsonObject(v.entries.mapNotNull { (k, x) -> if (x == null) null else k.toString() to toJson(x) }.toMap())
  is Iterable<*> -> JsonArray(v.map { toJson(it) })
  is Array<*> -> JsonArray(v.map { toJson(it) })
  else -> JsonPrimitive(v.toString())
}

fun JsonElement.encode(): String = JsonCodec.encodeToString(JsonElement.serializer(), this)
fun parseJson(s: String): JsonElement = JsonCodec.parseToJsonElement(s)
fun JsonObject.with(vararg pairs: Pair<String, Any?>): JsonObject = JsonObject(this + args(*pairs))
fun JsonObject.primitive(key: String): JsonPrimitive? = this[key]?.jsonPrimitive
