import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'db_service.dart';

const _tenantHealthWriteInterval = Duration(minutes: 15);

class SyncRunResult {
  final bool configured;
  final int attempted;
  final int synced;
  final int failed;
  final String? message;

  const SyncRunResult({
    required this.configured,
    required this.attempted,
    required this.synced,
    required this.failed,
    this.message,
  });
}

class PullRunResult {
  final bool configured;
  final int records;
  final String? message;

  const PullRunResult({
    required this.configured,
    required this.records,
    this.message,
  });
}

class FirebaseSyncService {
  FirebaseSyncService({
    required DatabaseService databaseService,
    FirebaseFirestore? firestore,
  })  : _databaseService = databaseService,
        _firestore = firestore;

  final DatabaseService _databaseService;
  final FirebaseFirestore? _firestore;

  Future<SyncRunResult> syncPendingChanges(
      {int limit = 50, bool retryFailed = true}) async {
    if (Firebase.apps.isEmpty) {
      return const SyncRunResult(
        configured: false,
        attempted: 0,
        synced: 0,
        failed: 0,
        message:
            'Firebase is not initialized yet. Run FlutterFire configure and initialize Firebase in main().',
      );
    }

    if (retryFailed) {
      await _databaseService.retryFailedSyncItems();
    }
    final pending = List<Map<String, dynamic>>.from(
      await _databaseService.getPendingSyncQueue(
          limit: limit, includeFailed: retryFailed),
    );
    pending.sort((a, b) => _syncPriority(a).compareTo(_syncPriority(b)));
    var synced = 0;
    var failed = 0;
    final firestore = _firestore ?? FirebaseFirestore.instance;

    for (final queueItem in pending) {
      final queueId = queueItem['id']?.toString();
      if (queueId == null || queueId.isEmpty) continue;

      try {
        await _pushQueueItem(firestore, queueItem);
        await _databaseService.markSyncQueueItemSynced(queueId);
        synced++;
      } catch (error) {
        failed++;
        await _databaseService.markSyncQueueItemFailed(
            queueId, error.toString());
      }
    }

    await _publishTenantHealth(firestore, failed);

    return SyncRunResult(
      configured: true,
      attempted: pending.length,
      synced: synced,
      failed: failed,
    );
  }

  int _syncPriority(Map<String, dynamic> queueItem) {
    switch (queueItem['entity_type']?.toString()) {
      case 'company':
        return 0;
      case 'store':
        return 1;
      case 'app_user':
        return 2;
      case 'register':
        return 3;
      case 'product':
      case 'customer':
        return 4;
      case 'sale':
      case 'sale_item':
      case 'inventory_movement':
      case 'expense':
        return 5;
      default:
        return 9;
    }
  }

  Future<PullRunResult> pullCompanyData({
    required String companyId,
    required String storeId,
    String? userId,
    Duration? minimumInterval,
  }) async {
    if (Firebase.apps.isEmpty) {
      return const PullRunResult(
        configured: false,
        records: 0,
        message: 'Firebase is not initialized yet.',
      );
    }

    final firestore = _firestore ?? FirebaseFirestore.instance;
    final companyRef = firestore.collection('companies').doc(companyId);
    final throttleKey = 'last_cloud_pull_attempt_${companyId}_$storeId';
    try {
      final preferences = await SharedPreferences.getInstance();
      if (minimumInterval != null) {
        final previousAttempt = preferences.getInt(throttleKey);
        if (previousAttempt != null &&
            DateTime.now().millisecondsSinceEpoch - previousAttempt <
                minimumInterval.inMilliseconds) {
          return const PullRunResult(
            configured: true,
            records: 0,
            message: 'Cloud refresh is within the automatic refresh interval.',
          );
        }
      }
      await preferences.setInt(
          throttleKey, DateTime.now().millisecondsSinceEpoch);
    } on Exception catch (error) {
      debugPrint('Unable to apply local cloud-pull throttle: $error');
    }
    var records = 0;
    try {
      final companySnap = await companyRef.get();
      final storeSnap =
          await companyRef.collection('stores').doc(storeId).get();
      DocumentSnapshot<Map<String, dynamic>>? userSnap;
      if (userId != null && userId.trim().isNotEmpty) {
        userSnap = await companyRef.collection('users').doc(userId).get();
      }
      if (companySnap.exists &&
          storeSnap.exists &&
          (userSnap == null || userSnap.exists)) {
        final company = _cleanFirestoreData(companySnap.data() ?? {})
          ..['id'] = companySnap.id;
        final store = _cleanFirestoreData(storeSnap.data() ?? {})
          ..['id'] = storeSnap.id;
        final user = _cleanFirestoreData(userSnap?.data() ?? {})
          ..['id'] = userSnap?.id ?? userId
          ..['company_id'] = companyId
          ..['store_id'] = storeId;
        await _databaseService.upsertRemoteCompanyProfile(
          company: company,
          store: store,
          user: user,
        );
        records += 3;
      }

      for (final entry in const {
        'products': 'products',
        'sales': 'sales',
        'sale_items': 'sale_items',
        'customers': 'customers',
        'inventory_movements': 'inventory_movements',
        'sale_actions': 'sale_actions',
        'expenses': 'expenses',
      }.entries) {
        final snapshot = await companyRef
            .collection(entry.key)
            .where('store_id', isEqualTo: storeId)
            .get();
        final rows = snapshot.docs.map((doc) {
          final data = _cleanFirestoreData(doc.data());
          data['sync_id'] ??= doc.id;
          return data;
        }).toList();
        await _databaseService.upsertRemoteRows(entry.value, rows);
        records += rows.length;
      }
      final categorySnapshot = await companyRef.collection('categories').get();
      final categories = categorySnapshot.docs.map((doc) {
        final data = _cleanFirestoreData(doc.data());
        data['sync_id'] ??= doc.id;
        return data;
      }).toList();
      await _databaseService.upsertRemoteRows('categories', categories);
      records += categories.length;
    } catch (error) {
      return PullRunResult(
          configured: true, records: records, message: error.toString());
    }

    return PullRunResult(configured: true, records: records);
  }

