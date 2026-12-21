package com.echomail.android.data

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import com.echomail.android.MainActivity
import com.echomail.android.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/**
 * New-mail notifications. Android runs background checks at most every 15 minutes without a push service,
 * so a worker asks for the newest inbound mail (mail.latestInbound, the call desktop notifications use) and
 * notifies for anything new in the inbox. Nothing is shown while the app is open: the list already says it.
 */
object Notifier {
  const val CHANNEL = "mail"
  const val EXTRA_THREAD = "threadId"
  private const val WORK = "new-mail"

  val enabled: Boolean get() = Prefs.flag("notify", true)

  fun setEnabled(context: Context, on: Boolean) {
    Prefs.putFlag("notify", on)
    schedule(context)
  }

  fun allowed(context: Context): Boolean =
    Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  /** Starts (or stops) the periodic check to match the setting and the session. */
  fun schedule(context: Context) {
    val wm = WorkManager.getInstance(context)
    if (!enabled || Prefs.sessionToken == null) {
      wm.cancelUniqueWork(WORK)
      return
    }
    createChannel(context)
    val req = PeriodicWorkRequestBuilder<NewMailWorker>(15, TimeUnit.MINUTES)
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      .build()
    wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, req)
  }

  private fun createChannel(context: Context) {
    val nm = context.getSystemService(NotificationManager::class.java)
    if (nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "New mail", NotificationManager.IMPORTANCE_DEFAULT).apply {
        description = "Mail that lands in your inbox"
      })
    }
  }

  /** Asks the server for new inbox mail since the last check and shows one notification per thread. */
  suspend fun check(context: Context) {
    val token = Prefs.sessionToken ?: return
    if (!enabled || !allowed(context)) return
    val res = Session.convex.query("mail:latestInbound", args("sessionToken" to token))
    val seen = Prefs.string("notifySeenAt")?.toLongOrNull()
    val fresh = res.objs.filter { it.s("folder") == "inbox" }.sortedBy { it.long("date") }
    val newest = fresh.maxOfOrNull { it.long("date") } ?: return
    // The first check only sets the mark: no burst of old mail after install or sign-in.
    if (seen == null) {
      Prefs.putString("notifySeenAt", "$newest")
      return
    }
    val news = fresh.filter { it.long("date") > seen }
    if (news.isEmpty()) return
    Prefs.putString("notifySeenAt", "$newest")
    val foreground = withContext(Dispatchers.Main) { ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }
    if (foreground) return
    createChannel(context)
    val nm = NotificationManagerCompat.from(context)
    news.groupBy { it.s("threadId") }.forEach { (threadId, msgs) ->
      val m = msgs.last()
      val from = m.o("from").let { it.str("name") ?: it.s("address") }
      val open = PendingIntent.getActivity(
        context, threadId.hashCode(),
        Intent(context, MainActivity::class.java).putExtra(EXTRA_THREAD, threadId).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      val n = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_mail)
        .setContentTitle(from)
        .setContentText(m.s("subject").ifBlank { "(no subject)" })
        .setWhen(m.long("date"))
        .setShowWhen(true)
        .setAutoCancel(true)
        .setGroup("mail")
        .setContentIntent(open)
        .build()
      runCatching { nm.notify(threadId.hashCode(), n) }
    }
    // After the notifications, so a slow network never delays them. Newest first: that's the likely tap.
    ThreadPrefetcher.download(news.asReversed().map { it.s("threadId") }.distinct())
  }
}

class NewMailWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result {
    runCatching { Notifier.check(applicationContext) }
    return Result.success()
  }
}

/** A thread a notification asked to open; the shell opens it and clears this. */
object PendingOpen {
  var threadId by androidx.compose.runtime.mutableStateOf<String?>(null)
}
