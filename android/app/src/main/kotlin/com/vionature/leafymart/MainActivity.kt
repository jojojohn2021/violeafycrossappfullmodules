package com.vionature.leafymart

import android.Manifest
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    companion object {
        private const val CONTACTS_CHANNEL = "com.leafymart/device_contacts"
        private const val REQ_READ_CONTACTS = 4109
    }

    private var pendingContactsResult: MethodChannel.Result? = null
    private val contactsExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CONTACTS_CHANNEL)
            .setMethodCallHandler { call, result ->
                if (call.method == "loadContacts") {
                    handleLoadContacts(result)
                } else {
                    result.notImplemented()
                }
            }
    }

    private fun handleLoadContacts(result: MethodChannel.Result) {
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.READ_CONTACTS
        ) == PackageManager.PERMISSION_GRANTED

        if (granted) {
            queryContactsAsync(result)
        } else {
            pendingContactsResult?.success(mapOf("status" to "denied"))
            pendingContactsResult = result
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.READ_CONTACTS),
                REQ_READ_CONTACTS
            )
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_READ_CONTACTS) {
            val result = pendingContactsResult
            pendingContactsResult = null
            if (result == null) return

            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                queryContactsAsync(result)
            } else {
                result.success(mapOf("status" to "denied"))
            }
        }
    }

    private fun queryContactsAsync(result: MethodChannel.Result) {
        contactsExecutor.execute {
            try {
                val contactsById = LinkedHashMap<String, Pair<String, MutableList<String>>>()

                // 1. Read display names and phone numbers from ContactsContract.CommonDataKinds.Phone
                val phoneProjection = arrayOf(
                    ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                )
                contentResolver.query(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    phoneProjection,
                    null,
                    null,
                    "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY} ASC"
                )?.use { cursor ->
                    val idIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.CONTACT_ID)
                    val nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY)
                    val numIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
                    while (cursor.moveToNext()) {
                        val contactId = if (idIdx >= 0) cursor.getString(idIdx) ?: "" else ""
                        val name = if (nameIdx >= 0) cursor.getString(nameIdx)?.trim() ?: "" else ""
                        val number = if (numIdx >= 0) cursor.getString(numIdx)?.trim() ?: "" else ""
                        if (contactId.isEmpty() && name.isEmpty() && number.isEmpty()) continue

                        val key = if (contactId.isNotEmpty()) contactId else "$name|$number"
                        val existing = contactsById[key]
                        if (existing == null) {
                            val list = mutableListOf<String>()
                            if (number.isNotEmpty()) list.add(number)
                            contactsById[key] = Pair(name, list)
                        } else {
                            val resolvedName = if (existing.first.isNotEmpty()) existing.first else name
                            if (number.isNotEmpty() && !existing.second.contains(number)) {
                                existing.second.add(number)
                            }
                            contactsById[key] = Pair(resolvedName, existing.second)
                        }
                    }
                }

                val payload = contactsById.values.map { (name, phones) ->
                    mapOf("name" to name, "phones" to phones)
                }

                mainHandler.post {
                    result.success(mapOf("status" to "ok", "contacts" to payload))
                }
            } catch (e: Exception) {
                mainHandler.post {
                    result.success(
                        mapOf(
                            "status" to "error",
                            "message" to (e.message ?: "Failed to query contacts")
                        )
                    )
                }
            }
        }
    }
}
