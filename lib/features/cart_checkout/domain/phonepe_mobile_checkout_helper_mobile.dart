import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:phonepe_payment_sdk/phonepe_payment_sdk.dart';
import 'payment_types.dart';

/// Official PhonePe Standard Checkout V2 Flutter SDK (v3.x) for Android & iOS.
Future<Map<String, dynamic>?> launchPlatformPhonePeSdkCheckout({
  required String environment,
  required String merchantId,
  required String flowId,
  required String orderId,
  required String token,
  required String appSchema,
}) async {
  final env = environment.toUpperCase() == 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';
  try {
    final initialized = await PhonePePaymentSdk.init(
      env,
      merchantId,
      flowId,
      kDebugMode,
    );
    if (!initialized) {
      return {
        'outcome': PaymentOutcome.failed,
        'message': 'PhonePe SDK failed to initialize.',
      };
    }

    final request = jsonEncode({
      'orderId': orderId,
      'merchantId': merchantId,
      'token': token,
      'paymentMode': {'type': 'PAY_PAGE'},
    });

    final response = await PhonePePaymentSdk.startTransaction(
      request,
      appSchema,
    );

    if (response == null) {
      return {
        'outcome': PaymentOutcome.cancelled,
        'message': 'PhonePe payment cancelled or incomplete.',
      };
    }

    final status = (response['status'] ?? '').toString().toUpperCase();
    final error = (response['error'] ?? '').toString();

    if (status == 'SUCCESS') {
      return {
        'outcome': PaymentOutcome.success,
        'message': 'PhonePe SDK returned SUCCESS; verifying with server.',
      };
    }
    if (status == 'FAILURE' || status == 'FAILED') {
      return {
        'outcome': PaymentOutcome.failed,
        'message': error.isNotEmpty ? error : 'PhonePe payment failed.',
      };
    }
    if (status == 'INTERRUPTED' || status == 'CANCELLED') {
      return {
        'outcome': PaymentOutcome.cancelled,
        'message': error.isNotEmpty ? error : 'PhonePe payment cancelled.',
      };
    }
    return {
      'outcome': PaymentOutcome.pending,
      'message': error.isNotEmpty ? error : 'PhonePe payment status: $status',
    };
  } catch (e) {
    debugPrint('[PhonePe Mobile SDK] Exception: $e');
    return {
      'outcome': PaymentOutcome.failed,
      'message': e.toString(),
    };
  }
}
