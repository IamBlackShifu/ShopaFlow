import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  collection,
  deleteDoc,
  getDoc,
  getDocs,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const rules = await readFile(resolve(here, '../../firestore.rules'), 'utf8');
const testEnv = await initializeTestEnvironment({
  projectId: 'demo-shopaflow-rbac',
  firestore: { rules },
});

const companyId = 'company-a';
const storeId = 'store-a';
const registerId = 'register-a';
const ownerId = 'owner-a';
const superAdminId = 'RAKsm1i4I3TLQA17nJulIZOx8ip2';

async function seedCompany(extraMembers = []) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'companies', companyId), {
      id: companyId,
      name: 'Company A',
      owner_user_id: ownerId,
      subscription_status: 'active',
      operating_status: 'active',
    });
    await setDoc(doc(db, 'companies', companyId, 'stores', storeId), {
      id: storeId,
      company_id: companyId,
      name: 'Main store',
    });
    for (const member of [{ uid: ownerId, role: 'owner' }, ...extraMembers]) {
      await setDoc(doc(db, 'companies', companyId, 'users', member.uid), {
        id: member.uid,
        company_id: companyId,
        store_id: storeId,
        register_id: registerId,
        email: `${member.uid}@example.test`,
        role: member.role,
      });
      await setDoc(doc(db, 'user_memberships', member.uid, 'companies', companyId), {
        company_id: companyId,
        company_name: 'Company A',
        user_id: member.uid,
        store_id: storeId,
        register_id: registerId,
        email: `${member.uid}@example.test`,
        role: member.role,
      });
    }
  });
}

function provisionEmployee(db, uid, role) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'companies', companyId, 'users', uid), {
    id: uid,
    company_id: companyId,
    store_id: storeId,
    register_id: registerId,
    email: `${uid}@example.test`,
    role,
  });
  batch.set(doc(db, 'user_memberships', uid, 'companies', companyId), {
    company_id: companyId,
    company_name: 'Company A',
    user_id: uid,
    store_id: storeId,
    register_id: registerId,
    email: `${uid}@example.test`,
    role,
  });
  return batch.commit();
}

