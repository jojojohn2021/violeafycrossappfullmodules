import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'lead_contact_utils.dart';

@JS('navigator')
external JSObject? get _navigator;

/// Uses the Web Contact Picker API (`navigator.contacts.select`) where supported by the browser.
/// Falls back cleanly to manual entry on unsupported browsers.
Future<DeviceContactsResult> fetchPlatformDeviceContacts() async {
  try {
    final nav = _navigator;
    if (nav == null || !nav.has('contacts')) {
      return const DeviceContactsResult(
        status: DeviceContactsStatus.unsupported,
        message: 'Phone contact picker is not supported in this browser. You can enter details manually.',
      );
    }

    final contactsManager = nav.getProperty('contacts'.toJS);
    if (contactsManager == null) {
      return const DeviceContactsResult(
        status: DeviceContactsStatus.unsupported,
        message: 'Phone contact picker is not supported in this browser. You can enter details manually.',
      );
    }

    final mgrObj = contactsManager as JSObject;
    if (!mgrObj.has('select')) {
      return const DeviceContactsResult(
        status: DeviceContactsStatus.unsupported,
        message: 'Phone contact picker is not supported in this browser. You can enter details manually.',
      );
    }

    final props = <JSString>['name'.toJS, 'tel'.toJS].toJS;
    final options = JSObject();
    options.setProperty('multiple'.toJS, false.toJS);

    final promise = mgrObj.callMethod<JSPromise<JSAny?>>('select'.toJS, props, options);
    final resultAny = await promise.toDart;
    final dartified = resultAny?.dartify();
    if (dartified is! List || dartified.isEmpty) {
      return const DeviceContactsResult(status: DeviceContactsStatus.cancelled);
    }

    final parsedContacts = <DeviceContact>[];
    for (final entry in dartified) {
      if (entry is! Map) continue;

      String name = '';
      final rawNames = entry['name'];
      if (rawNames is List) {
        for (final n in rawNames) {
          final s = (n ?? '').toString().trim();
          if (s.isNotEmpty) {
            name = s;
            break;
          }
        }
      } else if (rawNames is String && rawNames.trim().isNotEmpty) {
        name = rawNames.trim();
      }

      final phones = <String>[];
      final seenDigits = <String>{};
      final rawTels = entry['tel'];
      if (rawTels is List) {
        for (final t in rawTels) {
          final s = (t ?? '').toString().trim();
          final digits = s.replaceAll(RegExp(r'\D'), '');
          if (s.isNotEmpty && digits.isNotEmpty && seenDigits.add(digits)) {
            phones.add(s);
          }
        }
      } else if (rawTels is String && rawTels.trim().isNotEmpty) {
        phones.add(rawTels.trim());
      }

      if (name.isNotEmpty || phones.isNotEmpty) {
        parsedContacts.add(DeviceContact(name: name, phoneNumbers: phones));
      }
    }

    if (parsedContacts.isEmpty) {
      return const DeviceContactsResult(status: DeviceContactsStatus.cancelled);
    }

    return DeviceContactsResult(
      status: DeviceContactsStatus.ok,
      contacts: parsedContacts,
      isSingleSelection: true,
    );
  } catch (e) {
    final msg = e.toString().toLowerCase();
    if (msg.contains('abort') || msg.contains('cancel')) {
      return const DeviceContactsResult(status: DeviceContactsStatus.cancelled);
    }
    return const DeviceContactsResult(
      status: DeviceContactsStatus.unsupported,
      message: 'Unable to open browser contact picker. You can enter details manually.',
    );
  }
}
