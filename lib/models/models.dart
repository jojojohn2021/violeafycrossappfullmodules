import 'package:flutter/foundation.dart';
import '../core/config/env_config.dart';

String sanitizeMobileNumber(dynamic mobile) {
  if (mobile == null) return '';
  final raw = mobile.toString().replaceAll(RegExp(r'[\s\-()]'), '').trim();
  if (raw.isEmpty) return '';
  final digits = raw.replaceAll(RegExp(r'\D'), '');
  if (digits.isEmpty) return raw;
  if (raw.startsWith('+')) {
    return '+$digits';
  }
  if (digits.length == 10) {
    return '+91$digits';
  }
  if (digits.length == 11 && digits.startsWith('0')) {
    return '+91${digits.substring(1)}';
  }
  if (digits.length == 12 && digits.startsWith('91')) {
    return '+$digits';
  }
  return '+$digits';
}

// --- USER & PERMISSIONS ---
class User {
  final String id;
  final String name;
  final String role; // 'Admin' | 'Sales' | 'Marketing' | 'Support' | 'Referral Team'
  final String email;
  final String avatar;
  final String team;
  final String? mobileNumber;
  final String? password;

  User({
    required this.id,
    required this.name,
    required this.role,
    required this.email,
    required this.avatar,
    required this.team,
    this.mobileNumber,
    this.password,
  });

  factory User.fromJson(Map<String, dynamic> json) => User(
    id: json['id'] ?? '',
    name: json['name'] ?? '',
    role: json['role'] ?? 'Referral Team',
    email: json['email'] ?? '',
    avatar: EnvConfig.normalizeUrl(json['avatar'] ?? ''),
    team: json['team'] ?? '',
    mobileNumber: json['mobileNumber'],
    password: json['password'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'role': role,
    'email': email,
    'avatar': avatar,
    'team': team,
    'mobileNumber': mobileNumber,
    'password': password,
  };
}

class Permission {
  final String module;
  final bool read;
  final bool create;
  final bool edit;
  final bool delete;

  Permission({
    required this.module,
    required this.read,
    required this.create,
    required this.edit,
    required this.delete,
  });

  factory Permission.fromJson(Map<String, dynamic> json) => Permission(
    module: json['module'] ?? '',
    read: json['read'] ?? false,
    create: json['create'] ?? false,
    edit: json['edit'] ?? false,
    delete: json['delete'] ?? false,
  );

  Map<String, dynamic> toJson() => {
    'module': module,
    'read': read,
    'create': create,
    'edit': edit,
    'delete': delete,
  };
}

// --- LEADS ---
class Lead {
  final String id;
  final String name;
  final String email;
  final String phone;
  final String countrymobilecode;
  final String status; // 'New' | 'Contacted' | 'Qualified' | 'Proposal' | 'Nurturing' | 'Unqualified'
  final double score;
  final String source;
  final String assignedTo;
  final String createdAt;
  final double value;
  final String? referralCode;
  final String? referralPartner;
  final String? referralmobileno;
  final String? pincode;
  final String? productId;

  Lead({
    required this.id,
    required this.name,
    required this.email,
    required this.phone,
    this.countrymobilecode = '+91',
    required this.status,
    required this.score,
    required this.source,
    required this.assignedTo,
    required this.createdAt,
    required this.value,
    this.referralCode,
    this.referralPartner,
    this.referralmobileno,
    this.pincode,
    this.productId,
  });

  factory Lead.fromJson(Map<String, dynamic> json) => Lead(
    id: json['id'] ?? '',
    name: json['name'] ?? '',
    email: json['email'] ?? '',
    phone: json['phone'] ?? '',
    countrymobilecode: json['countrymobilecode'] ?? json['countryMobileCode'] ?? '+91',
    status: json['status'] ?? 'New',
    score: (json['score'] ?? 0).toDouble(),
    source: json['source'] ?? '',
    assignedTo: json['assignedTo'] ?? '',
    createdAt: json['createdAt'] ?? '',
    value: (json['value'] ?? 0).toDouble(),
    referralCode: json['referralCode'] ?? json['referralcode'],
    referralPartner: json['referralPartner'] ?? json['referralpartner'],
    referralmobileno: json['referralmobileno'] ?? json['referralMobileNo'],
    pincode: json['pincode'],
    productId: json['productId'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'email': email,
    'phone': phone,
    'countrymobilecode': countrymobilecode,
    'status': status,
    'score': score,
    'source': source,
    'assignedTo': assignedTo,
    'createdAt': createdAt,
    'value': value,
    'referralCode': referralCode,
    'referralPartner': referralPartner,
    'referralmobileno': referralmobileno,
    'pincode': pincode,
    'productId': productId,
  };
}

// --- TASKS & EVENTS ---
class Task {
  final String id;
  final String title;
  final String description;
  final String dueDate;
  final String priority; // 'Low' | 'Medium' | 'High'
  final String status; // 'Pending' | 'Completed'
  final String assignedTo;
  final String category; // 'Call' | 'Email' | 'Meeting' | 'Demo' | 'Task'
  final Map<String, dynamic>? linkedTo;

  Task({
    required this.id,
    required this.title,
    required this.description,
    required this.dueDate,
    required this.priority,
    required this.status,
    required this.assignedTo,
    required this.category,
    this.linkedTo,
  });

  factory Task.fromJson(Map<String, dynamic> json) => Task(
    id: json['id'] ?? '',
    title: json['title'] ?? '',
    description: json['description'] ?? '',
    dueDate: json['dueDate'] ?? '',
    priority: json['priority'] ?? 'Medium',
    status: json['status'] ?? 'Pending',
    assignedTo: json['assignedTo'] ?? '',
    category: json['category'] ?? 'Task',
    linkedTo: json['linkedTo'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'description': description,
    'dueDate': dueDate,
    'priority': priority,
    'status': status,
    'assignedTo': assignedTo,
    'category': category,
    'linkedTo': linkedTo,
  };
}

class CalendarEvent {
  final String id;
  final String title;
  final String description;
  final String start;
  final String end;
  final String type; // 'Meeting' | 'Demo' | 'FollowUp' | 'CampaignRun'
  final String color;
  final String? linkedTo;

  CalendarEvent({
    required this.id,
    required this.title,
    required this.description,
    required this.start,
    required this.end,
    required this.type,
    required this.color,
    this.linkedTo,
  });

  factory CalendarEvent.fromJson(Map<String, dynamic> json) => CalendarEvent(
    id: json['id'] ?? '',
    title: json['title'] ?? '',
    description: json['description'] ?? '',
    start: json['start'] ?? '',
    end: json['end'] ?? '',
    type: json['type'] ?? 'Meeting',
    color: json['color'] ?? '#747ff1',
    linkedTo: json['linkedTo'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'description': description,
    'start': start,
    'end': end,
    'type': type,
    'color': color,
    'linkedTo': linkedTo,
  };
}

// --- PRODUCTS ---
class NutritionalInfoRow {
  final String nutrient;
  final String value;
  final String? dailyValue;

  const NutritionalInfoRow({
    required this.nutrient,
    required this.value,
    this.dailyValue,
  });
}

class NutritionalFactsRow {
  final String nutrient;
  final List<String> values;
  final int indentLevel;

  const NutritionalFactsRow({
    required this.nutrient,
    required this.values,
    this.indentLevel = 0,
  });
}

class NutritionalFactsData {
  final String? title;
  final String? servingSize;
  final String? servingPerPack;
  final List<String> introNotes;
  final List<String> headers;
  final List<NutritionalFactsRow> rows;
  final List<String> footNotes;

  const NutritionalFactsData({
    this.title,
    this.servingSize,
    this.servingPerPack,
    this.introNotes = const [],
    this.headers = const [],
    this.rows = const [],
    this.footNotes = const [],
  });

  bool get isEmpty => rows.isEmpty && introNotes.isEmpty && footNotes.isEmpty;
}

class ProductPerformance {
  final String id;
  final String name;
  final String sku;
  final String packingSize;
  final String unit;
  final double onlinePrice;
  final double shopPrice;
  final String notes;
  final String? imageUrl; // Firebase Storage or HTTP URL
  final int unitsSold;
  final double revenue;
  final double growthRate;
  final int stock;
  final double amazonSales;
  final double flipkartSales;
  final double meeshoSales;
  final double vamjoSales;
  final double whatsappSales;
  final double countersaleSales;
  final double? gstPercentage;
  final String? hsnCode;
  final int? stockIn;
  final int? stockOut;
  final String? vamjoWeblink;
  final String? amazonWeblink;
  final String? flipkartWeblink;
  final String? meeshoWeblink;
  final String? category;
  final List<String>? categories;
  final String? brand;
  final String? brandOwner;
  final List<String>? images;
  final String? description;
  final String? ingredients;
  final String? specifications;
  final String? variants;
  final String? stockAvailability;
  final double? offerPrice;
  final double? mrp;
  final double? discount;
  final double? rating;
  final int? reviewsCount;
  final List<String>? videos;
  final String? productStoryUrl;
  final String? uniqueSpec1;
  final String? uniqueSpec2;
  final String? uniqueSpec3;
  final String? uniqueSpec4;
  final bool preorderactive;
  final List<String> keyFeatures;
  final List<String> dietaryAttributes;
  final List<String> nutritionalBenefits;
  final List<String> culinaryUses;
  final bool culinarydetails;
  final String? storageInstructions;
  final String? allergenInformation;
  final List<String> productHighlights;
  final String? certifications;
  final bool ayurvedicproduct;
  final String? sanskritName;
  final String? malayalamName;
  final String? hindiName;
  final String? kannadaName;
  final String? tamilName;
  final String? teluguName;
  final String? ayurvedicClassification;
  final String? ayurvedicDescription;
  final List<String> ayurvedicRasa;
  final List<String> ayurvedicGuna;
  final String? ayurvedicVirya;
  final String? ayurvedicVipaka;
  final String? ayurvedicPrabhava;
  final String? doshaVata;
  final String? doshaPitta;
  final String? doshaKapha;
  final List<String> ayurvedicMedicinalUses;
  final List<String> ayurvedicUsageMethods;
  final String? ayurvedicDosage;
  final List<String> ayurvedicFormulations;
  final List<String> ayurvedicPrecautions;
  final List<String> healthBenefits;
  final List<NutritionalInfoRow> nutritionalInformation;
  final NutritionalFactsData? nutritionalFacts;
  final List<String> generalPrecautions;

  /// True when `ayurvedicproduct` is true and at least one language-specific name is populated.
  bool get hasAyurvedicLanguageNames =>
      ayurvedicproduct &&
      [
        sanskritName,
        malayalamName,
        hindiName,
        kannadaName,
        tamilName,
        teluguName,
      ].any((v) => v != null && v.trim().isNotEmpty);

