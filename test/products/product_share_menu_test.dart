import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:leafy_webapp/features/products/presentation/widgets/product_share_menu.dart';

void main() {
  group('Product share URL builders', () {
    test('buildCanonicalProductShareUrl generates canonical LeafyMart product URL', () {
      final url = buildCanonicalProductShareUrl('prod 123');
      expect(url, 'https://www.leafymart.com/product-detail/prod%20123');
      expect(url.contains('amazon'), isFalse);
      expect(url.contains('token'), isFalse);
    });

    test('Email, Pinterest, Facebook, and X share URIs encode parameters properly', () {
      const productUrl = 'https://www.leafymart.com/product-detail/p_plum_cake';
      const productName = 'Plum Cake - Wine & Rum Soaked';
      const imageUrl = 'https://cdn.leafymart.com/images/plum_cake.jpg';

      final emailUri = buildEmailShareUri(productName: productName, productUrl: productUrl);
      expect(emailUri.scheme, 'mailto');
      expect(emailUri.queryParameters['subject'], productName);
      expect(emailUri.queryParameters['body'], contains(productUrl));

      final pinterestUri = buildPinterestShareUri(
        productName: productName,
        productUrl: productUrl,
        imageUrl: imageUrl,
      );
      expect(pinterestUri.host, 'www.pinterest.com');
      expect(pinterestUri.queryParameters['url'], productUrl);
      expect(pinterestUri.queryParameters['media'], imageUrl);
      expect(pinterestUri.queryParameters['description'], productName);

      final pinterestNoImg = buildPinterestShareUri(
        productName: productName,
        productUrl: productUrl,
        imageUrl: null,
      );
      expect(pinterestNoImg.queryParameters.containsKey('media'), isFalse);

      final facebookUri = buildFacebookShareUri(productUrl: productUrl);
      expect(facebookUri.host, 'www.facebook.com');
      expect(facebookUri.queryParameters['u'], productUrl);

      final xUri = buildXShareUri(productName: productName, productUrl: productUrl);
      expect(xUri.host, 'x.com');
      expect(xUri.queryParameters['text'], productName);
      expect(xUri.queryParameters['url'], productUrl);
    });
  });

  group('ProductShareButton widget & popover menu', () {
    late List<Uri> launchedUris;
    String? copiedClipboardText;

    setUp(() {
      launchedUris = [];
      copiedClipboardText = null;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (MethodCall methodCall) async {
        if (methodCall.method == 'Clipboard.setData') {
          final args = methodCall.arguments as Map<dynamic, dynamic>?;
          copiedClipboardText = args?['text']?.toString();
        }
        return null;
      });
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null);
    });

    Widget buildHost() {
      return MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.topRight,
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: ProductShareButton(
                productId: 'p_cardamom_1',
                productName: 'Kerala Green Cardamom',
                productImageUrl: 'https://cdn.leafymart.com/cardamom.jpg',
                onLaunchUri: (uri) async {
                  launchedUris.add(uri);
                  return true;
                },
              ),
            ),
          ),
        ),
      );
    }

    testWidgets('renders 5 actions in exact reference order and closes via X and outside tap', (tester) async {
      await tester.pumpWidget(buildHost());

      final shareBtn = find.byKey(const ValueKey('product_detail_share_btn'));
      expect(shareBtn, findsOneWidget);

      await tester.tap(shareBtn);
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('product_share_popover')), findsOneWidget);
      final labels = ['Email', 'Pinterest', 'Facebook', 'X', 'Copy Link'];
      double previousY = -1;
      for (final label in labels) {
        final finder = find.text(label);
        expect(finder, findsOneWidget);
        final y = tester.getTopLeft(finder).dy;
        expect(y, greaterThan(previousY));
        previousY = y;
      }

      // Close via X button
      await tester.tap(find.byKey(const ValueKey('product_share_close_btn')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('product_share_popover')), findsNothing);

      // Re-open and close via outside tap
      await tester.tap(shareBtn);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('product_share_popover')), findsOneWidget);

      await tester.tapAt(const Offset(10, 500));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('product_share_popover')), findsNothing);
    });

    testWidgets('executes Email, Pinterest, Facebook, X, and Copy Link actions', (tester) async {
      await tester.pumpWidget(buildHost());
      final shareBtn = find.byKey(const ValueKey('product_detail_share_btn'));

      // 1. Email
      await tester.tap(shareBtn);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('share_action_email')));
      await tester.pumpAndSettle();
      expect(launchedUris.last.scheme, 'mailto');

      // 2. Pinterest
      await tester.tap(shareBtn);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('share_action_pinterest')));
      await tester.pumpAndSettle();
      expect(launchedUris.last.host, 'www.pinterest.com');

      // 3. Facebook
      await tester.tap(shareBtn);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('share_action_facebook')));
      await tester.pumpAndSettle();
      expect(launchedUris.last.host, 'www.facebook.com');

      // 4. X
      await tester.tap(shareBtn);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('share_action_x')));
      await tester.pumpAndSettle();
      expect(launchedUris.last.host, 'x.com');

      // 5. Copy Link
      await tester.tap(shareBtn);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('share_action_copy_link')));
      await tester.pumpAndSettle();
      expect(copiedClipboardText, 'https://www.leafymart.com/product-detail/p_cardamom_1');
      expect(find.text('Product link copied to clipboard'), findsOneWidget);
    });
  });
}
