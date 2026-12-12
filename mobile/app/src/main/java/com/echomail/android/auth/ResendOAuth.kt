package com.echomail.android.auth

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.browser.customtabs.CustomTabsIntent
import com.echomail.android.MainActivity
import com.echomail.android.data.Config
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.security.MessageDigest
import java.security.SecureRandom

/** What the app sends Convex to link Resend: the OAuth code (exchanged on the server) or a pasted API key. */
sealed interface Grant {
  data class OAuth(val code: String, val codeVerifier: String, val redirectUri: String) : Grant
  data class ApiKey(val apiKey: String) : Grant

  fun toArg(): Map<String, String> = when (this) {
    is OAuth -> mapOf("kind" to "oauth", "code" to code, "codeVerifier" to codeVerifier, "redirectUri" to redirectUri)
    is ApiKey -> mapOf("kind" to "apiKey", "apiKey" to apiKey)
  }
}

/**
 * Resend OAuth 2.1 (public client + PKCE), the desktop's flow on a phone: a Custom Tab shows Resend's consent
 * screen and the redirect lands on a one-shot server on 127.0.0.1 inside the app. The code goes to Convex,
 * which exchanges it, so tokens never live on the phone.
 */
object ResendOAuth {
  private const val AUTHORIZE = "https://api.resend.com/oauth/authorize"
  private const val CALLBACK = "/oauth/callback"
  private var inFlight: ServerSocket? = null

  val available: Boolean get() = Config.resendClientId.isNotEmpty()

  private fun b64url(b: ByteArray) = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

  /** Returns the grant, or throws with a sentence to show. */
  suspend fun connect(context: Context): Grant.OAuth = withContext(Dispatchers.IO) {
    if (!available) throw IllegalStateException("Connecting with Resend isn't set up in this build. Paste an API key instead.")
    runCatching { inFlight?.close() }
    val verifier = b64url(ByteArray(48).also { SecureRandom().nextBytes(it) })
    val challenge = b64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
    val state = b64url(ByteArray(24).also { SecureRandom().nextBytes(it) })
    val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
    inFlight = server
    val redirect = "http://127.0.0.1:${server.localPort}$CALLBACK"
    val url = Uri.parse(AUTHORIZE).buildUpon()
      .appendQueryParameter("client_id", Config.resendClientId)
      .appendQueryParameter("response_type", "code")
      .appendQueryParameter("redirect_uri", redirect)
      .appendQueryParameter("scope", "full_access")
      .appendQueryParameter("state", state)
      .appendQueryParameter("code_challenge", challenge)
      .appendQueryParameter("code_challenge_method", "S256")
      .build()
    withContext(Dispatchers.Main) {
      CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, url)
    }
    try {
      val result = withTimeoutOrNull(5 * 60_000L) { waitForRedirect(server, state) }
        ?: throw IllegalStateException("Resend sign-in timed out. Try again.")
      // Back to the app: this closes the Custom Tab above it.
      withContext(Dispatchers.Main) {
        context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK))
      }
      Grant.OAuth(result, verifier, redirect)
    } finally {
      runCatching { server.close() }
      if (inFlight === server) inFlight = null
    }
  }

  private fun waitForRedirect(server: ServerSocket, state: String): String {
    while (true) {
      val socket = try { server.accept() } catch (e: SocketException) { throw IllegalStateException("Resend sign-in was cancelled.") }
      socket.use { s ->
        val line = s.getInputStream().bufferedReader().readLine().orEmpty()
        val path = line.split(' ').getOrNull(1).orEmpty()
        val uri = Uri.parse("http://127.0.0.1$path")
        fun reply(title: String, text: String) {
          val html = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>$title</title>" +
            "<body style='margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#ededef;font:16px system-ui'>" +
            "<div style='text-align:center;padding:24px'><div style='font-size:20px;font-weight:600;margin-bottom:6px'>$title</div><div style='color:#a0a0a8'>$text</div></div>"
          val bytes = html.toByteArray()
          s.getOutputStream().apply {
            write("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(bytes)
            flush()
          }
        }
        if (uri.path != CALLBACK) {
          s.getOutputStream().write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
          return@use
        }
        if (uri.getQueryParameter("state") != state) {
          reply("That didn't work", "This sign-in link is stale. Go back to EchoMail and try again.")
          throw IllegalStateException("Resend sign-in didn't match this request. Try again.")
        }
        uri.getQueryParameter("error")?.let { err ->
          reply("Not connected", "You can go back to EchoMail.")
          throw IllegalStateException(if (err == "access_denied") "You declined access in Resend." else "Resend said: ${uri.getQueryParameter("error_description") ?: err}")
        }
        val code = uri.getQueryParameter("code")
        if (code == null) {
          reply("That didn't work", "No code came back from Resend.")
          throw IllegalStateException("No code came back from Resend. Try again.")
        }
        reply("Connected", "Going back to EchoMail…")
        return code
      }
    }
  }
}