  /// True only when the existing Product Story backing field has a meaningful, non-empty value.
  bool get hasProductStory {
    final u = productStoryUrl?.trim();
    return u != null && u.isNotEmpty && u.toLowerCase() != 'null';
  }

  /// Parses either a comma-separated String or a List into trimmed, non-empty bullet entries.
  static List<String> parseBulletList(dynamic raw) {
    if (raw == null) return const [];
    if (raw is List) {
      return raw
          .map((e) => e?.toString().trim() ?? '')
          .where((s) => s.isNotEmpty && s.toLowerCase() != 'null')
          .toList();
    }
    if (raw is String) {
      return raw
          .split(',')
          .map((s) => s.trim())
          .where((s) => s.isNotEmpty && s.toLowerCase() != 'null')
          .toList();
    }
    return const [];
  }

  /// Parses `healthBenefits` from Firestore, extracting only the `claim` value
  /// when entries are structured maps (e.g. `{claim: "...", review_status: "approved"}`),
  /// while still supporting plain string lists or comma-separated strings.
  static List<String> parseHealthBenefits(dynamic raw) {
    if (raw == null) return const [];
    if (raw is List) {
      final results = <String>[];
      for (final item in raw) {
        if (item == null) continue;
        String text;
        if (item is Map) {
          text = (item['claim'] ?? item['benefit'] ?? item['text'] ?? item['description'] ?? '')
              .toString()
              .trim();
        } else {
          text = item.toString().trim();
        }
        if (text.isNotEmpty && text.toLowerCase() != 'null') {
          results.add(text);
        }
      }
      return results;
    }
    if (raw is Map) {
      final text = (raw['claim'] ?? raw['benefit'] ?? raw['text'] ?? raw['description'] ?? '')
          .toString()
          .trim();
      return (text.isNotEmpty && text.toLowerCase() != 'null') ? [text] : const [];
    }
    return parseBulletList(raw);
  }

  static String _formatNutrientKey(String rawKey) {
    final trimmed = rawKey.trim();
    if (trimmed.isEmpty) return '';
    final spaced = trimmed
        .replaceAll('_', ' ')
        .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m.group(1)} ${m.group(2)}')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
    return spaced
        .split(' ')
        .map((w) => w.isEmpty ? '' : '${w[0].toUpperCase()}${w.substring(1)}')
        .join(' ');
  }

  /// Parses `nutritionalInformation` from Firestore into structured table rows.
  /// Supports `Map<String, dynamic>`, `List<Map>`, `List<String>`, or formatted `String`.
  static List<NutritionalInfoRow> parseNutritionalInformation(dynamic raw) {
    if (raw == null) return const [];
    final rows = <NutritionalInfoRow>[];

    if (raw is Map) {
      for (final entry in raw.entries) {
        final key = _formatNutrientKey(entry.key.toString());
        if (key.isEmpty) continue;
        final val = entry.value;
        if (val == null) continue;
        if (val is Map) {
          final amount = (val['value'] ?? val['amount'] ?? val['per100g'] ?? val['perServing'] ?? val['quantity'] ?? '').toString().trim();
          final unit = (val['unit'] ?? '').toString().trim();
          final dv = (val['dailyValue'] ?? val['dv'] ?? val['rda'] ?? val['percentDV'] ?? '').toString().trim();
          final combined = unit.isNotEmpty && amount.isNotEmpty && !amount.toLowerCase().endsWith(unit.toLowerCase())
              ? '$amount $unit'
              : amount;
          if (combined.isNotEmpty && combined.toLowerCase() != 'null') {
            rows.add(NutritionalInfoRow(
              nutrient: key,
              value: combined,
              dailyValue: dv.isNotEmpty && dv.toLowerCase() != 'null' ? dv : null,
            ));
          }
        } else {
          final strVal = val.toString().trim();
          if (strVal.isNotEmpty && strVal.toLowerCase() != 'null') {
            rows.add(NutritionalInfoRow(nutrient: key, value: strVal));
          }
        }
      }
      return rows;
    }

    if (raw is List) {
      for (final item in raw) {
        if (item is Map) {
          final nutrient = (item['nutrient'] ?? item['name'] ?? item['label'] ?? item['parameter'] ?? item['component'] ?? item['key'] ?? item['title'] ?? '').toString().trim();
          final amount = (item['value'] ?? item['amount'] ?? item['per100g'] ?? item['perServing'] ?? item['quantity'] ?? item['val'] ?? '').toString().trim();
          final unit = (item['unit'] ?? '').toString().trim();
          final dv = (item['dailyValue'] ?? item['dv'] ?? item['rda'] ?? item['percentDV'] ?? item['percentage'] ?? '').toString().trim();
          final combined = unit.isNotEmpty && amount.isNotEmpty && !amount.toLowerCase().endsWith(unit.toLowerCase())
              ? '$amount $unit'
              : amount;
          if (nutrient.isNotEmpty && nutrient.toLowerCase() != 'null') {
            rows.add(NutritionalInfoRow(
              nutrient: nutrient,
              value: combined.isNotEmpty && combined.toLowerCase() != 'null' ? combined : '-',
              dailyValue: dv.isNotEmpty && dv.toLowerCase() != 'null' ? dv : null,
            ));
          }
        } else if (item != null) {
          final text = item.toString().trim();
          if (text.isEmpty || text.toLowerCase() == 'null') continue;
          final parsed = _parseNutritionTextLine(text);
          if (parsed != null) rows.add(parsed);
        }
      }
      return rows;
    }

    if (raw is String) {
      final trimmed = raw.trim();
      if (trimmed.isEmpty || trimmed.toLowerCase() == 'null') return const [];
      final lines = trimmed.contains('\n')
          ? trimmed.split('\n')
          : (trimmed.contains(';') ? trimmed.split(';') : trimmed.split(','));
      for (final line in lines) {
        final parsed = _parseNutritionTextLine(line.trim());
        if (parsed != null) rows.add(parsed);
      }
      return rows;
    }

    return const [];
  }

  static NutritionalInfoRow? _parseNutritionTextLine(String line) {
    if (line.isEmpty || line.toLowerCase() == 'null') return null;
    final colonIdx = line.indexOf(':');
    if (colonIdx > 0) {
      final k = line.substring(0, colonIdx).trim();
      final v = line.substring(colonIdx + 1).trim();
      if (k.isNotEmpty) {
        return NutritionalInfoRow(nutrient: k, value: v.isNotEmpty ? v : '-');
      }
    }
    final dashMatch = RegExp(r'\s[-–—]\s').firstMatch(line);
    if (dashMatch != null && dashMatch.start > 0) {
      final k = line.substring(0, dashMatch.start).trim();
      final v = line.substring(dashMatch.end).trim();
      if (k.isNotEmpty) {
        return NutritionalInfoRow(nutrient: k, value: v.isNotEmpty ? v : '-');
      }
    }
    return NutritionalInfoRow(nutrient: line, value: '-');
  }

  /// Parses `nutritionalInformation` into a rich structured [NutritionalFactsData]
  /// supporting tab-delimited Nutritional Facts tables (with title, serving size,
  /// servings per pack, indented nutrient rows, multi-column values, and footnotes)
  /// as well as Map / List<Map> formats.
  static NutritionalFactsData? parseNutritionalFacts(dynamic raw) {
    if (raw == null) return null;

    if (raw is String) {
      final normalized = raw.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
      if (normalized.trim().isEmpty || normalized.trim().toLowerCase() == 'null') {
        return null;
      }

      final lines = normalized.split('\n');
      String? title;
      String? servingSize;
      String? servingPerPack;
      final introNotes = <String>[];
      List<String> headers = const [];
      final rows = <NutritionalFactsRow>[];
      final footNotes = <String>[];

      bool seenTableHeader = false;
      bool inFootNotes = false;

      for (final rawLine in lines) {
        final trimmed = rawLine.trim();
        if (trimmed.isEmpty) {
          if (seenTableHeader && rows.isNotEmpty) {
            inFootNotes = true;
          }
          continue;
        }

        // Title line (e.g. "Nutritional Facts")
        if (!seenTableHeader && title == null && trimmed.toLowerCase() == 'nutritional facts') {
          title = trimmed;
          continue;
        }

        // Serving metadata line (e.g. "Serving Size: 20g | Serving per pack: Approx 10")
        if (!seenTableHeader && trimmed.toLowerCase().contains('serving size')) {
          final parts = trimmed.split('|');
          for (final part in parts) {
            final idx = part.indexOf(':');
            if (idx > 0) {
              final k = part.substring(0, idx).trim().toLowerCase();
              final v = part.substring(idx + 1).trim();
              if (k.contains('serving size')) {
                servingSize = v;
              } else if (k.contains('serving per pack') || k.contains('servings per pack')) {
                servingPerPack = v;
              }
            }
          }
          continue;
        }

        // Tab-separated table line
        if (rawLine.contains('\t') && !inFootNotes) {
          final rawCols = rawLine.split('\t');
          final firstColRaw = rawCols.first;
          final leadingSpaces = firstColRaw.length - firstColRaw.trimLeft().length;
          final firstCol = firstColRaw.trim();
          final restCols = rawCols.skip(1).map((c) => c.trim()).toList();

          if (!seenTableHeader) {
            seenTableHeader = true;
            headers = [firstCol, ...restCols];
          } else {
            final indentLevel = leadingSpaces >= 4 ? 2 : (leadingSpaces >= 2 ? 1 : 0);
            rows.add(NutritionalFactsRow(
              nutrient: firstCol,
              values: restCols,
              indentLevel: indentLevel,
            ));
          }
          continue;
        }

        if (seenTableHeader) {
          inFootNotes = true;
          footNotes.add(trimmed);
        } else {
          introNotes.add(trimmed);
        }
      }

      if (rows.isNotEmpty || introNotes.isNotEmpty || footNotes.isNotEmpty) {
        return NutritionalFactsData(
          title: title ?? 'Nutritional Facts',
          servingSize: servingSize,
          servingPerPack: servingPerPack,
          introNotes: introNotes,
          headers: headers,
          rows: rows,
          footNotes: footNotes,
        );
      }
    }

    // Fallback for Map / List<Map> / simple key:value strings
    final basicRows = parseNutritionalInformation(raw);
    if (basicRows.isEmpty) return null;
    final hasDv = basicRows.any((r) => r.dailyValue != null && r.dailyValue!.trim().isNotEmpty);
    return NutritionalFactsData(
      title: 'Nutritional Facts',
      headers: hasDv ? const ['Nutrient', 'Value', '% Daily Value'] : const ['Nutrient', 'Value'],
      rows: basicRows
          .map((r) => NutritionalFactsRow(
                nutrient: r.nutrient,
                values: hasDv ? [r.value, r.dailyValue ?? '-'] : [r.value],
              ))
          .toList(),
    );
  }

