package com.echomail.android.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.echomail.android.screens.Body
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

/**
 * Single native C SQLite WAL database for EchoMail Mobile.
 *
 * Replaces file-per-key JSON caches (`listFiles()` + `stat()` storms) with indexed sub-millisecond reads,
 * gzip-compressed HTML blobs (so large newsletters persist without hitting size caps), and persistent
 * measured WebView heights across cold restarts.
 */
object EchoDb {
  private const val DB_NAME = "echomail-cache-v1.db"
  private const val DB_VERSION = 2
  private const val MAX_META_ROWS = 300
  private const val MAX_BODY_ROWS = 400
  private const val MAX_HEIGHT_ROWS = 600

  @Volatile private var helper: Helper? = null
  private val writeCounter = AtomicInteger(0)

  private class Helper(context: Context) : SQLiteOpenHelper(context, DB_NAME, null, DB_VERSION) {
    override fun onConfigure(db: SQLiteDatabase) {
      super.onConfigure(db)
      db.enableWriteAheadLogging()
      db.rawQuery("PRAGMA synchronous=NORMAL", null).close()
      db.rawQuery("PRAGMA temp_store=MEMORY", null).close()
      db.rawQuery("PRAGMA mmap_size=33554432", null).close()
    }

    override fun onCreate(db: SQLiteDatabase) {
      db.execSQL(
        """CREATE TABLE thread_meta (
          thread_id TEXT PRIMARY KEY,
          meta_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )""",
      )
      db.execSQL("CREATE INDEX idx_thread_meta_updated ON thread_meta(updated_at)")

      db.execSQL(
        """CREATE TABLE message_bodies (
          message_id TEXT PRIMARY KEY,
          text_body TEXT,
          html_gz BLOB,
          updated_at INTEGER NOT NULL
        )""",
      )
      db.execSQL("CREATE INDEX idx_message_bodies_updated ON message_bodies(updated_at)")

      db.execSQL(
        """CREATE TABLE frame_heights (
          cache_key TEXT PRIMARY KEY,
          height_dp INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )""",
      )
      db.execSQL("CREATE INDEX idx_frame_heights_updated ON frame_heights(updated_at)")
      createRows(db)
    }

    /** The list's rows (ThreadStore) and, in `store`, how far through the change log they are. */
    private fun createRows(db: SQLiteDatabase) {
      db.execSQL("CREATE TABLE thread_rows (id TEXT PRIMARY KEY, last_at INTEGER NOT NULL, row_json TEXT NOT NULL)")
      db.execSQL("CREATE INDEX idx_thread_rows_at ON thread_rows(last_at)")
      db.execSQL("CREATE TABLE store (k TEXT PRIMARY KEY, v INTEGER NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
      if (oldVersion < 2) createRows(db) // bodies and the rest stay as they are
    }

    /** An older app over a newer one: everything here is a copy of what the server has, so start again. */
    override fun onDowngrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
      db.execSQL("DROP TABLE IF EXISTS thread_rows")
      db.execSQL("DROP TABLE IF EXISTS store")
      db.execSQL("DROP TABLE IF EXISTS thread_meta")
      db.execSQL("DROP TABLE IF EXISTS message_bodies")
      db.execSQL("DROP TABLE IF EXISTS frame_heights")
      onCreate(db)
    }
  }

  fun init(context: Context) {
    if (helper == null) {
      synchronized(this) {
        if (helper == null) helper = Helper(context.applicationContext)
      }
    }
  }

  private fun db(): SQLiteDatabase? = runCatching { helper?.writableDatabase }.getOrNull()

  fun getThreadMeta(threadId: String): String? {
    val d = db() ?: return null
    return runCatching {
      d.rawQuery("SELECT meta_json FROM thread_meta WHERE thread_id = ?", arrayOf(threadId)).use { c ->
        if (c.moveToFirst()) c.getString(0) else null
      }
    }.getOrNull()
  }

