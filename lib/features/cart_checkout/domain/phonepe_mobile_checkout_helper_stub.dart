Future<Map<String, dynamic>?> launchPlatformPhonePeSdkCheckout({
  required String environment,
  required String merchantId,
  required String flowId,
  required String orderId,
  required String token,
  required String appSchema,
}) async {
  throw UnsupportedError('PhonePe mobile SDK checkout is only available on Android and iOS.');
}