  static String? _parseTextOrList(dynamic raw) {
    if (raw == null) return null;
    if (raw is List) {
      final items = raw
          .map((e) => e?.toString().trim() ?? '')
          .where((s) => s.isNotEmpty && s.toLowerCase() != 'null')
          .toList();
      return items.isEmpty ? null : items.join(', ');
    }
    final trimmed = raw.toString().trim();
    return (trimmed.isEmpty || trimmed.toLowerCase() == 'null') ? null : trimmed;
  }

  static String? _parseProductStoryUrl(Map<String, dynamic> json) {
    final candidates = [
      json['productStoryUrl'],
      json['productStoryVideoUrl'],
      json['linkedInVideoUrl'],
      json['storyVideoUrl'],
      json['productStory'],
      json['videoUrl'],
    ];
    for (final c in candidates) {
      final cleaned = _parseTextOrList(c);
      if (cleaned != null) return cleaned;
    }
    if (json['videos'] is List) {
      for (final v in (json['videos'] as List)) {
        final cleaned = _parseTextOrList(v);
        if (cleaned != null) return cleaned;
      }
    }
    return null;
  }

  /// Maximum allowed length for each uniqueSpec field.
  static const int uniqueSpecMaxLength = 30;

  /// Non-empty, trimmed unique specifications in field order (1..4).
  List<String> get uniqueSpecs => [uniqueSpec1, uniqueSpec2, uniqueSpec3, uniqueSpec4]
      .whereType<String>()
      .map((s) => s.trim())
      .where((s) => s.isNotEmpty)
      .toList();

  /// Non-empty, trimmed primary unique specifications (`uniqueSpec1` and `uniqueSpec2` only).
  List<String> get primaryUniqueSpecs => [uniqueSpec1, uniqueSpec2]
      .whereType<String>()
      .map((s) => s.trim())
      .where((s) => s.isNotEmpty)
      .toList();

  /// Validator for product create/edit write paths. Returns an error message or null.
  static String? validateUniqueSpec(String? value) {
    if (value == null) return null;
    if (value.trim().length > uniqueSpecMaxLength) {
      return 'Must be $uniqueSpecMaxLength characters or fewer';
    }
    return null;
  }

  /// Normalizes a uniqueSpec value for persistence: trims, empty -> null.
  /// Throws [ArgumentError] when the value exceeds [uniqueSpecMaxLength].
  static String? sanitizeUniqueSpecForWrite(String? value) {
    final error = validateUniqueSpec(value);
    if (error != null) throw ArgumentError.value(value, 'uniqueSpec', error);
    final trimmed = value?.trim();
    return (trimmed == null || trimmed.isEmpty) ? null : trimmed;
  }

  static String? _parseUniqueSpec(dynamic val) {
    if (val == null || val is! String) return null;
    final trimmed = val.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  ProductPerformance({
    required this.id,
    required this.name,
    required this.sku,
    required this.packingSize,
    required this.unit,
    required this.onlinePrice,
    required this.shopPrice,
    required this.notes,
    this.imageUrl,
    required this.unitsSold,
    required this.revenue,
    required this.growthRate,
    required this.stock,
    required this.amazonSales,
    required this.flipkartSales,
    required this.meeshoSales,
    required this.vamjoSales,
    required this.whatsappSales,
    required this.countersaleSales,
    this.gstPercentage,
    this.hsnCode,
    this.stockIn,
    this.stockOut,
    this.vamjoWeblink,
    this.amazonWeblink,
    this.flipkartWeblink,
    this.meeshoWeblink,
    this.category,
    this.categories,
    this.brand,
    this.brandOwner,
    this.images,
    this.description,
    this.ingredients,
    this.specifications,
    this.variants,
    this.stockAvailability,
    this.offerPrice,
    this.mrp,
    this.discount,
    this.rating,
    this.reviewsCount,
    this.videos,
    this.productStoryUrl,
    this.uniqueSpec1,
    this.uniqueSpec2,
    this.uniqueSpec3,
    this.uniqueSpec4,
    this.preorderactive = false,
    this.keyFeatures = const [],
    this.dietaryAttributes = const [],
    this.nutritionalBenefits = const [],
    this.culinaryUses = const [],
    this.culinarydetails = false,
    this.storageInstructions,
    this.allergenInformation,
    this.productHighlights = const [],
    this.certifications,
    this.ayurvedicproduct = false,
    this.sanskritName,
    this.malayalamName,
    this.hindiName,
    this.kannadaName,
    this.tamilName,
    this.teluguName,
    this.ayurvedicClassification,
    this.ayurvedicDescription,
    this.ayurvedicRasa = const [],
    this.ayurvedicGuna = const [],
    this.ayurvedicVirya,
    this.ayurvedicVipaka,
    this.ayurvedicPrabhava,
    this.doshaVata,
    this.doshaPitta,
    this.doshaKapha,
    this.ayurvedicMedicinalUses = const [],
    this.ayurvedicUsageMethods = const [],
    this.ayurvedicDosage,
    this.ayurvedicFormulations = const [],
    this.ayurvedicPrecautions = const [],
    this.healthBenefits = const [],
    this.nutritionalInformation = const [],
    this.nutritionalFacts,
    this.generalPrecautions = const [],
  });

  static double _toDouble(dynamic val, [double defaultValue = 0.0]) {
    if (val == null) return defaultValue;
    if (val is num) return val.toDouble();
    if (val is String) return double.tryParse(val) ?? defaultValue;
    return defaultValue;
  }

  static double? _toDoubleNullable(dynamic val) {
    if (val == null) return null;
    if (val is num) return val.toDouble();
    if (val is String) return double.tryParse(val);
    return null;
  }

  static int _toInt(dynamic val, [int defaultValue = 0]) {
    if (val == null) return defaultValue;
    if (val is num) return val.toInt();
    if (val is String) return int.tryParse(val) ?? defaultValue;
    return defaultValue;
  }

  static int? _toIntNullable(dynamic val) {
    if (val == null) return null;
    if (val is num) return val.toInt();
    if (val is String) return int.tryParse(val);
    return null;
  }

  factory ProductPerformance.fromJson(Map<String, dynamic> json) => ProductPerformance(
    id: json['id']?.toString() ?? '',
    name: json['name']?.toString() ?? '',
    sku: json['sku']?.toString() ?? '',
    packingSize: json['packingSize']?.toString() ?? '',
    unit: json['unit']?.toString() ?? '',
    onlinePrice: _toDouble(json['onlinePrice']),
    shopPrice: _toDouble(json['shopPrice']),
    notes: json['notes']?.toString() ?? '',
    imageUrl: (json['imageUrl'] ?? json['image'])?.toString() != null 
        ? EnvConfig.normalizeUrl((json['imageUrl'] ?? json['image']).toString()) 
        : null,
    unitsSold: _toInt(json['unitsSold']),
    revenue: _toDouble(json['revenue']),
    growthRate: _toDouble(json['growthRate']),
    stock: _toInt(json['stock']),
    amazonSales: _toDouble(json['amazonSales']),
    flipkartSales: _toDouble(json['flipkartSales']),
    meeshoSales: _toDouble(json['meeshoSales']),
    vamjoSales: _toDouble(json['vamjoSales']),
    whatsappSales: _toDouble(json['whatsappSales']),
    countersaleSales: _toDouble(json['countersaleSales']),
    gstPercentage: _toDoubleNullable(json['gstPercentage']),
    hsnCode: json['hsnCode']?.toString() ?? json['hsn']?.toString(),
    stockIn: _toIntNullable(json['stockIn']),
    stockOut: _toIntNullable(json['stockOut']),
    vamjoWeblink: json['vamjoWeblink']?.toString(),
    amazonWeblink: json['amazonWeblink']?.toString(),
    flipkartWeblink: json['flipkartWeblink']?.toString(),
    meeshoWeblink: json['meeshoWeblink']?.toString(),
    category: _parseCategory(json['categories'] ?? json['category']),
    categories: _parseCategories(json['categories'] ?? json['category']),
    brand: json['brand']?.toString(),
    brandOwner: json['brandOwner']?.toString(),
    images: json['images'] is List ? (json['images'] as List).map((e) => EnvConfig.normalizeUrl(e.toString())).toList() : null,
    description: json['description']?.toString(),
    ingredients: json['ingredients']?.toString(),
    specifications: json['specifications']?.toString(),
    variants: json['variants']?.toString(),
    stockAvailability: json['stockAvailability']?.toString(),
    offerPrice: _toDoubleNullable(json['offerPrice']),
    mrp: _toDoubleNullable(json['mrp']),
    discount: _toDoubleNullable(json['discount']),
    rating: _toDoubleNullable(json['rating']),
    reviewsCount: _toIntNullable(json['reviewsCount']),
    videos: json['videos'] is List ? List<String>.from((json['videos'] as List).map((e) => e.toString())) : null,
    productStoryUrl: _parseProductStoryUrl(json),
    uniqueSpec1: _parseUniqueSpec(json['uniqueSpec1']),
    uniqueSpec2: _parseUniqueSpec(json['uniqueSpec2']),
    uniqueSpec3: _parseUniqueSpec(json['uniqueSpec3']),
    uniqueSpec4: _parseUniqueSpec(json['uniqueSpec4']),
    preorderactive: json['preorderactive'] == true,
    keyFeatures: parseBulletList(json['keyFeatures']),
    dietaryAttributes: parseBulletList(json['dietaryAttributes']),
    nutritionalBenefits: parseBulletList(json['nutritionalBenefits']),
    culinaryUses: parseBulletList(json['culinaryUses']),
    culinarydetails: json['culinarydetails'] == true,
    storageInstructions: _parseTextOrList(json['storageInstructions']),
    allergenInformation: _parseTextOrList(json['allergenInformation']),
    productHighlights: parseBulletList(json['productHighlights']),
    certifications: _parseTextOrList(json['certifications']),
    ayurvedicproduct: json['ayurvedicproduct'] == true,
    sanskritName: _parseTextOrList(json['sanskritName']),
    malayalamName: _parseTextOrList(json['malayalamName']),
    hindiName: _parseTextOrList(json['hindiName']),
    kannadaName: _parseTextOrList(json['kannadaName']),
    tamilName: _parseTextOrList(json['tamilName']),
    teluguName: _parseTextOrList(json['teluguName']),
    ayurvedicClassification: _parseTextOrList(json['ayurvedicClassification']),
    ayurvedicDescription: _parseTextOrList(json['ayurvedicDescription']),
    ayurvedicRasa: parseBulletList(
      (json['dravyaguna'] is Map ? (json['dravyaguna'] as Map)['rasa'] : null) ?? json['rasa'],
    ),
    ayurvedicGuna: parseBulletList(
      (json['dravyaguna'] is Map ? (json['dravyaguna'] as Map)['guna'] : null) ?? json['guna'],
    ),
    ayurvedicVirya: _parseTextOrList(
      (json['dravyaguna'] is Map ? (json['dravyaguna'] as Map)['virya'] : null) ?? json['virya'],
    ),
    ayurvedicVipaka: _parseTextOrList(
      (json['dravyaguna'] is Map ? (json['dravyaguna'] as Map)['vipaka'] : null) ?? json['vipaka'],
    ),
    ayurvedicPrabhava: _parseTextOrList(
      (json['dravyaguna'] is Map ? (json['dravyaguna'] as Map)['prabhava'] : null) ?? json['prabhava'],
    ),
    doshaVata: _parseTextOrList(
      (json['doshaEffect'] is Map ? (json['doshaEffect'] as Map)['vata'] : null) ?? json['doshaVata'],
    ),
    doshaPitta: _parseTextOrList(
      (json['doshaEffect'] is Map ? (json['doshaEffect'] as Map)['pitta'] : null) ?? json['doshaPitta'],
    ),
    doshaKapha: _parseTextOrList(
      (json['doshaEffect'] is Map ? (json['doshaEffect'] as Map)['kapha'] : null) ?? json['doshaKapha'],
    ),
    ayurvedicMedicinalUses: parseBulletList(json['ayurvedicMedicinalUses']),
    ayurvedicUsageMethods: parseBulletList(json['ayurvedicUsageMethods']),
    ayurvedicDosage: _parseTextOrList(json['ayurvedicDosage']),
    ayurvedicFormulations: parseBulletList(json['ayurvedicFormulations']),
    ayurvedicPrecautions: parseBulletList(json['ayurvedicPrecautions']),
    healthBenefits: parseHealthBenefits(json['healthBenefits']),
    nutritionalInformation: parseNutritionalInformation(json['nutritionalInformation']),
    nutritionalFacts: parseNutritionalFacts(json['nutritionalInformation']),
    generalPrecautions: parseBulletList(json['generalPrecautions']),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'sku': sku,
    'packingSize': packingSize,
    'unit': unit,
    'onlinePrice': onlinePrice,
    'shopPrice': shopPrice,
    'notes': notes,
    'imageUrl': imageUrl,
    'unitsSold': unitsSold,
    'revenue': revenue,
    'growthRate': growthRate,
    'stock': stock,
    'amazonSales': amazonSales,
    'flipkartSales': flipkartSales,
    'meeshoSales': meeshoSales,
    'vamjoSales': vamjoSales,
    'whatsappSales': whatsappSales,
    'countersaleSales': countersaleSales,
    'gstPercentage': gstPercentage,
    'hsnCode': hsnCode,
    'stockIn': stockIn,
    'stockOut': stockOut,
    'vamjoWeblink': vamjoWeblink,
    'amazonWeblink': amazonWeblink,
    'flipkartWeblink': flipkartWeblink,
    'meeshoWeblink': meeshoWeblink,
    'category': category,
    'categories': categories ?? (category != null ? [category!] : []),
    'brand': brand,
    'brandOwner': brandOwner,
    'images': images,
    'description': description,
    'ingredients': ingredients,
    'specifications': specifications,
    'variants': variants,
    'stockAvailability': stockAvailability,
    'offerPrice': offerPrice,
    'mrp': mrp,
    'discount': discount,
    'rating': rating,
    'reviewsCount': reviewsCount,
    'videos': videos,
    'productStoryUrl': productStoryUrl,
    if (uniqueSpec1 != null) 'uniqueSpec1': uniqueSpec1,
    if (uniqueSpec2 != null) 'uniqueSpec2': uniqueSpec2,
    if (uniqueSpec3 != null) 'uniqueSpec3': uniqueSpec3,
    if (uniqueSpec4 != null) 'uniqueSpec4': uniqueSpec4,
    'preorderactive': preorderactive,
  };

  static String? _parseCategory(dynamic raw) {
    if (raw == null) return null;
    if (raw is List) {
      final list = raw.map((e) => e.toString().trim()).where((e) => e.isNotEmpty).toList();
      return list.isNotEmpty ? list.join(', ') : null;
    }
    final str = raw.toString().trim();
    return str.isNotEmpty ? str : null;
  }

  static List<String>? _parseCategories(dynamic raw) {
    if (raw == null) return null;
    if (raw is List) {
      final list = raw.map((e) => e.toString().trim()).where((e) => e.isNotEmpty).toList();
      return list.isNotEmpty ? list : null;
    }
    final str = raw.toString().trim();
    if (str.isEmpty) return null;
    if (str.contains(',')) {
      final list = str.split(',').map((e) => e.trim()).where((e) => e.isNotEmpty).toList();
      return list.isNotEmpty ? list : [str];
    }
    return [str];
  }

  bool matchesCategory(String selectedCategory) {
    if (selectedCategory == 'All') return true;
    final selLower = selectedCategory.trim().toLowerCase();
    if (category != null && (category!.toLowerCase() == selLower || category!.toLowerCase().contains(selLower))) return true;
    if (categories != null && categories!.any((c) => c.trim().toLowerCase() == selLower || c.trim().toLowerCase().contains(selLower))) return true;
    return false;
  }
}

// --- CUSTOMERS ---
class CustomerPerformance {
  final String id;
  final String? authUid;
  final String name;
  final String company;
  final String email;
  final String mobileNumber;
  final String mobileCountrycode;
  final String mobileNumberpluscode;
  final String countrymobilecode;
  final String address;
  final String state;
  final String district;
  final String? pincode;
  final double totalSpent;
  final int dealsClosed;
  final double satisfactionScore;
  final String lastOrderDate;
  final String tier; // 'Platinum' | 'Gold' | 'Silver' | 'Bronze'
  final String? partnerName;
  final bool? isFromLead;
  final String? leadId;
  final String? referralCode;
  final String? referralPartner;
  final String? password;

