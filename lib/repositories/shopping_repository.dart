import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/foundation.dart';
import 'package:firebase_auth/firebase_auth.dart' as firebase_auth;
import '../core/config/env_config.dart';
import '../core/errors/app_errors.dart';
import '../core/network/api_client.dart';
import '../models/models.dart';

class ShoppingRepository {
  final ApiClient _apiClient = ApiClient();
  final FirebaseFirestore? firestore;
  String? lastLeadSaveError;
  String? lastLeadDeleteError;
  bool lastLeadDeleteBlockedBySales = false;

  ShoppingRepository({this.firestore});

  /// Strictly restricts Lead Pipeline listing across all platforms (Web, Android, iOS):
  /// only leads whose `referralmobileno` matches the logged-in user's normalized mobile number are returned.
  static List<Lead> filterLeadsForCurrentUser(
    List<Lead> leads,
    CustomerPerformance? currentUser, {
    String? authPhoneNumber,
  }) {
    final rawUserMobile = [
      authPhoneNumber ?? '',
      currentUser?.mobileNumberpluscode ?? '',
      currentUser?.mobileNumber ?? '',
    ].firstWhere((v) => v.trim().isNotEmpty, orElse: () => '');

    final normalizedUserMobile = sanitizeMobileNumber(rawUserMobile);
    if (normalizedUserMobile.isEmpty) return const [];

    return leads.where((lead) {
      final rawReferralMobile = (lead.referralmobileno ?? '').trim();
      if (rawReferralMobile.isEmpty) return false;
      return sanitizeMobileNumber(rawReferralMobile) == normalizedUserMobile;
    }).toList();
  }

  // Local sync cache for Cart & Wishlist
  final List<SalesProduct> _cartItems = [];
  final List<String> _wishlistProductIds = [];

  /// Strict case-sensitive Boolean check for `ProductActive == true`.
  /// Excludes `false`, `null`, missing field, `"true"` (String), `1` (int), and any non-Boolean value.
  static bool isProductActive(Map<String, dynamic> data) =>
      data['ProductActive'] is bool && data['ProductActive'] == true;

