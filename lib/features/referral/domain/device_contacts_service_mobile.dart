import 'package:flutter/services.dart';
import 'lead_contact_utils.dart';

const MethodChannel _contactsChannel = MethodChannel('com.leafymart/device_contacts');

/// Uses native Android (ContactsContract) and iOS (CNContactStore) via MethodChannel.
/// Permission is requested only when the user invokes contact selection.
Future<DeviceContactsResult> fetchPlatformDeviceContacts() async {
  try {
    final response = await _contactsChannel.invokeMethod<dynamic>('loadContacts');
    if (response is! Map) {
      return const DeviceContactsResult(
        status: DeviceContactsStatus.error,
        message: 'Unable to read phone contacts. You can enter details manually.',
      );
    }

    final status = (response['status'] ?? '').toString().toLowerCase();
    if (status == 'cancelled') {
      return const DeviceContactsResult(status: DeviceContactsStatus.cancelled);
    }
    if (status == 'denied' || status == 'restricted') {
      return const DeviceContactsResult(
        status: DeviceContactsStatus.denied,
        message: 'Contacts permission was denied. You can continue with manual entry.',
      );
    }
    if (status == 'unsupported') {
      return const DeviceContactsResult(
        status: DeviceContactsStatus.unsupported,
        message: 'Phone contacts are unavailable on this device. Enter details manually.',
      );
    }
    if (status != 'ok') {
      return DeviceContactsResult(
        status: DeviceContactsStatus.error,
        message: response['message']?.toString() ?? 'Unable to load contacts. Enter details manually.',
      );
    }

    final rawList = response['contacts'];
    final contacts = <DeviceContact>[];
    if (rawList is List) {
      for (final item in rawList) {
        if (item is Map) {
          final name = (item['name'] ?? '').toString().trim();
          final rawPhones = item['phones'];
          final phones = <String>[];
          final seenDigits = <String>{};
          if (rawPhones is List) {
            for (final p in rawPhones) {
              final cleaned = p.toString().trim();
              final digits = cleaned.replaceAll(RegExp(r'\D'), '');
              if (cleaned.isNotEmpty && digits.isNotEmpty && seenDigits.add(digits)) {
                phones.add(cleaned);
              }
            }
          }
          if (name.isNotEmpty || phones.isNotEmpty) {
            contacts.add(DeviceContact(name: name, phoneNumbers: phones));
          }
        }
      }
    }

    final isSingleSelection = response['isSingleSelection'] == true || contacts.length <= 1;
    if (!isSingleSelection) {
      contacts.sort((a, b) {
        final aPhoneOnly = isPhoneLikeName(a.name);
        final bPhoneOnly = isPhoneLikeName(b.name);
        if (aPhoneOnly != bPhoneOnly) return aPhoneOnly ? 1 : -1;
        return a.displayName.toLowerCase().compareTo(b.displayName.toLowerCase());
      });
    }
    return DeviceContactsResult(
      status: DeviceContactsStatus.ok,
      contacts: contacts,
      isSingleSelection: isSingleSelection,
    );
  } on MissingPluginException {
    return const DeviceContactsResult(
      status: DeviceContactsStatus.unsupported,
      message: 'Phone contacts are unavailable on this platform. Enter details manually.',
    );
  } catch (e) {
    return DeviceContactsResult(
      status: DeviceContactsStatus.error,
      message: 'Unable to access contacts. You can enter details manually.',
    );
  }
}
