import 'package:flutter_test/flutter_test.dart';
import 'package:shopaflow/services/quantity_rules.dart';

void main() {
  group('product quantity rules', () {
    test('only measured shop products allow fractional quantities', () {
      expect(
        usesFractionalQuantity(
          isWeightBusiness: false,
          unitOfMeasure: null,
        ),
        isFalse,
      );
      expect(
        usesFractionalQuantity(
          isWeightBusiness: false,
          unitOfMeasure: ' box ',
        ),
        isTrue,
      );
    });

    test('fractional steps are 0.5 for measured shop products', () {
      expect(
        quantityStep(
          isWeightBusiness: false,
          unitOfMeasure: 'box',
        ),
        0.5,
      );
      expect(
        quantityStep(
          isWeightBusiness: false,
          unitOfMeasure: null,
        ),
        1,
      );
    });

    test('butchery quantities keep their 0.25 kg increment', () {
      expect(
        usesFractionalQuantity(
          isWeightBusiness: true,
          unitOfMeasure: null,
        ),
        isTrue,
      );
      expect(
        quantityStep(
          isWeightBusiness: true,
          unitOfMeasure: null,
        ),
        0.25,
      );
    });
  });
}
