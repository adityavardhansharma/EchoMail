package com.echomail.android.auth

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.echomail.android.data.Config
import com.echomail.android.data.Prefs
import com.echomail.android.data.Session
import com.echomail.android.data.args
import com.echomail.android.data.bool
import com.echomail.android.data.obj
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.data.strs
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Field
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Note
import com.echomail.android.ui.Rings
import com.echomail.android.ui.Segments
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

private sealed interface Step {
  data object SignIn : Step
  data class Code(val ticket: String) : Step
  data object Create : Step
  data object Reset : Step
  data class Codes(val token: String, val codes: List<String>) : Step
}

private val Step.depth: Int get() = when (this) { Step.SignIn -> 0; is Step.Codes -> 2; else -> 1 }

/** Signed out: sign in, a two-factor code, a new account, a password reset, and recovery codes. */
@Composable
fun AuthFlow() {
  var step by remember { mutableStateOf<Step>(Step.SignIn) }
  BackHandler(step != Step.SignIn && step !is Step.Codes) { step = Step.SignIn }
  AnimatedContent(
    targetState = step,
    transitionSpec = {
      val forward = targetState.depth >= initialState.depth
      (slideInHorizontally(tween(320, easing = com.echomail.android.ui.Emphasized)) { if (forward) it / 4 else -it / 4 } + fadeIn(tween(220)))
        .togetherWith(slideOutHorizontally(tween(260)) { if (forward) -it / 6 else it / 6 } + fadeOut(tween(160)))
    },
    label = "auth",
  ) { s ->
    when (s) {
      Step.SignIn -> SignIn(onCode = { step = Step.Code(it) }, onCreate = { step = Step.Create }, onReset = { step = Step.Reset })
      is Step.Code -> SecondFactor(s.ticket) { step = Step.SignIn }
      Step.Create -> CreateAccount(back = { step = Step.SignIn }) { token, codes -> step = Step.Codes(token, codes) }
      Step.Reset -> ResetPassword(back = { step = Step.SignIn }, onCode = { step = Step.Code(it) })
      is Step.Codes -> RecoveryCodes(s.codes) { Session.begin(s.token) }
    }
  }
}

/** The frame every sign-in page shares: the mark, a mono line, a title and a sentence, then the form. */
@Composable
private fun Frame(kicker: String, title: String, text: String, content: @Composable ColumnScope.() -> Unit) {
  val p = c
  Column(
    Modifier.fillMaxSize().background(p.base).statusBarsPadding().imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
    verticalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    Spacer(Modifier.height(40.dp))
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Rings(28.dp)
      T("EchoMail", size = 16f, weight = W.Semi)
      Spacer(Modifier.weight(1f))
      T(kicker, size = 11.5f, mono = true, color = p.inkFaint)
    }
    Spacer(Modifier.height(18.dp))
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      T(title, size = 28f, weight = W.Semi, lineHeight = 34f)
      T(text, size = 14f, color = p.inkSoft, lineHeight = 21f)
    }
    Spacer(Modifier.height(4.dp))
    content()
    Spacer(Modifier.height(24.dp))
  }
}

@Composable
fun AuthError(text: String?) {
  if (text == null) return
  Row(Modifier.fillMaxWidth().kc(RoundedCornerShape(14.dp), c).padding(horizontal = 14.dp, vertical = 12.dp)) {
    T(text, size = 13.5f, lineHeight = 19f)
  }
}

@Composable
private fun SignIn(onCode: (String) -> Unit, onCreate: () -> Unit, onReset: () -> Unit) {
  val scope = rememberCoroutineScope()
  var username by remember { mutableStateOf("") }
  var password by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  fun submit() {
    if (busy || username.isBlank() || password.isEmpty()) return
    busy = true
    error = null
    scope.launch {
      try {
        val r = Session.convex.action("account:signIn", args("username" to username.trim(), "password" to password, "device" to Config.DEVICE, "deviceId" to Prefs.deviceId)).obj
        when {
          r.bool("ok") -> { haptic(Haptic.Confirm); Session.begin(r.s("sessionToken")) }
          r.bool("needsCode") -> onCode(r.s("ticket"))
          else -> { haptic(Haptic.Reject); error = r.s("error", "That didn’t work.") }
        }
      } catch (e: Exception) {
        error = e.message
      } finally {
        busy = false
      }
    }
  }
  Frame("Sign in", "Welcome back", "Use the username and password from your EchoMail account. New on this phone? Lessons start after you sign in.") {
    Field("Username", username, { username = it }, mono = true, keyboard = KeyboardType.Ascii)
    Field("Password", password, { password = it }, password = true, ime = ImeAction.Go, onDone = ::submit)
    AuthError(error)
    Button("Sign in", Modifier.fillMaxWidth(), busy = busy, enabled = username.isNotBlank() && password.isNotEmpty()) { submit() }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
      Button("Forgot password", kind = Btn.Ghost, height = 44.dp) { onReset() }
      Button("Create an account", kind = Btn.Ghost, height = 44.dp) { onCreate() }
    }
  }
}

