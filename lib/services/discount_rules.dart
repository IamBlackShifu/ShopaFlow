double calculateDiscountAmount({
  required double subtotal,
  required String type,
  required double value,
}) {
  if (!subtotal.isFinite || subtotal < 0 || !value.isFinite || value < 0) {
    throw ArgumentError(
        'Subtotal and discount value must be finite and non-negative.');
  }
  switch (type) {
    case 'none':
      return 0;
    case 'percent':
      if (value > 100) {
        throw ArgumentError('Percentage discount cannot exceed 100.');
      }
      return double.parse((subtotal * value / 100).toStringAsFixed(2));
    case 'fixed':
      final appliedValue = value > subtotal ? subtotal : value;
      return double.parse(appliedValue.toStringAsFixed(2));
    default:
      throw ArgumentError.value(type, 'type', 'Unsupported discount type.');
  }
}
