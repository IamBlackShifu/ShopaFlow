import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'printer_service_interface.dart';
import 'bluetooth_printer_service.dart';
import 'sunmi_printer_service.dart';

/// Unified printer manager that handles both Bluetooth and Sunmi printers
class PrinterManager extends ChangeNotifier {
  PrinterServiceInterface? _activePrinter;
  final BluetoothPrinterService _bluetoothService = BluetoothPrinterService();
  final SunmiPrinterService _sunmiService = SunmiPrinterService();
  PrinterType _selectedType = PrinterType.bluetooth;

  PrinterServiceInterface? get activePrinter => _activePrinter;
  BluetoothPrinterService get bluetoothService => _bluetoothService;
  SunmiPrinterService get sunmiService => _sunmiService;
  PrinterType get selectedType => _selectedType;

  bool get isConnected => _activePrinter?.isConnected ?? false;
  String get connectionStatus =>
      _activePrinter?.connectionStatus ?? 'No printer selected';
  int get paperSize => _activePrinter?.paperSize ?? 58;

  PrinterManager() {
    // Listen to changes in both services
    _bluetoothService.addListener(_onServiceUpdate);
    _sunmiService.addListener(_onServiceUpdate);

    // Default to Bluetooth
    _activePrinter = _bluetoothService;
    _restorePrinterSelection();
  }

  Future<void> _restorePrinterSelection() async {
    final prefs = await SharedPreferences.getInstance();
    final selected = prefs.getString('printer_type');
    if (selected == 'sunmi') {
      await switchPrinterType(PrinterType.sunmi);
    } else {
      await switchPrinterType(PrinterType.bluetooth);
    }
  }

  void _onServiceUpdate() {
    notifyListeners();
  }

  /// Switch between printer types
  Future<void> switchPrinterType(PrinterType type) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      'printer_type',
      type == PrinterType.sunmi ? 'sunmi' : 'bluetooth',
    );
    if (_selectedType == type) return;

    _selectedType = type;

    switch (type) {
      case PrinterType.bluetooth:
        _activePrinter = _bluetoothService;
        break;
      case PrinterType.sunmi:
        _activePrinter = _sunmiService;
        // Automatically check if Sunmi printer is available
        await _sunmiService.checkAvailability();
        break;
    }

    notifyListeners();
  }

  /// Check availability of the current printer type
  Future<bool> checkAvailability() async {
    if (_activePrinter == null) return false;
    return await _activePrinter!.checkAvailability();
  }

  /// Scan for printers (mainly for Bluetooth)
  Future<void> scanForPrinters() async {
    if (_activePrinter == null) return;
    await _activePrinter!.scanForPrinters();
  }

  /// Connect to printer
  Future<bool> connect() async {
    if (_activePrinter == null) return false;
    return await _activePrinter!.connect();
  }

  Future<bool> ensureConnected() async {
    if (_activePrinter == null) return false;
    if (_activePrinter is BluetoothPrinterService) {
      return await (_activePrinter as BluetoothPrinterService)
          .ensureConnected();
    }
    if (_activePrinter is SunmiPrinterService) {
      return await (_activePrinter as SunmiPrinterService).checkAvailability();
    }
    return await _activePrinter!.checkAvailability();
  }

  /// Disconnect from printer
  Future<void> disconnect() async {
    if (_activePrinter == null) return;
    await _activePrinter!.disconnect();
  }

  /// Set paper size
  void setPaperSize(int size) {
    if (_activePrinter == null) return;
    _activePrinter!.setPaperSize(size);
  }

  /// Print test receipt
  Future<bool> printTestReceipt({String? storeName}) async {
    if (_activePrinter == null) return false;
    return await _activePrinter!.printTestReceipt(storeName: storeName);
  }

  /// Print actual sales receipt
  Future<bool> printReceipt({
    required String receiptNumber,
    required DateTime saleDate,
    required List<Map<String, dynamic>> items,
    required double total,
    required String paymentMethod,
    double discountAmount = 0,
    String? storeName,
    String? storeAddress,
  }) async {
    if (_activePrinter == null) return false;
    return await _activePrinter!.printReceipt(
      receiptNumber: receiptNumber,
      saleDate: saleDate,
      items: items,
      total: total,
      paymentMethod: paymentMethod,
      discountAmount: discountAmount,
      storeName: storeName,
      storeAddress: storeAddress,
    );
  }

  /// Check connection status
  Future<void> checkConnectionStatus() async {
    if (_activePrinter == null) return;
    await _activePrinter!.checkConnectionStatus();
  }

  @override
  void dispose() {
    _bluetoothService.removeListener(_onServiceUpdate);
    _sunmiService.removeListener(_onServiceUpdate);
    _bluetoothService.dispose();
    _sunmiService.dispose();
    super.dispose();
  }
}
