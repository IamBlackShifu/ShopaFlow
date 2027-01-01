import 'dart:convert';

import 'package:path/path.dart';
import 'package:sqflite/sqflite.dart';
import 'package:uuid/uuid.dart';

import 'discount_rules.dart';

class InsufficientStockException implements Exception {
  InsufficientStockException({
    required this.productId,
    required this.available,
    required this.requested,
    this.productName,
  });

  final Object? productId;
  final double available;
  final double requested;
  final String? productName;

  @override
  String toString() {
    final name = productName == null || productName!.trim().isEmpty
        ? 'Product $productId'
        : productName!;
    return '$name only has $available in stock. Requested $requested.';
  }
}

class DatabaseService {
  static Database? _database;
  static const int _dbVersion = 8;
  static const String defaultCompanyId = 'local-company';
  static const String defaultStoreId = 'local-store';
  static const String defaultRegisterId = 'local-register';
  static const String defaultUserId = 'local-owner';
  static const String _pendingSync = 'pending';
  static const String _synced = 'synced';

  final Uuid _uuid = const Uuid();
  String _companyId = defaultCompanyId;
  String _storeId = defaultStoreId;
  String _registerId = defaultRegisterId;
  String _userId = defaultUserId;
  String _role = 'owner';

  String get companyId => _companyId;
  String get storeId => _storeId;
  String get registerId => _registerId;
  String get userId => _userId;
  String get role => _role;

  void configureTenant({
    required String companyId,
    required String storeId,
    String? registerId,
    required String userId,
    required String role,
  }) {
    _companyId = companyId.trim().isEmpty ? defaultCompanyId : companyId.trim();
    _storeId = storeId.trim().isEmpty ? defaultStoreId : storeId.trim();
    _registerId = (registerId == null || registerId.trim().isEmpty)
        ? '${_storeId}_register'
        : registerId.trim();
    _userId = userId.trim().isEmpty ? defaultUserId : userId.trim();
    _role = role.trim().isEmpty ? 'cashier' : role.trim().toLowerCase();
  }

  Future<Database> get database async {
    if (_database != null) return _database!;
    _database = await _initDatabase();
    return _database!;
  }

  Future<Database> _initDatabase() async {
    String path = join(await getDatabasesPath(), 'shopaflow.db');
    return await openDatabase(
      path,
      version: _dbVersion,
      onCreate: _onCreate,
      onUpgrade: _onUpgrade,
      onOpen: _onOpen,
    );
  }

  Future<void> _onCreate(Database db, int version) async {
    await db.execute('''
      CREATE TABLE products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        store_id TEXT NOT NULL DEFAULT '$defaultStoreId',
        name TEXT NOT NULL,
        description TEXT,
        price REAL NOT NULL,
        cost REAL,
        stock_quantity REAL NOT NULL DEFAULT 0,
        min_stock_level REAL DEFAULT 0,
        barcode TEXT,
        category TEXT,
        sku TEXT,
        unit_of_measure TEXT,
        created_at TEXT,
        updated_at TEXT,
        created_by TEXT DEFAULT '$defaultUserId',
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1
      )
    ''');

    await db.execute('''
      CREATE TABLE sales (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        store_id TEXT NOT NULL DEFAULT '$defaultStoreId',
        register_id TEXT NOT NULL DEFAULT '$defaultRegisterId',
        subtotal_amount REAL NOT NULL DEFAULT 0,
        discount_amount REAL NOT NULL DEFAULT 0,
        discount_type TEXT NOT NULL DEFAULT 'none',
        discount_value REAL NOT NULL DEFAULT 0,
        total_amount REAL NOT NULL,
        payment_method TEXT NOT NULL,
        sale_date TEXT NOT NULL,
        receipt_number TEXT NOT NULL,
        sale_type TEXT NOT NULL DEFAULT 'completed',
        allow_negative_sale INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        created_by TEXT DEFAULT '$defaultUserId',
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1
      )
    ''');

    await db.execute('''
      CREATE TABLE sale_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        store_id TEXT NOT NULL DEFAULT '$defaultStoreId',
        sale_id INTEGER NOT NULL,
        sale_sync_id TEXT,
        product_id INTEGER NOT NULL,
        product_sync_id TEXT,
        unit_of_measure TEXT,
        quantity REAL NOT NULL,
        unit_price REAL NOT NULL,
        total_price REAL NOT NULL,
        created_at TEXT,
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products (id)
      )
    ''');

    await _createExpenseTable(db);

    await db.execute('''
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        store_id TEXT NOT NULL DEFAULT '$defaultStoreId',
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        address TEXT,
        created_at TEXT,
        updated_at TEXT,
        created_by TEXT DEFAULT '$defaultUserId',
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1
      )
    ''');

    await _createSaasTables(db);
    await _createIndexes(db);
  }

  Future<void> _onUpgrade(Database db, int oldVersion, int newVersion) async {
    if (oldVersion < 2) {
      await db.transaction((txn) async {
        await txn.execute('ALTER TABLE products RENAME TO products_old');
        await txn.execute('''
          CREATE TABLE products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT,
            price REAL NOT NULL,
            cost REAL,
            stock_quantity REAL NOT NULL DEFAULT 0,
            min_stock_level REAL DEFAULT 0,
            barcode TEXT,
            category TEXT,
            sku TEXT,
            created_at TEXT,
            updated_at TEXT
          )
        ''');
        await txn.execute('''
          INSERT INTO products (
            id, name, description, price, cost, stock_quantity, min_stock_level,
            barcode, category, sku, created_at, updated_at
          )
          SELECT
            id, name, description, price, cost,
            CAST(stock_quantity AS REAL),
            CAST(min_stock_level AS REAL),
            barcode, category, sku, created_at, updated_at
          FROM products_old
        ''');
        await txn.execute('DROP TABLE products_old');

        await txn.execute('ALTER TABLE sale_items RENAME TO sale_items_old');
        await txn.execute('''
          CREATE TABLE sale_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sale_id INTEGER NOT NULL,
            product_id INTEGER NOT NULL,
            quantity REAL NOT NULL,
            unit_price REAL NOT NULL,
            total_price REAL NOT NULL,
            FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products (id)
          )
        ''');
        await txn.execute('''
          INSERT INTO sale_items (id, sale_id, product_id, quantity, unit_price, total_price)
          SELECT id, sale_id, product_id, CAST(quantity AS REAL), unit_price, total_price
          FROM sale_items_old
        ''');
        await txn.execute('DROP TABLE sale_items_old');
      });
    }

    if (oldVersion < 3) {
      await db.transaction((txn) async {
        await _addSyncColumns(txn);
        await _createSaasTables(txn);
        await _createIndexes(txn);
      });
    }
    if (oldVersion < 4) {
      await _createSaasTables(db);
    }
    if (oldVersion < 5) {
      await _createAuditTables(db);
      await _addSaleAuditColumns(db);
      await _addSaleActionColumns(db);
    }
    if (oldVersion < 6) {
      await _createAuditTables(db);
      await _addSaleAuditColumns(db);
      await _addSaleActionColumns(db);
    }
    if (oldVersion < 7) {
      await _addColumnIfMissing(db, 'products', 'unit_of_measure', 'TEXT');
      await _addColumnIfMissing(db, 'sale_items', 'unit_of_measure', 'TEXT');
    }
    if (oldVersion < 8) {
      await _addColumnIfMissing(
          db, 'sales', 'subtotal_amount', 'REAL NOT NULL DEFAULT 0');
      await _addColumnIfMissing(
          db, 'sales', 'discount_amount', 'REAL NOT NULL DEFAULT 0');
      await _addColumnIfMissing(
          db, 'sales', 'discount_type', "TEXT NOT NULL DEFAULT 'none'");
      await _addColumnIfMissing(
          db, 'sales', 'discount_value', 'REAL NOT NULL DEFAULT 0');
      await db.execute(
          'UPDATE sales SET subtotal_amount = total_amount WHERE subtotal_amount = 0 AND discount_amount = 0');
      await _createExpenseTable(db);
      await _createIndexes(db);
    }
  }

  Future<void> _onOpen(Database db) async {
    await _createSaasTables(db);
    await _createExpenseTable(db);
    await _addColumnIfMissing(db, 'companies', 'owner_user_id', 'TEXT');
    await _addColumnIfMissing(
        db, 'companies', 'operating_status', "TEXT NOT NULL DEFAULT 'paused'");
    await _addColumnIfMissing(db, 'companies', 'suspension_reason', 'TEXT');
    await _addColumnIfMissing(db, 'app_users', 'store_id', 'TEXT');
    await _addColumnIfMissing(db, 'app_users', 'register_id', 'TEXT');
    await _ensureDefaultTenant(db);
    await _backfillSyncMetadata(db);
    await _createAuditTables(db);
    await _addSaleAuditColumns(db);
  }