@Composable
private fun SecondFactor(ticket: String, back: () -> Unit) {
  val scope = rememberCoroutineScope()
  var code by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  fun submit() {
    if (busy || code.isBlank()) return
    busy = true
    error = null
    scope.launch {
      try {
        val r = Session.convex.action("account:completeWithCode", args("ticket" to ticket, "code" to code.trim())).obj
        if (r.bool("ok")) { haptic(Haptic.Confirm); Session.begin(r.s("sessionToken")) } else { haptic(Haptic.Reject); error = r.s("error", "That code didn’t work.") }
      } catch (e: Exception) {
        error = e.message
      } finally {
        busy = false
      }
    }
  }
  Frame("Two-factor", "Enter your code", "The six digits from your authenticator app, or one of your recovery codes.") {
    Field("Code", code, { code = it }, mono = true, keyboard = KeyboardType.Ascii, ime = ImeAction.Go, onDone = ::submit, placeholder = "123 456")
    AuthError(error)
    Button("Continue", Modifier.fillMaxWidth(), busy = busy, enabled = code.isNotBlank()) { submit() }
    Button("Back", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp, onClick = back)
  }
}

/** Connect Resend: a Custom Tab to Resend (preferred) or a pasted full-access API key. */
@Composable
fun ConnectResend(cta: String, onGrant: suspend (Grant) -> String?) {
  val p = c
  val ctx = LocalContext.current
  val scope = rememberCoroutineScope()
  var useKey by remember { mutableStateOf(!ResendOAuth.available) }
  var key by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }
  fun go(grant: suspend () -> Grant) {
    error = null
    scope.launch {
      try {
        busy = if (useKey) "Checking your key…" else "Waiting for Resend…"
        val g = grant()
        busy = "Checking your account…"
        error = onGrant(g)
      } catch (e: Exception) {
        error = e.message
      } finally {
        busy = null
      }
    }
  }
  if (!useKey) {
    Button(busy ?: cta, Modifier.fillMaxWidth(), busy = busy != null) { go { ResendOAuth.connect(ctx) } }
    T("Resend opens in a browser tab. Approve access and you’re brought back here. EchoMail never sees your Resend password.", size = 12.5f, color = p.inkSoft, lineHeight = 18f)
    Button("Use an API key instead", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp, enabled = busy == null) { useKey = true }
  } else {
    Field("Resend API key", key, { key = it }, mono = true, placeholder = "re_…", keyboard = KeyboardType.Ascii, hint = "Needs full access. Create one at resend.com/api-keys.")
    Button(busy ?: "Continue", Modifier.fillMaxWidth(), busy = busy != null, enabled = key.isNotBlank()) { go { Grant.ApiKey(key.trim()) } }
    if (ResendOAuth.available) Button("Connect with Resend instead", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp, enabled = busy == null) { useKey = false }
  }
  AuthError(error)
}

@Composable
private fun CreateAccount(back: () -> Unit, created: (String, List<String>) -> Unit) {
  val p = c
  val scope = rememberCoroutineScope()
  var claim by remember { mutableStateOf<Pair<String, String>?>(null) }
  var username by remember { mutableStateOf("") }
  var password by remember { mutableStateOf("") }
  var confirm by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  fun submit() {
    val cl = claim ?: return
    if (password != confirm) { error = "The two passwords don’t match."; return }
    busy = true
    error = null
    scope.launch {
      try {
        val r = Session.convex.action("account:createAccount", args("claimToken" to cl.first, "username" to username.trim(), "password" to password, "device" to Config.DEVICE)).obj
        if (r.bool("ok")) {
          haptic(Haptic.Confirm)
          created(r.s("sessionToken"), r.strs("recoveryCodes"))
        } else {
          haptic(Haptic.Reject)
          error = r.s("error")
          if (error?.startsWith("Your Resend connection timed out") == true) claim = null
        }
      } catch (e: Exception) {
        error = e.message
      } finally {
        busy = false
      }
    }
  }

  Frame(
    if (claim == null) "Step 1 of 3" else "Step 2 of 3",
    if (claim == null) "Connect your Resend account" else "Choose how you sign in",
    if (claim == null) "EchoMail sends and receives through your own Resend account. You link it once."
    else "You’ll use these on every device. Resend isn’t needed to sign in.",
  ) {
    Steps(if (claim == null) 0 else 1)
    if (claim == null) {
      ConnectResend("Connect with Resend") { g ->
        val r = Session.convex.action("account:connectResend", args("grant" to g.toArg())).obj
        if (r.bool("ok")) { claim = r.s("claimToken") to r.s("kind"); null } else r.s("error", "That didn’t work.")
      }
    } else {
      T("Resend connected${if (claim?.second == "apiKey") " with an API key" else ""}", size = 11.5f, mono = true, color = p.inkFaint)
      Field("Username", username, { username = it }, mono = true, keyboard = KeyboardType.Ascii, hint = "Letters, numbers, dots, dashes or underscores.")
      Field("Password", password, { password = it }, password = true, hint = "At least 10 characters.")
      Field("Password again", confirm, { confirm = it }, password = true, ime = ImeAction.Go, onDone = ::submit)
      AuthError(error)
      Button("Create account", Modifier.fillMaxWidth(), busy = busy, enabled = username.isNotBlank() && password.isNotEmpty() && confirm.isNotEmpty()) { submit() }
    }
    Button("Back to sign in", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp, onClick = back)
  }
}