async function run(name, test) {
  await testEnv.clearFirestore();
  try {
    await test();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

try {
  await run('public can read the mobile app download link', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'app_config', 'mobile_download'), {
        download_url: 'https://example.test/app-release.apk',
        updated_at: Timestamp.now(),
        updated_by: superAdminId,
      });
    });
    const db = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(db, 'app_config', 'mobile_download')));
  });

  await run('only super admins can set valid mobile app download links', async () => {
    const superAdminDb = testEnv.authenticatedContext(superAdminId).firestore();
    const configRef = doc(superAdminDb, 'app_config', 'mobile_download');
    await assertSucceeds(setDoc(configRef, {
      download_url: 'https://example.test/app-release.apk',
      updated_at: Timestamp.now(),
      updated_by: superAdminId,
    }));
    await assertFails(setDoc(configRef, {
      download_url: 'http://example.test/app-release.apk',
      updated_at: Timestamp.now(),
      updated_by: superAdminId,
    }));
    await assertFails(deleteDoc(configRef));

    const companyUserDb = testEnv.authenticatedContext(ownerId).firestore();
    await assertSucceeds(getDoc(doc(companyUserDb, 'app_config', 'mobile_download')));
    await assertFails(setDoc(doc(companyUserDb, 'app_config', 'mobile_download'), {
      download_url: 'https://example.test/other.apk',
      updated_at: Timestamp.now(),
      updated_by: ownerId,
    }));
  });

  await run('platform audit entries are super-admin-only and append-only', async () => {
    const superAdminDb = testEnv.authenticatedContext(superAdminId).firestore();
    const auditRef = doc(superAdminDb, 'platform_audit_logs', 'audit-1');
    await assertSucceeds(setDoc(auditRef, {
      action: 'subscription_paused',
      actor_uid: superAdminId,
      actor_email: 'admin@example.test',
      company_id: companyId,
      company_name: 'Company A',
      summary: 'Paused tenant subscription access.',
      created_at: Timestamp.now(),
    }));
    await assertSucceeds(getDoc(auditRef));
    await assertFails(updateDoc(auditRef, { summary: 'Changed history' }));
    await assertFails(deleteDoc(auditRef));

    const companyUserDb = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(getDoc(doc(companyUserDb, 'platform_audit_logs', 'audit-1')));
    await assertFails(setDoc(doc(companyUserDb, 'platform_audit_logs', 'audit-2'), {
      action: 'subscription_paused',
      actor_uid: ownerId,
      actor_email: 'owner@example.test',
      company_id: companyId,
      company_name: 'Company A',
      summary: 'Forged action.',
      created_at: Timestamp.now(),
    }));
  });

  await run('platform payment records are validated, super-admin-only, and immutable', async () => {
    await seedCompany();
    const superAdminDb = testEnv.authenticatedContext(superAdminId).firestore();
    const paymentRef = doc(superAdminDb, 'platform_payment_records', 'payment-1');
    const payment = {
      company_id: companyId,
      company_name: 'Company A',
      amount: 25,
      currency: 'USD',
      payment_reference: 'receipt-100',
      period_started_at: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
      next_payment_due_at: Timestamp.fromDate(new Date('2026-01-31T00:00:00Z')),
      recorded_at: Timestamp.now(),
      recorded_by_uid: superAdminId,
      recorded_by_email: 'admin@example.test',
    };
    await assertSucceeds(setDoc(paymentRef, payment));
    await assertSucceeds(getDoc(paymentRef));
    await assertSucceeds(getDocs(collection(superAdminDb, 'platform_payment_records')));
    await assertFails(updateDoc(paymentRef, { amount: 50 }));
    await assertFails(deleteDoc(paymentRef));
    await assertFails(setDoc(doc(superAdminDb, 'platform_payment_records', 'invalid-payment'), {
      ...payment,
      amount: 0,
    }));

    const companyUserDb = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(getDoc(doc(companyUserDb, 'platform_payment_records', 'payment-1')));
    await assertFails(setDoc(doc(companyUserDb, 'platform_payment_records', 'forged-payment'), {
      ...payment,
      recorded_by_uid: ownerId,
    }));
  });

  await run('super-admin tenant mutations can be committed with their audit entry', async () => {
    await seedCompany();
    const db = testEnv.authenticatedContext(superAdminId).firestore();
    const batch = writeBatch(db);
    batch.update(doc(db, 'companies', companyId), {
      subscription_status: 'pending',
      operating_status: 'paused',
      suspension_reason: 'Subscription payment pending',
      subscription_updated_at: new Date().toISOString(),
      subscription_updated_by: superAdminId,
    });
    batch.set(doc(db, 'platform_audit_logs', 'atomic-audit'), {
      action: 'subscription_paused',
      actor_uid: superAdminId,
      actor_email: 'admin@example.test',
      company_id: companyId,
      company_name: 'Company A',
      summary: 'Paused tenant subscription access.',
      created_at: Timestamp.now(),
    });
    batch.set(doc(db, 'platform_payment_records', 'atomic-payment'), {
      company_id: companyId,
      company_name: 'Company A',
      amount: 25,
      currency: 'USD',
      payment_reference: 'receipt-101',
      period_started_at: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
      next_payment_due_at: Timestamp.fromDate(new Date('2026-01-31T00:00:00Z')),
      recorded_at: Timestamp.now(),
      recorded_by_uid: superAdminId,
      recorded_by_email: 'admin@example.test',
    });
    await assertSucceeds(batch.commit());
    await assertSucceeds(getDoc(doc(db, 'platform_audit_logs', 'atomic-audit')));
    await assertSucceeds(getDoc(doc(db, 'platform_payment_records', 'atomic-payment')));
  });

  await run('tenant health reports are store-scoped and readable only by super admins', async () => {
    await seedCompany([{ uid: 'cashier-a', role: 'cashier' }]);
    const healthId = `${companyId}__${storeId}`;
    const ownerDb = testEnv.authenticatedContext(ownerId).firestore();
    const healthRef = doc(ownerDb, 'platform_tenant_health', healthId);
    const health = {
      company_id: companyId,
      store_id: storeId,
      last_attempt_at: Timestamp.now(),
      status: 'pending',
      pending_count: 2,
      failed_count: 0,
    };
    await assertSucceeds(setDoc(healthRef, health));
    await assertSucceeds(updateDoc(healthRef, {
      ...health,
      status: 'healthy',
      pending_count: 0,
      last_attempt_at: Timestamp.now(),
    }));
    await assertFails(setDoc(doc(ownerDb, 'platform_tenant_health', `${companyId}__store-b`), {
      ...health,
      store_id: 'store-b',
      status: 'healthy',
    }));
    await assertFails(updateDoc(healthRef, { extra: 'not permitted' }));
    await assertFails(deleteDoc(healthRef));

    const cashierDb = testEnv.authenticatedContext('cashier-a').firestore();
    await assertFails(getDoc(doc(cashierDb, 'platform_tenant_health', healthId)));
    await assertFails(setDoc(doc(cashierDb, 'platform_tenant_health', `${companyId}__store-other`), {
      ...health,
      store_id: 'store-other',
    }));

    const superAdminDb = testEnv.authenticatedContext(superAdminId).firestore();
    await assertSucceeds(getDoc(doc(superAdminDb, 'platform_tenant_health', healthId)));
  });

  await run('owner can atomically create an admin', async () => {
    await seedCompany();
    const db = testEnv.authenticatedContext(ownerId).firestore();
    await assertSucceeds(provisionEmployee(db, 'admin-new', 'admin'));
  });

  await run('admin can create managers but cannot create peer admins', async () => {
    await seedCompany([{ uid: 'admin-a', role: 'admin' }]);
    const db = testEnv.authenticatedContext('admin-a').firestore();
    await assertSucceeds(provisionEmployee(db, 'manager-new', 'manager'));
    await assertFails(provisionEmployee(db, 'admin-new', 'admin'));
  });

  await run('manager cannot create employees', async () => {
    await seedCompany([{ uid: 'manager-a', role: 'manager' }]);
    const db = testEnv.authenticatedContext('manager-a').firestore();
    await assertFails(provisionEmployee(db, 'cashier-new', 'cashier'));
  });

  await run('cashier can read self but cannot enumerate another team member', async () => {
    await seedCompany([
      { uid: 'admin-a', role: 'admin' },
      { uid: 'cashier-a', role: 'cashier' },
    ]);
    const db = testEnv.authenticatedContext('cashier-a').firestore();
    await assertSucceeds(getDoc(doc(db, 'companies', companyId, 'users', 'cashier-a')));
    await assertFails(getDoc(doc(db, 'companies', companyId, 'users', 'admin-a')));
  });

  await run('manager can read the company team for back-office reporting', async () => {
    await seedCompany([
      { uid: 'manager-a', role: 'manager' },
      { uid: 'cashier-a', role: 'cashier' },
    ]);
    const db = testEnv.authenticatedContext('manager-a').firestore();
    await assertSucceeds(getDoc(doc(db, 'companies', companyId, 'users', 'cashier-a')));
  });

  await run('managers can record expenses while cashiers cannot view or add them', async () => {
    await seedCompany([
      { uid: 'manager-a', role: 'manager' },
      { uid: 'cashier-a', role: 'cashier' },
    ]);
    const managerDb = testEnv.authenticatedContext('manager-a').firestore();
    const expenseRef = doc(managerDb, 'companies', companyId, 'expenses', 'expense-1');
    const expense = {
      sync_id: 'expense-1',
      company_id: companyId,
      store_id: storeId,
      category: 'Rent',
      description: 'Monthly shop rent',
      amount: 450,
      expense_date: '2026-12-01T12:00:00',
      payment_method: 'Bank transfer',
      created_by: 'manager-a',
      created_at: '2026-12-01T12:00:00',
      sync_status: 'pending',
      version: 1,
    };
    await assertSucceeds(setDoc(expenseRef, expense));
    await assertSucceeds(getDoc(expenseRef));
    await assertFails(setDoc(doc(managerDb, 'companies', companyId, 'expenses', 'invalid'), {
      ...expense,
      amount: 0,
    }));

    const cashierDb = testEnv.authenticatedContext('cashier-a').firestore();
    await assertFails(getDoc(doc(cashierDb, 'companies', companyId, 'expenses', 'expense-1')));
    await assertFails(setDoc(doc(cashierDb, 'companies', companyId, 'expenses', 'cashier-expense'), {
      ...expense,
      sync_id: 'cashier-expense',
      created_by: 'cashier-a',
    }));
  });

  await run('sales accept valid discounts and reject inconsistent discount totals', async () => {
    await seedCompany([{ uid: 'manager-a', role: 'manager' }]);
    const db = testEnv.authenticatedContext('manager-a').firestore();
    const saleRef = doc(db, 'companies', companyId, 'sales', 'sale-discount');
    const sale = {
      company_id: companyId,
      store_id: storeId,
      subtotal_amount: 100,
      discount_amount: 15,
      discount_type: 'percent',
      discount_value: 15,
      total_amount: 85,
    };
    await assertSucceeds(setDoc(saleRef, sale));
    await assertFails(setDoc(doc(db, 'companies', companyId, 'sales', 'invalid-discount'), {
      ...sale,
      total_amount: 100,
    }));
  });

  await run('managers can create but cannot edit or delete stock audit entries', async () => {
    await seedCompany([
      { uid: 'manager-a', role: 'manager' },
      { uid: 'cashier-a', role: 'cashier' },
    ]);
    const managerDb = testEnv.authenticatedContext('manager-a').firestore();
    const auditRef = doc(managerDb, 'companies', companyId, 'inventory_audit_logs', 'audit-1');
    await assertSucceeds(setDoc(auditRef, {
      id: 'audit-1',
      company_id: companyId,
      store_id: storeId,
      product_id: 'product-a',
      product_sync_id: 'product-sync-a',
      product_name: 'Product A',
      action: 'adjustment',
      quantity_before: 5,
      quantity_after: 3,
      quantity_delta: -2,
      reason: 'Stock edited from 5 to 3',
      actor_id: 'manager-a',
      actor_email: 'manager-a@example.test',
      source: 'admin-dashboard',
      created_at: Timestamp.fromDate(new Date('2026-12-08T10:00:00.000Z')),
    }));
    await assertSucceeds(getDoc(auditRef));
    await assertFails(updateDoc(auditRef, { reason: 'Changed later' }));
    await assertFails(deleteDoc(auditRef));

    const cashierDb = testEnv.authenticatedContext('cashier-a').firestore();
    await assertFails(getDoc(doc(cashierDb, 'companies', companyId, 'inventory_audit_logs', 'audit-1')));
    await assertFails(setDoc(doc(cashierDb, 'companies', companyId, 'inventory_audit_logs', 'audit-2'), {
      id: 'audit-2',
      company_id: companyId,
      store_id: storeId,
      product_id: 'product-a',
      product_sync_id: 'product-sync-a',
      product_name: 'Product A',
      action: 'adjustment',
      quantity_before: 5,
      quantity_after: 3,
      quantity_delta: -2,
      reason: 'Stock edited from 5 to 3',
      actor_id: 'cashier-a',
      actor_email: 'cashier-a@example.test',
      source: 'admin-dashboard',
      created_at: '2026-12-08T10:00:00.000Z',
    }));
  });

  await run('cashiers can apply stock only with its matching inventory movement', async () => {
    await seedCompany([{ uid: 'cashier-a', role: 'cashier' }]);
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'companies', companyId, 'products', 'product-a'), {
        id: 'product-a',
        sync_id: 'product-a',
        company_id: companyId,
        store_id: storeId,
        stock_quantity: 5,
        version: 1,
        sync_status: 'synced',
      });
    });

    const db = testEnv.authenticatedContext('cashier-a').firestore();
    const productRef = doc(db, 'companies', companyId, 'products', 'product-a');
    const movementRef = doc(db, 'companies', companyId, 'inventory_movements', 'movement-a');
    await assertFails(updateDoc(productRef, { stock_quantity: 100 }));

    await assertSucceeds(runTransaction(db, async (transaction) => {
      const product = await transaction.get(productRef);
      const movement = await transaction.get(movementRef);
      if (!product.exists() || movement.exists()) {
        throw new Error('Unexpected stock sync test fixture.');
      }
      transaction.update(productRef, {
        stock_quantity: 3,
        updated_at: serverTimestamp(),
        sync_status: 'synced',
        version: 2,
        sync_meta: { stock_movement_id: 'movement-a' },
      });
      transaction.set(movementRef, {
        id: 'movement-a',
        company_id: companyId,
        store_id: storeId,
        product_sync_id: 'product-a',
        movement_type: 'sale',
        quantity_delta: -2,
        created_at: Timestamp.fromDate(new Date('2026-12-08T10:00:00.000Z')),
        created_by: 'cashier-a',
        stock_applied: true,
      });
    }));
    const updatedProduct = await getDoc(productRef);
    if (updatedProduct.data()?.stock_quantity !== 3) {
      throw new Error('The paired movement did not update online stock.');
    }
    await assertFails(runTransaction(db, async (transaction) => {
      const product = await transaction.get(productRef);
      const movement = await transaction.get(movementRef);
      if (!product.exists() || !movement.exists()) {
        throw new Error('Expected the applied movement to exist.');
      }
      transaction.update(productRef, {
        stock_quantity: 1,
        updated_at: serverTimestamp(),
        sync_status: 'synced',
        version: 3,
        sync_meta: { stock_movement_id: 'movement-a' },
      });
      transaction.update(movementRef, {
        stock_applied: true,
        sync_meta: { stock_movement_id: 'movement-a' },
      });
    }));
  });

  await run('role mirrors must change atomically', async () => {
    await seedCompany([{ uid: 'manager-a', role: 'manager' }]);
    const db = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(setDoc(
      doc(db, 'companies', companyId, 'users', 'manager-a'),
      { role: 'cashier' },
      { merge: true },
    ));
    const batch = writeBatch(db);
    batch.set(doc(db, 'companies', companyId, 'users', 'manager-a'), { role: 'cashier' }, { merge: true });
    batch.set(doc(db, 'user_memberships', 'manager-a', 'companies', companyId), { role: 'cashier' }, { merge: true });
    await assertSucceeds(batch.commit());
  });

  await run('owner can reassign an employee store with a matching membership', async () => {
    await seedCompany([{ uid: 'cashier-a', role: 'cashier' }]);
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'companies', companyId, 'stores', 'store-b'), {
        id: 'store-b',
        company_id: companyId,
        name: 'Second store',
      });
    });
    const db = testEnv.authenticatedContext(ownerId).firestore();
    const batch = writeBatch(db);
    batch.update(doc(db, 'companies', companyId, 'users', 'cashier-a'), {
      store_id: 'store-b',
      register_id: 'store-b_register',
    });
    batch.set(doc(db, 'user_memberships', 'cashier-a', 'companies', companyId), {
      company_id: companyId,
      user_id: 'cashier-a',
      store_id: 'store-b',
      register_id: 'store-b_register',
    }, { merge: true });
    await assertSucceeds(batch.commit());
  });

  await run('tenant and identity fields cannot be reassigned', async () => {
    await seedCompany([{ uid: 'cashier-a', role: 'cashier' }]);
    const db = testEnv.authenticatedContext(ownerId).firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, 'companies', companyId, 'users', 'cashier-a'), { company_id: 'company-b' }, { merge: true });
    batch.set(doc(db, 'user_memberships', 'cashier-a', 'companies', companyId), { company_id: 'company-b' }, { merge: true });
    await assertFails(batch.commit());
  });

  await run('super admin can list shops and pause a subscription', async () => {
    await seedCompany();
    const db = testEnv.authenticatedContext(superAdminId).firestore();
    await assertSucceeds(getDocs(collection(db, 'companies')));
    await assertSucceeds(updateDoc(doc(db, 'companies', companyId), {
      subscription_status: 'pending',
      operating_status: 'paused',
      suspension_reason: 'Subscription payment pending',
      subscription_updated_at: '2026-09-23T00:00:00.000Z',
      subscription_updated_by: superAdminId,
      subscription_started_at: '2026-09-23T00:00:00.000Z',
      billing_cycle_days: 30,
      last_payment_at: '2026-09-23T00:00:00.000Z',
      next_payment_due_at: '2026-10-23T00:00:00.000Z',
      last_payment_amount: 10,
      billing_currency: 'USD',
      payment_reference: 'TEST-001',
      payment_count: 1,
    }));
  });

  await run('super admin can archive and restore a tenant; company owners cannot', async () => {
    await seedCompany();
    const superAdminDb = testEnv.authenticatedContext(superAdminId).firestore();
    await assertSucceeds(updateDoc(doc(superAdminDb, 'companies', companyId), {
      archived_at: '2026-12-02T00:00:00.000Z',
      archived_by: superAdminId,
      archive_reason: 'Archived by platform administrator',
      subscription_status: 'pending',
      operating_status: 'paused',
      suspension_reason: 'Tenant archived by platform administrator',
      subscription_updated_at: '2026-12-02T00:00:00.000Z',
      subscription_updated_by: superAdminId,
    }));
    await assertFails(updateDoc(doc(superAdminDb, 'companies', companyId), {
      subscription_status: 'active',
      operating_status: 'active',
    }));
    await assertSucceeds(updateDoc(doc(superAdminDb, 'companies', companyId), {
      archived_at: null,
      archived_by: null,
      archive_reason: null,
    }));
    const ownerDb = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(updateDoc(doc(ownerDb, 'companies', companyId), {
      archived_at: '2026-12-03T00:00:00.000Z',
    }));
  });

  await run('bootstrap super admin can register a platform administrator', async () => {
    await seedCompany();
    const db = testEnv.authenticatedContext(superAdminId).firestore();
    await assertSucceeds(setDoc(doc(db, 'platform_admins', 'delegate-admin'), {
      uid: 'delegate-admin',
      role: 'super_admin',
      email: 'delegate@example.test',
    }));
    const delegatedDb = testEnv.authenticatedContext('delegate-admin').firestore();
    await assertSucceeds(getDocs(collection(delegatedDb, 'companies')));
  });

  await run('ordinary users cannot grant themselves platform access', async () => {
    await seedCompany();
    const db = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(setDoc(doc(db, 'platform_admins', ownerId), {
      uid: ownerId,
      role: 'super_admin',
    }));
  });

  await run('company owners cannot alter protected subscription fields', async () => {
    await seedCompany();
    const db = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(updateDoc(doc(db, 'companies', companyId), {
      subscription_status: 'pending',
      operating_status: 'paused',
      next_payment_due_at: '2026-10-23T00:00:00.000Z',
    }));
  });

  await run('paused shops cannot create operational records', async () => {
    await seedCompany();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'companies', companyId), {
        subscription_status: 'pending',
        operating_status: 'paused',
      });
    });
    const db = testEnv.authenticatedContext(ownerId).firestore();
    await assertFails(setDoc(doc(db, 'companies', companyId, 'products', 'product-a'), {
      id: 'product-a',
      company_id: companyId,
      store_id: storeId,
      name: 'Blocked product',
    }));
  });
} finally {
  await testEnv.cleanup();
}
