import 'package:flutter_test/flutter_test.dart';
import 'package:shopaflow/services/discount_rules.dart';

void main() {
  test('calculates a rounded percentage discount', () {
    expect(
      calculateDiscountAmount(subtotal: 39.99, type: 'percent', value: 15),
      6.0,
    );
  });

  test('caps a fixed discount at the subtotal', () {
    expect(
      calculateDiscountAmount(subtotal: 30, type: 'fixed', value: 10),
      10,
    );
    expect(
      calculateDiscountAmount(subtotal: 30, type: 'fixed', value: 31),
      30,
    );
  });

  test('rejects invalid percentage and non-finite values', () {
    expect(
      () => calculateDiscountAmount(subtotal: 30, type: 'percent', value: 101),
      throwsArgumentError,
    );
    expect(
      () => calculateDiscountAmount(
          subtotal: double.infinity, type: 'none', value: 0),
      throwsArgumentError,
    );
  });
}