  CustomerPerformance({
    required this.id,
    this.authUid,
    required this.name,
    required this.company,
    required this.email,
    required this.mobileNumber,
    this.mobileCountrycode = '+91',
    this.mobileNumberpluscode = '',
    this.countrymobilecode = '+91',
    required this.address,
    required this.state,
    required this.district,
    this.pincode,
    required this.totalSpent,
    required this.dealsClosed,
    required this.satisfactionScore,
    required this.lastOrderDate,
    required this.tier,
    this.partnerName,
    this.isFromLead,
    this.leadId,
    this.referralCode,
    this.referralPartner,
    this.password,
  });

  factory CustomerPerformance.fromJson(Map<String, dynamic> json) {
    final cc = json['mobileCountrycode'] ?? json['countrymobilecode'] ?? json['countryMobileCode'] ?? '+91';
    final mob = json['mobileNumber'] ?? '';
    final computedPlusCode = (json['mobileNumberpluscode'] != null && json['mobileNumberpluscode'].toString().isNotEmpty)
        ? json['mobileNumberpluscode'].toString().replaceAll(RegExp(r'\s+'), '')
        : (mob.toString().startsWith('+') ? mob.toString().replaceAll(RegExp(r'\s+'), '') : '$cc$mob'.replaceAll(RegExp(r'\s+'), ''));

    return CustomerPerformance(
      id: json['customerId'] ?? json['id'] ?? '',
      authUid: json['authUid'],
      name: json['name'] ?? '',
      company: json['company'] ?? '',
      email: json['email'] ?? '',
      mobileNumber: mob,
      mobileCountrycode: cc,
      mobileNumberpluscode: computedPlusCode,
      countrymobilecode: cc,
      address: json['address'] ?? '',
      state: json['state'] ?? '',
      district: json['district'] ?? '',
      pincode: json['pincode'],
      totalSpent: (json['totalSpent'] ?? 0).toDouble(),
      dealsClosed: (json['dealsClosed'] ?? 0).toInt(),
      satisfactionScore: (json['satisfactionScore'] ?? 0).toDouble(),
      lastOrderDate: json['lastOrderDate'] ?? '',
      tier: json['tier'] ?? 'Bronze',
      partnerName: json['partnerName'],
      isFromLead: json['isFromLead'],
      leadId: json['leadId'],
      referralCode: json['referralcode'] ?? json['referralCode'],
      referralPartner: json['referralpartner'] ?? json['referralPartner'],
      password: json['password'],
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'customerId': id,
    'authUid': authUid,
    'name': name,
    'company': company,
    'email': email,
    'mobileNumber': mobileNumber,
    'mobileCountrycode': mobileCountrycode,
    'mobileNumberpluscode': mobileNumberpluscode.isNotEmpty
        ? mobileNumberpluscode.replaceAll(RegExp(r'\s+'), '')
        : '$mobileCountrycode$mobileNumber'.replaceAll(RegExp(r'\s+'), ''),
    'countrymobilecode': countrymobilecode,
    'address': address,
    'state': state,
    'district': district,
    'pincode': pincode,
    'totalSpent': totalSpent,
    'dealsClosed': dealsClosed,
    'satisfactionScore': satisfactionScore,
    'lastOrderDate': lastOrderDate,
    'tier': tier,
    'partnerName': partnerName,
    'isFromLead': isFromLead,
    'leadId': leadId,
    'leadslinkid': leadId,
    'referralcode': referralCode,
    'referralpartner': referralPartner ?? partnerName,
    'password': password,
  };
}

// --- SALES ORDERS & CHECKOUT ---
class HsnGstSummaryItem {
  final String hsnCode;
  final double gstRate;
  final double taxableValue;
  final double gstAmount;
  final double totalAmount;

  HsnGstSummaryItem({
    required this.hsnCode,
    required this.gstRate,
    required this.taxableValue,
    required this.gstAmount,
    required this.totalAmount,
  });

  factory HsnGstSummaryItem.fromJson(Map<String, dynamic> json) => HsnGstSummaryItem(
    hsnCode: (json['hsnCode'] ?? json['hsn'] ?? '1234').toString(),
    gstRate: (json['gstRate'] ?? json['gstPercentage'] ?? 18.0).toDouble(),
    taxableValue: (json['taxableValue'] ?? json['taxableAmount'] ?? 0.0).toDouble(),
    gstAmount: (json['gstAmount'] ?? 0.0).toDouble(),
    totalAmount: (json['totalAmount'] ?? json['total'] ?? 0.0).toDouble(),
  );

