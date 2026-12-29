package org.nexo.field

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.io.Closeable

// On Android 8.0 SQLiteOpenHelper has close() but does not implement AutoCloseable.
internal class RecordStore(context: Context, name: String) : SQLiteOpenHelper(context, name, null, 1), Closeable {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE records (
                id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL CHECK(length(trim(title)) > 0),
                project TEXT NOT NULL,
                observation TEXT NOT NULL,
                reason TEXT NOT NULL,
                next TEXT NOT NULL,
                reviewed INTEGER NOT NULL CHECK(reviewed IN (0, 1)),
                createdAt INTEGER NOT NULL,
                updatedAt INTEGER NOT NULL
            )"""
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("Unsupported record schema $oldVersion → $newVersion")
    }

    fun all(): List<FieldRecord> = readableDatabase.rawQuery(
        """SELECT id, title, project, observation, reason, next, reviewed, createdAt, updatedAt
           FROM records ORDER BY updatedAt DESC, rowid DESC""", null
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                add(
                    FieldRecord(
                        id = cursor.getString(0),
                        title = cursor.getString(1),
                        project = cursor.getString(2),
                        observation = cursor.getString(3),
                        reason = cursor.getString(4),
                        next = cursor.getString(5),
                        reviewed = cursor.getInt(6) == 1,
                        createdAt = cursor.getLong(7),
                        updatedAt = cursor.getLong(8),
                    )
                )
            }
        }
    }

    fun save(record: FieldRecord, expectedUpdatedAt: Long?): Boolean {
        require(record.title.isNotBlank() && record.fitsByteLimit())
        val fields = ContentValues().apply {
            put("id", record.id)
            put("title", record.title)
            put("project", record.project)
            put("observation", record.observation)
            put("reason", record.reason)
            put("next", record.next)
            put("reviewed", if (record.reviewed) 1 else 0)
            put("createdAt", record.createdAt)
            put("updatedAt", record.updatedAt)
        }
        if (expectedUpdatedAt == null) {
            writableDatabase.insertOrThrow("records", null, fields)
            return true
        }
        // Another activity may have edited the record since this draft was opened.
        return writableDatabase.update(
            "records", fields, "id = ? AND updatedAt = ?",
            arrayOf(record.id, expectedUpdatedAt.toString()),
        ) == 1
    }
}
