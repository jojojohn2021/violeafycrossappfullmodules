import 'package:firebase_auth/firebase_auth.dart' as firebase_auth;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../models/models.dart';
import '../../../providers/app_providers.dart';
import '../domain/device_contacts_service.dart';
import '../domain/lead_contact_utils.dart';

/// Dedicated screen opened from Lead Pipeline -> "Add lead".
/// Supports phone contact selection, bidirectional auto-population, manual entry,
/// and returns to the Lead Pipeline listing screen on Close or after Save lead completes.
class CaptureLeadScreen extends ConsumerStatefulWidget {
  final Future<DeviceContactsResult> Function()? contactsLoader;

  const CaptureLeadScreen({super.key, this.contactsLoader});

  @override
  ConsumerState<CaptureLeadScreen> createState() => _CaptureLeadScreenState();
}

class _CaptureLeadScreenState extends ConsumerState<CaptureLeadScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _countryCode = TextEditingController(text: '+91');
  final _phone = TextEditingController();
  final ScrollController _nameContactsScrollController = ScrollController();
  final ScrollController _phoneContactsScrollController = ScrollController();

  static const String _source = 'WhatsApp';

  bool _saving = false;
  List<DeviceContact> _deviceContacts = const [];
  bool _contactsLoaded = false;
  bool _loadingContacts = false;
  bool _showNameSuggestions = false;
  bool _showPhoneSuggestions = false;
  String? _lastAppliedContactName;
  String? _lastAppliedContactPhone;
  String? _contactPickerNotice;

  @override
  void dispose() {
    _name.dispose();
    _countryCode.dispose();
    _phone.dispose();
    _nameContactsScrollController.dispose();
    _phoneContactsScrollController.dispose();
    super.dispose();
  }

  firebase_auth.User? get _currentFirebaseUser {
    try {
      return firebase_auth.FirebaseAuth.instance.currentUser;
    } catch (_) {
      return null;
    }
  }

  void _message(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _onContactsButtonPressed() async {
    if (_loadingContacts) return;

    if (_contactsLoaded && _deviceContacts.isNotEmpty) {
      setState(() {
        _showNameSuggestions = !_showNameSuggestions;
        _showPhoneSuggestions = false;
      });
      return;
    }

    setState(() {
      _contactPickerNotice = null;
      _loadingContacts = true;
    });

    late DeviceContactsResult result;
    try {
      final loader = widget.contactsLoader ?? fetchDeviceContacts;
      result = await loader();
    } catch (_) {
      result = const DeviceContactsResult(
        status: DeviceContactsStatus.error,
        message: 'Contact access unavailable. You can enter the details manually.',
      );
    } finally {
      if (mounted) {
        setState(() => _loadingContacts = false);
      }
    }
    if (!mounted) return;

    if (result.status == DeviceContactsStatus.cancelled) {
      if (result.message != null && result.message!.trim().isNotEmpty) {
        final msg = result.message!.trim();
        setState(() => _contactPickerNotice = msg);
        _message(msg);
      }
      return;
    }
    if (result.status != DeviceContactsStatus.ok) {
      final msg = result.message ?? 'Contact access unavailable. You can enter the details manually.';
      setState(() => _contactPickerNotice = msg);
      _message(msg);
      return;
    }

    if (result.contacts.isEmpty) {
      const msg = 'No phone contacts found. You can enter the details manually.';
      setState(() => _contactPickerNotice = msg);
      _message(msg);
      return;
    }

    if (result.isSingleSelection) {
      await _applySelectedContact(result.contacts.first);
      return;
    }

    setState(() {
      _deviceContacts = result.contacts;
      _contactsLoaded = true;
      _showNameSuggestions = true;
      _showPhoneSuggestions = false;
    });
  }

  Future<void> _applySelectedContact(
    DeviceContact contact, {
    String? preferredPhone,
  }) async {
    String? chosenPhone = preferredPhone;
    if (chosenPhone == null) {
      if (contact.phoneNumbers.length == 1) {
        chosenPhone = contact.phoneNumbers.first;
      } else if (contact.phoneNumbers.length > 1) {
        chosenPhone = await _showMultipleNumbersDialog(contact);
        if (!mounted || chosenPhone == null) return;
      }
    }

    void setControllerText(TextEditingController controller, String value) {
      controller.value = TextEditingValue(
        text: value,
        selection: TextSelection.collapsed(offset: value.length),
      );
    }

    setState(() {
      _contactPickerNotice = null;
      if (contact.hasName && !isPhoneLikeName(contact.name)) {
        final nextName = contact.name.trim();
        setControllerText(_name, nextName);
        _lastAppliedContactName = nextName;
      } else if (contact.hasName && (chosenPhone == null || chosenPhone.trim().isEmpty)) {
        final nextName = contact.name.trim();
        setControllerText(_name, nextName);
        _lastAppliedContactName = nextName;
      } else if (_lastAppliedContactName != null && _name.text.trim() == _lastAppliedContactName) {
        setControllerText(_name, '');
        _lastAppliedContactName = null;
      }

      if (chosenPhone != null && chosenPhone.trim().isNotEmpty) {
        final parsed = splitPhoneCountryCode(
          chosenPhone,
          defaultCountryCode: _countryCode.text,
        );
        setControllerText(_countryCode, parsed.countryCode);
        setControllerText(_phone, parsed.localNumber);
        _lastAppliedContactPhone = parsed.localNumber;
      } else if (_lastAppliedContactPhone != null && _phone.text.trim() == _lastAppliedContactPhone) {
        setControllerText(_phone, '');
        _lastAppliedContactPhone = null;
      }
      _showNameSuggestions = false;
      _showPhoneSuggestions = false;
    });

    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) setState(() {});
    });

    if (!contact.hasPhones) {
      _message('Selected contact has no mobile number. Please enter WhatsApp mobile manually.');
    }
  }

  Future<String?> _showMultipleNumbersDialog(DeviceContact contact) {
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(
          'Select mobile number for ${contact.displayName}',
          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        ),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: contact.phoneNumbers
                .map(
                  (numStr) => ListTile(
                    key: ValueKey('contact_number_option_$numStr'),
                    leading: const Icon(Icons.phone_outlined, color: AppColors.primaryGreen),
                    title: Text(numStr, style: const TextStyle(fontWeight: FontWeight.w500)),
                    onTap: () => Navigator.of(ctx).pop(numStr),
                  ),
                )
                .toList(),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
        ],
      ),
    );
  }

  Widget _buildContactSuggestionsCard({
    required List<ContactSearchMatch> matches,
    required bool byPhone,
  }) {
    final scrollController = byPhone ? _phoneContactsScrollController : _nameContactsScrollController;

    return Container(
      key: ValueKey(byPhone ? 'phone_contact_suggestions' : 'name_contact_suggestions'),
      margin: const EdgeInsets.only(bottom: 12),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppColors.border),
        boxShadow: const [
          BoxShadow(color: Color(0x14000000), blurRadius: 8, offset: Offset(0, 2)),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  byPhone
                      ? 'Phone contacts (searching by mobile)'
                      : 'Phone contacts (searching by name)',
                  style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppColors.textMuted),
                ),
                Text(
                  '${matches.length}',
                  style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppColors.primaryGreen),
                ),
              ],
            ),
          ),
          const Divider(height: 1, color: AppColors.border),
          if (matches.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              child: Text(
                'No matching contacts found.',
                style: TextStyle(fontSize: 13, color: AppColors.textSecondary),
              ),
            )
          else
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 240),
              child: Scrollbar(
                controller: scrollController,
                thumbVisibility: true,
                child: ListView.separated(
                  controller: scrollController,
                  shrinkWrap: true,
                  padding: EdgeInsets.zero,
                  itemCount: matches.length,
                  separatorBuilder: (_, __) => const Divider(height: 1, color: Color(0xFFF0F0F0)),
                  itemBuilder: (context, index) {
                    final match = matches[index];
                    final subtitle = match.primaryPhone ?? 'No mobile number';
                    final extraCount = match.contact.phoneNumbers.length > 1 && !byPhone
                        ? ' (+${match.contact.phoneNumbers.length - 1})'
                        : '';
                    return InkWell(
                      onTap: () => _applySelectedContact(
                        match.contact,
                        preferredPhone: byPhone ? match.primaryPhone : null,
                      ),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              match.contact.displayName,
                              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: AppColors.textPrimary),
                              overflow: TextOverflow.ellipsis,
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '$subtitle$extraCount',
                              style: const TextStyle(fontSize: 13, color: AppColors.textSecondary),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
              ),
            ),
          const Divider(height: 1, color: AppColors.border),
          InkWell(
            onTap: () => setState(() {
              _showNameSuggestions = false;
              _showPhoneSuggestions = false;
            }),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
              child: Text(
                byPhone ? 'Use manually entered number' : 'Use manually entered name',
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.primaryGreen),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _createLead() async {
    if (!_formKey.currentState!.validate()) return;
    final normalized = normalizeLeadMobileForSave(
      countryCode: _countryCode.text,
      rawNumber: _phone.text,
    );
    if (!normalized.isValid) {
      return _message(normalized.error ?? 'Validation Error: Enter a valid WhatsApp mobile number.');
    }
    final phone = normalized.storagePhone;
    final current = ref.read(leadsProvider).value ?? [];
    if (current.any((lead) => isDuplicateLeadPhone(
          existingLeadPhone: lead.phone,
          candidateStoragePhone: phone,
          candidateNormalizedE164: normalized.normalizedE164,
        ))) {
      return _message('Mobile number is already reserved. Duplicate number is not allowed.');
    }
    setState(() => _saving = true);
    final value = 10000.0;
    final score = ((value / 500) + 15 + (DateTime.now().millisecond % 21)).clamp(0, 100).toDouble();
    final user = _currentFirebaseUser;
    final lead = Lead(
      id: 'lead_${DateTime.now().millisecondsSinceEpoch}',
      name: _name.text.trim(),
      email: '',
      phone: phone,
      status: 'New',
      score: score,
      source: _source,
      assignedTo: 'Tony Stark',
      createdAt: DateTime.now().toIso8601String(),
      value: value,
      referralCode: user?.uid,
      referralPartner: user?.displayName,
      pincode: null,
    );
    final success = await ref.read(shoppingRepositoryProvider).saveLead(lead);
    if (!mounted) return;
    setState(() => _saving = false);
    if (success) {
      ref.invalidate(leadsProvider);
      Navigator.of(context).pop(true);
    } else {
      _message(ref.read(shoppingRepositoryProvider).lastLeadSaveError ?? 'Unable to save lead. Please try again.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final nameMatches = _showNameSuggestions && _contactsLoaded
        ? filterDeviceContacts(_deviceContacts, _name.text, byPhone: false)
        : const <ContactSearchMatch>[];
    final phoneMatches = _showPhoneSuggestions && _contactsLoaded
        ? filterDeviceContacts(_deviceContacts, _phone.text, byPhone: true)
        : const <ContactSearchMatch>[];

    return Scaffold(
      backgroundColor: AppColors.secondaryBackground,
      appBar: AppBar(
        title: const Text('Capture a lead', style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold)),
        actions: [
          TextButton.icon(
            key: const ValueKey('capture_lead_close_btn'),
            onPressed: _saving ? null : () => Navigator.of(context).pop(false),
            icon: const Icon(Icons.close, size: 18),
            label: const Text('Close'),
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppColors.card,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: AppColors.border),
          ),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // 1. Contact Name (full-width input + right-aligned Contacts button below)
                TextFormField(
                  key: const ValueKey('lead_name_field'),
                  controller: _name,
                  onChanged: (_) {
                    if (_contactsLoaded) {
                      setState(() {
                        _showNameSuggestions = true;
                        _showPhoneSuggestions = false;
                      });
                    }
                  },
                  decoration: const InputDecoration(
                    labelText: 'Contact name or address *',
                    hintText: 'Search contact or enter new name',
                    prefixIcon: Icon(Icons.person_outline),
                  ),
                  validator: (value) => value == null || value.trim().isEmpty ? 'Required' : null,
                ),
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerRight,
                  child: SizedBox(
                    height: 40,
                    child: FilledButton.icon(
                      key: const ValueKey('lead_name_contacts_btn'),
                      style: FilledButton.styleFrom(
                        backgroundColor: AppColors.primaryGreen,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: _loadingContacts ? null : _onContactsButtonPressed,
                      icon: _loadingContacts
                          ? const SizedBox(
                              width: 14,
                              height: 14,
                              child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                            )
                          : const Icon(Icons.contacts_outlined, size: 17),
                      label: const Text('Contacts', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                if (_showNameSuggestions && _contactsLoaded)
                  _buildContactSuggestionsCard(matches: nameMatches, byPhone: false),
                // 2. WhatsApp Mobile Number (Code + full-width mobile input; no Contacts button below)
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: 72,
                      child: TextFormField(
                        key: const ValueKey('lead_country_code_field'),
                        controller: _countryCode,
                        keyboardType: TextInputType.phone,
                        inputFormatters: [
                          FilteringTextInputFormatter.allow(RegExp(r'[+0-9]')),
                          LengthLimitingTextInputFormatter(5),
                        ],
                        decoration: const InputDecoration(
                          labelText: 'Code',
                          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 14),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextFormField(
                        key: const ValueKey('lead_phone_field'),
                        controller: _phone,
                        keyboardType: TextInputType.phone,
                        onChanged: (_) {
                          if (_contactsLoaded) {
                            setState(() {
                              _showPhoneSuggestions = true;
                              _showNameSuggestions = false;
                            });
                          }
                        },
                        decoration: const InputDecoration(
                          labelText: 'WhatsApp mobile *',
                          hintText: 'Search or enter mobile number',
                          prefixIcon: Icon(Icons.phone_outlined),
                        ),
                        validator: (value) => value == null || value.trim().isEmpty ? 'Required' : null,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                if (_showPhoneSuggestions && _contactsLoaded)
                  _buildContactSuggestionsCard(matches: phoneMatches, byPhone: true),
                if (_contactPickerNotice != null && _contactPickerNotice!.isNotEmpty) ...[
                  Container(
                    width: double.infinity,
                    margin: const EdgeInsets.only(bottom: 10),
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFFF8E1),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: const Color(0xFFFFE082)),
                    ),
                    child: Text(
                      _contactPickerNotice!,
                      style: const TextStyle(fontSize: 12, color: Color(0xFF5D4037)),
                    ),
                  ),
                ],
                const SizedBox(height: 8),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    key: const ValueKey('capture_lead_save_btn'),
                    onPressed: _saving ? null : _createLead,
                    icon: const Icon(Icons.add),
                    label: Text(_saving ? 'Saving...' : 'Save lead'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