  Future<void> _publishTenantHealth(
      FirebaseFirestore firestore, int failed) async {
    final companyId = _databaseService.companyId;
    final storeId = _databaseService.storeId;
    if (companyId == DatabaseService.defaultCompanyId ||
        storeId == DatabaseService.defaultStoreId) {
      return;
    }

    final key = 'last_tenant_health_write_${companyId}_$storeId';
    try {
      final preferences = await SharedPreferences.getInstance();
      final now = DateTime.now();
      final previousWrite = preferences.getInt(key);
      if (previousWrite != null &&
          now.millisecondsSinceEpoch - previousWrite <
              _tenantHealthWriteInterval.inMilliseconds) {
        return;
      }

      await preferences.setInt(key, now.millisecondsSinceEpoch);
      final pendingCount = await _databaseService.getRetryableSyncCount();
      final status = failed > 0
          ? 'attention'
          : pendingCount > 0
              ? 'pending'
              : 'healthy';
      await firestore
          .collection('platform_tenant_health')
          .doc('${companyId}__$storeId')
          .set({
        'company_id': companyId,
        'store_id': storeId,
        'last_attempt_at': FieldValue.serverTimestamp(),
        'status': status,
        'pending_count': pendingCount,
        'failed_count': failed,
      });
    } on FirebaseException catch (error) {
      debugPrint('Unable to publish tenant sync health: $error');
    } on Exception catch (error) {
      debugPrint('Unable to prepare tenant sync health: $error');
    }
  }

  Future<void> _pushQueueItem(
      FirebaseFirestore firestore, Map<String, dynamic> queueItem) async {
    final payload = jsonDecode(queueItem['payload_json']?.toString() ?? '{}')
        as Map<String, dynamic>;
    final entityType = queueItem['entity_type']?.toString() ?? '';
    final entityId = queueItem['entity_id']?.toString() ?? '';
    final operation = queueItem['operation']?.toString() ?? '';
    final companyId =
        queueItem['company_id']?.toString() ?? DatabaseService.defaultCompanyId;

    if (entityType.isEmpty || entityId.isEmpty) {
      throw StateError('Sync queue item is missing entity metadata.');
    }
    final docData = {
      ...payload,
      'sync_meta': {
        'operation': queueItem['operation'],
        'queue_id': queueItem['id'],
        'synced_at': FieldValue.serverTimestamp(),
      },
    };

    if (entityType == 'inventory_movement') {
      await _applyInventoryMovement(
        firestore,
        companyId,
        entityId,
        docData,
      );
      return;
    }

    if (entityType == 'company') {
      await firestore
          .collection('companies')
          .doc(companyId)
          .set(docData, SetOptions(merge: true));
      return;
    }

    final collectionName = _collectionNameFor(entityType);
    if (entityType == 'app_user') {
      final batch = firestore.batch();
      batch.set(
        firestore
            .collection('companies')
            .doc(companyId)
            .collection(collectionName)
            .doc(entityId),
        docData,
        SetOptions(merge: true),
      );
      batch.set(
        firestore
            .collection('user_memberships')
            .doc(entityId)
            .collection('companies')
            .doc(companyId),
        {
          'company_id': companyId,
          'user_id': entityId,
          'role': payload['role'] ?? 'cashier',
          'company_name': payload['company_name'],
          'store_id': payload['store_id'],
          'register_id': payload['register_id'],
          'updated_at': FieldValue.serverTimestamp(),
        },
        SetOptions(merge: true),
      );
      await batch.commit();
      return;
    }

    if (entityType == 'product' && operation != 'create') {
      final productRef = firestore
          .collection('companies')
          .doc(companyId)
          .collection('products')
          .doc(entityId);
      await firestore.runTransaction((transaction) async {
        final productSnapshot = await transaction.get(productRef);
        if (!productSnapshot.exists) {
          throw StateError(
            'Cannot sync product update: product $entityId does not exist online.',
          );
        }
        final currentVersion =
            (productSnapshot.data()?['version'] as num?)?.toInt() ?? 1;
        final updateData = Map<String, dynamic>.from(docData)
          ..remove('stock_quantity')
          ..remove('version')
          ..['version'] = currentVersion + 1
          ..['sync_status'] = 'synced';
        transaction.update(productRef, updateData);
      });
      return;
    }

    await firestore
        .collection('companies')
        .doc(companyId)
        .collection(collectionName)
        .doc(entityId)
        .set(docData, SetOptions(merge: true));
  }

