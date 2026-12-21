package com.echomail.android.data

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** A function failed on the server. [message] is the sentence to show; [data] is ConvexError data, if any. */
open class ConvexException(message: String, val data: JsonElement? = null) : Exception(message)

/** The request never got an answer. */
class OfflineException : ConvexException("No connection. Check your internet and try again.")

/** What a live query holds: nothing yet, a value, or the server's error. */
sealed interface Live {
  data object Loading : Live
  data class Value(val value: JsonElement) : Live
  data class Failed(val message: String) : Live
}

/**
 * A small Convex client, made for this app.
 *
 * - Queries, mutations and actions are HTTP calls to /api/query|mutation|action.
 * - Live queries use Convex's sync protocol over one WebSocket (the same protocol as the JS client, which is
 *   where its messages come from): Connect, then ModifyQuerySet adds and removes queries, and the server sends a
 *   Transition whenever any of their results change.
 *
 * It holds no auth state: EchoMail passes the session token as an argument to every function.
 */
class Convex(private val url: String) {
  private val http = Http.client.newBuilder()
    .cache(null)
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .build()

  /**
   * The sync socket gets its own dispatcher: its upgrade request is an ordinary call, and on a reconnect it
   * would otherwise wait for a free slot behind queued queries — and every live screen waits on the socket.
   * It shares the connection pool, so TLS sessions are still reused.
   */
  private val wsHttp = http.newBuilder().dispatcher(Dispatcher()).build()

  @OptIn(ExperimentalCoroutinesApi::class)
  private val loop = Dispatchers.IO.limitedParallelism(1)
  private val scope = CoroutineScope(SupervisorJob() + loop)

  // ---------------- one-shot calls ----------------

  suspend fun query(name: String, args: JsonObject = JsonObject(emptyMap())): JsonElement = call("query", name, args)
  suspend fun mutation(name: String, args: JsonObject = JsonObject(emptyMap())): JsonElement = call("mutation", name, args)
  suspend fun action(name: String, args: JsonObject = JsonObject(emptyMap())): JsonElement = call("action", name, args)

  private suspend fun call(kind: String, name: String, args: JsonObject): JsonElement = withContext(Dispatchers.IO) {
    val body = JsonObject(mapOf("path" to JsonPrimitive(name), "args" to args, "format" to JsonPrimitive("json"))).encode()
    val req = Request.Builder()
      .url("$url/api/$kind")
      .header("Convex-Client", CLIENT)
      .post(body.toRequestBody(JSON_TYPE))
      .build()
    val res = http.newCall(req).await()
    val text = res.use { it.body?.string().orEmpty() }
    val json = runCatching { parseJson(text) }.getOrNull() as? JsonObject
      ?: throw ConvexException(if (res.isSuccessful) "The server sent something unexpected." else "The server didn't answer (${res.code}).")
    when (json.str("status")) {
      "success" -> json["value"] ?: JsonNull
      "error" -> throw ConvexException(cleanError(json.s("errorMessage", "Something went wrong.")), json["errorData"])
      else -> throw ConvexException(cleanError(json.str("message") ?: "Something went wrong (${res.code})."))
    }
  }

  // ---------------- live queries ----------------

  private class Sub(val id: Int, val name: String, val args: JsonObject) {
    val state = MutableStateFlow<Live>(Live.Loading)
    var refs = 0
    var removal: Job? = null
  }

  private val subs = HashMap<String, Sub>()
  private var nextQueryId = 0
  private var querySetVersion = 0
  private var socket: WebSocket? = null
  private var connected = false
  private var connectionCount = 0
  private var lastCloseReason: String? = null
  private var lastMessageAt = 0L
  private var retry = 0
  private var reconnectJob: Job? = null
  private var watchdog: Job? = null
  /**
   * Until the app is on screen (EchoApp's onStart). The new-mail check also starts this process, and it has no use
   * for a live connection: that would hold the radio up for nobody.
   */
  private var paused = true
  private val sessionId = UUID.randomUUID().toString()
  private val chunks = mutableListOf<String>()

  /** The connection state, for an offline hint. */
  val online = MutableStateFlow(false)