@Composable
private fun Steps(current: Int) {
  val p = c
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    listOf("Connect Resend", "Username", "Recovery codes").forEachIndexed { i, label ->
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(if (i <= current) p.ink else p.lift))
        T(label, size = 11f, mono = true, color = if (i == current) p.ink else p.inkFaint, lines = 1)
      }
    }
  }
}

@Composable
private fun ResetPassword(back: () -> Unit, onCode: (String) -> Unit) {
  val scope = rememberCoroutineScope()
  var how by remember { mutableStateOf("resend") }
  var username by remember { mutableStateOf("") }
  var password by remember { mutableStateOf("") }
  var code by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  val ready = username.isNotBlank() && password.isNotEmpty()

  fun withCode() {
    busy = true
    error = null
    scope.launch {
      try {
        val r = Session.convex.action("account:resetWithRecoveryCode", args("username" to username.trim(), "code" to code.trim(), "newPassword" to password, "device" to Config.DEVICE)).obj
        if (r.bool("ok")) { haptic(Haptic.Confirm); Session.begin(r.s("sessionToken")) } else { haptic(Haptic.Reject); error = r.s("error") }
      } catch (e: Exception) {
        error = e.message
      } finally {
        busy = false
      }
    }
  }

  Frame("Reset password", "Set a new password", "Prove it’s you with the Resend account linked to EchoMail, or one of your recovery codes. Every other device is signed out after a reset.") {
    Segments(listOf("resend" to "Verify with Resend", "code" to "Recovery code"), how, { how = it })
    Field("Username", username, { username = it }, mono = true, keyboard = KeyboardType.Ascii)
    Field("New password", password, { password = it }, password = true, hint = "At least 10 characters.")
    if (how == "resend") {
      if (ready) {
        ConnectResend("Verify with Resend") { g ->
          val r = Session.convex.action("account:resetWithResend", args("username" to username.trim(), "grant" to g.toArg(), "newPassword" to password, "device" to Config.DEVICE)).obj
          when {
            r.bool("ok") -> { Session.begin(r.s("sessionToken")); null }
            r.bool("needsCode") -> { onCode(r.s("ticket")); null }
            else -> r.s("error", "That didn’t work.")
          }
        }
      } else Note("Enter your username and a new password, then verify with Resend.")
    } else {
      Field("Recovery code", code, { code = it }, mono = true, placeholder = "XXXX-XXXX", keyboard = KeyboardType.Ascii, ime = ImeAction.Go, onDone = ::withCode)
      AuthError(error)
      Button("Reset password", Modifier.fillMaxWidth(), busy = busy, enabled = ready && code.isNotBlank()) { withCode() }
    }
    Button("Back to sign in", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp, onClick = back)
  }
}

/** Shown once, right after sign-up (and after making new codes in Settings). */
@Composable
fun RecoveryCodes(codes: List<String>, done: () -> Unit) {
  val p = c
  val ctx = LocalContext.current
  var saved by remember { mutableStateOf(false) }
  Frame("Step 3 of 3", "Save your recovery codes", "Each code resets your password once, or stands in for a two-factor code. Keep them somewhere safe: they’re shown only now.") {
    CodeGrid(codes)
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Button("Copy", Modifier.weight(1f), kind = Btn.Secondary, height = 46.dp) { copy(ctx, codes.joinToString("\n")); saved = true }
      Button("Share", Modifier.weight(1f), kind = Btn.Secondary, height = 46.dp) {
        ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "EchoMail recovery codes\n\n" + codes.joinToString("\n")), "Save recovery codes"))
        saved = true
      }
    }
    Button(if (saved) "I saved them" else "Continue without saving", Modifier.fillMaxWidth(), kind = if (saved) Btn.Primary else Btn.Ghost) { done() }
    if (!saved) T("You can make new codes later in Settings › Account.", size = 12.5f, color = p.inkFaint)
  }
}

@Composable
fun CodeGrid(codes: List<String>) {
  val p = c
  Column(Modifier.fillMaxWidth().kc(RoundedCornerShape(18.dp), p).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    codes.chunked(2).forEach { pair ->
      Row(Modifier.fillMaxWidth()) {
        pair.forEach { T(it, Modifier.weight(1f), size = 15f, mono = true, weight = W.Medium) }
      }
    }
  }
}

fun copy(ctx: Context, text: String) {
  (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("EchoMail", text))
  echo("Copied")
}

