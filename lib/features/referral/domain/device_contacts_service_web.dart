// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use
import 'dart:async';
import 'dart:convert';
import 'dart:html' as html;

import 'lead_contact_utils.dart';

/// Uses the Web Contact Picker API via the `OPEN_LEAFY_CONTACT_PICKER` CustomEvent bridge
/// in `web/index.html` (same proven pattern as Razorpay/Cashfree web bridges).
Future<DeviceContactsResult> fetchPlatformDeviceContacts() {
  final completer = Completer<DeviceContactsResult>();
  final callbackName = 'leafy_contact_cb_${DateTime.now().millisecondsSinceEpoch}';

  late html.EventListener listener;
  listener = (html.Event event) {
    html.window.removeEventListener(callbackName, listener);
    if (completer.isCompleted) return;

    try {
      dynamic rawDetail;
      if (event is html.CustomEvent) {
        rawDetail = event.detail;
      }
      Map<String, dynamic> decoded = const {};
      if (rawDetail is String && rawDetail.isNotEmpty) {
        final parsed = jsonDecode(rawDetail);
        if (parsed is Map) decoded = Map<String, dynamic>.from(parsed);
      } else if (rawDetail is Map) {
        decoded = Map<String, dynamic>.from(rawDetail);
      }

      final status = (decoded['status'] ?? '').toString().toLowerCase();
      if (status == 'cancelled') {
        completer.complete(DeviceContactsResult(
          status: DeviceContactsStatus.cancelled,
          message: decoded['message']?.toString(),
        ));
        return;
      }
      if (status == 'empty_selection') {
        completer.complete(DeviceContactsResult(
          status: DeviceContactsStatus.cancelled,
          message: decoded['message']?.toString() ??
              'No contact details were returned by the browser. Please try again or enter manually.',
        ));
        return;
      }
      if (status == 'empty') {
        completer.complete(DeviceContactsResult(
          status: DeviceContactsStatus.error,
          message: decoded['message']?.toString() ??
              'No contact name or phone number was shared. Please enter details manually.',
        ));
        return;
      }
      if (status == 'unsupported') {
        completer.complete(DeviceContactsResult(
          status: DeviceContactsStatus.unsupported,
          message: decoded['message']?.toString() ??
              'Phone contact picker is not supported in this browser. You can enter details manually.',
        ));
        return;
      }
      if (status != 'ok') {
        completer.complete(DeviceContactsResult(
          status: DeviceContactsStatus.error,
          message: decoded['message']?.toString() ??
              'Unable to open browser contact picker. You can enter details manually.',
        ));
        return;
      }

      final rawContacts = decoded['contacts'];
      final parsedContacts = <DeviceContact>[];
      if (rawContacts is List) {
        for (final item in rawContacts) {
          if (item is! Map) continue;
          final name = (item['name'] ?? '').toString().trim();
          final rawPhones = item['phones'];
          final phones = <String>[];
          final seenDigits = <String>{};
          if (rawPhones is List) {
            for (final p in rawPhones) {
              final s = (p ?? '').toString().trim();
              final digits = s.replaceAll(RegExp(r'\D'), '');
              if (s.isNotEmpty && digits.isNotEmpty && seenDigits.add(digits)) {
                phones.add(s);
              }
            }
          }
          if (name.isNotEmpty || phones.isNotEmpty) {
            parsedContacts.add(DeviceContact(name: name, phoneNumbers: phones));
          }
        }
      }

      if (parsedContacts.isEmpty) {
        completer.complete(const DeviceContactsResult(
          status: DeviceContactsStatus.error,
          message: 'No contact name or phone number was found in the selected contact.',
        ));
        return;
      }

      completer.complete(DeviceContactsResult(
        status: DeviceContactsStatus.ok,
        contacts: parsedContacts,
        isSingleSelection: true,
      ));
    } catch (_) {
      completer.complete(const DeviceContactsResult(
        status: DeviceContactsStatus.error,
        message: 'Unable to read selected contact. You can enter details manually.',
      ));
    }
  };

  html.window.addEventListener(callbackName, listener);

  try {
    // Pass callbackName as a plain String so JS always receives e.detail reliably.
    html.window.dispatchEvent(html.CustomEvent('OPEN_LEAFY_CONTACT_PICKER', detail: callbackName));
  } catch (_) {
    html.window.removeEventListener(callbackName, listener);
    if (!completer.isCompleted) {
      completer.complete(const DeviceContactsResult(
        status: DeviceContactsStatus.unsupported,
        message: 'Phone contact picker is not supported in this browser. You can enter details manually.',
      ));
    }
  }

  return completer.future.timeout(
    const Duration(seconds: 60),
    onTimeout: () {
      html.window.removeEventListener(callbackName, listener);
      return const DeviceContactsResult(
        status: DeviceContactsStatus.cancelled,
        message: 'Contact picker timed out. Please try again or enter details manually.',
      );
    },
  );
}