  /**
   * A live query. Collecting it subscribes; the subscription lingers a few seconds after the last collector
   * leaves, so a screen that recomposes or comes straight back doesn't resubscribe. [lingerMs] 0 drops it at
   * once: for a query that is superseded the moment it answers (sync:changes moves `after` forward), a lingering
   * copy keeps re-running on the server and re-sending its page on every later change.
   */
  fun watch(name: String, args: JsonObject, lingerMs: Long = LINGER_MS): Flow<Live> = flow {
    val key = name + args.encode()
    val sub = withContext(loop) {
      val s = subs.getOrPut(key) {
        Sub(nextQueryId++, name, args).also { if (connected) modify(add = listOf(it)) else ensureSocket() }
      }
      s.removal?.cancel()
      s.removal = null
      s.refs++
      s
    }
    try {
      sub.state.collect { emit(it) }
    } finally {
      scope.launch {
        sub.refs--
        if (sub.refs <= 0) {
          sub.removal = scope.launch {
            if (lingerMs > 0) delay(lingerMs)
            if (sub.refs <= 0 && subs[key] === sub) {
              subs.remove(key)
              if (connected) modify(remove = listOf(sub))
            }
          }
        }
      }
    }
  }

  /** The app went to the background: drop the socket after a while. It comes back on [resume]. */
  fun pause() {
    scope.launch {
      paused = true
      delay(PAUSE_CLOSE_MS)
      if (paused) close("paused")
    }
  }

  /**
   * Back in front. A socket that has been quiet for a while (the phone changed networks or slept) is likely
   * dead, and the watchdog would take up to a minute to notice, so it is replaced now instead of waiting.
   */
  fun resume() {
    scope.launch {
      paused = false
      if (subs.isEmpty()) return@launch
      val quiet = System.currentTimeMillis() - lastMessageAt
      if (socket != null && quiet > STALE_ON_RESUME_MS) {
        retry = 0
        reconnectJob?.cancel()
        val ws = socket
        socket = null
        connected = false
        online.value = false
        lastCloseReason = "stale on resume"
        watchdog?.cancel()
        ws?.cancel()
      }
      if (socket == null) {
        reconnectJob?.cancel()
        retry = 0
        ensureSocket()
      }
    }
  }

