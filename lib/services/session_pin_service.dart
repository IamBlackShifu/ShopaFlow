import 'package:flutter_secure_storage/flutter_secure_storage.dart';

enum PinAttemptStatus { accepted, rejected, lockedOut }

class PinAttemptResult {
  const PinAttemptResult(this.status, {this.retryAfter});

  final PinAttemptStatus status;
  final Duration? retryAfter;
}

class SessionPinService {
  SessionPinService({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  static const _maxAttempts = 5;
  static const _lockoutDuration = Duration(seconds: 30);

  final FlutterSecureStorage _storage;

  String _key(String userId, String name) => 'session_pin_${userId}_$name';

  Future<bool> isConfigured(String userId) async {
    return await _storage.read(key: _key(userId, 'value')) != null;
  }

  Future<void> setPin(String userId, String pin) async {
    await _storage.write(key: _key(userId, 'value'), value: pin);
    await _storage.delete(key: _key(userId, 'attempts'));
    await _storage.delete(key: _key(userId, 'locked_until'));
  }

  Future<PinAttemptResult> verify(String userId, String pin) async {
    final lockUntil = int.tryParse(
        await _storage.read(key: _key(userId, 'locked_until')) ?? '');
    final now = DateTime.now().millisecondsSinceEpoch;
    if (lockUntil != null && lockUntil > now) {
      return PinAttemptResult(
        PinAttemptStatus.lockedOut,
        retryAfter: Duration(milliseconds: lockUntil - now),
      );
    }

    final savedPin = await _storage.read(key: _key(userId, 'value'));
    if (savedPin == null) {
      throw StateError('A session PIN has not been configured.');
    }
    if (savedPin == pin) {
      await _storage.delete(key: _key(userId, 'attempts'));
      await _storage.delete(key: _key(userId, 'locked_until'));
      return const PinAttemptResult(PinAttemptStatus.accepted);
    }

    final attempts = int.tryParse(
            await _storage.read(key: _key(userId, 'attempts')) ?? '') ??
        0;
    final nextAttempts = attempts + 1;
    if (nextAttempts >= _maxAttempts) {
      await _storage.delete(key: _key(userId, 'attempts'));
      await _storage.write(
        key: _key(userId, 'locked_until'),
        value: '${now + _lockoutDuration.inMilliseconds}',
      );
      return const PinAttemptResult(
        PinAttemptStatus.lockedOut,
        retryAfter: _lockoutDuration,
      );
    }

    await _storage.write(
      key: _key(userId, 'attempts'),
      value: '$nextAttempts',
    );
    return const PinAttemptResult(PinAttemptStatus.rejected);
  }

  Future<void> clear(String userId) async {
    await _storage.delete(key: _key(userId, 'value'));
    await _storage.delete(key: _key(userId, 'attempts'));
    await _storage.delete(key: _key(userId, 'locked_until'));
  }
}