  Future<void> _createExpenseTable(DatabaseExecutor db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL,
        store_id TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        amount REAL NOT NULL,
        expense_date TEXT NOT NULL,
        payment_method TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        created_by TEXT,
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        version INTEGER NOT NULL DEFAULT 1
      )
    ''');
  }

  Future<void> _createAuditTables(DatabaseExecutor db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS sale_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL,
        store_id TEXT NOT NULL,
        sale_id INTEGER NOT NULL,
        sale_sync_id TEXT,
        action TEXT NOT NULL,
        reason TEXT,
        performed_by TEXT,
        approved_by TEXT,
        approval_reason TEXT,
        created_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        version INTEGER NOT NULL DEFAULT 1
      )
    ''');
  }

  Future<void> _addSaleAuditColumns(DatabaseExecutor db) async {
    await _addColumnIfMissing(
        db, 'sales', 'sale_status', "TEXT NOT NULL DEFAULT 'completed'");
    await _addColumnIfMissing(
        db, 'sales', 'sale_type', "TEXT NOT NULL DEFAULT 'completed'");
    await _addColumnIfMissing(
        db, 'sales', 'allow_negative_sale', 'INTEGER NOT NULL DEFAULT 0');
    await _addColumnIfMissing(db, 'sales', 'sold_by', 'TEXT');
    await _addColumnIfMissing(db, 'sales', 'approved_by', 'TEXT');
    await _addColumnIfMissing(db, 'sales', 'approval_reason', 'TEXT');
    await _addColumnIfMissing(db, 'sales', 'cancelled_at', 'TEXT');
    await _addColumnIfMissing(db, 'sales', 'cancelled_by', 'TEXT');
    await _addColumnIfMissing(db, 'sales', 'cancellation_reason', 'TEXT');
  }

  Future<void> _addSaleActionColumns(DatabaseExecutor db) async {
    await _addColumnIfMissing(db, 'sale_actions', 'performed_by', 'TEXT');
    await _addColumnIfMissing(db, 'sale_actions', 'approved_by', 'TEXT');
    await _addColumnIfMissing(db, 'sale_actions', 'approval_reason', 'TEXT');
    await _addColumnIfMissing(db, 'sale_actions', 'action_status',
        "TEXT NOT NULL DEFAULT 'approved'");
  }

  Future<void> _createSaasTables(DatabaseExecutor db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        created_at TEXT,
        updated_at TEXT,
        created_by TEXT DEFAULT '$defaultUserId',
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS companies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_user_id TEXT,
        plan TEXT NOT NULL DEFAULT 'starter',
        subscription_status TEXT NOT NULL DEFAULT 'pending',
        operating_status TEXT NOT NULL DEFAULT 'paused',
        suspension_reason TEXT,
        created_at TEXT,
        updated_at TEXT,
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync'
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS stores (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        name TEXT NOT NULL,
        address TEXT,
        created_at TEXT,
        updated_at TEXT,
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync'
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS registers (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        store_id TEXT NOT NULL,
        name TEXT NOT NULL,
        device_label TEXT,
        created_at TEXT,
        updated_at TEXT,
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync'
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS app_users (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        store_id TEXT,
        register_id TEXT,
        name TEXT NOT NULL,
        email TEXT,
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT,
        updated_at TEXT,
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync'
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS inventory_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_id TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        store_id TEXT NOT NULL DEFAULT '$defaultStoreId',
        product_id INTEGER NOT NULL,
        product_sync_id TEXT,
        sale_id INTEGER,
        sale_sync_id TEXT,
        movement_type TEXT NOT NULL,
        quantity_delta REAL NOT NULL,
        reason TEXT,
        created_at TEXT NOT NULL,
        created_by TEXT DEFAULT '$defaultUserId',
        sync_status TEXT NOT NULL DEFAULT '$_pendingSync',
        version INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY (product_id) REFERENCES products (id),
        FOREIGN KEY (sale_id) REFERENCES sales (id)
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS sync_queue (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL DEFAULT '$defaultCompanyId',
        store_id TEXT NOT NULL DEFAULT '$defaultStoreId',
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        local_id INTEGER,
        operation TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT '$_pendingSync',
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    ''');
  }

  Future<void> _createIndexes(DatabaseExecutor db) async {
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_products_scope ON products(company_id, store_id, deleted_at)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_categories_scope ON categories(company_id, deleted_at, name)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_sales_scope_date ON sales(company_id, store_id, sale_date)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_expenses_scope_date ON expenses(company_id, store_id, expense_date)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_customers_scope ON customers(company_id, store_id, deleted_at)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_inventory_product ON inventory_movements(product_id, created_at)');
    await db.execute(
        'CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(status, created_at)');
  }

  Future<void> _addSyncColumns(DatabaseExecutor db) async {
    await _addColumnIfMissing(db, 'products', 'sync_id', 'TEXT');
    await _addColumnIfMissing(db, 'products', 'company_id',
        "TEXT NOT NULL DEFAULT '$defaultCompanyId'");
    await _addColumnIfMissing(
        db, 'products', 'store_id', "TEXT NOT NULL DEFAULT '$defaultStoreId'");
    await _addColumnIfMissing(
        db, 'products', 'created_by', "TEXT DEFAULT '$defaultUserId'");
    await _addColumnIfMissing(
        db, 'products', 'sync_status', "TEXT NOT NULL DEFAULT '$_synced'");
    await _addColumnIfMissing(db, 'products', 'deleted_at', 'TEXT');
    await _addColumnIfMissing(
        db, 'products', 'version', 'INTEGER NOT NULL DEFAULT 1');

    await _addColumnIfMissing(db, 'sales', 'sync_id', 'TEXT');
    await _addColumnIfMissing(
        db, 'sales', 'company_id', "TEXT NOT NULL DEFAULT '$defaultCompanyId'");
    await _addColumnIfMissing(
        db, 'sales', 'store_id', "TEXT NOT NULL DEFAULT '$defaultStoreId'");
    await _addColumnIfMissing(db, 'sales', 'register_id',
        "TEXT NOT NULL DEFAULT '$defaultRegisterId'");
    await _addColumnIfMissing(
        db, 'sales', 'created_by', "TEXT DEFAULT '$defaultUserId'");
    await _addColumnIfMissing(
        db, 'sales', 'sync_status', "TEXT NOT NULL DEFAULT '$_synced'");
    await _addColumnIfMissing(db, 'sales', 'deleted_at', 'TEXT');
    await _addColumnIfMissing(
        db, 'sales', 'version', 'INTEGER NOT NULL DEFAULT 1');

    await _addColumnIfMissing(db, 'sale_items', 'sync_id', 'TEXT');
    await _addColumnIfMissing(db, 'sale_items', 'company_id',
        "TEXT NOT NULL DEFAULT '$defaultCompanyId'");
    await _addColumnIfMissing(db, 'sale_items', 'store_id',
        "TEXT NOT NULL DEFAULT '$defaultStoreId'");
    await _addColumnIfMissing(db, 'sale_items', 'sale_sync_id', 'TEXT');
    await _addColumnIfMissing(db, 'sale_items', 'product_sync_id', 'TEXT');
    await _addColumnIfMissing(db, 'sale_items', 'created_at', 'TEXT');
    await _addColumnIfMissing(
        db, 'sale_items', 'sync_status', "TEXT NOT NULL DEFAULT '$_synced'");
    await _addColumnIfMissing(db, 'sale_items', 'deleted_at', 'TEXT');
    await _addColumnIfMissing(
        db, 'sale_items', 'version', 'INTEGER NOT NULL DEFAULT 1');

    await _addColumnIfMissing(db, 'customers', 'sync_id', 'TEXT');
    await _addColumnIfMissing(db, 'customers', 'company_id',
        "TEXT NOT NULL DEFAULT '$defaultCompanyId'");
    await _addColumnIfMissing(
        db, 'customers', 'store_id', "TEXT NOT NULL DEFAULT '$defaultStoreId'");
    await _addColumnIfMissing(db, 'customers', 'updated_at', 'TEXT');
    await _addColumnIfMissing(
        db, 'customers', 'created_by', "TEXT DEFAULT '$defaultUserId'");
    await _addColumnIfMissing(
        db, 'customers', 'sync_status', "TEXT NOT NULL DEFAULT '$_synced'");
    await _addColumnIfMissing(db, 'customers', 'deleted_at', 'TEXT');
    await _addColumnIfMissing(
        db, 'customers', 'version', 'INTEGER NOT NULL DEFAULT 1');
  }

  Future<void> _addColumnIfMissing(DatabaseExecutor db, String table,
      String column, String definition) async {
    final columns = await db.rawQuery('PRAGMA table_info($table)');
    final exists = columns.any((row) => row['name'] == column);
    if (!exists) {
      await db.execute('ALTER TABLE $table ADD COLUMN $column $definition');
    }
  }

  Future<void> _ensureDefaultTenant(DatabaseExecutor db) async {
    final now = DateTime.now().toIso8601String();
    await db.insert(
        'companies',
        {
          'id': defaultCompanyId,
          'name': 'Local Company',
          'plan': 'starter',
          'subscription_status': 'pending',
          'operating_status': 'paused',
          'suspension_reason': 'Awaiting subscription activation',
          'created_at': now,
          'updated_at': now,
          'sync_status': _pendingSync,
        },
        conflictAlgorithm: ConflictAlgorithm.ignore);

    await db.insert(
        'stores',
        {
          'id': defaultStoreId,
          'company_id': defaultCompanyId,
          'name': 'Main Store',
          'created_at': now,
          'updated_at': now,
          'sync_status': _pendingSync,
        },
        conflictAlgorithm: ConflictAlgorithm.ignore);

    await db.insert(
        'registers',
        {
          'id': defaultRegisterId,
          'company_id': defaultCompanyId,
          'store_id': defaultStoreId,
          'name': 'Main Register',
          'created_at': now,
          'updated_at': now,
          'sync_status': _pendingSync,
        },
        conflictAlgorithm: ConflictAlgorithm.ignore);

    await db.insert(
        'app_users',
        {
          'id': defaultUserId,
          'company_id': defaultCompanyId,
          'name': 'Owner',
          'role': 'owner',
          'created_at': now,
          'updated_at': now,
          'sync_status': _pendingSync,
        },
        conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  Future<void> _backfillSyncMetadata(DatabaseExecutor db) async {
    await _backfillTableSyncIds(db, 'categories', 'cat');
    await _backfillTableSyncIds(db, 'products', 'prd');
    await _backfillTableSyncIds(db, 'sales', 'sale');
    await _backfillTableSyncIds(db, 'sale_items', 'item');
    await _backfillTableSyncIds(db, 'customers', 'cus');
    await _backfillSaleItemReferences(db);
  }

  Future<void> _backfillTableSyncIds(
      DatabaseExecutor db, String table, String prefix) async {
    final rows = await db.query(
      table,
      columns: ['id'],
      where: 'sync_id IS NULL OR sync_id = ?',
      whereArgs: [''],
    );
    for (final row in rows) {
      await db.update(table, {'sync_id': _newSyncId(prefix)},
          where: 'id = ?', whereArgs: [row['id']]);
    }
  }

  Future<void> _backfillSaleItemReferences(DatabaseExecutor db) async {
    await db.rawUpdate('''
      UPDATE sale_items
      SET sale_sync_id = (
        SELECT sales.sync_id FROM sales WHERE sales.id = sale_items.sale_id
      )
      WHERE sale_sync_id IS NULL OR sale_sync_id = ''
    ''');
    await db.rawUpdate('''
      UPDATE sale_items
      SET product_sync_id = (
        SELECT products.sync_id FROM products WHERE products.id = sale_items.product_id
      )
      WHERE product_sync_id IS NULL OR product_sync_id = ''
    ''');
  }

  Future<void> upsertLocalCompanyProfile({
    String? companyId,
    String? storeId,
    required String companyName,
    required String ownerName,
    required String email,
    String? userId,
    String role = 'owner',
    String? storeName,
    String? storeAddress,
  }) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();
    final cleanCompanyName =
        companyName.trim().isEmpty ? 'Local Company' : companyName.trim();
    final cleanOwnerName =
        ownerName.trim().isEmpty ? 'Owner' : ownerName.trim();
    final cleanStoreName = (storeName == null || storeName.trim().isEmpty)
        ? cleanCompanyName
        : storeName.trim();
    final cleanCompanyId = (companyId == null || companyId.trim().isEmpty)
        ? _companyId
        : companyId.trim();
    final cleanStoreId =
        (storeId == null || storeId.trim().isEmpty) ? _storeId : storeId.trim();
    final cleanUserId =
        (userId == null || userId.trim().isEmpty) ? _userId : userId.trim();
    final cleanRole = role.trim().isEmpty ? 'owner' : role.trim().toLowerCase();

    _companyId = cleanCompanyId;
    _storeId = cleanStoreId;
    _registerId = '${cleanStoreId}_register';
    _userId = cleanUserId;
    _role = cleanRole;

    await db.transaction((txn) async {
      await _migrateLegacyTenantRows(
        txn,
        companyId: cleanCompanyId,
        storeId: cleanStoreId,
        userId: cleanUserId,
      );

      final existingCompany = await txn.query(
        'companies',
        columns: [
          'subscription_status',
          'operating_status',
          'suspension_reason',
        ],
        where: 'id = ?',
        whereArgs: [cleanCompanyId],
        limit: 1,
      );
      final existingSubscriptionStatus = existingCompany.isEmpty
          ? 'pending'
          : (existingCompany.first['subscription_status']?.toString() ??
              'pending');
      final existingOperatingStatus = existingCompany.isEmpty
          ? 'paused'
          : (existingCompany.first['operating_status']?.toString() ?? 'paused');
      final existingSuspensionReason = existingCompany.isEmpty
          ? 'Awaiting subscription activation'
          : (existingCompany.first['suspension_reason']?.toString() ?? '');

      await txn.insert(
          'companies',
          {
            'id': cleanCompanyId,
            'name': cleanCompanyName,
            'owner_user_id': cleanUserId,
            'plan': 'starter',
            'subscription_status': existingSubscriptionStatus,
            'operating_status': existingOperatingStatus,
            'suspension_reason': existingSuspensionReason,
            'created_at': now,
            'updated_at': now,
            'sync_status': _pendingSync,
          },
          conflictAlgorithm: ConflictAlgorithm.replace);

      await txn.insert(
          'stores',
          {
            'id': cleanStoreId,
            'company_id': cleanCompanyId,
            'name': cleanStoreName,
            'address': storeAddress?.trim(),
            'created_at': now,
            'updated_at': now,
            'sync_status': _pendingSync,
          },
          conflictAlgorithm: ConflictAlgorithm.replace);

      await txn.insert(
          'app_users',
          {
            'id': cleanUserId,
            'company_id': cleanCompanyId,
            'store_id': cleanStoreId,
            'register_id': '${cleanStoreId}_register',
            'name': cleanOwnerName,
            'email': email.trim().toLowerCase(),
            'role': cleanRole,
            'created_at': now,
            'updated_at': now,
            'sync_status': _pendingSync,
          },
          conflictAlgorithm: ConflictAlgorithm.replace);

      await _enqueueSyncChange(txn, 'company', cleanCompanyId, 'upsert', {
        'id': cleanCompanyId,
        'company_id': cleanCompanyId,
        'store_id': cleanStoreId,
        'name': cleanCompanyName,
        'owner_user_id': cleanUserId,
        'plan': 'starter',
        'subscription_status': existingSubscriptionStatus,
        'operating_status': existingOperatingStatus,
        'suspension_reason': existingSuspensionReason,
        'updated_at': now,
        'sync_status': _pendingSync,
      });
      await _enqueueSyncChange(txn, 'app_user', cleanUserId, 'upsert', {
        'id': cleanUserId,
        'company_id': cleanCompanyId,
        'store_id': cleanStoreId,
        'register_id': '${cleanStoreId}_register',
        'name': cleanOwnerName,
        'email': email.trim().toLowerCase(),
        'role': cleanRole,
        'company_name': cleanCompanyName,
        'updated_at': now,
        'sync_status': _pendingSync,
      });
      await _enqueueSyncChange(txn, 'store', cleanStoreId, 'upsert', {
        'id': cleanStoreId,
        'company_id': cleanCompanyId,
        'name': cleanStoreName,
        'address': storeAddress?.trim(),
        'updated_at': now,
        'sync_status': _pendingSync,
      });
    });
  }

  Future<void> upsertRemoteCompanyProfile({
    required Map<String, dynamic> company,
    required Map<String, dynamic> store,
    required Map<String, dynamic> user,
  }) async {
    final db = await database;
    final companyId = (company['id'] ?? _companyId).toString();
    final storeId = (store['id'] ?? user['store_id'] ?? _storeId).toString();
    final userId = (user['id'] ?? _userId).toString();
    final registerId =
        (user['register_id'] ?? '${storeId}_register').toString();
    final role = (user['role'] ?? _role).toString().toLowerCase();
    final now = DateTime.now().toIso8601String();

    _companyId = companyId;
    _storeId = storeId;
    _registerId = registerId;
    _userId = userId;
    _role = role;

    await db.transaction((txn) async {
      await txn.insert(
          'companies',
          {
            'id': companyId,
            'name': (company['name'] ?? 'Company').toString(),
            'owner_user_id': company['owner_user_id']?.toString(),
            'plan': (company['plan'] ?? 'starter').toString(),
            'subscription_status':
                (company['subscription_status'] ?? 'pending').toString(),
            'operating_status':
                (company['operating_status'] ?? 'paused').toString(),
            'suspension_reason':
                (company['suspension_reason'] ?? '').toString(),
            'created_at': (company['created_at'] ?? now).toString(),
            'updated_at': (company['updated_at'] ?? now).toString(),
            'sync_status': _synced,
          },
          conflictAlgorithm: ConflictAlgorithm.replace);

      await txn.insert(
          'stores',
          {
            'id': storeId,
            'company_id': companyId,
            'name':
                (store['name'] ?? company['name'] ?? 'Main Store').toString(),
            'address': store['address']?.toString(),
            'created_at': (store['created_at'] ?? now).toString(),
            'updated_at': (store['updated_at'] ?? now).toString(),
            'sync_status': _synced,
          },
          conflictAlgorithm: ConflictAlgorithm.replace);

      await txn.insert(
          'app_users',
          {
            'id': userId,
            'company_id': companyId,
            'store_id': storeId,
            'register_id': registerId,
            'name': (user['name'] ?? user['email'] ?? 'User').toString(),
            'email': user['email']?.toString(),
            'role': role,
            'created_at': (user['created_at'] ?? now).toString(),
            'updated_at': (user['updated_at'] ?? now).toString(),
            'sync_status': _synced,
          },
          conflictAlgorithm: ConflictAlgorithm.replace);
    });
  }

  Future<void> _migrateLegacyTenantRows(
    DatabaseExecutor db, {
    required String companyId,
    required String storeId,
    required String userId,
  }) async {
    if (companyId == defaultCompanyId && storeId == defaultStoreId) return;

    for (final table in const [
      'products',
      'sales',
      'sale_items',
      'customers',
      'inventory_movements'
    ]) {
      await db.update(
        table,
        {'company_id': companyId, 'store_id': storeId},
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [defaultCompanyId, defaultStoreId],
      );
    }

    await db.update(
      'categories',
      {'company_id': companyId},
      where: 'company_id = ?',
      whereArgs: [defaultCompanyId],
    );

    for (final table in const [
      'products',
      'sales',
      'customers',
      'inventory_movements',
      'categories'
    ]) {
      await db.update(
        table,
        {'created_by': userId},
        where: 'created_by = ?',
        whereArgs: [defaultUserId],
      );
    }

    await db.update(
      'sync_queue',
      {
        'company_id': companyId,
        'store_id': storeId,
        'updated_at': DateTime.now().toIso8601String()
      },
      where: 'company_id = ? OR store_id = ?',
      whereArgs: [defaultCompanyId, defaultStoreId],
    );
    await db.update(
      'sync_queue',
      {'entity_id': companyId, 'updated_at': DateTime.now().toIso8601String()},
      where: 'entity_type = ? AND entity_id = ?',
      whereArgs: ['company', defaultCompanyId],
    );
    await db.update(
      'sync_queue',
      {'entity_id': storeId, 'updated_at': DateTime.now().toIso8601String()},
      where: 'entity_type = ? AND entity_id = ?',
      whereArgs: ['store', defaultStoreId],
    );
    await db.update(
      'sync_queue',
      {'entity_id': userId, 'updated_at': DateTime.now().toIso8601String()},
      where: 'entity_type = ? AND entity_id = ?',
      whereArgs: ['app_user', defaultUserId],
    );

    await db.rawUpdate(
      'UPDATE sync_queue SET payload_json = REPLACE(REPLACE(REPLACE(payload_json, ?, ?), ?, ?), ?, ?)',
      [
        defaultCompanyId,
        companyId,
        defaultStoreId,
        storeId,
        defaultUserId,
        userId
      ],
    );
  }

  Future<void> migrateLegacyTenantToActive() async {
    final db = await database;
    await db.transaction((txn) async {
      await _migrateLegacyTenantRows(
        txn,
        companyId: _companyId,
        storeId: _storeId,
        userId: _userId,
      );
    });
  }

  String _newSyncId(String prefix) => '${prefix}_${_uuid.v4()}';

  Future<void> _enqueueSyncChange(
    DatabaseExecutor db,
    String entityType,
    String entityId,
    String operation,
    Map<String, dynamic> payload, {
    int? localId,
  }) async {
    final now = DateTime.now().toIso8601String();
    final syncPayload = Map<String, dynamic>.from(payload);
    if (entityType == 'product' && operation != 'create') {
      syncPayload.remove('stock_quantity');
    }
    await db.insert('sync_queue', {
      'id': _newSyncId('sync'),
      'company_id': payload['company_id'] ?? _companyId,
      'store_id': payload['store_id'] ?? _storeId,
      'entity_type': entityType,
      'entity_id': entityId,
      'local_id': localId,
      'operation': operation,
      'payload_json': jsonEncode(syncPayload),
      'status': _pendingSync,
      'retry_count': 0,
      'created_at': now,
      'updated_at': now,
    });
  }

  // Product methods
  Future<Map<String, dynamic>?> getStoreProfile() async {
    final db = await database;
    final rows = await db.query(
      'stores',
      where: 'id = ? AND company_id = ?',
      whereArgs: [_storeId, _companyId],
      limit: 1,
    );
    return rows.isEmpty ? null : rows.first;
  }

  Future<List<String>> getAllCategories() async {
    final db = await database;
    final saved = await db.query('categories',
        columns: ['name'],
        where: 'company_id = ? AND deleted_at IS NULL',
        whereArgs: [_companyId],
        orderBy: 'name COLLATE NOCASE ASC');
    final legacy = await db.rawQuery(
        'SELECT DISTINCT category AS name FROM products WHERE company_id = ? AND deleted_at IS NULL AND category IS NOT NULL AND TRIM(category) != ?',
        [_companyId, '']);
    final names = <String>{};
    for (final row in [...saved, ...legacy]) {
      final name = row['name']?.toString().trim();
      if (name != null && name.isNotEmpty) names.add(name);
    }
    return names.toList()
      ..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));
  }

  Future<String> addCategory(String categoryName) async {
    final name = categoryName.trim();
    if (name.isEmpty) throw ArgumentError('Category name is required.');
    final normalized = name.toLowerCase();
    final db = await database;
    return db.transaction((txn) async {
      final existing = await txn.query('categories',
          where: 'company_id = ? AND normalized_name = ?',
          whereArgs: [_companyId, normalized],
          limit: 1);
      if (existing.isNotEmpty) return existing.first['sync_id'].toString();
      final now = DateTime.now().toIso8601String();
      final syncId = _newSyncId('cat');
      final row = <String, dynamic>{
        'sync_id': syncId,
        'company_id': _companyId,
        'name': name,
        'normalized_name': normalized,
        'created_at': now,
        'updated_at': now,
        'created_by': _userId,
        'sync_status': _pendingSync,
        'version': 1
      };
      final id = await txn.insert('categories', row);
      await _enqueueSyncChange(txn, 'category', syncId, 'create', row,
          localId: id);
      return syncId;
    });
  }

  Future<List<Map<String, dynamic>>> getAllProducts() async {
    final db = await database;
    return await db.query(
      'products',
      where: 'company_id = ? AND store_id = ? AND deleted_at IS NULL',
      whereArgs: [_companyId, _storeId],
      orderBy: 'name ASC',
    );
  }

  Future<int> addProduct(Map<String, dynamic> product) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();
    product['sync_id'] ??= _newSyncId('prd');
    product['company_id'] = _companyId;
    product['store_id'] = _storeId;
    product['created_by'] ??= _userId;
    product['created_at'] ??= now;
    product['updated_at'] = now;
    product['sync_status'] = _pendingSync;
    product['version'] ??= 1;

    return await db.transaction((txn) async {
      final id = await txn.insert('products', product);
      final row = await txn.query('products',
          where: 'id = ?', whereArgs: [id], limit: 1);
      await _enqueueSyncChange(
          txn, 'product', product['sync_id'].toString(), 'create', row.first,
          localId: id);
      return id;
    });
  }

  Future<double> restockProduct(
    int id,
    double quantity, {
    String? reason,
  }) async {
    if (!quantity.isFinite || quantity <= 0) {
      throw ArgumentError.value(
        quantity,
        'quantity',
        'Must be a finite value greater than zero.',
      );
    }

    final db = await database;
    final now = DateTime.now().toIso8601String();
    return db.transaction((txn) async {
      final products = await txn.query(
        'products',
        where:
            'id = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      if (products.isEmpty) {
        throw StateError('Product does not belong to the active store.');
      }

      final product = products.first;
      final productSyncId = product['sync_id']?.toString();
      if (productSyncId == null || productSyncId.isEmpty) {
        throw StateError('Product is missing its sync identifier.');
      }

      await txn.rawUpdate(
        '''
        UPDATE products
        SET stock_quantity = stock_quantity + ?,
            updated_at = ?,
            sync_status = ?,
            version = version + 1
        WHERE id = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL
        ''',
        [quantity, now, _pendingSync, id, _companyId, _storeId],
      );

      final updatedProducts = await txn.query(
        'products',
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      final updatedProduct = updatedProducts.first;

      final movement = <String, dynamic>{
        'sync_id': _newSyncId('mov'),
        'company_id': _companyId,
        'store_id': _storeId,
        'product_id': id,
        'product_sync_id': productSyncId,
        'movement_type': 'restock',
        'quantity_delta': quantity,
        'reason': reason?.trim().isNotEmpty == true
            ? reason!.trim()
            : 'Stock received',
        'created_at': now,
        'created_by': _userId,
        'sync_status': _pendingSync,
        'version': 1,
      };
      final movementId = await txn.insert('inventory_movements', movement);
      final movementRow = await txn.query(
        'inventory_movements',
        where: 'id = ?',
        whereArgs: [movementId],
        limit: 1,
      );
      await _enqueueSyncChange(
        txn,
        'inventory_movement',
        movement['sync_id'].toString(),
        'create',
        movementRow.first,
        localId: movementId,
      );

      return (updatedProduct['stock_quantity'] as num).toDouble();
    });
  }

  Future<int> updateProduct(int id, Map<String, dynamic> product) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();

    return await db.transaction((txn) async {
      final existingRows = await txn.query(
        'products',
        columns: ['sync_id', 'stock_quantity'],
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      if (existingRows.isEmpty) return 0;

      final existing = existingRows.first;
      final previousStock =
          (existing['stock_quantity'] as num?)?.toDouble() ?? 0;
      final requestedStock = product.containsKey('stock_quantity')
          ? double.tryParse(product['stock_quantity']?.toString() ?? '')
          : previousStock;
      if (requestedStock == null || !requestedStock.isFinite) {
        throw ArgumentError('Product stock must be a finite number.');
      }

      product['stock_quantity'] = requestedStock;
      product['updated_at'] = now;
      product['sync_status'] = _pendingSync;
      final updated = await txn.update(
        'products',
        product,
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
      );
      await txn.rawUpdate(
        'UPDATE products SET version = version + 1 WHERE id = ?',
        [id],
      );
      final row = await txn.query(
        'products',
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      if (row.isNotEmpty) {
        final productSyncId = row.first['sync_id']?.toString();
        final quantityDelta = requestedStock - previousStock;
        if (productSyncId == null || productSyncId.isEmpty) {
          throw StateError('Product is missing its sync identifier.');
        }
        if (quantityDelta != 0) {
          final movement = <String, dynamic>{
            'sync_id': _newSyncId('mov'),
            'company_id': _companyId,
            'store_id': _storeId,
            'product_id': id,
            'product_sync_id': productSyncId,
            'movement_type': 'adjustment',
            'quantity_delta': quantityDelta,
            'reason': 'Stock manually adjusted',
            'created_at': now,
            'created_by': _userId,
            'sync_status': _pendingSync,
            'version': 1,
          };
          final movementLocalId =
              await txn.insert('inventory_movements', movement);
          await _enqueueSyncChange(
            txn,
            'inventory_movement',
            movement['sync_id'].toString(),
            'create',
            movement,
            localId: movementLocalId,
          );
        }
        await _enqueueSyncChange(
            txn, 'product', productSyncId, 'update', row.first,
            localId: id);
      }
      return updated;
    });
  }

  Future<int> deleteProduct(int id) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();
    return await db.transaction((txn) async {
      final updated = await txn.update(
        'products',
        {'deleted_at': now, 'updated_at': now, 'sync_status': _pendingSync},
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
      );
      await txn.rawUpdate(
          'UPDATE products SET version = version + 1 WHERE id = ?', [id]);
      final row = await txn.query(
        'products',
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      if (row.isNotEmpty) {
        await _enqueueSyncChange(txn, 'product',
            row.first['sync_id'].toString(), 'delete', row.first,
            localId: id);
      }
      return updated;
    });
  }

  Future<Map<String, dynamic>?> getProductById(int id) async {
    final db = await database;
    final results = await db.query(
      'products',
      where:
          'id = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL',
      whereArgs: [id, _companyId, _storeId],
    );
    return results.isNotEmpty ? results.first : null;
  }

  // Sales methods
  Future<int> addSale(
      Map<String, dynamic> sale, List<Map<String, dynamic>> items) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();
    final receiptNumber = sale['receipt_number']?.toString();
    if (receiptNumber == null || receiptNumber.isEmpty) {
      throw ArgumentError('A receipt number is required.');
    }
    final existingReceipt = await db.query(
      'sales',
      columns: ['id'],
      where:
          'receipt_number = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL',
      whereArgs: [receiptNumber, _companyId, _storeId],
      limit: 1,
    );
    if (existingReceipt.isNotEmpty) {
      throw StateError('This receipt has already been recorded.');
    }
    final totalAmount = (sale['total_amount'] as num?)?.toDouble() ?? 0.0;
    final subtotalAmount =
        (sale['subtotal_amount'] as num?)?.toDouble() ?? totalAmount;
    final discountAmount = (sale['discount_amount'] as num?)?.toDouble() ?? 0.0;
    final discountType = sale['discount_type']?.toString() ?? 'none';
    final discountValue = (sale['discount_value'] as num?)?.toDouble() ?? 0.0;
    if (!totalAmount.isFinite ||
        !subtotalAmount.isFinite ||
        !discountAmount.isFinite ||
        !discountValue.isFinite ||
        subtotalAmount < 0 ||
        discountAmount < 0 ||
        discountAmount > subtotalAmount ||
        (subtotalAmount - discountAmount - totalAmount).abs() > 0.01 ||
        !const {'none', 'percent', 'fixed'}.contains(discountType) ||
        (discountType == 'percent' &&
            (discountValue < 0 || discountValue > 100)) ||
        discountValue < 0) {
      throw ArgumentError('Sale totals and discount values are invalid.');
    }
    final expectedDiscount = calculateDiscountAmount(
      subtotal: subtotalAmount,
      type: discountType,
      value: discountValue,
    );
    if ((discountAmount - expectedDiscount).abs() > 0.01) {
      throw ArgumentError('Discount amount does not match the discount rule.');
    }
    sale['subtotal_amount'] = subtotalAmount;
    sale['discount_amount'] = discountAmount;
    sale['discount_type'] = discountType;
    sale['discount_value'] = discountValue;
    sale['sync_id'] ??= _newSyncId('sale');
    sale['company_id'] = _companyId;
    sale['store_id'] = _storeId;
    sale['register_id'] ??= _registerId;
    sale['created_by'] ??= _userId;
    sale['created_at'] = now;
    sale['sync_status'] = _pendingSync;
    sale['version'] ??= 1;
    sale['sale_status'] ??= 'completed';
    sale['sold_by'] ??= _userId;
    final allowNegative = sale['allow_negative_sale'] == true ||
        sale['allow_negative_sale'] == 1 ||
        sale['sale_type'] == 'negative';
    sale['sale_type'] ??= allowNegative ? 'negative' : 'completed';
    sale['allow_negative_sale'] = allowNegative ? 1 : 0;

    return await db.transaction((txn) async {
      final saleId = await txn.insert('sales', sale);
      final saleRow = await txn.query('sales',
          where: 'id = ?', whereArgs: [saleId], limit: 1);
      await _enqueueSyncChange(
          txn, 'sale', sale['sync_id'].toString(), 'create', saleRow.first,
          localId: saleId);

      for (var item in items) {
        final productId = item['product_id'];
        final productRows = await txn.query(
          'products',
          columns: ['sync_id', 'name', 'stock_quantity', 'unit_of_measure'],
          where:
              'id = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL',
          whereArgs: [productId, _companyId, _storeId],
          limit: 1,
        );
        if (productRows.isEmpty) {
          throw StateError('Product does not belong to the active store.');
        }
        final productRow = productRows.first;
        final productSyncId = productRow['sync_id']?.toString();

        item['sync_id'] ??= _newSyncId('item');
        item['company_id'] ??= sale['company_id'];
        item['store_id'] ??= sale['store_id'];
        item['sale_id'] = saleId;
        item['sale_sync_id'] = sale['sync_id'];
        item['product_sync_id'] = productSyncId;
        item['unit_of_measure'] ??= productRow['unit_of_measure'];
        item['created_at'] = now;
        item['sync_status'] = _pendingSync;
        item['version'] ??= 1;
        final saleItemId = await txn.insert('sale_items', item);
        final saleItemRow = await txn.query('sale_items',
            where: 'id = ?', whereArgs: [saleItemId], limit: 1);
        await _enqueueSyncChange(txn, 'sale_item', item['sync_id'].toString(),
            'create', saleItemRow.first,
            localId: saleItemId);

        double quantity;
        if (item['quantity'] is num) {
          quantity = (item['quantity'] as num).toDouble();
        } else {
          quantity = double.tryParse(item['quantity']?.toString() ?? '') ?? 0.0;
        }
        if (!quantity.isFinite || quantity <= 0) {
          throw StateError(
              'Sale item quantity must be a finite value greater than zero.');
        }

        final available =
            (productRow['stock_quantity'] as num?)?.toDouble() ?? 0.0;
        if (!allowNegative && available + 0.000001 < quantity) {
          throw InsufficientStockException(
            productId: productId,
            productName: productRow['name']?.toString(),
            available: available,
            requested: quantity,
          );
        }

        final stockUpdated = await txn.rawUpdate(
          '''
          UPDATE products
          SET stock_quantity = stock_quantity - ?,
              updated_at = ?,
              sync_status = ?,
              version = version + 1
          WHERE id = ?
            AND company_id = ?
            AND store_id = ?
            AND deleted_at IS NULL
            ${allowNegative ? '' : 'AND stock_quantity + 0.000001 >= ?'}
          ''',
          allowNegative
              ? [quantity, now, _pendingSync, productId, _companyId, _storeId]
              : [
                  quantity,
                  now,
                  _pendingSync,
                  productId,
                  _companyId,
                  _storeId,
                  quantity,
                ],
        );
        if (stockUpdated != 1) {
          throw InsufficientStockException(
            productId: productId,
            productName: productRow['name']?.toString(),
            available: available,
            requested: quantity,
          );
        }

        final movement = {
          'sync_id': _newSyncId('mov'),
          'company_id': sale['company_id'],
          'store_id': sale['store_id'],
          'product_id': productId,
          'product_sync_id': productSyncId,
          'sale_id': saleId,
          'sale_sync_id': sale['sync_id'],
          'movement_type': 'sale',
          'quantity_delta': -quantity,
          'reason': 'Sale ${sale['receipt_number']}',
          'created_at': now,
          'created_by': sale['created_by'],
          'sync_status': _pendingSync,
          'version': 1,
        };
        final movementId = await txn.insert('inventory_movements', movement);
        final movementRow = await txn.query('inventory_movements',
            where: 'id = ?', whereArgs: [movementId], limit: 1);
        await _enqueueSyncChange(
          txn,
          'inventory_movement',
          movement['sync_id'].toString(),
          'create',
          movementRow.first,
          localId: movementId,
        );
      }

      if (sale['sale_type'] == 'negative') {
        final actionSyncId = _newSyncId('action');
        final action = {
          'sync_id': actionSyncId,
          'company_id': _companyId,
          'store_id': _storeId,
          'sale_id': saleId,
          'sale_sync_id': sale['sync_id'],
          'action': 'negative_sale',
          'reason': sale['approval_reason'] ?? 'Negative stock sale',
          'performed_by': sale['sold_by'] ?? _userId,
          'approved_by': sale['approved_by'] ?? '',
          'approval_reason': sale['approval_reason'] ?? '',
          'action_status': 'approved',
          'created_at': now,
          'sync_status': _pendingSync,
          'version': 1,
        };
        await txn.insert('sale_actions', action);
        await _enqueueSyncChange(
          txn,
          'sale_action',
          actionSyncId,
          'create',
          action,
        );
      }

      return saleId;
    });
  }

  Future<List<Map<String, dynamic>>> getAllSales() async {
    final db = await database;
    return await db.query(
      'sales',
      where: 'company_id = ? AND store_id = ? AND deleted_at IS NULL',
      whereArgs: [_companyId, _storeId],
      orderBy: 'sale_date DESC',
    );
  }

  Future<void> cancelSale({
    required int saleId,
    required String reason,
    required String approvedBy,
  }) async {
    if (reason.trim().isEmpty) {
      throw ArgumentError('A cancellation reason is required.');
    }
    if (approvedBy.trim().isEmpty) {
      throw ArgumentError('Approver information is required.');
    }

    final db = await database;
    final now = DateTime.now().toIso8601String();
    await db.transaction((txn) async {
      final sales = await txn.query(
        'sales',
        where:
            'id = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL',
        whereArgs: [saleId, _companyId, _storeId],
        limit: 1,
      );
      if (sales.isEmpty) {
        throw StateError('Sale not found.');
      }
      final sale = sales.first;
      if (sale['sale_status'] == 'cancelled') {
        throw StateError('This receipt has already been cancelled.');
      }

      await txn.update(
        'sales',
        {
          'sale_status': 'cancelled',
          'cancelled_at': now,
          'cancelled_by': approvedBy.trim(),
          'cancellation_reason': reason.trim(),
          'approved_by': approvedBy.trim(),
          'approval_reason': reason.trim(),
          'action_status': 'approved',
          'sync_status': _pendingSync,
          'version': ((sale['version'] as num?)?.toInt() ?? 1) + 1,
        },
        where: 'id = ?',
        whereArgs: [saleId],
      );

      final saleRow = await txn.query('sales',
          where: 'id = ?', whereArgs: [saleId], limit: 1);
      await _enqueueSyncChange(
        txn,
        'sale',
        sale['sync_id'].toString(),
        'update',
        saleRow.first,
        localId: saleId,
      );

      final items = await txn.query(
        'sale_items',
        where: 'sale_id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [saleId, _companyId, _storeId],
      );
      for (final item in items) {
        final quantity = (item['quantity'] as num?)?.toDouble() ?? 0.0;
        final productId = item['product_id'];
        if (quantity <= 0 || productId == null) continue;

        await txn.rawUpdate(
          '''
          UPDATE products
          SET stock_quantity = stock_quantity + ?,
              sync_status = ?,
              updated_at = ?,
              version = version + 1
          WHERE id = ? AND company_id = ? AND store_id = ? AND deleted_at IS NULL
          ''',
          [
            quantity,
            _pendingSync,
            now,
            productId,
            _companyId,
            _storeId,
          ],
        );

        final productRows = await txn.query(
          'products',
          columns: ['sync_id'],
          where: 'id = ?',
          whereArgs: [productId],
          limit: 1,
        );
        final movement = {
          'sync_id': _newSyncId('mov'),
          'company_id': _companyId,
          'store_id': _storeId,
          'product_id': productId,
          'product_sync_id':
              productRows.isEmpty ? null : productRows.first['sync_id'],
          'sale_id': saleId,
          'sale_sync_id': sale['sync_id'],
          'movement_type': 'return',
          'quantity_delta': quantity,
          'reason':
              'Cancelled receipt ${sale['receipt_number']}: ${reason.trim()}',
          'created_at': now,
          'created_by': approvedBy.trim(),
          'sync_status': _pendingSync,
          'version': 1,
        };
        final movementLocalId =
            await txn.insert('inventory_movements', movement);
        await _enqueueSyncChange(
          txn,
          'inventory_movement',
          movement['sync_id'].toString(),
          'create',
          movement,
          localId: movementLocalId,
        );
      }

      final actionSyncId = _newSyncId('action');
      final action = {
        'sync_id': actionSyncId,
        'company_id': _companyId,
        'store_id': _storeId,
        'sale_id': saleId,
        'sale_sync_id': sale['sync_id'],
        'action': 'cancelled',
        'reason': reason.trim(),
        'performed_by': _userId,
        'approved_by': approvedBy.trim(),
        'approval_reason': reason.trim(),
        'created_at': now,
        'sync_status': _pendingSync,
        'version': 1,
      };
      await txn.insert('sale_actions', action);
      await _enqueueSyncChange(
        txn,
        'sale_action',
        actionSyncId,
        'create',
        action,
      );
    });
  }

  Future<List<Map<String, dynamic>>> getSalesByDate(DateTime date) async {
    final db = await database;
    final startOfDay =
        DateTime(date.year, date.month, date.day).toIso8601String();
    final endOfDay =
        DateTime(date.year, date.month, date.day, 23, 59, 59).toIso8601String();

    return await db.query(
      'sales',
      where:
          'company_id = ? AND store_id = ? AND sale_date >= ? AND sale_date <= ? AND deleted_at IS NULL',
      whereArgs: [_companyId, _storeId, startOfDay, endOfDay],
      orderBy: 'sale_date DESC',
    );
  }

  Future<List<Map<String, dynamic>>> getSaleItems(int saleId) async {
    final db = await database;
    return await db.rawQuery('''
      SELECT si.*, p.name as product_name
      FROM sale_items si
      LEFT JOIN products p ON p.id = si.product_id
      WHERE si.sale_id = ?
        AND si.company_id = ?
        AND si.store_id = ?
        AND si.deleted_at IS NULL
      ORDER BY si.id ASC
    ''', [saleId, _companyId, _storeId]);
  }

  Future<List<Map<String, dynamic>>> getSaleActions(int saleId) async {
    final db = await database;
    return await db.query(
      'sale_actions',
      where: 'sale_id = ? AND company_id = ? AND store_id = ?',
      whereArgs: [saleId, _companyId, _storeId],
      orderBy: 'created_at DESC',
    );
  }

  Future<List<Map<String, dynamic>>> getAllSaleActions() async {
    final db = await database;
    return await db.query(
      'sale_actions',
      where: 'company_id = ? AND store_id = ?',
      whereArgs: [_companyId, _storeId],
      orderBy: 'created_at DESC',
    );
  }

  Future<Map<String, dynamic>> getDailySalesSummary(DateTime date) async {
    final db = await database;
    final startOfDay =
        DateTime(date.year, date.month, date.day).toIso8601String();
    final endOfDay =
        DateTime(date.year, date.month, date.day, 23, 59, 59).toIso8601String();

    final result = await db.rawQuery('''
      SELECT
        COUNT(*) as count,
        COALESCE(SUM(total_amount), 0) as total
      FROM sales
      WHERE company_id = ? AND store_id = ?
        AND sale_date >= ? AND sale_date <= ?
        AND deleted_at IS NULL
    ''', [_companyId, _storeId, startOfDay, endOfDay]);

    return {
      'count': result.first['count'] ?? 0,
      'total': result.first['total'] ?? 0.0,
    };
  }

  Future<int> addExpense({
    required String category,
    required String description,
    required double amount,
    required DateTime expenseDate,
    String? paymentMethod,
    String? notes,
  }) async {
    if (!const {'owner', 'admin', 'manager'}.contains(_role)) {
      throw StateError('Only managers and admins can record expenses.');
    }
    if (category.trim().isEmpty || description.trim().isEmpty) {
      throw ArgumentError('Expense category and description are required.');
    }
    if (!amount.isFinite || amount <= 0) {
      throw ArgumentError('Expense amount must be greater than zero.');
    }

    final db = await database;
    final now = DateTime.now().toIso8601String();
    final expense = <String, dynamic>{
      'sync_id': _newSyncId('expense'),
      'company_id': _companyId,
      'store_id': _storeId,
      'category': category.trim(),
      'description': description.trim(),
      'amount': amount,
      'expense_date': expenseDate.toIso8601String(),
      'payment_method': paymentMethod?.trim(),
      'notes': notes?.trim(),
      'created_at': now,
      'created_by': _userId,
      'sync_status': _pendingSync,
      'version': 1,
    };
    return db.transaction((txn) async {
      final id = await txn.insert('expenses', expense);
      await _enqueueSyncChange(
        txn,
        'expense',
        expense['sync_id'].toString(),
        'create',
        expense,
        localId: id,
      );
      return id;
    });
  }

  Future<List<Map<String, dynamic>>> getExpenses({
    required DateTime start,
    required DateTime end,
  }) async {
    if (!end.isAfter(start)) {
      throw ArgumentError('Expense date range must have a positive duration.');
    }
    final db = await database;
    return db.query(
      'expenses',
      where:
          'company_id = ? AND store_id = ? AND expense_date >= ? AND expense_date < ?',
      whereArgs: [
        _companyId,
        _storeId,
        start.toIso8601String(),
        end.toIso8601String(),
      ],
      orderBy: 'expense_date DESC',
    );
  }

  // Customer methods
  Future<List<Map<String, dynamic>>> getAllCustomers() async {
    final db = await database;
    return await db.query(
      'customers',
      where: 'company_id = ? AND store_id = ? AND deleted_at IS NULL',
      whereArgs: [_companyId, _storeId],
      orderBy: 'name ASC',
    );
  }

  Future<int> addCustomer(Map<String, dynamic> customer) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();
    customer['sync_id'] ??= _newSyncId('cus');
    customer['company_id'] = _companyId;
    customer['store_id'] = _storeId;
    customer['created_by'] ??= _userId;
    customer['created_at'] ??= now;
    customer['updated_at'] = now;
    customer['sync_status'] = _pendingSync;
    customer['version'] ??= 1;

    return await db.transaction((txn) async {
      final id = await txn.insert('customers', customer);
      final row = await txn.query('customers',
          where: 'id = ?', whereArgs: [id], limit: 1);
      await _enqueueSyncChange(
          txn, 'customer', customer['sync_id'].toString(), 'create', row.first,
          localId: id);
      return id;
    });
  }

  Future<int> updateCustomer(int id, Map<String, dynamic> customer) async {
    final db = await database;
    customer['updated_at'] = DateTime.now().toIso8601String();
    customer['sync_status'] = _pendingSync;
    return await db.transaction((txn) async {
      final updated = await txn.update(
        'customers',
        customer,
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
      );
      await txn.rawUpdate(
          'UPDATE customers SET version = version + 1 WHERE id = ?', [id]);
      final row = await txn.query(
        'customers',
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      if (row.isNotEmpty) {
        await _enqueueSyncChange(txn, 'customer',
            row.first['sync_id'].toString(), 'update', row.first,
            localId: id);
      }
      return updated;
    });
  }

  Future<int> deleteCustomer(int id) async {
    final db = await database;
    final now = DateTime.now().toIso8601String();
    return await db.transaction((txn) async {
      final updated = await txn.update(
        'customers',
        {'deleted_at': now, 'updated_at': now, 'sync_status': _pendingSync},
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
      );
      await txn.rawUpdate(
          'UPDATE customers SET version = version + 1 WHERE id = ?', [id]);
      final row = await txn.query(
        'customers',
        where: 'id = ? AND company_id = ? AND store_id = ?',
        whereArgs: [id, _companyId, _storeId],
        limit: 1,
      );
      if (row.isNotEmpty) {
        await _enqueueSyncChange(txn, 'customer',
            row.first['sync_id'].toString(), 'delete', row.first,
            localId: id);
      }
      return updated;
    });
  }

  Future<List<Map<String, dynamic>>> getPendingSyncQueue(
      {int limit = 100, bool includeFailed = false}) async {
    final db = await database;
    return await db.query(
      'sync_queue',
      where: includeFailed
          ? 'company_id = ? AND status IN (?, ?)'
          : 'company_id = ? AND status = ?',
      whereArgs: includeFailed
          ? [_companyId, _pendingSync, 'failed']
          : [_companyId, _pendingSync],
      orderBy: 'created_at ASC',
      limit: limit,
    );
  }

  Future<int> getPendingSyncCount() async {
    final db = await database;
    final result = await db.rawQuery(
      'SELECT COUNT(*) AS count FROM sync_queue WHERE company_id = ? AND status = ?',
      [_companyId, _pendingSync],
    );
    return (result.first['count'] as int?) ?? 0;
  }

  Future<int> getRetryableSyncCount() async {
    final db = await database;
    final result = await db.rawQuery(
      'SELECT COUNT(*) AS count FROM sync_queue WHERE company_id = ? AND status IN (?, ?)',
      [_companyId, _pendingSync, 'failed'],
    );
    return (result.first['count'] as int?) ?? 0;
  }

  Future<int> retryFailedSyncItems() async {
    final db = await database;
    return await db.update(
      'sync_queue',
      {
        'status': _pendingSync,
        'last_error': null,
        'updated_at': DateTime.now().toIso8601String(),
      },
      where: 'company_id = ? AND status = ?',
      whereArgs: [_companyId, 'failed'],
    );
  }

  Future<int> markSyncQueueItemSynced(String queueId) async {
    final db = await database;
    return db.transaction((txn) async {
      final queueRows = await txn.query(
        'sync_queue',
        columns: ['company_id', 'entity_type', 'entity_id'],
        where: 'id = ?',
        whereArgs: [queueId],
        limit: 1,
      );
      if (queueRows.isEmpty) return 0;

      final queue = queueRows.first;
      final companyId = queue['company_id'].toString();
      final entityType = queue['entity_type'].toString();
      final entityId = queue['entity_id'].toString();
      final now = DateTime.now().toIso8601String();
      final queueUpdated = await txn.update(
        'sync_queue',
        {'status': _synced, 'updated_at': now},
        where: 'id = ?',
        whereArgs: [queueId],
      );
      if (queueUpdated == 0) return 0;

      final remainingEntityChanges = await txn.query(
        'sync_queue',
        columns: ['id'],
        where:
            'company_id = ? AND entity_type = ? AND entity_id = ? AND status IN (?, ?)',
        whereArgs: [companyId, entityType, entityId, _pendingSync, 'failed'],
        limit: 1,
      );
      if (remainingEntityChanges.isNotEmpty) return queueUpdated;

      const tableByType = <String, String>{
        'product': 'products',
        'customer': 'customers',
        'sale': 'sales',
        'sale_item': 'sale_items',
        'category': 'categories',
        'inventory_movement': 'inventory_movements',
        'sale_action': 'sale_actions',
        'company': 'companies',
        'store': 'stores',
        'register': 'registers',
        'app_user': 'app_users',
      };
      final table = tableByType[entityType];
      if (table == null) return queueUpdated;

      if (entityType == 'product') {
        if (!await _hasPendingProductChanges(txn, companyId, entityId)) {
          await txn.update(
            table,
            {'sync_status': _synced},
            where: 'sync_id = ?',
            whereArgs: [entityId],
          );
        }
      } else if (entityType == 'inventory_movement') {
        await txn.update(
          table,
          {'sync_status': _synced},
          where: 'sync_id = ?',
          whereArgs: [entityId],
        );
        final movementRows = await txn.query(
          'inventory_movements',
          columns: ['product_sync_id'],
          where: 'sync_id = ? AND company_id = ?',
          whereArgs: [entityId, companyId],
          limit: 1,
        );
        final productSyncId = movementRows.isEmpty
            ? null
            : movementRows.first['product_sync_id']?.toString();
        if (productSyncId != null &&
            productSyncId.isNotEmpty &&
            !await _hasPendingProductChanges(txn, companyId, productSyncId)) {
          await txn.update(
            'products',
            {'sync_status': _synced},
            where: 'sync_id = ? AND company_id = ?',
            whereArgs: [productSyncId, companyId],
          );
        }
      } else if (entityType == 'company' ||
          entityType == 'store' ||
          entityType == 'register' ||
          entityType == 'app_user') {
        await txn.update(
          table,
          {'sync_status': _synced, 'updated_at': now},
          where: 'id = ?',
          whereArgs: [entityId],
        );
      } else {
        await txn.update(
          table,
          {'sync_status': _synced},
          where: 'sync_id = ?',
          whereArgs: [entityId],
        );
      }

      return queueUpdated;
    });
  }

  Future<bool> _hasPendingProductChanges(
    DatabaseExecutor db,
    String companyId,
    String productSyncId,
  ) async {
    final pendingProductChanges = await db.query(
      'sync_queue',
      columns: ['id'],
      where:
          'company_id = ? AND entity_type = ? AND entity_id = ? AND status IN (?, ?)',
      whereArgs: [
        companyId,
        'product',
        productSyncId,
        _pendingSync,
        'failed',
      ],
      limit: 1,
    );
    if (pendingProductChanges.isNotEmpty) return true;

    final pendingMovementChanges = await db.rawQuery(
      '''
      SELECT 1
      FROM sync_queue q
      INNER JOIN inventory_movements m ON m.sync_id = q.entity_id
      WHERE q.company_id = ?
        AND q.entity_type = 'inventory_movement'
        AND q.status IN (?, ?)
        AND m.product_sync_id = ?
      LIMIT 1
      ''',
      [companyId, _pendingSync, 'failed', productSyncId],
    );
    return pendingMovementChanges.isNotEmpty;
  }

  Future<int> markSyncQueueItemFailed(String queueId, String error) async {
    final db = await database;
    return await db.rawUpdate('''
      UPDATE sync_queue
      SET status = ?,
          retry_count = retry_count + 1,
          last_error = ?,
          updated_at = ?
      WHERE id = ?
    ''', ['failed', error, DateTime.now().toIso8601String(), queueId]);
  }

  Future<void> upsertRemoteRows(
      String table, List<Map<String, dynamic>> rows) async {
    const allowedTables = {
      'products',
      'sales',
      'sale_items',
      'customers',
      'inventory_movements',
      'categories',
      'sale_actions',
      'expenses',
    };
    if (!allowedTables.contains(table)) {
      throw ArgumentError('Unsupported sync table: $table');
    }
    final db = await database;
    await db.transaction((txn) async {
      for (final source in rows) {
        final row = Map<String, dynamic>.from(source);
        final syncId = row['sync_id']?.toString().isNotEmpty == true
            ? row['sync_id'].toString()
            : row['id']?.toString();
        if (syncId == null || syncId.isEmpty) continue;
        row
          ..remove('id')
          ..remove('sync_meta')
          ..remove('stock_applied')
          ..['sync_id'] = syncId
          ..['company_id'] = _companyId
          ..['sync_status'] = _synced;
        if (table != 'categories')
          row['store_id'] = row['store_id'] ?? _storeId;

        final existing = await txn.query(table,
            columns: ['id', 'version', 'sync_status'],
            where: 'sync_id = ?',
            whereArgs: [syncId],
            limit: 1);
        if (existing.isEmpty) {
          await txn.insert(table, row);
        } else {
          final local = existing.first;
          final localVersion = (local['version'] as num?)?.toInt() ?? 1;
          final remoteVersion = (row['version'] as num?)?.toInt() ?? 1;
          final localPending = local['sync_status'] == _pendingSync ||
              local['sync_status'] == 'failed';
          if (!localPending ||
              (table != 'products' && remoteVersion > localVersion)) {
            await txn.update(
              table,
              row,
              where: 'sync_id = ?',
              whereArgs: [syncId],
            );
          }
        }
      }
    });
  }

  // Export/Import methods
  Future<Map<String, dynamic>> exportData() async {
    final db = await database;

    final products = await db.query('products',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);
    final sales = await db.query('sales',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);
    final saleItems = await db.query('sale_items',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);
    final customers = await db.query('customers',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);
    final inventoryMovements = await db.query('inventory_movements',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);
    final saleActions = await db.query('sale_actions',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);
    final expenses = await db.query('expenses',
        where: 'company_id = ? AND store_id = ?',
        whereArgs: [_companyId, _storeId]);

    return {
      'company_id': _companyId,
      'store_id': _storeId,
      'products': products,
      'sales': sales,
      'sale_items': saleItems,
      'customers': customers,
      'inventory_movements': inventoryMovements,
      'sale_actions': saleActions,
      'expenses': expenses,
      'exported_at': DateTime.now().toIso8601String(),
    };
  }

  Future<void> importData(Map<String, dynamic> data) async {
    final db = await database;

    await db.transaction((txn) async {
      await txn.delete('sync_queue',
          where: 'company_id = ?', whereArgs: [_companyId]);
      await txn.delete('inventory_movements',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('sale_items',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('sales',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('products',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('customers',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('expenses',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);

      if (data['products'] != null) {
        for (final product in data['products']) {
          await txn.insert('products', {
            ...Map<String, dynamic>.from(product),
            'company_id': _companyId,
            'store_id': _storeId
          });
        }
      }

      if (data['customers'] != null) {
        for (final customer in data['customers']) {
          await txn.insert('customers', {
            ...Map<String, dynamic>.from(customer),
            'company_id': _companyId,
            'store_id': _storeId
          });
        }
      }

      if (data['expenses'] != null) {
        for (final expense in data['expenses']) {
          await txn.insert('expenses', {
            ...Map<String, dynamic>.from(expense),
            'company_id': _companyId,
            'store_id': _storeId
          });
        }
      }

      if (data['sales'] != null) {
        for (final sale in data['sales']) {
          final saleRow = Map<String, dynamic>.from(sale);
          await txn.insert('sales', {
            ...saleRow,
            'subtotal_amount':
                saleRow['subtotal_amount'] ?? saleRow['total_amount'] ?? 0,
            'discount_amount': saleRow['discount_amount'] ?? 0,
            'discount_type': saleRow['discount_type'] ?? 'none',
            'discount_value': saleRow['discount_value'] ?? 0,
            'company_id': _companyId,
            'store_id': _storeId
          });
        }
      }

      if (data['sale_items'] != null) {
        for (final item in data['sale_items']) {
          await txn.insert('sale_items', {
            ...Map<String, dynamic>.from(item),
            'company_id': _companyId,
            'store_id': _storeId
          });
        }
      }

      if (data['inventory_movements'] != null) {
        for (final movement in data['inventory_movements']) {
          await txn.insert('inventory_movements', {
            ...Map<String, dynamic>.from(movement),
            'company_id': _companyId,
            'store_id': _storeId
          });
        }
      }
    });
    await _backfillSyncMetadata(db);
  }

  Future<void> clearAllData() async {
    final db = await database;
    await db.transaction((txn) async {
      await txn.delete('sync_queue',
          where: 'company_id = ?', whereArgs: [_companyId]);
      await txn.delete('inventory_movements',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('sale_items',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('sales',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('products',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('customers',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
      await txn.delete('expenses',
          where: 'company_id = ? AND store_id = ?',
          whereArgs: [_companyId, _storeId]);
    });
  }

  Future<void> close() async {
    final db = await database;
    await db.close();
    _database = null;
  }
}
