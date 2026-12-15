/// Represents a single device contact returned by the native contacts picker/store.
/// Contacts are kept in runtime memory only and are never uploaded to the backend.
class DeviceContact {
  final String name;
  final List<String> phoneNumbers;

  const DeviceContact({
    required this.name,
    required this.phoneNumbers,
  });

  String get displayName => name.trim().isNotEmpty ? name.trim() : 'Unnamed Contact';
  bool get hasName => name.trim().isNotEmpty;
  bool get hasPhones => phoneNumbers.isNotEmpty;
}

enum DeviceContactsStatus {
  ok,
  denied,
  unsupported,
  cancelled,
  error,
}

class DeviceContactsResult {
  final DeviceContactsStatus status;
  final List<DeviceContact> contacts;
  final String? message;

  /// True when the platform returned a single user-picked contact directly (e.g., Web Contact Picker API)
  /// instead of a searchable list of device contacts.
  final bool isSingleSelection;

  const DeviceContactsResult({
    required this.status,
    this.contacts = const [],
    this.message,
    this.isSingleSelection = false,
  });
}

class ParsedPhoneNumber {
  final String countryCode;
  final String localNumber;
  final String normalizedE164;

  const ParsedPhoneNumber({
    required this.countryCode,
    required this.localNumber,
    required this.normalizedE164,
  });
}

/// Common international dialing prefixes ordered longest-first for accurate prefix matching.
const List<String> _knownCountryPrefixes = [
  '971', '966', '974', '968', '965', '973', '880', '977', '94', '92',
  '91', '86', '81', '65', '61', '60', '49', '44', '39', '34', '33', '27', '1',
];

/// Splits a raw phone number (from a device contact or manual entry) into
/// a country code (e.g. `+91`, `+1`, `+971`), local subscriber number, and normalized E.164 string.
ParsedPhoneNumber splitPhoneCountryCode(
  String rawPhone, {
  String defaultCountryCode = '+91',
}) {
  final cleanDefaultCc = normalizeCountryCode(defaultCountryCode);
  final trimmed = rawPhone.trim();
  if (trimmed.isEmpty) {
    return ParsedPhoneNumber(
      countryCode: cleanDefaultCc,
      localNumber: '',
      normalizedE164: '',
    );
  }

  final compact = trimmed.replaceAll(RegExp(r'[\s\-().]'), '');
  final digitsOnly = compact.replaceAll(RegExp(r'\D'), '');
  if (digitsOnly.isEmpty) {
    return ParsedPhoneNumber(
      countryCode: cleanDefaultCc,
      localNumber: '',
      normalizedE164: '',
    );
  }

  // Handle explicit international prefix (+... or 00...)
  if (compact.startsWith('+') || compact.startsWith('00')) {
    final intlDigits = compact.startsWith('00') ? digitsOnly.substring(2) : digitsOnly;
    for (final cc in _knownCountryPrefixes) {
      if (intlDigits.startsWith(cc) && intlDigits.length > cc.length + 5) {
        final local = intlDigits.substring(cc.length);
        return ParsedPhoneNumber(
          countryCode: '+$cc',
          localNumber: local,
          normalizedE164: '+$cc$local',
        );
      }
    }
    // Generic fallback for any other international code (1-3 digits)
    if (intlDigits.length > 10) {
      final ccLen = (intlDigits.length - 10).clamp(1, 3);
      final cc = intlDigits.substring(0, ccLen);
      final local = intlDigits.substring(ccLen);
      return ParsedPhoneNumber(
        countryCode: '+$cc',
        localNumber: local,
        normalizedE164: '+$cc$local',
      );
    }
    return ParsedPhoneNumber(
      countryCode: cleanDefaultCc,
      localNumber: intlDigits,
      normalizedE164: '$cleanDefaultCc$intlDigits',
    );
  }

  // Indian 12-digit number starting with 91 (without +)
  if (digitsOnly.length == 12 && digitsOnly.startsWith('91')) {
    final local = digitsOnly.substring(2);
    return ParsedPhoneNumber(
      countryCode: '+91',
      localNumber: local,
      normalizedE164: '+91$local',
    );
  }

  // Leading trunk 0 (e.g., 09876543210)
  if (digitsOnly.length == 11 && digitsOnly.startsWith('0')) {
    final local = digitsOnly.substring(1);
    return ParsedPhoneNumber(
      countryCode: cleanDefaultCc,
      localNumber: local,
      normalizedE164: '$cleanDefaultCc$local',
    );
  }

  return ParsedPhoneNumber(
    countryCode: cleanDefaultCc,
    localNumber: digitsOnly,
    normalizedE164: '$cleanDefaultCc$digitsOnly',
  );
}

/// Normalizes a country code string into `+<digits>` (defaults to `+91`).
String normalizeCountryCode(String rawCountryCode) {
  final digits = rawCountryCode.replaceAll(RegExp(r'\D'), '');
  if (digits.isEmpty) return '+91';
  return '+$digits';
}

