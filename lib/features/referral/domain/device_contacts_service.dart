import 'device_contacts_service_stub.dart'
    if (dart.library.js_interop) 'device_contacts_service_web.dart'
    if (dart.library.io) 'device_contacts_service_mobile.dart';
import 'lead_contact_utils.dart';

/// Requests access to device contacts (only when triggered by the user)
/// and returns either a searchable list (Android/iOS) or a user-picked contact (Web Contact Picker API).
Future<DeviceContactsResult> fetchDeviceContacts() => fetchPlatformDeviceContacts();
