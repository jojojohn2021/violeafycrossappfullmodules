import 'lead_contact_utils.dart';

Future<DeviceContactsResult> fetchPlatformDeviceContacts() async {
  return const DeviceContactsResult(
    status: DeviceContactsStatus.unsupported,
    message: 'Phone contacts are not supported on this platform. You can enter details manually.',
  );
}