  Map<String, dynamic> toJson() => {
    'hsnCode': hsnCode,
    'gstRate': gstRate,
    'taxableValue': taxableValue,
    'gstAmount': gstAmount,
    'totalAmount': totalAmount,
  };
}

class SalesProduct {
  final String productId;
  final String productName;
  final String? imageUrl;
  final int quantity;
  final double price;
  final double? gstPercentage;
  final String? hsnCode;
  final double? taxableValue;
  final double? gstAmount;
  final double? gstInclusiveAmount;
  final String? category;
  final List<String>? categories;
  final String? brand;
  final String? brandOwner;
  final String? unit;
  final String? packingSize;
  final bool isPreorder;
  final String? preorderId;
  final double? onlinePriceSnapshot;
  final double? totalProductValue;
  final String? paymentType;
  final String? paymentTypeLabel;
  final double? bookingAdvance;
  final double? remainingBalance;
  final bool? giftWrap;
  final String? specialSuggestion;
  final String? expectedDeliveryDate;
  final String? preferredCourierAgent;

  SalesProduct({
    required this.productId,
    required this.productName,
    this.imageUrl,
    required this.quantity,
    required this.price,
    this.gstPercentage,
    this.hsnCode,
    this.taxableValue,
    this.gstAmount,
    this.gstInclusiveAmount,
    this.category,
    this.categories,
    this.brand,
    this.brandOwner,
    this.unit,
    this.packingSize,
    this.isPreorder = false,
    this.preorderId,
    this.onlinePriceSnapshot,
    this.totalProductValue,
    this.paymentType,
    this.paymentTypeLabel,
    this.bookingAdvance,
    this.remainingBalance,
    this.giftWrap,
    this.specialSuggestion,
    this.expectedDeliveryDate,
    this.preferredCourierAgent,
  });

  String get cartKey =>
      isPreorder ? (preorderId ?? 'preorder_$productId') : productId;

  double get effectivePayableAmount =>
      isPreorder ? (bookingAdvance ?? price) : (price * quantity);

  factory SalesProduct.fromJson(Map<String, dynamic> json) => SalesProduct(
    productId: json['productId'] ?? '',
    productName: json['productName'] ?? '',
    imageUrl: json['imageUrl']?.toString(),
    quantity: (json['quantity'] ?? 0).toInt(),
    price: (json['price'] ?? 0).toDouble(),
    gstPercentage: json['gstPercentage'] != null ? (json['gstPercentage']).toDouble() : null,
    hsnCode: json['hsnCode']?.toString() ?? json['hsn']?.toString(),
    taxableValue: json['taxableValue'] != null ? (json['taxableValue']).toDouble() : null,
    gstAmount: json['gstAmount'] != null ? (json['gstAmount']).toDouble() : null,
    gstInclusiveAmount: json['gstInclusiveAmount'] != null ? (json['gstInclusiveAmount']).toDouble() : null,
    category: ProductPerformance._parseCategory(json['categories'] ?? json['category']),
    categories: ProductPerformance._parseCategories(json['categories'] ?? json['category']),
    brand: json['brand']?.toString(),
    brandOwner: json['brandOwner']?.toString(),
    unit: json['unit']?.toString(),
    packingSize: json['packingSize']?.toString() ?? json['packing_size']?.toString(),
    isPreorder: json['isPreorder'] == true,
    preorderId: json['preorderId']?.toString(),
    onlinePriceSnapshot: (json['onlinePriceSnapshot'] as num?)?.toDouble(),
    totalProductValue: (json['totalProductValue'] as num?)?.toDouble(),
    paymentType: json['paymentType']?.toString(),
    paymentTypeLabel: json['paymentTypeLabel']?.toString(),
    bookingAdvance: (json['bookingAdvance'] as num?)?.toDouble(),
    remainingBalance: (json['remainingBalance'] as num?)?.toDouble(),
    giftWrap: json['giftWrap'] is bool ? json['giftWrap'] as bool : null,
    specialSuggestion: json['specialSuggestion']?.toString(),
    expectedDeliveryDate: json['expectedDeliveryDate']?.toString(),
    preferredCourierAgent: json['preferredCourierAgent']?.toString(),
  );

  Map<String, dynamic> toJson() => {
    'productId': productId,
    'productName': productName,
    'imageUrl': imageUrl,
    'quantity': quantity,
    'price': price,
    'gstPercentage': gstPercentage,
    'hsnCode': hsnCode,
    'taxableValue': taxableValue,
    'gstAmount': gstAmount,
    'gstInclusiveAmount': gstInclusiveAmount,
    'category': category,
    'categories': categories ?? (category != null ? [category!] : []),
    'brand': brand,
    'brandOwner': brandOwner,
    'unit': unit,
    'packingSize': packingSize,
    if (isPreorder) 'isPreorder': true,
    if (preorderId != null) 'preorderId': preorderId,
    if (onlinePriceSnapshot != null) 'onlinePriceSnapshot': onlinePriceSnapshot,
    if (totalProductValue != null) 'totalProductValue': totalProductValue,
    if (paymentType != null) 'paymentType': paymentType,
    if (paymentTypeLabel != null) 'paymentTypeLabel': paymentTypeLabel,
    if (bookingAdvance != null) 'bookingAdvance': bookingAdvance,
    if (remainingBalance != null) 'remainingBalance': remainingBalance,
    if (giftWrap != null) 'giftWrap': giftWrap,
    if (specialSuggestion != null) 'specialSuggestion': specialSuggestion,
    if (expectedDeliveryDate != null) 'expectedDeliveryDate': expectedDeliveryDate,
    if (preferredCourierAgent != null) 'preferredCourierAgent': preferredCourierAgent,
  };
}

class SalesOrder {
  final String id;
  final String orderNumber;
  final String customerId;
  final String customerName;
  final String customerCompany;
  final List<SalesProduct> products;
  final double totalValue;
  final double? totalTaxableValue;
  final double? totalGstAmount;
  final List<HsnGstSummaryItem>? hsnGstSummary;
  final String paymentStatus; // 'Paid' | 'Pending' | 'Overdue' | 'Refunded'
  final String deliveryStatus; // 'Pending' | 'Shipped' | 'Delivered' | 'Cancelled'
  final String assignedTo;
  final String createdAt;
  final String paymentMethod; // 'Cash' | 'Bank Transfer' | 'Stripe' | 'UPI' | 'Credit Card'
  final String? invoiceDate;
  final String? pickupDate;
  final String? courierAgency;
  final double? courierCharges;
  final double? deliveryFee;
  final String? contactNo;
  final String? referralCode;
  final String? orderType; // 'Online' | 'Shop'
  final String? salesChannel;
  final String? customerEmail;
  final String? customerMobile;
  final String? salesPlatform; // 'webleafyearth' | 'mobleafyearth'
  final CustomerDeliveryAddress? shippingAddress;

  SalesOrder({
    required this.id,
    required this.orderNumber,
    required this.customerId,
    required this.customerName,
    required this.customerCompany,
    required this.products,
    required this.totalValue,
    this.totalTaxableValue,
    this.totalGstAmount,
    this.hsnGstSummary,
    required this.paymentStatus,
    required this.deliveryStatus,
    required this.assignedTo,
    required this.createdAt,
    required this.paymentMethod,
    this.invoiceDate,
    this.pickupDate,
    this.courierAgency,
    this.courierCharges,
    this.deliveryFee,
    this.contactNo,
    this.referralCode,
    this.orderType,
    this.salesChannel,
    this.customerEmail,
    this.customerMobile,
    this.salesPlatform,
    this.shippingAddress,
  });

  factory SalesOrder.fromJson(Map<String, dynamic> json) => SalesOrder(
    id: json['id'] ?? '',
    orderNumber: json['orderNumber'] ?? '',
    customerId: json['customerId'] ?? '',
    customerName: json['customerName'] ?? '',
    customerCompany: json['customerCompany'] ?? '',
    products: json['products'] != null 
      ? (json['products'] as List).map((i) => SalesProduct.fromJson(i)).toList()
      : [],
    totalValue: (json['totalValue'] ?? 0).toDouble(),
    totalTaxableValue: json['totalTaxableValue'] != null ? (json['totalTaxableValue']).toDouble() : null,
    totalGstAmount: json['totalGstAmount'] != null ? (json['totalGstAmount']).toDouble() : null,
    hsnGstSummary: json['hsnGstSummary'] != null
      ? (json['hsnGstSummary'] as List).map((i) => HsnGstSummaryItem.fromJson(i)).toList()
      : (json['gstByHsn'] != null
          ? (json['gstByHsn'] as List).map((i) => HsnGstSummaryItem.fromJson(i)).toList()
          : null),
    paymentStatus: json['paymentStatus'] ?? 'Pending',
    deliveryStatus: json['deliveryStatus'] ?? 'Pending',
    assignedTo: json['assignedTo'] ?? '',
    createdAt: json['createdAt'] ?? '',
    paymentMethod: json['paymentMethod'] ?? 'COD',
    invoiceDate: json['invoiceDate'],
    pickupDate: json['pickupDate'],
    courierAgency: json['courierAgency'],
    courierCharges: json['courierCharges'] != null ? (json['courierCharges']).toDouble() : null,
    deliveryFee: json['deliveryFee'] != null 
      ? (json['deliveryFee']).toDouble() 
      : (json['deliveryCharge'] != null ? (json['deliveryCharge']).toDouble() : null),
    contactNo: json['contactNo'] != null ? sanitizeMobileNumber(json['contactNo']) : null,
    referralCode: json['referralCode'],
    orderType: json['orderType'],
    salesChannel: json['salesChannel'],
    customerEmail: json['customerEmail'],
    customerMobile: json['customerMobile'] != null ? sanitizeMobileNumber(json['customerMobile']) : (json['contactNo'] != null ? sanitizeMobileNumber(json['contactNo']) : null),
    salesPlatform: json['salesPlatform'],
    shippingAddress: json['shippingAddress'] is Map
      ? CustomerDeliveryAddress.fromJson(Map<String, dynamic>.from(json['shippingAddress']))
      : null,
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'orderNumber': orderNumber,
    'customerId': customerId,
    'customerName': customerName,
    'customerCompany': customerCompany,
    'products': products.map((i) => i.toJson()).toList(),
    'totalValue': totalValue,
    'totalTaxableValue': totalTaxableValue,
    'totalGstAmount': totalGstAmount,
    'hsnGstSummary': hsnGstSummary?.map((i) => i.toJson()).toList(),
    'deliveryFee': deliveryFee,
    'paymentStatus': paymentStatus,
    'deliveryStatus': deliveryStatus,
    'assignedTo': assignedTo,
    'createdAt': createdAt,
    'paymentMethod': paymentMethod,
    'invoiceDate': invoiceDate,
    'pickupDate': pickupDate,
    'courierAgency': courierAgency,
    'courierCharges': courierCharges,
    'contactNo': contactNo,
    'referralCode': referralCode,
    'orderType': orderType,
    'salesChannel': salesChannel,
    'customerEmail': customerEmail,
    'customerMobile': customerMobile != null ? sanitizeMobileNumber(customerMobile) : null,
    'salesPlatform': salesPlatform ?? (kIsWeb ? 'webleafyearth' : 'mobleafyearth'),
    'shippingAddress': shippingAddress?.toJson(),
  };
}


// --- PAYOUTS & WALLET ---
class PartnerPayout {
  final String id;
  final String partnerId;
  final String partnerName;
  final String partnerMobile;
  final double amount;
  final String paymentMethod; // 'Cash' | 'Bank Transfer' | 'UPI' | 'Cheque'
  final String payoutDate;
  final String? notes;
  final String? referenceNumber;
  final String status; // 'Draft' | 'Pending Approval' | 'Approved' | 'Processing' | 'Paid' | 'Rejected' | 'Settled'
  final String? approvedBy;
  final String? approvedDate;
  final String? rejectionReason;
  final String? paidDate;