/// Normalizes a lead's country code + mobile input for validation, duplicate checking, and storage.
/// For India (+91), requires 10 local digits and returns the canonical 10-digit key compatible with
/// existing Lead Pipeline records while also exposing the normalized E.164 key (`+91XXXXXXXXXX`).
({bool isValid, String? error, String storagePhone, String normalizedE164}) normalizeLeadMobileForSave({
  required String countryCode,
  required String rawNumber,
}) {
  final cc = normalizeCountryCode(countryCode);
  final rawTrimmed = rawNumber.trim();
  final parsed = rawTrimmed.startsWith('+') || rawTrimmed.startsWith('00')
      ? splitPhoneCountryCode(rawTrimmed, defaultCountryCode: cc)
      : splitPhoneCountryCode(rawTrimmed, defaultCountryCode: cc);

  final effectiveCc = (rawTrimmed.startsWith('+') || rawTrimmed.startsWith('00'))
      ? parsed.countryCode
      : cc;
  final localDigits = parsed.localNumber.replaceAll(RegExp(r'\D'), '');

  if (effectiveCc == '+91') {
    final tenDigits = localDigits.length > 10
        ? localDigits.substring(localDigits.length - 10)
        : localDigits;
    if (tenDigits.length != 10) {
      return (
        isValid: false,
        error: 'Validation Error: WhatsApp Mobile Phone is mandatory and must be exactly 10 digits.',
        storagePhone: '',
        normalizedE164: '',
      );
    }
    return (
      isValid: true,
      error: null,
      storagePhone: tenDigits,
      normalizedE164: '+91$tenDigits',
    );
  }

  // International numbers (E.164: 7 to 15 total digits)
  final ccDigits = effectiveCc.replaceAll(RegExp(r'\D'), '');
  final fullDigits = '$ccDigits$localDigits';
  if (localDigits.length < 6 || fullDigits.length < 7 || fullDigits.length > 15) {
    return (
      isValid: false,
      error: 'Validation Error: Enter a valid international WhatsApp mobile number.',
      storagePhone: '',
      normalizedE164: '',
    );
  }
  return (
    isValid: true,
    error: null,
    storagePhone: '$effectiveCc$localDigits',
    normalizedE164: '$effectiveCc$localDigits',
  );
}

/// Checks whether a candidate normalized mobile matches an existing lead's stored phone number
/// regardless of whether the existing lead was stored as 10 digits or with `+91` / international code.
bool isDuplicateLeadPhone({
  required String existingLeadPhone,
  required String candidateStoragePhone,
  required String candidateNormalizedE164,
}) {
  final existingParsed = splitPhoneCountryCode(existingLeadPhone);
  final existingDigits = existingLeadPhone.replaceAll(RegExp(r'\D'), '');
  final candidateDigits = candidateStoragePhone.replaceAll(RegExp(r'\D'), '');

  if (existingParsed.normalizedE164.isNotEmpty &&
      existingParsed.normalizedE164 == candidateNormalizedE164) {
    return true;
  }
  if (existingDigits.isNotEmpty && existingDigits == candidateDigits) {
    return true;
  }
  return false;
}

/// Flattened search hit for displaying matching contacts with their associated phone numbers.
class ContactSearchMatch {
  final DeviceContact contact;
  final String? primaryPhone;

  const ContactSearchMatch({
    required this.contact,
    required this.primaryPhone,
  });
}

/// Returns true when a contact's display name is actually just a phone number (no letters).
bool isPhoneLikeName(String name) {
  final trimmed = name.trim();
  if (trimmed.isEmpty) return true;
  return !RegExp(r'[A-Za-z\u00C0-\u024F\u0900-\u0D7F]').hasMatch(trimmed);
}

/// Filters device contacts strictly by contact name (when `byPhone == false`)
/// or strictly by full/partial mobile digits (when `byPhone == true`).
List<ContactSearchMatch> filterDeviceContacts(
  List<DeviceContact> contacts,
  String query, {
  required bool byPhone,
  int limit = 200,
}) {
  final trimmed = query.trim();
  final lowerQuery = trimmed.toLowerCase();
  final queryDigits = trimmed.replaceAll(RegExp(r'\D'), '');

  final matches = <ContactSearchMatch>[];
  for (final contact in contacts) {
    if (byPhone) {
      if (!contact.hasPhones) continue;
      if (trimmed.isEmpty) {
        for (final phone in contact.phoneNumbers) {
          matches.add(ContactSearchMatch(contact: contact, primaryPhone: phone));
          if (matches.length >= limit) return matches;
        }
      } else {
        for (final phone in contact.phoneNumbers) {
          final phoneDigits = phone.replaceAll(RegExp(r'\D'), '');
          final matchesDigits = queryDigits.isNotEmpty
              ? phoneDigits.contains(queryDigits)
              : phone.toLowerCase().contains(lowerQuery);
          if (matchesDigits) {
            matches.add(ContactSearchMatch(contact: contact, primaryPhone: phone));
            if (matches.length >= limit) return matches;
          }
        }
      }
    } else {
      if (trimmed.isEmpty) {
        matches.add(ContactSearchMatch(
          contact: contact,
          primaryPhone: contact.hasPhones ? contact.phoneNumbers.first : null,
        ));
      } else {
        final nameMatch = contact.name.toLowerCase().contains(lowerQuery);
        if (nameMatch) {
          matches.add(ContactSearchMatch(
            contact: contact,
            primaryPhone: contact.hasPhones ? contact.phoneNumbers.first : null,
          ));
        }
      }
    }
    if (matches.length >= limit) break;
  }
  return matches;
}