  // Fetch active products directly from Firestore first (fast, leverages Firestore cache) with Server API fallback
  Future<List<ProductPerformance>> getProducts() async {
    try {
      if (firestore != null) {
        debugPrint('[ShoppingRepository] Fetching active products directly from Firestore...');
        final snapshot = await firestore!
            .collection('products')
            .where('ProductActive', isEqualTo: true)
            .get()
            .timeout(const Duration(seconds: 5));
        final list = <ProductPerformance>[];
        for (final doc in snapshot.docs) {
          try {
            final data = Map<String, dynamic>.from(doc.data());
            if (!isProductActive(data)) continue;
            data['id'] = doc.id;
            list.add(ProductPerformance.fromJson(data));
          } catch (docErr) {
            debugPrint('[ShoppingRepository] Error parsing Firestore doc ${doc.id}: $docErr');
          }
        }
        return list;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore products fetch error, falling back to Server API: $e');
    }

    // Fallback to Server API
    try {
      debugPrint('[ShoppingRepository] Falling back to Server API for products...');
      final response = await _apiClient.get('/api/products');
      if (response != null && response is List) {
        final list = <ProductPerformance>[];
        for (final item in response) {
          try {
            final map = item is Map<String, dynamic>
                ? item
                : (item is Map ? Map<String, dynamic>.from(item) : null);
            if (map == null || !isProductActive(map)) continue;
            list.add(ProductPerformance.fromJson(map));
          } catch (itemErr) {
            debugPrint('[ShoppingRepository] Error parsing API product item: $itemErr');
          }
        }
        return list;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Server API fetch error for products: $e');
    }
    return [];
  }

  // Fetch active product by ID
  Future<ProductPerformance?> getProductById(String id) async {
    try {
      if (firestore != null) {
        final doc = await firestore!
            .collection('products')
            .doc(id)
            .get()
            .timeout(const Duration(seconds: 5));
        if (!doc.exists) return null;
        final data = Map<String, dynamic>.from(doc.data()!);
        if (!isProductActive(data)) return null;
        data['id'] = doc.id;
        return ProductPerformance.fromJson(data);
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore fetch error for ID $id: $e');
    }

    final products = await getProducts();
    try {
      return products.firstWhere((p) => p.id == id);
    } catch (_) {
      return null;
    }
  }

  // Fetch Product Story Video from Server API with Firestore fallback probe
  Future<Map<String, dynamic>?> getProductStoryVideo(String productId) async {
    try {
      debugPrint('[ShoppingRepository] Fetching product story video from Server API for product $productId...');
      final response = await _apiClient.get('/api/products/$productId/story');
      if (response != null && response is Map) {
        final map = Map<String, dynamic>.from(response);
        if (map['videoUrl'] != null && map['videoUrl'].toString().isNotEmpty) {
          return map;
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Server API error for product story video: $e');
    }

    // Direct Firestore probe fallback if server endpoint unreachable
    try {
      if (firestore != null) {
        final doc = await firestore!.collection('products').doc(productId).get().timeout(const Duration(seconds: 4));
        if (doc.exists) {
          final data = doc.data() ?? {};
          final videoUrl = data['productStoryUrl'] ??
              data['productStoryVideoUrl'] ??
              data['linkedInVideoUrl'] ??
              data['storyVideoUrl'] ??
              data['productStory'] ??
              data['videoUrl'] ??
              (data['videos'] is List && (data['videos'] as List).isNotEmpty ? data['videos'][0] : null);
          if (videoUrl != null && videoUrl.toString().isNotEmpty) {
            return {
              'productId': productId,
              'title': data['name'] ?? 'Product Story',
              'videoUrl': videoUrl.toString(),
              'hasStory': true,
            };
          }
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore fallback error for story video: $e');
    }
    return null;
  }

  // Category Data Retrieval: Direct Firestore first (fast, cached) with Server API fallback
  Future<List<ProductCategory>> getCategoryModels() async {
    try {
      if (firestore != null) {
        final snapshot = await firestore!
            .collection('product_categories')
            .get()
            .timeout(const Duration(seconds: 5));
        if (snapshot.docs.isNotEmpty) {
          return snapshot.docs.map((doc) => ProductCategory.fromJson({...doc.data(), 'id': doc.id})).toList();
        }

        final legacySnapshot = await firestore!
            .collection('categories')
            .get()
            .timeout(const Duration(seconds: 5));
        if (legacySnapshot.docs.isNotEmpty) {
          return legacySnapshot.docs.map((doc) => ProductCategory(id: doc.id, name: doc.id)).toList();
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore categories fetch error, falling back to API: $e');
    }

    // Fallback 1: Server-Side API
    try {
      final response = await _apiClient.get('/api/categories');
      if (response != null && response is List && response.isNotEmpty) {
        final list = response.map((item) {
          if (item is Map<String, dynamic>) {
            return ProductCategory.fromJson(item);
          } else if (item is Map) {
            return ProductCategory.fromJson(Map<String, dynamic>.from(item));
          } else {
            return ProductCategory(id: item.toString(), name: item.toString());
          }
        }).where((cat) => cat.name.trim().isNotEmpty).toList();
        if (list.isNotEmpty) return list;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching categories from API fallback: $e');
    }

    // Fallback 2: Derive categories from products database catalog
    try {
      final products = await getProducts();
      final categorySet = <String>{};
      for (final p in products) {
        if (p.categories != null && p.categories!.isNotEmpty) {
          for (final cat in p.categories!) {
            if (cat.trim().isNotEmpty) categorySet.add(cat.trim());
          }
        } else if (p.category != null && p.category!.trim().isNotEmpty) {
          for (final cat in p.category!.split(',')) {
            if (cat.trim().isNotEmpty) categorySet.add(cat.trim());
          }
        }
      }
      if (categorySet.isNotEmpty) {
        return categorySet.map((cat) => ProductCategory(id: cat, name: cat, description: '$cat products')).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error deriving categories from products fallback: $e');
    }

    // Fallback 3: Standard default master categories
    return [
      ProductCategory(id: 'cat_fruits', name: 'Fruits', description: 'Fresh Farm Fruits'),
      ProductCategory(id: 'cat_vegetables', name: 'Vegetables', description: 'Organic Vegetables'),
      ProductCategory(id: 'cat_dairy', name: 'Dairy', description: 'Farm Fresh Milk & Dairy'),
      ProductCategory(id: 'cat_grains', name: 'Grains', description: 'Quality Grains & Rice'),
      ProductCategory(id: 'cat_beverages', name: 'Beverages', description: 'Refreshing Drinks'),
      ProductCategory(id: 'cat_snacks', name: 'Snacks', description: 'Tasty Treats & Sweets'),
    ];
  }

  // Legacy/Helper String list for categories UI
  Future<List<String>> getCategories() async {
    final models = await getCategoryModels();
    if (models.isNotEmpty) {
      return models.map((m) => m.name).where((name) => name.isNotEmpty).toList();
    }
    return ['All', 'Fruits', 'Vegetables', 'Dairy', 'Grains', 'Beverages', 'Snacks'];
  }

  // Authoritative Brand Data Retrieval from Server-Side API
  Future<List<ProductBrand>> getBrandModels() async {
    try {
      final response = await _apiClient.get('/api/brands');
      if (response != null && response is List && response.isNotEmpty) {
        final list = response.map((item) {
          if (item is Map<String, dynamic>) {
            return ProductBrand.fromJson(item);
          } else if (item is Map) {
            return ProductBrand.fromJson(Map<String, dynamic>.from(item));
          } else {
            return ProductBrand(id: item.toString(), name: item.toString());
          }
        }).where((b) => b.name.trim().isNotEmpty).toList();
        if (list.isNotEmpty) return list;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching brands from API: $e');
    }

    try {
      if (firestore != null) {
        final snapshot = await firestore!
            .collection('product_brands')
            .get()
            .timeout(const Duration(seconds: 5));
        if (snapshot.docs.isNotEmpty) {
          return snapshot.docs.map((doc) => ProductBrand.fromJson({...doc.data(), 'id': doc.id})).toList();
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching brands from Firestore fallback: $e');
    }

    try {
      final products = await getProducts();
      final brandSet = <String>{};
      for (final p in products) {
        if (p.brand != null && p.brand!.trim().isNotEmpty) {
          brandSet.add(p.brand!.trim());
        }
      }
      if (brandSet.isNotEmpty) {
        return brandSet.map((b) => ProductBrand(id: b, name: b)).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error deriving brands from products fallback: $e');
    }

    return [
      ProductBrand(id: 'brand_leafy', name: 'Leafy Organic'),
      ProductBrand(id: 'brand_vamjo', name: 'Vamjo Farm'),
    ];
  }

  // Authoritative Brand Owner Data Retrieval from Server-Side API
  Future<List<ProductBrandOwner>> getBrandOwnerModels() async {
    try {
      final response = await _apiClient.get('/api/brand-owners');
      if (response != null && response is List && response.isNotEmpty) {
        final list = response.map((item) {
          if (item is Map<String, dynamic>) {
            return ProductBrandOwner.fromJson(item);
          } else if (item is Map) {
            return ProductBrandOwner.fromJson(Map<String, dynamic>.from(item));
          } else {
            return ProductBrandOwner(id: item.toString(), name: item.toString());
          }
        }).where((o) => o.name.trim().isNotEmpty).toList();
        if (list.isNotEmpty) return list;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching brand owners from API: $e');
    }

    try {
      if (firestore != null) {
        final snapshot = await firestore!
            .collection('product_brand_owners')
            .get()
            .timeout(const Duration(seconds: 5));
        if (snapshot.docs.isNotEmpty) {
          return snapshot.docs.map((doc) => ProductBrandOwner.fromJson({...doc.data(), 'id': doc.id})).toList();
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching brand owners from Firestore fallback: $e');
    }

    try {
      final products = await getProducts();
      final ownerSet = <String>{};
      for (final p in products) {
        if (p.brandOwner != null && p.brandOwner!.trim().isNotEmpty) {
          ownerSet.add(p.brandOwner!.trim());
        }
      }
      if (ownerSet.isNotEmpty) {
        return ownerSet.map((o) => ProductBrandOwner(id: o, name: o, company: o)).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error deriving brand owners from products fallback: $e');
    }

    return [
      ProductBrandOwner(id: 'owner_violeafy', name: 'Violeafy Group', company: 'Violeafy Pvt Ltd'),
    ];
  }

  // Picture / Image Retrieval from Firebase Firestore
  Future<String?> getFirestoreImageUrl(String collection, String docIdOrRef) async {
    if (firestore == null || docIdOrRef.trim().isEmpty) return null;
    try {
      final doc = await firestore!
          .collection(collection)
          .doc(docIdOrRef.trim())
          .get()
          .timeout(const Duration(seconds: 5));
      if (doc.exists && doc.data() != null) {
        final data = doc.data()!;
        final url = data['imageUrl'] ?? data['image'] ?? data['picture'] ?? data['photoUrl'] ?? data['url'];
        if (url != null) return EnvConfig.normalizeUrl(url.toString());
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching image from Firestore collection ($collection/$docIdOrRef): $e');
    }
    return null;
  }


  // Fetch dynamic home banners from Server API with Firestore fallback
  Future<List<Map<String, String>>> getBanners() async {
    try {
      final response = await _apiClient.get('/api/banners');
      if (response != null && response is List && response.isNotEmpty) {
        return response.map((item) {
          final Map<String, dynamic> map = item is Map<String, dynamic> ? item : Map<String, dynamic>.from(item as Map);
          return {
            'title': (map['name'] ?? map['title'] ?? 'Leafy Special Offer').toString(),
            'subtitle': (map['description'] ?? map['subtitle'] ?? 'Fresh Farm Discounts').toString(),
            'image': EnvConfig.normalizeUrl((map['imageUrl'] ?? map['image'] ?? '').toString()),
            'code': (map['code'] ?? map['couponCode'] ?? 'LEAFY10').toString(),
          };
        }).toList();
      }

      final fallbackResponse = await _apiClient.get('/api/data/campaigns');
      if (fallbackResponse != null && fallbackResponse is List && fallbackResponse.isNotEmpty) {
        return fallbackResponse.map((item) {
          final Map<String, dynamic> map = item is Map<String, dynamic> ? item : Map<String, dynamic>.from(item as Map);
          return {
            'title': (map['name'] ?? map['title'] ?? 'Leafy Special Offer').toString(),
            'subtitle': (map['description'] ?? map['subtitle'] ?? 'Fresh Farm Discounts').toString(),
            'image': EnvConfig.normalizeUrl((map['imageUrl'] ?? map['image'] ?? 'https://images.unsplash.com/photo-1553279768-865429fa0078?q=80&w=800&auto=format&fit=crop').toString()),
            'code': (map['code'] ?? map['couponCode'] ?? 'LEAFY10').toString(),
          };
        }).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching banners from API: $e');
    }

    try {
      if (firestore != null) {
        final snapshot = await firestore!
            .collection('campaigns')
            .get()
            .timeout(const Duration(seconds: 5));
        if (snapshot.docs.isNotEmpty) {
          return snapshot.docs.map((doc) {
            final map = doc.data();
            return {
              'title': (map['name'] ?? map['title'] ?? 'Leafy Special Offer').toString(),
              'subtitle': (map['description'] ?? map['subtitle'] ?? 'Fresh Farm Discounts').toString(),
              'image': EnvConfig.normalizeUrl((map['imageUrl'] ?? map['image'] ?? '').toString()),
              'code': (map['code'] ?? map['couponCode'] ?? '').toString(),
            };
          }).toList();
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore fallback error fetching banners: $e');
    }
    return [];
  }

  // Fetch active, currently redeemable coupons via Server API
  Future<List<Coupon>> getCoupons() async {
    try {
      final response = await _apiClient.get('/api/data/coupons');
      if (response != null && response is List && response.isNotEmpty) {
        return response.map((item) => Coupon.fromJson(item)).where((coupon) => coupon.isActive).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching coupons from API: $e');
    }

    try {
      if (firestore != null) {
        final snapshot = await firestore!
            .collection('coupons')
            .get()
            .timeout(const Duration(seconds: 5));
        if (snapshot.docs.isNotEmpty) {
          return snapshot.docs.map((doc) {
            final data = doc.data();
            data['id'] = doc.id;
            return Coupon.fromJson(data);
          }).where((coupon) => coupon.isActive).toList();
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore fallback error fetching coupons: $e');
    }
    return [];
  }

  // Cart Management
  List<SalesProduct> getCartItems() {
    final regular = _cartItems.where((i) => !i.isPreorder).toList();
    final preorders = _cartItems.where((i) => i.isPreorder).toList();
    return List.unmodifiable([...regular, ...preorders]);
  }

  void _sortCartRegularFirst() {
    final regular = _cartItems.where((i) => !i.isPreorder).toList();
    final preorders = _cartItems.where((i) => i.isPreorder).toList();
    _cartItems
      ..clear()
      ..addAll(regular)
      ..addAll(preorders);
  }

  void addToCart(ProductPerformance product, {int quantity = 1}) {
    if (product.preorderactive == true) {
      throw StateError(
        'Pre-order products cannot be added as regular cart items. Please use Pre-Order Booking.',
      );
    }
    final index = _cartItems.indexWhere(
      (item) => !item.isPreorder && item.productId == product.id,
    );
    if (index >= 0) {
      final existing = _cartItems[index];
      _cartItems[index] = SalesProduct(
        productId: existing.productId,
        productName: existing.productName,
        imageUrl: existing.imageUrl,
        quantity: existing.quantity + quantity,
        price: existing.price,
        gstPercentage: existing.gstPercentage,
        hsnCode: existing.hsnCode,
        category: existing.category,
        categories: existing.categories,
        brand: existing.brand,
        brandOwner: existing.brandOwner ?? product.brandOwner,
        unit: (existing.unit != null && existing.unit!.isNotEmpty) ? existing.unit : product.unit,
        packingSize: (existing.packingSize != null && existing.packingSize!.isNotEmpty) ? existing.packingSize : product.packingSize,
      );
    } else {
      _cartItems.add(SalesProduct(
        productId: product.id,
        productName: product.name,
        imageUrl: product.imageUrl ?? (product.images != null && product.images!.isNotEmpty ? product.images!.first : null),
        quantity: quantity,
        price: product.offerPrice ?? product.onlinePrice,
        gstPercentage: product.gstPercentage,
        hsnCode: product.hsnCode,
        category: product.category,
        categories: product.categories,
        brand: product.brand,
        brandOwner: product.brandOwner,
        unit: product.unit,
        packingSize: product.packingSize,
      ));
    }
    _sortCartRegularFirst();
    _syncCartToBackend();
  }

  void addPreorderToCart(SalesProduct preorderItem) {
    final normalized = SalesProduct(
      productId: preorderItem.productId,
      productName: preorderItem.productName,
      imageUrl: preorderItem.imageUrl,
      quantity: preorderItem.quantity,
      price: preorderItem.bookingAdvance ?? preorderItem.price,
      gstPercentage: preorderItem.gstPercentage,
      hsnCode: preorderItem.hsnCode,
      category: preorderItem.category,
      categories: preorderItem.categories,
      brand: preorderItem.brand,
      brandOwner: preorderItem.brandOwner,
      unit: preorderItem.unit,
      packingSize: preorderItem.packingSize,
      isPreorder: true,
      preorderId: preorderItem.preorderId,
      onlinePriceSnapshot: preorderItem.onlinePriceSnapshot,
      totalProductValue: preorderItem.totalProductValue,
      paymentType: preorderItem.paymentType,
      paymentTypeLabel: preorderItem.paymentTypeLabel,
      bookingAdvance: preorderItem.bookingAdvance ?? preorderItem.price,
      remainingBalance: preorderItem.remainingBalance ?? 0.0,
      giftWrap: preorderItem.giftWrap ?? false,
      specialSuggestion: preorderItem.specialSuggestion ?? '',
      expectedDeliveryDate: preorderItem.expectedDeliveryDate,
      preferredCourierAgent: preorderItem.preferredCourierAgent,
    );

    final index = _cartItems.indexWhere(
      (item) =>
          item.isPreorder &&
          (item.productId == normalized.productId || item.cartKey == normalized.cartKey),
    );
    if (index >= 0) {
      _cartItems[index] = normalized;
    } else {
      _cartItems.add(normalized);
    }
    _sortCartRegularFirst();
    _syncCartToBackend();
  }

  void addInvoiceItemsToCart(List<Map<String, dynamic>> items) {
    for (final item in items) {
      final productId = item['productId']?.toString() ?? '';
      if (productId.isEmpty) continue;
      final quantity = (item['quantity'] as num?)?.toInt() ?? 1;
      final index = _cartItems.indexWhere((cartItem) => cartItem.productId == productId);
      final product = SalesProduct(
        productId: productId,
        productName: item['itemDetails']?.toString() ?? '',
        imageUrl: item['imageUrl']?.toString(),
        quantity: quantity,
        price: (item['rate'] as num?)?.toDouble() ?? 0,
        gstPercentage: (item['gstRate'] as num?)?.toDouble(),
        hsnCode: item['hsnCode']?.toString(),
        brandOwner: item['brandOwner']?.toString(),
        unit: item['unit']?.toString(),
        packingSize: item['packingSize']?.toString() ?? item['packing_size']?.toString(),
      );
      if (index >= 0) {
        final existing = _cartItems[index];
        _cartItems[index] = SalesProduct(
          productId: existing.productId,
          productName: existing.productName,
          imageUrl: existing.imageUrl,
          quantity: existing.quantity + quantity,
          price: existing.price,
          gstPercentage: existing.gstPercentage,
          hsnCode: existing.hsnCode ?? product.hsnCode,
          brandOwner: existing.brandOwner ?? product.brandOwner,
          unit: existing.unit ?? product.unit,
          packingSize: existing.packingSize ?? product.packingSize,
        );
      } else {
        _cartItems.add(product);
      }
    }
    _syncCartToBackend();
  }

  void removeFromCart(String productOrCartKey) {
    _cartItems.removeWhere(
      (item) =>
          item.cartKey == productOrCartKey ||
          item.productId == productOrCartKey ||
          (item.isPreorder && item.preorderId == productOrCartKey),
    );
    _syncCartToBackend();
  }

  void updateQuantity(String productId, int newQuantity) {
    if (newQuantity <= 0) {
      removeFromCart(productId);
      return;
    }
    final index = _cartItems.indexWhere(
      (item) =>
          item.cartKey == productId ||
          item.productId == productId ||
          (item.isPreorder && item.preorderId == productId),
    );
    if (index >= 0) {
      final item = _cartItems[index];
      if (item.isPreorder) {
        final oldQty = item.quantity > 0 ? item.quantity : 1;
        final unitOnlinePrice = item.onlinePriceSnapshot ??
            (item.totalProductValue != null
                ? item.totalProductValue! / oldQty
                : item.price);
        final newTotalProductValue =
            double.parse((unitOnlinePrice * newQuantity).toStringAsFixed(2));
        final isFullPayment = (item.paymentType ?? '').toLowerCase() == 'full' ||
            (item.paymentTypeLabel ?? '').toLowerCase().contains('full') ||
            ((item.remainingBalance ?? 0.0) <= 0.001);

        double newBookingAdvance;
        double newRemainingBalance;
        if (isFullPayment) {
          newBookingAdvance = newTotalProductValue;
          newRemainingBalance = 0.0;
        } else {
          final perUnitAdvance = (item.bookingAdvance ?? item.price) / oldQty;
          final scaledAdvance =
              double.parse((perUnitAdvance * newQuantity).toStringAsFixed(2));
          final minAdvance =
              double.parse((newTotalProductValue * 0.10).toStringAsFixed(2));
          newBookingAdvance =
              scaledAdvance.clamp(minAdvance, newTotalProductValue);
          newRemainingBalance = double.parse(
            (newTotalProductValue - newBookingAdvance)
                .clamp(0.0, newTotalProductValue)
                .toStringAsFixed(2),
          );
        }

        _cartItems[index] = SalesProduct(
          productId: item.productId,
          productName: item.productName,
          imageUrl: item.imageUrl,
          quantity: newQuantity,
          price: newBookingAdvance,
          gstPercentage: item.gstPercentage,
          hsnCode: item.hsnCode,
          category: item.category,
          categories: item.categories,
          brand: item.brand,
          brandOwner: item.brandOwner,
          unit: item.unit,
          packingSize: item.packingSize,
          isPreorder: true,
          preorderId: item.preorderId,
          onlinePriceSnapshot: unitOnlinePrice,
          totalProductValue: newTotalProductValue,
          paymentType: item.paymentType,
          paymentTypeLabel: item.paymentTypeLabel,
          bookingAdvance: newBookingAdvance,
          remainingBalance: newRemainingBalance,
          giftWrap: item.giftWrap,
          specialSuggestion: item.specialSuggestion,
          expectedDeliveryDate: item.expectedDeliveryDate,
          preferredCourierAgent: item.preferredCourierAgent,
        );
      } else {
        _cartItems[index] = SalesProduct(
          productId: item.productId,
          productName: item.productName,
          imageUrl: item.imageUrl,
          quantity: newQuantity,
          price: item.price,
          gstPercentage: item.gstPercentage,
          hsnCode: item.hsnCode,
          category: item.category,
          categories: item.categories,
          brand: item.brand,
          brandOwner: item.brandOwner,
          unit: item.unit,
          packingSize: item.packingSize,
        );
      }
    }
    _syncCartToBackend();
  }

  void clearCart() {
    _cartItems.clear();
    _syncCartToBackend();
  }

  double getCartTotal() {
    return _cartItems.fold(
      0,
      (total, item) => total + item.effectivePayableAmount,
    );
  }

  Future<void> _syncCartToBackend() async {
    try {
      await _apiClient.post('/api/data/shopping_carts', {
        'id': 'user_active_cart',
        'items': _cartItems.map((item) => item.toJson()).toList(),
        'updatedAt': DateTime.now().toIso8601String(),
      });
    } catch (e) {
      debugPrint('[ShoppingRepository] Cart sync error: $e');
    }
  }

  // Wishlist Management
  List<String> getWishlistIds() => List.unmodifiable(_wishlistProductIds);

  bool isWishlisted(String productId) => _wishlistProductIds.contains(productId);

  void toggleWishlist(String productId) {
    if (_wishlistProductIds.contains(productId)) {
      _wishlistProductIds.remove(productId);
    } else {
      _wishlistProductIds.add(productId);
    }
    _syncWishlistToBackend();
  }

  Future<void> _syncWishlistToBackend() async {
    try {
      await _apiClient.post('/api/data/wishlists', {
        'id': 'user_active_wishlist',
        'productIds': _wishlistProductIds,
        'updatedAt': DateTime.now().toIso8601String(),
      });
    } catch (e) {
      debugPrint('[ShoppingRepository] Wishlist sync error: $e');
    }
  }

  // Fetch Sales Orders from backend with direct Firestore probe fallback
  Future<List<SalesOrder>> getSalesOrders() async {
    final user = firebase_auth.FirebaseAuth.instance.currentUser;
    if (user == null || user.isAnonymous) {
      return [];
    }

    // 1. Attempt Server API retrieval
    try {
      final response = await _apiClient.get('/api/sales-orders');
      if (response != null && response is List && response.isNotEmpty) {
        final orders = <SalesOrder>[];
        for (final item in response) {
          try {
            if (item is Map<String, dynamic>) {
              orders.add(SalesOrder.fromJson(item));
            } else if (item is Map) {
              orders.add(SalesOrder.fromJson(Map<String, dynamic>.from(item)));
            }
          } catch (itemErr) {
            debugPrint('[ShoppingRepository] Skipping unparseable sales order item: $itemErr');
          }
        }
        if (orders.isNotEmpty) return orders;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Warning fetching sales orders from API: $e');
    }

    // 2. Direct Firestore fallback query if API call is unreachable or returns no data
    try {
      if (firestore != null) {
        final authUid = user.uid;
        final rawPhone = user.phoneNumber ?? '';
        final cleanPhone10 = rawPhone.replaceAll(RegExp(r'\D'), '');

        // Query sales_orders snapshot
        final snapshot = await firestore!
            .collection('sales_orders')
            .get()
            .timeout(const Duration(seconds: 5));

        if (snapshot.docs.isNotEmpty) {
          final fallbackOrders = <SalesOrder>[];
          for (final doc in snapshot.docs) {
            try {
              final data = doc.data();
              final ordId = doc.id;
              final map = {...data, 'id': ordId};

              final custId = (data['customerId'] ?? data['userId'] ?? '').toString().trim();
              final shippingCustId = (data['shippingAddress']?['customerId'] ?? data['shippingAddress']?['userId'] ?? '').toString().trim();
              final rawMob = (data['customerMobile'] ?? data['contactNo'] ?? data['phone'] ?? data['mobile'] ?? '').toString().replaceAll(RegExp(r'\D'), '');

              final isUserMatch = (authUid.isNotEmpty && (custId == authUid || shippingCustId == authUid)) ||
                  (cleanPhone10.length >= 10 && rawMob.endsWith(cleanPhone10.substring(cleanPhone10.length - 10)));

              if (isUserMatch) {
                fallbackOrders.add(SalesOrder.fromJson(map));
              }
            } catch (err) {
              debugPrint('[ShoppingRepository] Error parsing fallback order document: $err');
            }
          }
          if (fallbackOrders.isNotEmpty) {
            fallbackOrders.sort((a, b) => b.createdAt.compareTo(a.createdAt));
            return fallbackOrders;
          }
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Firestore fallback error for sales orders: $e');
    }

    return [];
  }

  // Request authoritative server-side GST calculation
  Future<Map<String, dynamic>?> calculateServerGst(List<SalesProduct> items, {double deliveryFee = 0.0}) async {
    try {
      final response = await _apiClient.post('/api/orders/calculate-gst', {
        'items': items.map((item) => item.toJson()).toList(),
        'deliveryFee': deliveryFee,
      });
      if (response != null && response is Map && response['calculation'] is Map) {
        return Map<String, dynamic>.from(response['calculation'] as Map);
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Server GST calculation error: $e');
    }
    return null;
  }

  Future<Map<String, dynamic>> getInvoice(String invoiceOrOrderId) async {
    final response = await _apiClient.get('/api/invoices/${Uri.encodeComponent(invoiceOrOrderId)}');
    if (response is! Map || response['invoice'] is! Map) {
      throw Exception('Invalid invoice response');
    }
    return Map<String, dynamic>.from(response['invoice'] as Map);
  }

  // Fetch payment status from Server API
  Future<Map<String, dynamic>?> getPaymentStatus(String transactionId) async {
    try {
      final response = await _apiClient.get('/api/payment/status/${Uri.encodeComponent(transactionId)}');
      if (response != null && response is Map<String, dynamic>) {
        return response;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching payment status for $transactionId: $e');
    }
    return null;
  }

  Future<List<Lead>> getLeads() async {
    List<Lead> leads = [];
    try {
      if (firestore != null) {
        final snapshot = await firestore!.collection('leads').get().timeout(const Duration(seconds: 5));
        if (snapshot.docs.isNotEmpty) {
          leads = snapshot.docs.map((doc) => Lead.fromJson({...doc.data(), 'id': doc.id})).toList();
        }
      }
      if (leads.isEmpty) {
        final response = await _apiClient.get('/api/data/leads');
        if (response is List) leads = response.map((item) => Lead.fromJson(item)).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching leads: $e');
    }

    final currentUser = await getCurrentCustomer();
    String? authPhone;
    try {
      authPhone = firebase_auth.FirebaseAuth.instance.currentUser?.phoneNumber;
    } catch (_) {}
    return filterLeadsForCurrentUser(leads, currentUser, authPhoneNumber: authPhone);
  }

  Future<bool> saveLead(Lead lead) async {
    lastLeadSaveError = null;
    try {
      final payload = lead.toJson();
      final user = firebase_auth.FirebaseAuth.instance.currentUser;
      if (user != null) {
        CustomerPerformance? customer;
        if (firestore != null) {
          try {
            final queryByAuth = await firestore!
                .collection('customers')
                .where('authUid', isEqualTo: user.uid)
                .limit(1)
                .get()
                .timeout(const Duration(seconds: 5));
            if (queryByAuth.docs.isNotEmpty) {
              final doc = queryByAuth.docs.first;
              customer = CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
            } else {
              final userPhone = user.phoneNumber ?? '';
              final cleanUserPhone = userPhone.replaceAll(RegExp(r'\D'), '');
              if (cleanUserPhone.isNotEmpty) {
                final targetMobile = cleanUserPhone.length > 10 ? cleanUserPhone.substring(cleanUserPhone.length - 10) : cleanUserPhone;
                final queryByMobile = await firestore!
                    .collection('customers')
                    .where('mobileNumber', isEqualTo: targetMobile)
                    .limit(1)
                    .get()
                    .timeout(const Duration(seconds: 5));
                if (queryByMobile.docs.isNotEmpty) {
                  final doc = queryByMobile.docs.first;
                  customer = CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
                }
              }
            }
          } catch (e) {
            debugPrint('[ShoppingRepository] Error looking up customer profile for lead referral: $e');
          }
        }

        final customerId = customer?.id.isNotEmpty == true ? customer!.id : user.uid;
        final partnerName = customer?.name.isNotEmpty == true ? customer!.name : (user.displayName ?? 'Referral User');
        final referralMobileWithCode = customer?.mobileNumberpluscode.isNotEmpty == true
            ? customer!.mobileNumberpluscode
            : (user.phoneNumber ?? '');

        payload['referralcode'] = customerId;
        payload['referralpartner'] = partnerName;
        payload['referralmobileno'] = referralMobileWithCode;
      }
      final phone = lead.phone.replaceAll(RegExp(r'\D'), '');
      if (phone.isEmpty) {
        lastLeadSaveError = 'A valid WhatsApp mobile number is required.';
        return false;
      }
      payload['phone'] = phone;
      final countryCode = lead.countrymobilecode.isNotEmpty ? lead.countrymobilecode : '+91';
      payload['countrymobilecode'] = countryCode;
      // Saved via backend (Admin SDK): atomic duplicate-mobile reservation, not subject to
      // client Firestore rules, and sends the lead-add WhatsApp template on success.
      await _apiClient.post('/api/data/leads', payload);
      return true;
    } on AppException catch (e) {
      debugPrint('[ShoppingRepository] Error saving lead (API): ${e.message}');
      lastLeadSaveError = e.message;
      return false;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error saving lead: $e');
      final errorCode = e is FirebaseException ? e.code : null;
      final errorMessage = e is FirebaseException ? e.message : e.toString();
      lastLeadSaveError = errorCode == 'permission-denied'
          ? 'You do not have permission to save this referral.'
          : 'Unable to save lead${errorCode == null ? '' : ' ($errorCode)'}: ${errorMessage ?? 'Unknown error'}';
      return false;
    }
  }

  Future<({bool deleted, bool blockedBySales, String? message})> deleteLeadWithVerification(String id) async {
    lastLeadDeleteError = null;
    lastLeadDeleteBlockedBySales = false;
    try {
      final response = await _apiClient.delete('/api/data/leads/$id');
      if (response is Map && response['blocked'] == true) {
        final msg = response['error']?.toString() ??
            'Cannot delete this lead because a sales transaction already exists. Status has been updated to Qualified.';
        lastLeadDeleteBlockedBySales = true;
        lastLeadDeleteError = msg;
        return (deleted: false, blockedBySales: true, message: msg);
      }
      return (deleted: true, blockedBySales: false, message: null);
    } on AppException catch (e) {
      final lower = e.message.toLowerCase();
      final isSalesBlocked = e.statusCode == 409 ||
          lower.contains('sales transaction') ||
          lower.contains('qualified');
      lastLeadDeleteBlockedBySales = isSalesBlocked;
      lastLeadDeleteError = e.message;
      return (deleted: false, blockedBySales: isSalesBlocked, message: e.message);
    } catch (e) {
      debugPrint('[ShoppingRepository] Error deleting lead: $e');
      lastLeadDeleteError = 'Unable to delete lead. Please try again.';
      return (deleted: false, blockedBySales: false, message: lastLeadDeleteError);
    }
  }

  Future<bool> deleteLead(String id) async {
    final res = await deleteLeadWithVerification(id);
    return res.deleted;
  }

  Future<bool> saveCustomer(CustomerPerformance customer) async {
    try {
      return await resolveOrCreateCustomer(customer.mobileNumber, draft: customer) != null;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error saving converted customer: $e');
      lastLeadSaveError = 'Unable to convert referral: $e';
      return false;
    }
  }

  Future<CustomerPerformance?> resolveOrCreateCustomer(String mobile, {CustomerPerformance? draft}) async {
    final normalizedMobile = mobile.replaceAll(RegExp(r'\D'), '');
    if (normalizedMobile.isEmpty) return null;
    final user = firebase_auth.FirebaseAuth.instance.currentUser;

    try {
      if (firestore != null) {
        if (user != null) {
          final linked = await firestore!
              .collection('customers')
              .where('authUid', isEqualTo: user.uid)
              .limit(1)
              .get()
              .timeout(const Duration(seconds: 5));
          if (linked.docs.isNotEmpty) {
            final doc = linked.docs.first;
            return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
          }
        }

        final existing = await _findCustomerByMobile(normalizedMobile);
        if (existing != null) return existing;
        final payload = draft?.toJson() ?? <String, dynamic>{};
        final lead = await _findLeadByMobile(normalizedMobile);
        final countryCode = draft?.mobileCountrycode.isNotEmpty == true 
            ? draft!.mobileCountrycode 
            : (draft?.countrymobilecode.isNotEmpty == true ? draft!.countrymobilecode : '+91');
        final rawPlusCode = '$countryCode$normalizedMobile'.replaceAll(RegExp(r'\s+'), '');
        payload['mobileNumber'] = normalizedMobile;
        payload['mobileCountrycode'] = countryCode;
        payload['countrymobilecode'] = countryCode;
        payload['mobileNumberpluscode'] = rawPlusCode;
        payload['authUid'] = user?.uid;
        payload['leadslinkid'] = lead?.id;
        payload['referralcode'] = lead?.referralCode;
        payload['referralpartner'] = lead?.referralPartner;
        payload['leadId'] = lead?.id;

        final indexRef = firestore!.collection('customer_mobile_index').doc(normalizedMobile);
        final indexPlusCodeRef = firestore!.collection('customer_mobile_plus_code_index').doc(rawPlusCode);

        return firestore!.runTransaction<CustomerPerformance?>((transaction) async {
          if (rawPlusCode.isNotEmpty) {
            final indexPlus = await transaction.get(indexPlusCodeRef);
            if (indexPlus.exists) {
              final customerId = indexPlus.data()?['customerId'];
              if (customerId is String && customerId.isNotEmpty) {
                final existingDoc = await transaction.get(firestore!.collection('customers').doc(customerId));
                if (existingDoc.exists) {
                  return CustomerPerformance.fromJson({...existingDoc.data()!, 'id': existingDoc.id});
                }
              }
            }
          }
          final index = await transaction.get(indexRef);
          if (index.exists) {
            final customerId = index.data()?['customerId'];
            if (customerId is String && customerId.isNotEmpty) {
              final existingDoc = await transaction.get(firestore!.collection('customers').doc(customerId));
              if (existingDoc.exists) {
                return CustomerPerformance.fromJson({...existingDoc.data()!, 'id': existingDoc.id});
              }
            }
          }
          final customerRef = firestore!.collection('customers').doc();
          payload['id'] = customerRef.id;
          transaction.set(customerRef, payload);
          transaction.set(indexRef, {'customerId': customerRef.id, 'mobileNumber': normalizedMobile});
          if (rawPlusCode.isNotEmpty) {
            transaction.set(indexPlusCodeRef, {'customerId': customerRef.id, 'mobileNumberpluscode': rawPlusCode});
          }
          return CustomerPerformance.fromJson(payload);
        }).timeout(const Duration(seconds: 10));
      }

      final response = await _apiClient.post('/api/data/customers', {
        ...(draft?.toJson() ?? <String, dynamic>{}),
        'mobileNumber': normalizedMobile,
      });
      if (response is Map<String, dynamic>) {
        final item = response['item'];
        if (item is Map<String, dynamic>) return CustomerPerformance.fromJson(item);
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error resolving customer: $e');
      lastLeadSaveError = 'Unable to convert referral: $e';
    }
    return null;
  }

  Future<CustomerPerformance?> getCurrentCustomer() async {
    final user = firebase_auth.FirebaseAuth.instance.currentUser;
    if (user == null) return null;

    try {
      if (firestore != null) {
        final linked = await firestore!
            .collection('customers')
            .where('authUid', isEqualTo: user.uid)
            .limit(1)
            .get()
            .timeout(const Duration(seconds: 5));
        if (linked.docs.isNotEmpty) {
          final doc = linked.docs.first;
          return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
        }
        if (user.email != null && user.email!.isNotEmpty) {
          final emailMatch = await firestore!
              .collection('customers')
              .where('email', isEqualTo: user.email)
              .limit(1)
              .get()
              .timeout(const Duration(seconds: 5));
          if (emailMatch.docs.isNotEmpty) {
            final doc = emailMatch.docs.first;
            return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
          }
        }
        if (user.phoneNumber != null && user.phoneNumber!.isNotEmpty) {
          final cleanPhone = user.phoneNumber!.replaceAll(RegExp(r'\s+'), '');
          final plusMatch = await firestore!
              .collection('customers')
              .where('mobileNumberpluscode', isEqualTo: cleanPhone)
              .limit(1)
              .get()
              .timeout(const Duration(seconds: 5));
          if (plusMatch.docs.isNotEmpty) {
            final doc = plusMatch.docs.first;
            return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
          }
          final phoneMatch = await firestore!
              .collection('customers')
              .where('mobileNumber', isEqualTo: user.phoneNumber)
              .limit(1)
              .get()
              .timeout(const Duration(seconds: 5));
          if (phoneMatch.docs.isNotEmpty) {
            final doc = phoneMatch.docs.first;
            return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
          }
          final digitsOnly = cleanPhone.replaceAll(RegExp(r'\D'), '');
          final tenDigitMobile =
              digitsOnly.length > 10 ? digitsOnly.substring(digitsOnly.length - 10) : digitsOnly;
          if (tenDigitMobile.isNotEmpty && tenDigitMobile != user.phoneNumber) {
            final tenDigitMatch = await firestore!
                .collection('customers')
                .where('mobileNumber', isEqualTo: tenDigitMobile)
                .limit(1)
                .get()
                .timeout(const Duration(seconds: 5));
            if (tenDigitMatch.docs.isNotEmpty) {
              final doc = tenDigitMatch.docs.first;
              return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
            }
          }
        }
        return null;
      }

      final response = await _apiClient.get('/api/data/customers');
      if (response is List) {
        for (final item in response) {
          if (item is Map<String, dynamic> && item['authUid'] == user.uid) {
            return CustomerPerformance.fromJson(item);
          }
        }
        for (final item in response) {
          if (item is Map<String, dynamic> &&
              ((user.email != null && item['email'] == user.email) ||
                  (user.phoneNumber != null &&
                      (item['mobileNumberpluscode'] == user.phoneNumber ||
                          item['mobileNumber'] == user.phoneNumber)))) {
            return CustomerPerformance.fromJson(item);
          }
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching current customer: $e');
    }
    return null;
  }

  /// Pincode location lookup via server-side API
  Future<({String state, String district})?> lookupPincode(String pincode) async {
    final cleanPincode = pincode.trim();
    if (cleanPincode.length != 6 || !RegExp(r'^\d{6}$').hasMatch(cleanPincode)) {
      return null;
    }
    try {
      final response = await _apiClient.get('/api/pincode/$cleanPincode');
      if (response != null && response is Map<String, dynamic> && response['success'] == true) {
        final state = response['state']?.toString() ?? '';
        final district = response['district']?.toString() ?? '';
        if (state.isNotEmpty && district.isNotEmpty) {
          return (state: state, district: district);
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Server API pincode lookup error: $e');
    }
    return null;
  }

  /// Authoritative server-side API update for customer Permanent Address
  Future<CustomerPerformance?> updatePermanentAddress({
    required String name,
    required String company,
    required String email,
    required String address,
    required String pincode,
  }) async {
    try {
      final response = await _apiClient.post('/api/customer/permanent-address', {
        'name': name.trim(),
        'company': company.trim(),
        'email': email.trim(),
        'address': address.trim(),
        'pincode': pincode.trim(),
      });
      if (response != null && response is Map<String, dynamic> && response['success'] == true) {
        final customerMap = response['customer'];
        if (customerMap is Map<String, dynamic>) {
          return CustomerPerformance.fromJson(customerMap);
        }
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error updating permanent address via API: $e');
      rethrow;
    }
    return null;
  }


  Future<CustomerPerformance?> _findCustomerByMobile(String mobile) async {
    final mobileSnapshot = await firestore!
        .collection('customers')
        .where('mobileNumber', isEqualTo: mobile)
        .limit(1)
        .get()
        .timeout(const Duration(seconds: 5));
    if (mobileSnapshot.docs.isNotEmpty) {
      final doc = mobileSnapshot.docs.first;
      return CustomerPerformance.fromJson({...doc.data(), 'id': doc.id});
    }
    return null;
  }

  Future<Lead?> _findLeadByMobile(String mobile) async {
    final snapshot = await firestore!
        .collection('leads')
        .where('phone', isEqualTo: mobile)
        .limit(1)
        .get()
        .timeout(const Duration(seconds: 5));
    if (snapshot.docs.isEmpty) return null;
    final doc = snapshot.docs.first;
    return Lead.fromJson({...doc.data(), 'id': doc.id});
  }

  Future<bool> saveWhatsAppMessage({required String phone, required String text, required String leadId}) async {
    try {
      final message = {
        'id': 'lead_message_${DateTime.now().millisecondsSinceEpoch}',
        'phone': phone,
        'message': text,
        'leadId': leadId,
        'direction': 'Outgoing',
        'status': 'sent',
        'createdAt': DateTime.now().toIso8601String(),
      };
      if (firestore != null) {
        await firestore!.collection('whatsapp_messages').doc(message['id'] as String).set(message).timeout(const Duration(seconds: 5));
      } else {
        await _apiClient.post('/api/data/whatsapp_messages', message);
      }
      return true;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error saving WhatsApp message: $e');
      return false;
    }
  }

  // Post new order to backend
  Future<bool> createOrder(SalesOrder order) async {
    try {
      await _apiClient.post('/api/data/sales_orders', order.toJson());
      clearCart();
      return true;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error creating sales order: $e');
      return false;
    }
  }

  Future<List<CustomerDeliveryAddress>> getCustomerAddresses(String userId) async {
    try {
      final Set<String> candidateKeys = {userId.trim()};
      final user = firebase_auth.FirebaseAuth.instance.currentUser;
      if (user != null) {
        if (user.uid.isNotEmpty) candidateKeys.add(user.uid.trim());
        if (user.phoneNumber != null && user.phoneNumber!.trim().isNotEmpty) {
          final phone = user.phoneNumber!.trim();
          candidateKeys.add(phone);
          final cleanDigits = phone.replaceAll(RegExp(r'\D'), '');
          if (cleanDigits.isNotEmpty) candidateKeys.add(cleanDigits);
          if (cleanDigits.length > 10) candidateKeys.add(cleanDigits.substring(cleanDigits.length - 10));
        }
        if (user.email != null && user.email!.trim().isNotEmpty) {
          candidateKeys.add(user.email!.trim());
        }
      }
      candidateKeys.removeWhere((k) => k.isEmpty);

      if (firestore != null) {
        debugPrint('[ShoppingRepository] Fetching delivery addresses from Firestore for candidate keys: $candidateKeys');
        final Map<String, CustomerDeliveryAddress> addressMap = {};

        for (final key in candidateKeys) {
          final byUserId = await firestore!
              .collection('customer_delivery_addresses')
              .where('userId', isEqualTo: key)
              .get()
              .timeout(const Duration(seconds: 5));
          for (final doc in byUserId.docs) {
            addressMap[doc.id] = CustomerDeliveryAddress.fromJson({...doc.data(), 'id': doc.id});
          }

          final byCustomerId = await firestore!
              .collection('customer_delivery_addresses')
              .where('customerId', isEqualTo: key)
              .get()
              .timeout(const Duration(seconds: 5));
          for (final doc in byCustomerId.docs) {
            addressMap[doc.id] = CustomerDeliveryAddress.fromJson({...doc.data(), 'id': doc.id});
          }

          final byMobile = await firestore!
              .collection('customer_delivery_addresses')
              .where('mobileNumber', isEqualTo: key)
              .get()
              .timeout(const Duration(seconds: 5));
          for (final doc in byMobile.docs) {
            addressMap[doc.id] = CustomerDeliveryAddress.fromJson({...doc.data(), 'id': doc.id});
          }
        }

        if (addressMap.isNotEmpty) {
          final result = addressMap.values.toList();
          result.sort((a, b) => (b.isDefault ? 1 : 0).compareTo(a.isDefault ? 1 : 0));
          return result;
        }
      }

      debugPrint('[ShoppingRepository] Falling back to API for delivery addresses...');
      final response = await _apiClient.get('/api/data/customer_delivery_addresses');
      if (response is List) {
        final List<CustomerDeliveryAddress> matched = [];
        final Set<String> seenIds = {};
        for (final item in response) {
          if (item is Map<String, dynamic>) {
            final addr = CustomerDeliveryAddress.fromJson(item);
            if (candidateKeys.contains(addr.userId) ||
                candidateKeys.contains(addr.customerId) ||
                candidateKeys.contains(addr.mobileNumber)) {
              if (seenIds.add(addr.id)) {
                matched.add(addr);
              }
            }
          }
        }
        matched.sort((a, b) => (b.isDefault ? 1 : 0).compareTo(a.isDefault ? 1 : 0));
        return matched;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching customer delivery addresses: $e');
    }
    return [];
  }

  /// Formats a delivery address's street + city into a single customer `address` string.
  static String formatCustomerAddressLine(CustomerDeliveryAddress address) {
    final line = address.addressLine.trim();
    final city = address.city.trim();
    if (line.isEmpty) return city;
    if (city.isEmpty) return line;
    if (line.toLowerCase().contains(city.toLowerCase())) return line;
    return '$line, $city';
  }

  /// Computes ONLY the blank/missing profile fields on [customer] that can be
  /// backfilled from [address] (never overwrites existing non-empty customer fields).
  static Map<String, dynamic> buildMissingCustomerProfileUpdates(
    CustomerPerformance customer,
    CustomerDeliveryAddress address,
  ) {
    final updates = <String, dynamic>{};

    final trimmedName = address.name.trim();
    if (customer.name.trim().isEmpty && trimmedName.isNotEmpty) {
      updates['name'] = trimmedName;
    }

    final trimmedEmail = address.email.trim();
    final isEmailValid = trimmedEmail.contains('@') && trimmedEmail.contains('.');
    if (customer.email.trim().isEmpty && isEmailValid) {
      updates['email'] = trimmedEmail;
    }

    final formattedAddress = formatCustomerAddressLine(address);
    if (customer.address.trim().isEmpty && formattedAddress.isNotEmpty) {
      updates['address'] = formattedAddress;
    }

    final trimmedDistrict = address.district.trim();
    if (customer.district.trim().isEmpty && trimmedDistrict.isNotEmpty) {
      updates['district'] = trimmedDistrict;
    }

    final trimmedState = address.state.trim();
    if (customer.state.trim().isEmpty && trimmedState.isNotEmpty) {
      updates['state'] = trimmedState;
    }

    final trimmedPincode = address.pincode.trim();
    if ((customer.pincode ?? '').trim().isEmpty && trimmedPincode.isNotEmpty) {
      updates['pincode'] = trimmedPincode;
    }

    return updates;
  }

  /// Backfills any blank/missing `name`, `email`, `address`, `district`, `state`,
  /// and `pincode` on the signed-in customer's `customers` document from [address].
  Future<bool> syncCustomerProfileFromAddress(CustomerDeliveryAddress address) async {
    try {
      if (firestore != null) {
        final customer = await getCurrentCustomer();
        if (customer == null || customer.id.trim().isEmpty) return false;

        final updates = buildMissingCustomerProfileUpdates(customer, address);
        if (updates.isEmpty) return false;

        updates['updatedAt'] = DateTime.now().toIso8601String();
        debugPrint(
          '[ShoppingRepository] Backfilling missing customer profile fields for ${customer.id}: ${updates.keys.toList()}',
        );
        await firestore!
            .collection('customers')
            .doc(customer.id)
            .set(updates, SetOptions(merge: true))
            .timeout(const Duration(seconds: 5));
        return true;
      }

      await _apiClient.post('/api/customer/backfill-profile', {
        'name': address.name.trim(),
        'email': address.email.trim(),
        'address': formatCustomerAddressLine(address),
        'district': address.district.trim(),
        'state': address.state.trim(),
        'pincode': address.pincode.trim(),
      });
      return true;
    } catch (err) {
      debugPrint('[ShoppingRepository] Error syncing customer profile from address: $err');
      return false;
    }
  }

  Future<CustomerDeliveryAddress?> saveCustomerAddress(CustomerDeliveryAddress address) async {
    try {
      debugPrint('[ShoppingRepository] Saving delivery address: ${address.toJson()}');

      if (firestore != null) {
        await firestore!
            .collection('customer_delivery_addresses')
            .doc(address.id)
            .set(address.toJson())
            .timeout(const Duration(seconds: 5));
        debugPrint('[ShoppingRepository] Delivery address saved to Firestore.');
      } else {
        await _apiClient.post('/api/data/customer_delivery_addresses', address.toJson());
      }

      // Backfill blank/missing name, email, and address fields in customers table
      await syncCustomerProfileFromAddress(address);

      return address;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error saving customer delivery address: $e');
      return null;
    }
  }

  Future<bool> deleteCustomerAddress(String addressId) async {
    try {
      debugPrint('[ShoppingRepository] Deleting delivery address: $addressId');
      if (firestore != null) {
        await firestore!
            .collection('customer_delivery_addresses')
            .doc(addressId)
            .delete()
            .timeout(const Duration(seconds: 5));
        return true;
      }
      await _apiClient.delete('/api/data/customer_delivery_addresses/$addressId');
      return true;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error deleting delivery address: $e');
      return false;
    }
  }

  Future<bool> setDefaultCustomerAddress(String addressId, String userId) async {
    try {
      debugPrint('[ShoppingRepository] Setting default delivery address $addressId for user $userId');
      final addresses = await getCustomerAddresses(userId);
      for (final addr in addresses) {
        final shouldBeDefault = addr.id == addressId;
        if (addr.isDefault != shouldBeDefault) {
          final updated = CustomerDeliveryAddress(
            id: addr.id,
            userId: addr.userId,
            customerId: addr.customerId,
            name: addr.name,
            mobileNumber: addr.mobileNumber,
            email: addr.email,
            addressLine: addr.addressLine,
            city: addr.city,
            district: addr.district,
            state: addr.state,
            pincode: addr.pincode,
            isDefault: shouldBeDefault,
          );
          await saveCustomerAddress(updated);
        }
      }
      return true;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error setting default delivery address: $e');
      return false;
    }
  }

  // Fetch Pincode-specific Delivery Charge from Authoritative Server API
  Future<DeliveryChargeResult> getDeliveryCharge(String pincode) async {
    final cleanCode = pincode.trim();
    if (cleanCode.isEmpty) {
      return const DeliveryChargeResult(
        success: true,
        pincode: '',
        ruleFound: false,
        deliveryCharge: 0.0,
      );
    }

    try {
      debugPrint('[ShoppingRepository] Looking up delivery charge for pincode: $cleanCode');
      final response = await _apiClient.get('/api/delivery-charges/$cleanCode');
      if (response is Map<String, dynamic>) {
        return DeliveryChargeResult.fromJson(response);
      } else if (response is Map) {
        return DeliveryChargeResult.fromJson(Map<String, dynamic>.from(response));
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error looking up delivery charge for pincode $cleanCode: $e');
      return DeliveryChargeResult(
        success: false,
        pincode: cleanCode,
        ruleFound: false,
        deliveryCharge: 0.0,
        errorMessage: e.toString(),
      );
    }
    return DeliveryChargeResult(
      success: false,
      pincode: cleanCode,
      ruleFound: false,
      deliveryCharge: 0.0,
      errorMessage: 'Invalid API response format',
    );
  }

  // Fetch Wallet details from backend
  Future<Wallet?> getWallet() async {
    try {
      final response = await _apiClient.get('/api/wallets');
      if (response != null && response is List && response.isNotEmpty) {
        return Wallet.fromJson(response.first);
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching wallet: $e');
    }
    return null;
  }

  // Submit Payout request to backend
  Future<bool> requestPayout(double amount) async {
    try {
      await _apiClient.post('/api/data/payouts', {
        'id': 'payout_${DateTime.now().millisecondsSinceEpoch}',
        'partnerId': 'ref_user',
        'partnerName': 'User Partner',
        'partnerMobile': '',
        'amount': amount,
        'paymentMethod': 'UPI',
        'payoutDate': DateTime.now().toIso8601String(),
        'status': 'Pending Approval',
      });
      return true;
    } catch (e) {
      debugPrint('[ShoppingRepository] Error requesting payout: $e');
      return false;
    }
  }

  // --- REFERRAL & COMMISSION CLIENT METHODS (READ-ONLY CONSUMPTION) ---

  /// Fetch authenticated user's referral info, level, status, sponsor details, and commission summary
  Future<ReferralInfo?> getReferralInfo() async {
    final user = firebase_auth.FirebaseAuth.instance.currentUser;
    if (user == null) return null;

    try {
      // 1. Primary: Partner Referral Info Endpoint
      final response = await _apiClient.get('/api/partners/referral-info');
      if (response != null && response is Map<String, dynamic>) {
        return ReferralInfo.fromJson(response);
      }

      // 2. Secondary: Dedicated Customer Endpoints (/api/customers/:customerId/earnings & /api/customers/:customerId/referrals)
      final customer = await getCurrentCustomer();
      final customerId = customer?.id ?? user.uid;

      final Map<String, dynamic> combinedPayload = {};

      // Fetch server earnings summary
      try {
        final earningsResponse = await _apiClient.get('/api/customers/$customerId/earnings');
        if (earningsResponse != null && earningsResponse is Map<String, dynamic>) {
          combinedPayload['commissionSummary'] = earningsResponse;
        }
      } catch (e) {
        debugPrint('[ShoppingRepository] Notice reading customer earnings API: $e');
      }

      // Fetch server referral downline list
      try {
        final referralsResponse = await _apiClient.get('/api/customers/$customerId/referrals');
        if (referralsResponse != null) {
          if (referralsResponse is List) {
            combinedPayload['referralCount'] = referralsResponse.length;
          } else if (referralsResponse is Map<String, dynamic>) {
            combinedPayload['referralCount'] = referralsResponse['totalReferrals'] ?? (referralsResponse['referrals'] as List?)?.length ?? 0;
          }
        }
      } catch (e) {
        debugPrint('[ShoppingRepository] Notice reading customer referrals API: $e');
      }

      // Populate identity fields from authenticated customer record
      final code = customer?.referralCode ?? customerId;
      combinedPayload['partner'] = {
        'referralCode': code,
        'referralLink': 'https://www.leafymart.com/ref/$code',
        'status': 'Active',
        'level': customer?.tier ?? 'Bronze',
      };
      if (customer?.partnerName != null && customer!.partnerName!.isNotEmpty) {
        combinedPayload['sponsor'] = {
          'id': customer.referralCode ?? '',
          'name': customer.partnerName!,
          'status': 'Active',
        };
      }

      return ReferralInfo.fromJson(combinedPayload);
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching referral info via API: $e');
    }
    return null;
  }

  /// Fetch authenticated user's 5-level commission transaction history (Read-only display)
  Future<List<CommissionHistoryItem>> getCommissionHistory() async {
    final user = firebase_auth.FirebaseAuth.instance.currentUser;
    if (user == null) return [];

    try {
      // 1. Primary: Partner Commission History Endpoint
      final response = await _apiClient.get('/api/partners/commission-history');
      if (response != null && response is List) {
        return response.map((item) => CommissionHistoryItem.fromJson(item as Map<String, dynamic>)).toList();
      }

      // 2. Secondary: Customer Commission Endpoint (/api/customers/:customerId/commissions)
      final customer = await getCurrentCustomer();
      final customerId = customer?.id ?? user.uid;
      final custCommissions = await _apiClient.get('/api/customers/$customerId/commissions');
      if (custCommissions != null && custCommissions is List) {
        return custCommissions.map((item) => CommissionHistoryItem.fromJson(item as Map<String, dynamic>)).toList();
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error fetching commission history via API: $e');
    }
    return [];
  }

  /// Submit user-entered referral code to existing API / customer record
  Future<bool> submitReferralCode(String code) async {
    final cleanCode = code.trim();
    if (cleanCode.isEmpty) return false;
    final user = firebase_auth.FirebaseAuth.instance.currentUser;
    if (user == null) return false;

    try {
      // 1. Primary: Partner Apply Referral Endpoint
      final response = await _apiClient.post('/api/partners/apply-referral', {
        'referralCode': cleanCode,
      });
      if (response != null && (response['success'] == true || response['status'] == 'success')) {
        return true;
      }

      // 2. Secondary: Customer Referral Endpoint (/api/customers/:customerId/referrals)
      final customer = await getCurrentCustomer();
      final customerId = customer?.id ?? user.uid;
      final custResponse = await _apiClient.post('/api/customers/$customerId/referrals', {
        'referralCode': cleanCode,
      });
      if (custResponse != null && (custResponse['success'] == true || custResponse['status'] == 'success')) {
        return true;
      }
    } catch (e) {
      debugPrint('[ShoppingRepository] Error submitting referral code via API: $e');
    }
    return false;
  }
}