  PartnerPayout({
    required this.id,
    required this.partnerId,
    required this.partnerName,
    required this.partnerMobile,
    required this.amount,
    required this.paymentMethod,
    required this.payoutDate,
    this.notes,
    this.referenceNumber,
    required this.status,
    this.approvedBy,
    this.approvedDate,
    this.rejectionReason,
    this.paidDate,
  });

  factory PartnerPayout.fromJson(Map<String, dynamic> json) => PartnerPayout(
    id: json['id'] ?? '',
    partnerId: json['partnerId'] ?? '',
    partnerName: json['partnerName'] ?? '',
    partnerMobile: json['partnerMobile'] ?? '',
    amount: (json['amount'] ?? 0).toDouble(),
    paymentMethod: json['paymentMethod'] ?? 'UPI',
    payoutDate: json['payoutDate'] ?? '',
    notes: json['notes'],
    referenceNumber: json['referenceNumber'],
    status: json['status'] ?? 'Draft',
    approvedBy: json['approvedBy'],
    approvedDate: json['approvedDate'],
    rejectionReason: json['rejectionReason'],
    paidDate: json['paidDate'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'partnerId': partnerId,
    'partnerName': partnerName,
    'partnerMobile': partnerMobile,
    'amount': amount,
    'paymentMethod': paymentMethod,
    'payoutDate': payoutDate,
    'notes': notes,
    'referenceNumber': referenceNumber,
    'status': status,
    'approvedBy': approvedBy,
    'approvedDate': approvedDate,
    'rejectionReason': rejectionReason,
    'paidDate': paidDate,
  };
}

class Wallet {
  final String id;
  final String partnerId;
  final double totalBalance;
  final double availableBalance;
  final double pendingApprovalAmount;
  final double processingAmount;
  final double paidAmount;

  Wallet({
    required this.id,
    required this.partnerId,
    required this.totalBalance,
    required this.availableBalance,
    required this.pendingApprovalAmount,
    required this.processingAmount,
    required this.paidAmount,
  });

  factory Wallet.fromJson(Map<String, dynamic> json) => Wallet(
    id: json['id'] ?? '',
    partnerId: json['partnerId'] ?? '',
    totalBalance: (json['totalBalance'] ?? 0).toDouble(),
    availableBalance: (json['availableBalance'] ?? 0).toDouble(),
    pendingApprovalAmount: (json['pendingApprovalAmount'] ?? 0).toDouble(),
    processingAmount: (json['processingAmount'] ?? 0).toDouble(),
    paidAmount: (json['paidAmount'] ?? 0).toDouble(),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'partnerId': partnerId,
    'totalBalance': totalBalance,
    'availableBalance': availableBalance,
    'pendingApprovalAmount': pendingApprovalAmount,
    'processingAmount': processingAmount,
    'paidAmount': paidAmount,
  };
}

class WalletLedger {
  final String id;
  final String partnerId;
  final String transactionType; // 'Credit' | 'Debit'
  final double amount;
  final String referenceType; // 'Commission' | 'Payout'
  final String referenceId;
  final String createdDate;

  WalletLedger({
    required this.id,
    required this.partnerId,
    required this.transactionType,
    required this.amount,
    required this.referenceType,
    required this.referenceId,
    required this.createdDate,
  });

  factory WalletLedger.fromJson(Map<String, dynamic> json) => WalletLedger(
    id: json['id'] ?? '',
    partnerId: json['partnerId'] ?? '',
    transactionType: json['transactionType'] ?? 'Credit',
    amount: (json['amount'] ?? 0).toDouble(),
    referenceType: json['referenceType'] ?? 'Commission',
    referenceId: json['referenceId'] ?? '',
    createdDate: json['createdDate'] ?? '',
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'partnerId': partnerId,
    'transactionType': transactionType,
    'amount': amount,
    'referenceType': referenceType,
    'referenceId': referenceId,
    'createdDate': createdDate,
  };
}

class PayoutNotification {
  final String id;
  final String partnerId;
  final String title;
  final String message;
  final String type; // 'info' | 'success' | 'warning' | 'error'
  final String timestamp;
  final bool isRead;

  PayoutNotification({
    required this.id,
    required this.partnerId,
    required this.title,
    required this.message,
    required this.type,
    required this.timestamp,
    required this.isRead,
  });

  factory PayoutNotification.fromJson(Map<String, dynamic> json) => PayoutNotification(
    id: json['id'] ?? '',
    partnerId: json['partnerId'] ?? '',
    title: json['title'] ?? '',
    message: json['message'] ?? '',
    type: json['type'] ?? 'info',
    timestamp: json['timestamp'] ?? '',
    isRead: json['isRead'] ?? false,
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'partnerId': partnerId,
    'title': title,
    'message': message,
    'type': type,
    'timestamp': timestamp,
    'isRead': isRead,
  };
}

// --- SHOPPING COMPONENT EXTENSIONS ---
class ShoppingCartItem {
  final String id;
  final String userId;
  final String productId;
  final int quantity;
  final bool? savedForLater;

  ShoppingCartItem({
    required this.id,
    required this.userId,
    required this.productId,
    required this.quantity,
    this.savedForLater,
  });

  factory ShoppingCartItem.fromJson(Map<String, dynamic> json) => ShoppingCartItem(
    id: json['id'] ?? '',
    userId: json['userId'] ?? '',
    productId: json['productId'] ?? '',
    quantity: (json['quantity'] ?? 1).toInt(),
    savedForLater: json['savedForLater'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'userId': userId,
    'productId': productId,
    'quantity': quantity,
    'savedForLater': savedForLater,
  };
}

class WishlistItem {
  final String id;
  final String userId;
  final String productId;
  final String createdAt;

  WishlistItem({
    required this.id,
    required this.userId,
    required this.productId,
    required this.createdAt,
  });

  factory WishlistItem.fromJson(Map<String, dynamic> json) => WishlistItem(
    id: json['id'] ?? '',
    userId: json['userId'] ?? '',
    productId: json['productId'] ?? '',
    createdAt: json['createdAt'] ?? '',
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'userId': userId,
    'productId': productId,
    'createdAt': createdAt,
  };
}

typedef CustomerAddress = CustomerDeliveryAddress;

class CustomerDeliveryAddress {
  final String id;
  final String userId;
  final String customerId;
  final String name;
  final String mobileNumber;
  final String email;
  final String addressLine;
  final String city;
  final String district;
  final String state;
  final String pincode;
  final bool isDefault;

  CustomerDeliveryAddress({
    required this.id,
    this.userId = '',
    this.customerId = '',
    required this.name,
    required this.mobileNumber,
    this.email = '',
    required this.addressLine,
    required this.city,
    required this.district,
    required this.state,
    required this.pincode,
    required this.isDefault,
  });

  factory CustomerDeliveryAddress.fromJson(Map<String, dynamic> json) => CustomerDeliveryAddress(
    id: json['id'] ?? '',
    userId: json['userId'] ?? json['customerId'] ?? json['mobileNumber'] ?? '',
    customerId: json['customerId'] ?? json['userId'] ?? '',
    name: json['name'] ?? '',
    mobileNumber: json['mobileNumber'] ?? json['userId'] ?? '',
    email: json['email'] ?? '',
    addressLine: json['addressLine'] ?? '',
    city: json['city'] ?? '',
    district: json['district'] ?? '',
    state: json['state'] ?? '',
    pincode: json['pincode'] ?? '',
    isDefault: json['isDefault'] ?? false,
  );

  Map<String, dynamic> toJson() {
    final normalizedMobile = sanitizeMobileNumber(mobileNumber);
    return {
      'id': id,
      'userId': userId.isNotEmpty ? userId : normalizedMobile,
      'customerId': customerId.isNotEmpty ? customerId : userId,
      'name': name,
      'mobileNumber': normalizedMobile,
      'email': email,
      'addressLine': addressLine,
      'city': city,
      'district': district,
      'state': state,
      'pincode': pincode,
      'isDefault': isDefault,
    };
  }
}

class Coupon {
  final String id;
  final String code;
  final String type; // 'percentage' | 'fixed' | 'free_shipping'
  final double value;
  final double? minOrderValue;
  final double? maxDiscount;
  final bool isActive;
  final String expiryDate;
  final String description;

  Coupon({
    required this.id,
    required this.code,
    required this.type,
    required this.value,
    this.minOrderValue,
    this.maxDiscount,
    required this.isActive,
    required this.expiryDate,
    required this.description,
  });

  factory Coupon.fromJson(Map<String, dynamic> json) => Coupon(
    id: json['id'] ?? '',
    code: json['code'] ?? '',
    type: json['type'] ?? 'percentage',
    value: (json['value'] ?? 0).toDouble(),
    minOrderValue: json['minOrderValue'] != null ? (json['minOrderValue']).toDouble() : null,
    maxDiscount: json['maxDiscount'] != null ? (json['maxDiscount']).toDouble() : null,
    isActive: json['isActive'] ?? false,
    expiryDate: json['expiryDate'] ?? '',
    description: json['description'] ?? '',
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'code': code,
    'type': type,
    'value': value,
    'minOrderValue': minOrderValue,
    'maxDiscount': maxDiscount,
    'isActive': isActive,
    'expiryDate': expiryDate,
    'description': description,
  };
}

// --- BRAND CONFIGURATION ---
class BannerConfig {
  final String id;
  final String title;
  final String subtitle;
  final String tag;
  final String? imageUrl;
  final String? bg;