  private fun ensureSocket() {
    if (socket != null || paused) return
    val wsUrl = url.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + "/api/$PROTOCOL_VERSION/sync"
    val req = Request.Builder().url(wsUrl).header("Convex-Client", CLIENT).build()
    socket = wsHttp.newWebSocket(req, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        scope.launch { if (webSocket === socket) opened(webSocket) }
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        // Parse JSON off the single-threaded sync loop so large Transition payloads never stall ModifyQuerySet.
        val parsed = runCatching { parseJson(text) }.getOrNull() as? JsonObject ?: return
        scope.launch { if (webSocket === socket) received(parsed) }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
        scope.launch { if (webSocket === socket) lost("closed $code $reason") }
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        scope.launch { if (webSocket === socket) lost(t.message ?: "failure") }
      }
    })
  }

  private fun opened(ws: WebSocket) {
    connected = true
    online.value = true
    retry = 0
    lastMessageAt = System.currentTimeMillis()
    send(
      ws,
      args(
        "type" to "Connect",
        "sessionId" to sessionId,
        "connectionCount" to connectionCount,
        "lastCloseReason" to (lastCloseReason ?: JsonNull),
        "clientTs" to System.currentTimeMillis(),
      ),
    )
    connectionCount++
    querySetVersion = 0
    chunks.clear()
    if (subs.isNotEmpty()) modify(add = subs.values.toList())
    watchdog?.cancel()
    watchdog = scope.launch {
      while (true) {
        delay(10_000)
        if (System.currentTimeMillis() - lastMessageAt > INACTIVITY_MS) {
          lost("server inactive")
          return@launch
        }
      }
    }
  }

  private fun modify(add: List<Sub> = emptyList(), remove: List<Sub> = emptyList()) {
    val ws = socket ?: return
    val mods = add.map { args("type" to "Add", "queryId" to it.id, "udfPath" to it.name, "args" to JsonArray(listOf(it.args))) } +
      remove.map { args("type" to "Remove", "queryId" to it.id) }
    if (mods.isEmpty()) return
    val base = querySetVersion
    querySetVersion++
    send(ws, args("type" to "ModifyQuerySet", "baseVersion" to base, "newVersion" to querySetVersion, "modifications" to JsonArray(mods)))
  }

  private fun received(msg: JsonObject) {
    lastMessageAt = System.currentTimeMillis()
    when (msg.str("type")) {
      "Transition" -> applyTransition(msg)
      "TransitionChunk" -> {
        val part = msg.int("partNumber")
        val total = msg.int("totalParts")
        if (part != chunks.size) {
          chunks.clear()
          return
        }
        chunks += msg.s("chunk")
        if (chunks.size == total) {
          val whole = chunks.joinToString("")
          chunks.clear()
          scope.launch(Dispatchers.Default) {
            val parsed = runCatching { parseJson(whole) }.getOrNull() as? JsonObject ?: return@launch
            scope.launch { applyTransition(parsed) }
          }
        }
      }
      "FatalError", "AuthError" -> {
        Log.w(TAG, "sync error: ${msg.str("error")}")
        lost("fatal")
      }
      else -> Unit // Ping only resets the inactivity timer.
    }
  }

  private fun applyTransition(t: JsonObject) {
    val byId = subs.values.associateBy { it.id }
    for (m in t.os("modifications")) {
      val sub = byId[m.int("queryId", -1)] ?: continue
      when (m.str("type")) {
        "QueryUpdated" -> sub.state.value = Live.Value(m["value"] ?: JsonNull)
        "QueryFailed" -> sub.state.value = Live.Failed(cleanError(m.s("errorMessage", "This didn't load.")))
      }
    }
  }

  private fun lost(reason: String) {
    val ws = socket
    socket = null
    connected = false
    online.value = false
    lastCloseReason = reason
    watchdog?.cancel()
    ws?.cancel()
    if (paused || subs.isEmpty()) return
    reconnectJob?.cancel()
    val wait = minOf(16_000L, 250L shl minOf(retry, 6))
    retry++
    reconnectJob = scope.launch {
      delay(wait)
      ensureSocket()
    }
  }

  private fun close(reason: String) {
    val ws = socket ?: return
    socket = null
    connected = false
    online.value = false
    lastCloseReason = reason
    watchdog?.cancel()
    ws.close(1000, reason)
  }

  private fun send(ws: WebSocket, msg: JsonObject) {
    ws.send(msg.encode())
  }

  companion object {
    private const val TAG = "Convex"
    private const val PROTOCOL_VERSION = "1.51.0"
    private const val CLIENT = "android-echomail"
    private const val LINGER_MS = 60_000L
    private const val INACTIVITY_MS = 65_000L
    /** How long the socket stays open in the background: a quick app switch shouldn't cost a reconnect. */
    private const val PAUSE_CLOSE_MS = 180_000L
    private const val STALE_ON_RESUME_MS = 25_000L
    private val JSON_TYPE = "application/json".toMediaType()

    /** Server errors arrive as "[Request ID: …] Server Error\nUncaught Error: Sentence  at handler (…)". */
    fun cleanError(raw: String): String {
      var s = raw
      s = s.replace(Regex("^\\[Request ID: [^]]+]\\s*"), "")
      s = s.replace(Regex("^Server Error\\s*"), "")
      s = s.replace(Regex("^Uncaught (ConvexError|Error):\\s*"), "")
      s = s.substringBefore("\n    at ").substringBefore("\nCalled by client").trim()
      return s.ifEmpty { "Something went wrong." }
    }
  }
}

private suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
  enqueue(object : Callback {
    override fun onResponse(call: Call, response: Response) = cont.resume(response)
    override fun onFailure(call: Call, e: IOException) {
      if (!cont.isCancelled) cont.resumeWithException(OfflineException())
    }
  })
  cont.invokeOnCancellation { runCatching { cancel() } }
}
