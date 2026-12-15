package com.vionature.leafymart

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    companion object {
        private const val CONTACTS_CHANNEL = "com.leafymart/device_contacts"
        private const val REQ_PICK_CONTACT = 4110
    }

    private var pendingContactsResult: MethodChannel.Result? = null
    private val contactsExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CONTACTS_CHANNEL)
            .setMethodCallHandler { call, result ->
                if (call.method == "loadContacts") {
                    launchSystemContactPicker(result)
                } else {
                    result.notImplemented()
                }
            }
    }

    /**
     * Launches the zero-permission Android system contact picker (ACTION_PICK on Phone.CONTENT_URI).
     * Android grants temporary read access exclusively to the single selected contact URI,
     * requiring no READ_CONTACTS permission and never accessing the rest of the address book.
     */
    private fun launchSystemContactPicker(result: MethodChannel.Result) {
        try {
            pendingContactsResult?.success(mapOf("status" to "cancelled"))
        } catch (_: Exception) {}
        pendingContactsResult = result

        try {
            val pickIntent = Intent(
                Intent.ACTION_PICK,
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI
            )
            startActivityForResult(pickIntent, REQ_PICK_CONTACT)
        } catch (_: Exception) {
            pendingContactsResult = null
            try {
                result.success(
                    mapOf(
                        "status" to "unsupported",
                        "message" to "No contact picker is available on this device. You can enter details manually."
                    )
                )
            } catch (_: Exception) {}
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PICK_CONTACT) return

        val result = pendingContactsResult
        pendingContactsResult = null
        if (result == null) return

        val contactUri: Uri? = if (resultCode == Activity.RESULT_OK) data?.data else null
        if (contactUri == null) {
            try {
                result.success(mapOf("status" to "cancelled"))
            } catch (_: Exception) {}
            return
        }

        readSingleSelectedContactAsync(contactUri, result)
    }

    private fun readSingleSelectedContactAsync(contactUri: Uri, result: MethodChannel.Result) {
        contactsExecutor.execute {
            try {
                var displayName = ""
                val phones = mutableListOf<String>()

                val projection = arrayOf(
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                )
                contentResolver.query(contactUri, projection, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY)
                        val numIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
                        if (nameIdx >= 0) {
                            displayName = cursor.getString(nameIdx)?.trim() ?: ""
                        }
                        if (numIdx >= 0) {
                            val number = cursor.getString(numIdx)?.trim() ?: ""
                            if (number.isNotEmpty()) {
                                phones.add(number)
                            }
                        }
                    }
                }

                mainHandler.post {
                    try {
                        if (displayName.isEmpty() && phones.isEmpty()) {
                            result.success(
                                mapOf(
                                    "status" to "error",
                                    "message" to "Selected contact has no name or phone number. You can enter details manually."
                                )
                            )
                        } else {
                            result.success(
                                mapOf(
                                    "status" to "ok",
                                    "isSingleSelection" to true,
                                    "contacts" to listOf(
                                        mapOf("name" to displayName, "phones" to phones)
                                    )
                                )
                            )
                        }
                    } catch (_: Exception) {
                        // Ignore if Flutter engine was detached
                    }
                }
            } catch (_: Exception) {
                mainHandler.post {
                    try {
                        result.success(
                            mapOf(
                                "status" to "error",
                                "message" to "Unable to read the selected contact. You can enter details manually."
                            )
                        )
                    } catch (_: Exception) {}
                }
            }
        }
    }
}