  BannerConfig({
    required this.id,
    required this.title,
    required this.subtitle,
    required this.tag,
    this.imageUrl,
    this.bg,
  });

  factory BannerConfig.fromJson(Map<String, dynamic> json) => BannerConfig(
    id: json['id'] ?? '',
    title: json['title'] ?? '',
    subtitle: json['subtitle'] ?? '',
    tag: json['tag'] ?? '',
    imageUrl: json['imageUrl'],
    bg: json['bg'],
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'subtitle': subtitle,
    'tag': tag,
    'imageUrl': imageUrl,
    'bg': bg,
  };
}

class BrandConfig {
  final String logoType; // 'fruits_flowers' | 'apps_grid' | 'initial' | 'custom_url'
  final String? logoUrl;
  final String imageUrl;
  final String imageType; // 'preset' | 'custom_url' | 'uploaded'
  final String brandName;
  final String brandTagline;
  final String welcomeHeader;
  final String layoutStyle; // 'split' | 'backdrop' | 'compact'
  final int overlayOpacity;
  final List<BannerConfig>? banners;

  BrandConfig({
    required this.logoType,
    this.logoUrl,
    required this.imageUrl,
    required this.imageType,
    required this.brandName,
    required this.brandTagline,
    required this.welcomeHeader,
    required this.layoutStyle,
    required this.overlayOpacity,
    this.banners,
  });

  factory BrandConfig.fromJson(Map<String, dynamic> json) => BrandConfig(
    logoType: json['logoType'] ?? 'fruits_flowers',
    logoUrl: json['logoUrl'],
    imageUrl: json['imageUrl'] ?? '',
    imageType: json['imageType'] ?? 'preset',
    brandName: json['brandName'] ?? 'Fruits n Flowers',
    brandTagline: json['brandTagline'] ?? '',
    welcomeHeader: json['welcomeHeader'] ?? 'Welcome',
    layoutStyle: json['layoutStyle'] ?? 'split',
    overlayOpacity: (json['overlayOpacity'] ?? 45).toInt(),
    banners: json['banners'] != null
      ? (json['banners'] as List).map((b) => BannerConfig.fromJson(b)).toList()
      : [],
  );

  Map<String, dynamic> toJson() => {
    'logoType': logoType,
    'logoUrl': logoUrl,
    'imageUrl': imageUrl,
    'imageType': imageType,
    'brandName': brandName,
    'brandTagline': brandTagline,
    'welcomeHeader': welcomeHeader,
    'layoutStyle': layoutStyle,
    'overlayOpacity': overlayOpacity,
    'banners': banners?.map((b) => b.toJson()).toList(),
  };
}

// --- PAYMENTS & TRANSACTION LOGS ---
class PaymentTransaction {
  final String id;
  final String orderId;
  final double amount;
  final String paymentMethod;
  final String gateway;
  final String paymentGateway;
  final String paymentAggregator;
  final String customerMobile;
  final String customerAddress;
  final String customerName;
  final String customerEmail;
  String status; // 'Initiated' | 'Success' | 'Failed' | 'Cancelled'
  final String transactionReference;
  final String environment;
  String? errorMessage;
  final String createdAt;
  String updatedAt;
  final List<Map<String, dynamic>> statusHistory;
  final List<Map<String, dynamic>> logs;

  PaymentTransaction({
    required this.id,
    required this.orderId,
    required this.amount,
    required this.paymentMethod,
    required this.gateway,
    required this.paymentGateway,
    required this.paymentAggregator,
    required this.customerMobile,
    required this.customerAddress,
    required this.customerName,
    required this.customerEmail,
    required this.status,
    required this.transactionReference,
    required this.environment,
    this.errorMessage,
    required this.createdAt,
    required this.updatedAt,
    required this.statusHistory,
    required this.logs,
  });

  factory PaymentTransaction.fromJson(Map<String, dynamic> json) {
    final gatewayVal = json['paymentGateway'] ?? json['gateway'] ?? json['paymentAggregator'] ?? json['aggregator'] ?? 'Razorpay';
    final mobileVal = json['customerMobile'] ?? json['customerPhone'] ?? json['phone'] ?? json['orderPayload']?['customerMobile'] ?? json['orderPayload']?['shippingAddress']?['mobileNumber'] ?? '';
    final addressVal = json['customerAddress'] ?? json['deliveryAddress'] ?? json['address'] ?? json['orderPayload']?['customerAddress'] ?? '';
    final nameVal = json['customerName'] ?? json['orderPayload']?['customerName'] ?? 'Leafy Shopper';
    final emailVal = json['customerEmail'] ?? json['orderPayload']?['customerEmail'] ?? '';

    return PaymentTransaction(
      id: json['id'] ?? '',
      orderId: json['orderId'] ?? '',
      amount: (json['amount'] ?? 0).toDouble(),
      paymentMethod: json['paymentMethod'] ?? 'Credit Card',
      gateway: gatewayVal,
      paymentGateway: gatewayVal,
      paymentAggregator: gatewayVal,
      customerMobile: sanitizeMobileNumber(mobileVal),
      customerAddress: addressVal.toString(),
      customerName: nameVal.toString(),
      customerEmail: emailVal.toString(),
      status: json['status'] ?? 'Initiated',
      transactionReference: json['transactionReference'] ?? '',
      environment: json['environment'] ?? 'Test',
      errorMessage: json['errorMessage'],
      createdAt: json['createdAt'] ?? '',
      updatedAt: json['updatedAt'] ?? '',
      statusHistory: json['statusHistory'] != null 
        ? List<Map<String, dynamic>>.from(json['statusHistory']) 
        : [],
      logs: json['logs'] != null 
        ? List<Map<String, dynamic>>.from(json['logs']) 
        : [],
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'orderId': orderId,
    'amount': amount,
    'paymentMethod': paymentMethod,
    'gateway': gateway,
    'paymentGateway': paymentGateway,
    'paymentAggregator': paymentAggregator,
    'customerMobile': customerMobile,
    'customerAddress': customerAddress,
    'customerName': customerName,
    'customerEmail': customerEmail,
    'status': status,
    'transactionReference': transactionReference,
    'environment': environment,
    'errorMessage': errorMessage,
    'createdAt': createdAt,
    'updatedAt': updatedAt,
    'statusHistory': statusHistory,
    'logs': logs,
  };
}

class ProductReview {
  final String id;
  final String productId;
  final String userId;
  final String userName;
  final double rating;
  final String comment;
  final String createdAt;

  ProductReview({
    required this.id,
    required this.productId,
    required this.userId,
    required this.userName,
    required this.rating,
    required this.comment,
    required this.createdAt,
  });

  factory ProductReview.fromJson(Map<String, dynamic> json) => ProductReview(
    id: json['id'] ?? '',
    productId: json['productId'] ?? '',
    userId: json['userId'] ?? '',
    userName: json['userName'] ?? '',
    rating: (json['rating'] ?? 5.0).toDouble(),
    comment: json['comment'] ?? '',
    createdAt: json['createdAt'] ?? '',
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'productId': productId,
    'userId': userId,
    'userName': userName,
    'rating': rating,
    'comment': comment,
    'createdAt': createdAt,
  };
}

// --- REFERRAL & PERFORMANCE EXTENSIONS ---
class CommissionTransaction {
  final String id;
  final String partnerId;
  final String commissionType; // e.g. 'Referral Commission'
  final double commissionAmount;
  final String transactionDate;

  CommissionTransaction({
    required this.id,
    required this.partnerId,
    required this.commissionType,
    required this.commissionAmount,
    required this.transactionDate,
  });

  factory CommissionTransaction.fromJson(Map<String, dynamic> json) => CommissionTransaction(
    id: json['id'] ?? '',
    partnerId: json['partnerId'] ?? '',
    commissionType: json['commissionType'] ?? 'Referral Commission',
    commissionAmount: (json['commissionAmount'] ?? 0).toDouble(),
    transactionDate: json['transactionDate'] ?? '',
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'partnerId': partnerId,
    'commissionType': commissionType,
    'commissionAmount': commissionAmount,
    'transactionDate': transactionDate,
  };
}

class PerformanceLevelMaster {
  final String id;
  final String levelName; // 'Bronze' | 'Silver' | 'Gold' | 'Platinum'
  final double minCommission;
  final double commissionPercentage;

  PerformanceLevelMaster({
    required this.id,
    required this.levelName,
    required this.minCommission,
    required this.commissionPercentage,
  });

  factory PerformanceLevelMaster.fromJson(Map<String, dynamic> json) => PerformanceLevelMaster(
    id: json['id'] ?? '',
    levelName: json['levelName'] ?? 'Bronze',
    minCommission: (json['minCommission'] ?? 0).toDouble(),
    commissionPercentage: (json['commissionPercentage'] ?? 0).toDouble(),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'levelName': levelName,
    'minCommission': minCommission,
    'commissionPercentage': commissionPercentage,
  };
}

class PartnerPerformance {
  final String id;
  final String partnerId;
  final String partnerName;
  final double totalSales;
  final double totalCommissions;
  final int leadsReferred;
  final int dealsClosed;

  PartnerPerformance({
    required this.id,
    required this.partnerId,
    required this.partnerName,
    required this.totalSales,
    required this.totalCommissions,
    required this.leadsReferred,
    required this.dealsClosed,
  });

  factory PartnerPerformance.fromJson(Map<String, dynamic> json) => PartnerPerformance(
    id: json['id'] ?? '',
    partnerId: json['partnerId'] ?? '',
    partnerName: json['partnerName'] ?? '',
    totalSales: (json['totalSales'] ?? 0).toDouble(),
    totalCommissions: (json['totalCommissions'] ?? 0).toDouble(),
    leadsReferred: (json['leadsReferred'] ?? 0).toInt(),
    dealsClosed: (json['dealsClosed'] ?? 0).toInt(),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'partnerId': partnerId,
    'partnerName': partnerName,
    'totalSales': totalSales,
    'totalCommissions': totalCommissions,
    'leadsReferred': leadsReferred,
    'dealsClosed': dealsClosed,
  };
}

class SponsorInfo {
  final String id;
  final String name;
  final String status;

  SponsorInfo({
    required this.id,
    required this.name,
    required this.status,
  });

  factory SponsorInfo.fromJson(Map<String, dynamic> json) => SponsorInfo(
    id: (json['id'] ?? json['partnerId'] ?? '').toString(),
    name: (json['name'] ?? json['partnerName'] ?? 'Direct Sponsor').toString(),
    status: (json['status'] ?? 'Active').toString(),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'status': status,
  };
}

class CommissionSummary {
  final double pending;
  final double confirmed;
  final double payable;
  final double paid;

