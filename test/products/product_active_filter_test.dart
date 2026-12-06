import 'package:flutter_test/flutter_test.dart';
import 'package:leafy_webapp/repositories/shopping_repository.dart';

void main() {
  group('ShoppingRepository.isProductActive strict ProductActive == true filter', () {
    test('returns true ONLY when ProductActive is Boolean true (case-sensitive)', () {
      expect(ShoppingRepository.isProductActive({'ProductActive': true}), isTrue);
    });

    test('returns false for false, null, missing, non-Boolean values, and wrong casing', () {
      expect(ShoppingRepository.isProductActive({'ProductActive': false}), isFalse);
      expect(ShoppingRepository.isProductActive({'ProductActive': null}), isFalse);
      expect(ShoppingRepository.isProductActive({}), isFalse);
      expect(ShoppingRepository.isProductActive({'ProductActive': 'true'}), isFalse);
      expect(ShoppingRepository.isProductActive({'ProductActive': 'TRUE'}), isFalse);
      expect(ShoppingRepository.isProductActive({'ProductActive': 1}), isFalse);
      expect(ShoppingRepository.isProductActive({'productActive': true}), isFalse);
      expect(ShoppingRepository.isProductActive({'productactive': true}), isFalse);
    });
  });
}
