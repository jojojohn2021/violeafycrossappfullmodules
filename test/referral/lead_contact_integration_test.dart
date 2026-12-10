import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:leafy_webapp/features/referral/domain/lead_contact_utils.dart';
import 'package:leafy_webapp/features/referral/presentation/referral_screen.dart';
import 'package:leafy_webapp/models/models.dart';
import 'package:leafy_webapp/providers/app_providers.dart';

void main() {
  group('lead_contact_utils normalization & search', () {
    test('splitPhoneCountryCode handles Indian and international formats', () {
      final in1 = splitPhoneCountryCode('+91 98765-01234');
      expect(in1.countryCode, '+91');
      expect(in1.localNumber, '9876501234');
      expect(in1.normalizedE164, '+919876501234');

      final in2 = splitPhoneCountryCode('09876501234');
      expect(in2.countryCode, '+91');
      expect(in2.localNumber, '9876501234');

      final uae = splitPhoneCountryCode('+971 50 123 4567');
      expect(uae.countryCode, '+971');
      expect(uae.localNumber, '501234567');
      expect(uae.normalizedE164, '+971501234567');

      final us = splitPhoneCountryCode('+1 (415) 555-2671');
      expect(us.countryCode, '+1');
      expect(us.localNumber, '4155552671');
      expect(us.normalizedE164, '+14155552671');
    });

    test('normalizeLeadMobileForSave and isDuplicateLeadPhone enforce business rules', () {
      final validIn = normalizeLeadMobileForSave(countryCode: '+91', rawNumber: '98765 01234');
      expect(validIn.isValid, isTrue);
      expect(validIn.storagePhone, '9876501234');
      expect(validIn.normalizedE164, '+919876501234');

      final invalidIn = normalizeLeadMobileForSave(countryCode: '+91', rawNumber: '12345');
      expect(invalidIn.isValid, isFalse);

      final validIntl = normalizeLeadMobileForSave(countryCode: '+971', rawNumber: '501234567');
      expect(validIntl.isValid, isTrue);
      expect(validIntl.storagePhone, '+971501234567');

      expect(
        isDuplicateLeadPhone(
          existingLeadPhone: '9876501234',
          candidateStoragePhone: validIn.storagePhone,
          candidateNormalizedE164: validIn.normalizedE164,
        ),
        isTrue,
      );
      expect(
        isDuplicateLeadPhone(
          existingLeadPhone: '+91 9876501234',
          candidateStoragePhone: validIn.storagePhone,
          candidateNormalizedE164: validIn.normalizedE164,
        ),
        isTrue,
      );
    });

    test('filterDeviceContacts searches by name and by partial phone digits', () {
      const contacts = [
        DeviceContact(name: 'Anjali Thomas', phoneNumbers: ['+91 9876501234']),
        DeviceContact(name: 'Rahul Kumar', phoneNumbers: ['+91 9876505678', '+971 501234567']),
        DeviceContact(name: '', phoneNumbers: ['+91 9999988888']),
        DeviceContact(name: 'No Phone Contact', phoneNumbers: []),
      ];

      final byName = filterDeviceContacts(contacts, 'anj', byPhone: false);
      expect(byName.length, 1);
      expect(byName.first.contact.name, 'Anjali Thomas');

      final byPhone = filterDeviceContacts(contacts, '50123', byPhone: true);
      expect(byPhone.length, 2); // Anjali (+91 9876501234) and Rahul (+971 501234567)
    });
  });

  group('ReferralScreen Lead Capture contact integration', () {
    Widget buildScreen(Future<DeviceContactsResult> Function() loader) {
      return ProviderScope(
        overrides: [
          referralInfoProvider.overrideWith((ref) async => null),
          commissionHistoryProvider.overrideWith((ref) async => const []),
          leadsProvider.overrideWith((ref) async => <Lead>[]),
          currentUserCustomerProvider.overrideWith((ref) async => null),
        ],
        child: MaterialApp(
          home: ReferralScreen(contactsLoader: loader),
        ),
      );
    }

    Future<void> openLeadForm(WidgetTester tester) async {
      // Switch to Lead Pipeline tab
      await tester.tap(find.text('Lead Pipeline'));
      await tester.pumpAndSettle();
      // Tap FAB to open Capture a lead form
      await tester.tap(find.byType(FloatingActionButton));
      await tester.pumpAndSettle();
      expect(find.text('Capture a lead'), findsOneWidget);
    }

    testWidgets('supports bidirectional auto-population, multiple numbers, and post-selection editing', (tester) async {
      const sampleContacts = [
        DeviceContact(name: 'Anjali Thomas', phoneNumbers: ['+91 9876501234']),
        DeviceContact(name: 'Rahul Kumar', phoneNumbers: ['+91 9876505678', '+971 501234567']),
      ];

      await tester.pumpWidget(buildScreen(() async => const DeviceContactsResult(
            status: DeviceContactsStatus.ok,
            contacts: sampleContacts,
          )));
      await tester.pumpAndSettle();
      await openLeadForm(tester);

      // 1. Select by Name -> auto-populates WhatsApp mobile
      await tester.tap(find.byKey(const ValueKey('lead_name_contacts_btn')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('name_contact_suggestions')), findsOneWidget);

      await tester.tap(find.text('Anjali Thomas'));
      await tester.pumpAndSettle();

      final nameField = tester.widget<TextFormField>(find.byKey(const ValueKey('lead_name_field')));
      final phoneField = tester.widget<TextFormField>(find.byKey(const ValueKey('lead_phone_field')));
      final ccField = tester.widget<TextFormField>(find.byKey(const ValueKey('lead_country_code_field')));
      expect(nameField.controller!.text, 'Anjali Thomas');
      expect(ccField.controller!.text, '+91');
      expect(phoneField.controller!.text, '9876501234');

      // 2. Edit auto-populated values manually
      await tester.enterText(find.byKey(const ValueKey('lead_name_field')), 'Anjali T. Edited');
      await tester.pumpAndSettle();
      expect(nameField.controller!.text, 'Anjali T. Edited');

      // 3. Select contact with multiple numbers via Name -> opens number selection dialog
      await tester.tap(find.byKey(const ValueKey('lead_name_contacts_btn')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const ValueKey('lead_name_field')), 'Rahul');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Rahul Kumar'));
      await tester.pumpAndSettle();

      expect(find.text('Select mobile number for Rahul Kumar'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('contact_number_option_+971 501234567')));
      await tester.pumpAndSettle();
      expect(nameField.controller!.text, 'Rahul Kumar');
      expect(ccField.controller!.text, '+971');
      expect(phoneField.controller!.text, '501234567');

      // 4. Reverse direction: search by partial mobile digits -> auto-populates Contact Name
      await tester.enterText(find.byKey(const ValueKey('lead_phone_field')), '01234');
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('phone_contact_suggestions')), findsOneWidget);
      await tester.tap(find.text('Anjali Thomas'));
      await tester.pumpAndSettle();
      expect(nameField.controller!.text, 'Anjali Thomas');
      expect(ccField.controller!.text, '+91');
      expect(phoneField.controller!.text, '9876501234');
    });

    testWidgets('allows uninterrupted manual entry when contact permission is denied', (tester) async {
      await tester.pumpWidget(buildScreen(() async => const DeviceContactsResult(
            status: DeviceContactsStatus.denied,
            message: 'Contacts permission was denied. You can continue with manual entry.',
          )));
      await tester.pumpAndSettle();
      await openLeadForm(tester);

      await tester.tap(find.byKey(const ValueKey('lead_name_contacts_btn')));
      await tester.pumpAndSettle();
      expect(find.text('Contacts permission was denied. You can continue with manual entry.'), findsOneWidget);

      await tester.enterText(find.byKey(const ValueKey('lead_name_field')), 'Manual Customer');
      await tester.enterText(find.byKey(const ValueKey('lead_phone_field')), '9847011223');
      await tester.pumpAndSettle();

      final nameField = tester.widget<TextFormField>(find.byKey(const ValueKey('lead_name_field')));
      final phoneField = tester.widget<TextFormField>(find.byKey(const ValueKey('lead_phone_field')));
      expect(nameField.controller!.text, 'Manual Customer');
      expect(phoneField.controller!.text, '9847011223');
    });
  });
}