  CommissionSummary({
    required this.pending,
    required this.confirmed,
    required this.payable,
    required this.paid,
  });

  static double _numToDouble(dynamic val) {
    if (val == null) return 0.0;
    if (val is num) return val.toDouble();
    return double.tryParse(val.toString()) ?? 0.0;
  }

  factory CommissionSummary.fromJson(Map<String, dynamic> json) {
    final earned = _numToDouble(json['commissionEarned'] ?? json['earned'] ?? json['confirmed']);
    final pay = _numToDouble(json['commissionPayable'] ?? json['payable']);
    final p = _numToDouble(json['commissionPaid'] ?? json['paid']);
    final pend = _numToDouble(json['pending']);
    final conf = _numToDouble(json['confirmed']);

    final effectivePending = pend > 0 ? pend : (pay > 0 ? pay : earned);
    final effectiveConfirmed = conf > 0 ? conf : (earned > 0 ? earned : effectivePending);
    final effectivePayable = pay > 0 ? pay : (pend > 0 ? pend : earned);

    return CommissionSummary(
      pending: effectivePending,
      confirmed: effectiveConfirmed,
      payable: effectivePayable,
      paid: p,
    );
  }

  Map<String, dynamic> toJson() => {
    'pending': pending,
    'confirmed': confirmed,
    'payable': payable,
    'paid': paid,
  };
}

class CommissionHistoryItem {
  final String id;
  final String orderId;
  final String orderNumber;
  final int level; // 1 to 5
  final double commissionBaseAmount;
  final double commissionRate;
  final double commissionAmount;
  final String status; // 'PENDING' | 'CONFIRMED' | 'PAYABLE' | 'PAID' | 'REVERSED'
  final String createdAt;

  CommissionHistoryItem({
    required this.id,
    required this.orderId,
    required this.orderNumber,
    required this.level,
    required this.commissionBaseAmount,
    required this.commissionRate,
    required this.commissionAmount,
    required this.status,
    required this.createdAt,
  });

  static double _numToDouble(dynamic val) {
    if (val == null) return 0.0;
    if (val is num) return val.toDouble();
    return double.tryParse(val.toString()) ?? 0.0;
  }

  static int _numToInt(dynamic val, [int fallback = 1]) {
    if (val == null) return fallback;
    if (val is num) return val.toInt();
    return int.tryParse(val.toString()) ?? fallback;
  }

  factory CommissionHistoryItem.fromJson(Map<String, dynamic> json) => CommissionHistoryItem(
    id: (json['id'] ?? json['_id'] ?? json['transactionId'] ?? '').toString(),
    orderId: (json['orderId'] ?? '').toString(),
    orderNumber: (json['orderNumber'] ?? json['orderId'] ?? '').toString(),
    level: _numToInt(json['level'] ?? json['referralLevel'], 1),
    commissionBaseAmount: _numToDouble(json['commissionBaseAmount'] ?? json['commissionBase'] ?? json['baseAmount']),
    commissionRate: _numToDouble(json['commissionRate'] ?? json['rate']),
    commissionAmount: _numToDouble(json['commissionAmount'] ?? json['amount']),
    status: (json['status'] ?? 'PENDING').toString().toUpperCase(),
    createdAt: (json['createdAt'] ?? json['date'] ?? json['transactionDate'] ?? '').toString(),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'orderId': orderId,
    'orderNumber': orderNumber,
    'level': level,
    'commissionBaseAmount': commissionBaseAmount,
    'commissionRate': commissionRate,
    'commissionAmount': commissionAmount,
    'status': status,
    'createdAt': createdAt,
  };
}

class ReferralInfo {
  final String referralCode;
  final String referralLink;
  final String partnerStatus;
  final String partnerLevel;
  final int referralCount;
  final int qualifiedCount;
  final SponsorInfo? sponsor;
  final CommissionSummary commissionSummary;

  ReferralInfo({
    required this.referralCode,
    required this.referralLink,
    required this.partnerStatus,
    required this.partnerLevel,
    required this.referralCount,
    required this.qualifiedCount,
    this.sponsor,
    required this.commissionSummary,
  });

  factory ReferralInfo.fromJson(Map<String, dynamic> json) {
    final partner = json['partner'] as Map<String, dynamic>? ?? json;
    final sponsorJson = json['sponsor'] as Map<String, dynamic>?;
    final summaryJson = json['commissionSummary'] as Map<String, dynamic>? ?? json['earnings'] as Map<String, dynamic>? ?? json;

    final code = (partner['referralCode'] ?? partner['referralcode'] ?? partner['id'] ?? '').toString();
    final link = (partner['referralLink'] ?? 'https://www.leafymart.com/ref/$code').toString();

    return ReferralInfo(
      referralCode: code,
      referralLink: link,
      partnerStatus: (partner['status'] ?? partner['partnerStatus'] ?? 'Active').toString(),
      partnerLevel: (partner['level'] ?? partner['partnerLevel'] ?? partner['partnerLevelName'] ?? partner['tier'] ?? 'Bronze').toString(),
      referralCount: (json['referralCount'] ?? json['totalReferrals'] ?? (json['referrals'] is List ? (json['referrals'] as List).length : 0)).toInt(),
      qualifiedCount: (json['qualifiedCount'] ?? 0).toInt(),
      sponsor: sponsorJson != null ? SponsorInfo.fromJson(sponsorJson) : null,
      commissionSummary: CommissionSummary.fromJson(summaryJson),
    );
  }

  Map<String, dynamic> toJson() => {
    'referralCode': referralCode,
    'referralLink': referralLink,
    'partnerStatus': partnerStatus,
    'partnerLevel': partnerLevel,
    'referralCount': referralCount,
    'qualifiedCount': qualifiedCount,
    'sponsor': sponsor?.toJson(),
    'commissionSummary': commissionSummary.toJson(),
  };
}

// --- CATEGORY, BRAND, & BRAND OWNER MODELS ---
class ProductCategory {
  final String id;
  final String name;
  final String? description;
  final String status;
  final String? imageId;
  final String? imageUrl;
  /// Firestore `product_categories.homepagesortorder` (lower = shown first on homepage).
  final int? homepageSortOrder;

  ProductCategory({
    required this.id,
    required this.name,
    this.description,
    this.status = 'Active',
    this.imageId,
    this.imageUrl,
    this.homepageSortOrder,
  });

  factory ProductCategory.fromJson(Map<String, dynamic> json) => ProductCategory(
    id: json['id']?.toString() ?? json['_id']?.toString() ?? '',
    name: json['name']?.toString() ?? json['category_name']?.toString() ?? json['category']?.toString() ?? '',
    description: json['description']?.toString(),
    status: json['status']?.toString() ?? 'Active',
    imageId: json['imageId']?.toString() ?? json['imageRef']?.toString() ?? json['documentId']?.toString(),
    imageUrl: json['imageUrl']?.toString() != null 
        ? EnvConfig.normalizeUrl(json['imageUrl'].toString()) 
        : (json['image']?.toString() != null ? EnvConfig.normalizeUrl(json['image'].toString()) : null),
    homepageSortOrder: json['homepagesortorder'] is num
        ? (json['homepagesortorder'] as num).toInt()
        : int.tryParse(json['homepagesortorder']?.toString() ?? ''),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'description': description,
    'status': status,
    'imageId': imageId,
    'imageUrl': imageUrl,
    if (homepageSortOrder != null) 'homepagesortorder': homepageSortOrder,
  };
}

class ProductBrand {
  final String id;
  final String name;
  final String? brandOwnerId;
  final String? description;
  final String status;
  final String? imageId;
  final String? imageUrl;

  ProductBrand({
    required this.id,
    required this.name,
    this.brandOwnerId,
    this.description,
    this.status = 'Active',
    this.imageId,
    this.imageUrl,
  });

  factory ProductBrand.fromJson(Map<String, dynamic> json) => ProductBrand(
    id: json['id']?.toString() ?? json['_id']?.toString() ?? '',
    name: json['name']?.toString() ?? json['brand_name']?.toString() ?? json['brand']?.toString() ?? '',
    brandOwnerId: json['brandOwnerId']?.toString() ?? json['brand_owner_id']?.toString(),
    description: json['description']?.toString(),
    status: json['status']?.toString() ?? 'Active',
    imageId: json['imageId']?.toString() ?? json['imageRef']?.toString() ?? json['documentId']?.toString(),
    imageUrl: json['imageUrl']?.toString() != null 
        ? EnvConfig.normalizeUrl(json['imageUrl'].toString()) 
        : (json['image']?.toString() != null ? EnvConfig.normalizeUrl(json['image'].toString()) : null),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'brandOwnerId': brandOwnerId,
    'description': description,
    'status': status,
    'imageId': imageId,
    'imageUrl': imageUrl,
  };
}

class ProductBrandOwner {
  final String id;
  final String name;
  final String? company;
  final String status;
  final String? imageId;
  final String? imageUrl;

  ProductBrandOwner({
    required this.id,
    required this.name,
    this.company,
    this.status = 'Active',
    this.imageId,
    this.imageUrl,
  });

  factory ProductBrandOwner.fromJson(Map<String, dynamic> json) => ProductBrandOwner(
    id: json['id']?.toString() ?? json['_id']?.toString() ?? '',
    name: json['name']?.toString() ?? json['owner_name']?.toString() ?? json['brandOwner']?.toString() ?? '',
    company: json['company']?.toString(),
    status: json['status']?.toString() ?? 'Active',
    imageId: json['imageId']?.toString() ?? json['imageRef']?.toString() ?? json['documentId']?.toString(),
    imageUrl: json['imageUrl']?.toString() != null 
        ? EnvConfig.normalizeUrl(json['imageUrl'].toString()) 
        : (json['image']?.toString() != null ? EnvConfig.normalizeUrl(json['image'].toString()) : null),
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'company': company,
    'status': status,
    'imageId': imageId,
    'imageUrl': imageUrl,
  };
}

class DeliveryChargeResult {
  final bool success;
  final String pincode;
  final bool ruleFound;
  final double deliveryCharge;
  final String? errorMessage;

  const DeliveryChargeResult({
    required this.success,
    required this.pincode,
    required this.ruleFound,
    required this.deliveryCharge,
    this.errorMessage,
  });

  factory DeliveryChargeResult.fromJson(Map<String, dynamic> json) {
    return DeliveryChargeResult(
      success: json['success'] == true,
      pincode: (json['pincode'] ?? '').toString(),
      ruleFound: json['ruleFound'] == true,
      deliveryCharge: (json['deliveryCharge'] as num?)?.toDouble() ?? 0.0,
      errorMessage: json['error']?.toString(),
    );
  }
}



