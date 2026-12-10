import 'phonepe_mobile_checkout_helper_stub.dart'
    if (dart.library.io) 'phonepe_mobile_checkout_helper_mobile.dart';

/// Launches the official PhonePe Standard Checkout V2 Flutter SDK (v3.x) on Android & iOS.
Future<Map<String, dynamic>?> launchMobilePhonePeSdkCheckout({
  required String environment,
  required String merchantId,
  required String flowId,
  required String orderId,
  required String token,
  required String appSchema,
}) =>
    launchPlatformPhonePeSdkCheckout(
      environment: environment,
      merchantId: merchantId,
      flowId: flowId,
      orderId: orderId,
      token: token,
      appSchema: appSchema,
    );