  Future<void> _applyInventoryMovement(
    FirebaseFirestore firestore,
    String companyId,
    String movementId,
    Map<String, dynamic> movementData,
  ) async {
    final productSyncId =
        movementData['product_sync_id']?.toString().trim() ?? '';
    final quantityDelta = (movementData['quantity_delta'] as num?)?.toDouble();
    if (productSyncId.isEmpty ||
        quantityDelta == null ||
        !quantityDelta.isFinite ||
        quantityDelta == 0) {
      throw StateError(
        'Inventory movement $movementId is missing a valid product or quantity delta.',
      );
    }

    final companyRef = firestore.collection('companies').doc(companyId);
    final movementRef =
        companyRef.collection('inventory_movements').doc(movementId);
    final productRef = companyRef.collection('products').doc(productSyncId);

    await firestore.runTransaction((transaction) async {
      final movementSnapshot = await transaction.get(movementRef);
      if (movementSnapshot.exists &&
          movementSnapshot.data()?['stock_applied'] == true) {
        return;
      }

      final productSnapshot = await transaction.get(productRef);
      if (!productSnapshot.exists) {
        throw StateError(
          'Inventory movement $movementId references missing product $productSyncId.',
        );
      }

      final currentProduct = productSnapshot.data()!;
      final currentStock =
          (currentProduct['stock_quantity'] as num?)?.toDouble();
      if (currentStock == null || !currentStock.isFinite) {
        throw StateError(
          'Product $productSyncId has an invalid online stock quantity.',
        );
      }

      if (movementSnapshot.exists) {
        final existingMovement = movementSnapshot.data()!;
        final existingDelta =
            (existingMovement['quantity_delta'] as num?)?.toDouble();
        if (existingMovement['company_id'] != companyId ||
            existingMovement['product_sync_id'] != productSyncId ||
            existingDelta == null ||
            (existingDelta - quantityDelta).abs() > 0.000001) {
          throw StateError(
            'Inventory movement $movementId conflicts with its existing online record.',
          );
        }
      }

      final version = (currentProduct['version'] as num?)?.toInt() ?? 1;
      transaction.update(productRef, {
        'stock_quantity': currentStock + quantityDelta,
        'updated_at': FieldValue.serverTimestamp(),
        'sync_status': 'synced',
        'version': version + 1,
        'sync_meta': {
          'stock_movement_id': movementId,
          'synced_at': FieldValue.serverTimestamp(),
        },
      });

      if (movementSnapshot.exists) {
        transaction.update(movementRef, {
          'stock_applied': true,
          'sync_meta': movementData['sync_meta'],
        });
      } else {
        transaction.set(movementRef, {
          ...movementData,
          'stock_applied': true,
        });
      }
    });
  }

  String _collectionNameFor(String entityType) {
    switch (entityType) {
      case 'store':
        return 'stores';
      case 'app_user':
        return 'users';
      case 'product':
        return 'products';
      case 'category':
        return 'categories';
      case 'sale':
        return 'sales';
      case 'sale_item':
        return 'sale_items';
      case 'customer':
        return 'customers';
      case 'inventory_movement':
        return 'inventory_movements';
      case 'sale_action':
        return 'sale_actions';
      case 'expense':
        return 'expenses';
      default:
        return entityType;
    }
  }

  Map<String, dynamic> _cleanFirestoreData(Map<String, dynamic> data) {
    return data.map((key, value) => MapEntry(key, _cleanFirestoreValue(value)));
  }

  dynamic _cleanFirestoreValue(dynamic value) {
    if (value is Timestamp) return value.toDate().toIso8601String();
    if (value is Map<String, dynamic>) return _cleanFirestoreData(value);
    if (value is List) return value.map(_cleanFirestoreValue).toList();
    return value;
  }
}