  fun putThreadMeta(threadId: String, json: String) {
    val d = db() ?: return
    runCatching {
      val cv = ContentValues(3).apply {
        put("thread_id", threadId)
        put("meta_json", json)
        put("updated_at", System.currentTimeMillis())
      }
      d.insertWithOnConflict("thread_meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      maybePrune(d)
    }
  }

  class SavedRow(val id: String, val at: Long, val json: String)

  /** The saved list, newest first, and the change-log position it is current to. */
  fun loadRows(): Pair<Long, List<String>> {
    val d = db() ?: return 0L to emptyList()
    return runCatching {
      val head = d.rawQuery("SELECT v FROM store WHERE k = 'head'", null).use { if (it.moveToFirst()) it.getLong(0) else 0L }
      val rows = ArrayList<String>(256)
      d.rawQuery("SELECT row_json FROM thread_rows ORDER BY last_at DESC", null).use { while (it.moveToNext()) rows.add(it.getString(0)) }
      head to rows
    }.getOrDefault(0L to emptyList())
  }

  /**
   * Saves the rows that changed and the position they bring the list to, together or not at all: a position without
   * its rows would skip those changes for good. [wanted] is asked once the database is held, so a save that was
   * under way when the user signed out writes nothing.
   */
  fun saveRows(head: Long, changed: List<SavedRow>, gone: List<String>, replaceAll: Boolean, keep: Int, wanted: () -> Boolean): Boolean {
    val d = db() ?: return false
    return runCatching {
      d.beginTransaction()
      try {
        if (!wanted()) return@runCatching false
        if (replaceAll) d.delete("thread_rows", null, null)
        d.compileStatement("INSERT OR REPLACE INTO thread_rows (id, last_at, row_json) VALUES (?, ?, ?)").use { st ->
          for (r in changed) {
            st.bindString(1, r.id)
            st.bindLong(2, r.at)
            st.bindString(3, r.json)
            st.executeInsert()
          }
        }
        for (id in gone) d.delete("thread_rows", "id = ?", arrayOf(id))
        d.execSQL("DELETE FROM thread_rows WHERE id NOT IN (SELECT id FROM thread_rows ORDER BY last_at DESC LIMIT $keep)")
        d.execSQL("INSERT OR REPLACE INTO store (k, v) VALUES ('head', $head)")
        d.setTransactionSuccessful()
      } finally {
        d.endTransaction()
      }
      true
    }.getOrDefault(false)
  }

  fun hasBody(messageId: String): Boolean {
    val d = db() ?: return false
    return runCatching {
      d.rawQuery("SELECT 1 FROM message_bodies WHERE message_id = ?", arrayOf(messageId)).use { it.moveToFirst() }
    }.getOrDefault(false)
  }

  fun getBody(messageId: String): Body? {
    val d = db() ?: return null
    return runCatching {
      d.rawQuery("SELECT text_body, html_gz FROM message_bodies WHERE message_id = ?", arrayOf(messageId)).use { c ->
        if (!c.moveToFirst()) return@use null
        val text = if (c.isNull(0)) null else c.getString(0)
        val html = if (c.isNull(1)) null else gunzip(c.getBlob(1))
        Body(text, html)
      }
    }.getOrNull()
  }

  fun putBody(messageId: String, body: Body) {
    val d = db() ?: return
    runCatching {
      val cv = ContentValues(4).apply {
        put("message_id", messageId)
        if (body.text != null) put("text_body", body.text) else putNull("text_body")
        if (body.html != null) put("html_gz", gzip(body.html)) else putNull("html_gz")
        put("updated_at", System.currentTimeMillis())
      }
      d.insertWithOnConflict("message_bodies", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      maybePrune(d)
    }
  }

  fun loadAllHeights(): Map<String, Int> {
    val d = db() ?: return emptyMap()
    return runCatching {
      val out = HashMap<String, Int>(128)
      d.rawQuery("SELECT cache_key, height_dp FROM frame_heights ORDER BY updated_at DESC LIMIT $MAX_HEIGHT_ROWS", null).use { c ->
        while (c.moveToNext()) out[c.getString(0)] = c.getInt(1)
      }
      out
    }.getOrDefault(emptyMap())
  }

  fun putHeight(key: String, heightDp: Int) {
    val d = db() ?: return
    runCatching {
      val cv = ContentValues(3).apply {
        put("cache_key", key)
        put("height_dp", heightDp)
        put("updated_at", System.currentTimeMillis())
      }
      d.insertWithOnConflict("frame_heights", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      maybePrune(d)
    }
  }

  fun clearAll() {
    val d = db() ?: return
    runCatching {
      d.delete("thread_meta", null, null)
      d.delete("message_bodies", null, null)
      d.delete("frame_heights", null, null)
      d.delete("thread_rows", null, null)
      d.delete("store", null, null)
    }
  }

  private fun maybePrune(d: SQLiteDatabase) {
    if (writeCounter.incrementAndGet() % 40 != 0) return
    runCatching {
      d.execSQL("DELETE FROM thread_meta WHERE thread_id NOT IN (SELECT thread_id FROM thread_meta ORDER BY updated_at DESC LIMIT $MAX_META_ROWS)")
      d.execSQL("DELETE FROM message_bodies WHERE message_id NOT IN (SELECT message_id FROM message_bodies ORDER BY updated_at DESC LIMIT $MAX_BODY_ROWS)")
      d.execSQL("DELETE FROM frame_heights WHERE cache_key NOT IN (SELECT cache_key FROM frame_heights ORDER BY updated_at DESC LIMIT $MAX_HEIGHT_ROWS)")
    }
  }

  private fun gzip(text: String): ByteArray {
    val bos = ByteArrayOutputStream(text.length / 4 + 64)
    GZIPOutputStream(bos).use { it.write(text.toByteArray(Charsets.UTF_8)) }
    return bos.toByteArray()
  }

  private fun gunzip(bytes: ByteArray): String =
    GZIPInputStream(ByteArrayInputStream(bytes)).bufferedReader(Charsets.UTF_8).use { it.readText() }
}
