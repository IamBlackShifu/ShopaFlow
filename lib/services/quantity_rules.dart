bool usesFractionalQuantity({
  required bool isWeightBusiness,
  String? unitOfMeasure,
}) {
  return isWeightBusiness || (unitOfMeasure?.trim().isNotEmpty ?? false);
}

double quantityStep({
  required bool isWeightBusiness,
  String? unitOfMeasure,
}) {
  if (isWeightBusiness) return 0.25;
  if (unitOfMeasure?.trim().isNotEmpty ?? false) return 0.5;
  return 1;
}
