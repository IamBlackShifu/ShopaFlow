import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  orderBy,
  Timestamp,
  setDoc,
  updateDoc,
  writeBatch,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  Building2,
  CalendarDays,
  CheckCircle2,
  CircleDollarSign,
  Lock,
  LogOut,
  Plus,
  Power,
  RefreshCw,
  ReceiptText,
  Search,
  ShieldCheck,
  Store,
  Users,
  Files,
  History,
  Activity,
  Upload,
  Pencil,
  Trash2,
  ArrowLeftRight,
  PackagePlus,
  Download,
} from 'lucide-react';
import { auth, db, firebaseConfig } from './firebase';
import { DocumentsPage, type CommercialDocument } from './DocumentsPage';
import { friendlyError } from './errors';
import './styles.css';

type Role = 'owner' | 'admin' | 'manager' | 'cashier';
type Tab = 'overview' | 'sales' | 'stock-flow' | 'expenses' | 'documents' | 'stores' | 'inventory' | 'team';

type Membership = {
  companyId: string;
  userId: string;
  role: Role;
  companyName: string;
  subscriptionStatus: SubscriptionStatus;
};

type SubscriptionStatus = 'active' | 'pending';
type FirestoreDate = string | Date | { toDate: () => Date };
type CompanyRow = {
  id: string;
  name?: string;
  owner_user_id?: string;
  plan?: string;
  subscription_status?: string;
  operating_status?: string;
  suspension_reason?: string;
  created_at?: FirestoreDate;
  subscription_updated_at?: FirestoreDate;
  subscription_started_at?: FirestoreDate;
  last_payment_at?: FirestoreDate;
  next_payment_due_at?: FirestoreDate;
  billing_cycle_days?: number;
  last_payment_amount?: number;
  billing_currency?: string;
  payment_reference?: string;
  payment_count?: number;
  archived_at?: FirestoreDate | null;
  archived_by?: string | null;
  archive_reason?: string | null;
};

type StoreRow = { id: string; company_id?: string; name?: string; address?: string; created_at?: string };
type CategoryRow = { id: string; company_id?: string; name?: string; normalized_name?: string; deleted_at?: string | null };
type ProductRow = {
  id: string;
  local_id?: string | number;
  sync_id?: string;
  company_id?: string;
  store_id?: string;
  name?: string;
  description?: string;
  category?: string;
  stock_quantity?: number;
  min_stock_level?: number;
  price?: number;
  cost?: number;
  barcode?: string;
  sku?: string;
  unit_of_measure?: string;
  version?: number;
  created_at?: FirestoreDate;
  updated_at?: FirestoreDate;
  deleted_at?: string | null;
};
type InventoryMovementRow = {
  id: string;
  company_id?: string;
  store_id?: string;
  product_id?: string | number;
  product_sync_id?: string;
  movement_type?: string;
  quantity_delta?: number;
  quantity_before?: number;
  quantity_after?: number;
  reason?: string;
  created_at?: FirestoreDate;
  created_by?: string;
};
type InventoryAuditAction = 'adjustment' | 'restock' | 'csv_import' | 'opening_stock';
type InventoryAuditRow = {
  id: string;
  company_id?: string;
  store_id?: string;
  product_id?: string;
  product_sync_id?: string;
  product_name?: string;
  action?: InventoryAuditAction;
  quantity_before?: number;
  quantity_after?: number;
  quantity_delta?: number;
  reason?: string;
  actor_id?: string;
  actor_email?: string;
  created_at?: FirestoreDate;
};
type SaleRow = {
  id: string;
  local_id?: string | number;
  sync_id?: string;
  company_id?: string;
  store_id?: string;
  subtotal_amount?: number;
  discount_amount?: number;
  discount_type?: string;
  discount_value?: number;
  total_amount?: number;
  payment_method?: string;
  sale_date?: string;
  receipt_number?: string;
  deleted_at?: string | null;
};
type SaleItemRow = {
  id: string;
  sync_id?: string;
  company_id?: string;
  store_id?: string;
  sale_id?: string | number;
  sale_sync_id?: string;
  product_id?: string | number;
  product_sync_id?: string;
  quantity?: number;
  unit_price?: number;
  total_price?: number;
  deleted_at?: string | null;
};
type ExpenseRow = {
  id: string;
  sync_id?: string;
  company_id?: string;
  store_id?: string;
  category?: string;
  description?: string;
  amount?: number;
  expense_date?: FirestoreDate;
  payment_method?: string;
  notes?: string;
  created_by?: string;
};
type TeamRow = {
  id: string;
  company_id?: string;
  store_id?: string;
  name?: string;
  email?: string;
  role?: Role;
  updated_at?: string;
};
type EmployeeDraft = { name: string; email: string; password: string; role: Role; storeId: string };

const canManageCompany = (role: Role) => role === 'owner' || role === 'admin';
const canManageInventory = (role: Role) => role === 'owner' || role === 'admin' || role === 'manager';
const canCreateRole = (actor: Role, target: Role) => actor === 'owner' ? target !== 'owner' : target === 'manager' || target === 'cashier';
const roleRank: Record<Role, number> = { owner: 4, admin: 3, manager: 2, cashier: 1 };
const SUPER_ADMIN_UID = 'RAKsm1i4I3TLQA17nJulIZOx8ip2';
const DEFAULT_APP_DOWNLOAD_URL = 'https://infinitylinesofcode.com/wp-content/uploads/2026/12/app-release-1.apk';

function safeHttpsUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

async function stableId(prefix: string, seed: string) {
  const encoded = new TextEncoder().encode(seed.trim().toLowerCase());
  const hash = await crypto.subtle.digest('SHA-256', encoded);
  const hex = Array.from(new Uint8Array(hash)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex.slice(0, 20)}`;
}

function roleLabel(role: Role) {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function LoginScreen() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [resettingPassword, setResettingPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [appDownloadUrl, setAppDownloadUrl] = useState(DEFAULT_APP_DOWNLOAD_URL);
  const [downloadLinkWarning, setDownloadLinkWarning] = useState('');

  useEffect(() => onSnapshot(doc(db, 'app_config', 'mobile_download'), (snapshot) => {
    if (!snapshot.exists()) {
      setAppDownloadUrl(DEFAULT_APP_DOWNLOAD_URL);
      setDownloadLinkWarning('');
      return;
    }
    const configuredUrl = safeHttpsUrl(snapshot.data().download_url);
    if (!configuredUrl) {
      setAppDownloadUrl(DEFAULT_APP_DOWNLOAD_URL);
      setDownloadLinkWarning('The latest download link is invalid; the default link is shown.');
      return;
    }
    setAppDownloadUrl(configuredUrl);
    setDownloadLinkWarning('');
  }, () => {
    setAppDownloadUrl(DEFAULT_APP_DOWNLOAD_URL);
    setDownloadLinkWarning('The latest download link could not be loaded; the default link is shown.');
  }), []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (resettingPassword) {
        await sendPasswordResetEmail(auth, email.trim().toLowerCase());
        setNotice('If an account exists for that email, a password reset link has been sent.');
      } else if (mode === 'login') {
        await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
      } else {
        const credential = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
        await updateProfile(credential.user, { displayName: ownerName.trim() });
        const companyId = await stableId('cmp', credential.user.uid);
        const storeId = await stableId('store', companyId);
        const registerId = `${storeId}_register`;
        const now = new Date().toISOString();
        const cleanCompanyName = companyName.trim();
        const cleanStoreName = storeName.trim() || cleanCompanyName;
        const batch = writeBatch(db);
        batch.set(doc(db, 'companies', companyId), {
            id: companyId,
            name: cleanCompanyName,
            owner_user_id: credential.user.uid,
            plan: 'starter',
            subscription_status: 'pending',
            operating_status: 'paused',
            suspension_reason: 'Awaiting subscription activation',
            created_at: now,
            updated_at: now,
            sync_status: 'pending',
          });
        batch.set(doc(db, 'companies', companyId, 'stores', storeId), {
            id: storeId,
            company_id: companyId,
            name: cleanStoreName,
            created_at: now,
            updated_at: now,
            sync_status: 'pending',
          });
        batch.set(doc(db, 'companies', companyId, 'users', credential.user.uid), {
            id: credential.user.uid,
            company_id: companyId,
            store_id: storeId,
            register_id: registerId,
            name: ownerName.trim(),
            email: credential.user.email,
            role: 'owner',
            created_at: now,
            updated_at: now,
            sync_status: 'pending',
          });
        batch.set(doc(db, 'user_memberships', credential.user.uid, 'companies', companyId), {
            company_id: companyId,
            company_name: cleanCompanyName,
            user_id: credential.user.uid,
            store_id: storeId,
            register_id: registerId,
            email: credential.user.email,
            role: 'owner',
            updated_at: new Date(),
          });
        await batch.commit();
      }
    } catch (err) {
      const code = typeof err === 'object' && err && 'code' in err ? String(err.code) : '';
      if (resettingPassword && code === 'auth/user-not-found') {
        setNotice('If an account exists for that email, a password reset link has been sent.');
      } else {
        setError(friendlyError(err, resettingPassword ? 'We could not send the reset email. Please try again.' : mode === 'login' ? 'Unable to sign in. Please try again.' : 'Unable to create the account. Please try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <form className="auth-panel" onSubmit={submit}>
        <div className="brand-row">
          <div className="brand-mark">SF</div>
          <div>
            <strong>ShopaFlow</strong>
            <span>Admin Console</span>
          </div>
        </div>
        <div>
          <h1>{resettingPassword ? 'Reset your password' : mode === 'login' ? 'Welcome back' : 'Create company workspace'}</h1>
          <p>{resettingPassword ? 'Enter your account email and we will send you a secure reset link.' : mode === 'login' ? 'Manage stores, stock, and staff with company-scoped access.' : 'This creates the first owner account for a company.'}</p>
        </div>
        {!resettingPassword && <div className="segmented">
          <button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError(''); setNotice(''); }}>Sign in</button>
          <button type="button" className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError(''); setNotice(''); }}>Register</button>
        </div>}
        {!resettingPassword && mode === 'register' && (
          <div className="field-grid">
            <label>Company name<input value={companyName} onChange={(event) => setCompanyName(event.target.value)} required /></label>
            <label>Owner name<input value={ownerName} onChange={(event) => setOwnerName(event.target.value)} required /></label>
            <label>Main store name<input value={storeName} onChange={(event) => setStoreName(event.target.value)} placeholder="Defaults to company name" /></label>
          </div>
        )}
        <label>Email<input value={email} onChange={(event) => setEmail(event.target.value)} type="email" required /></label>
        {!resettingPassword && <label>Password<input value={password} onChange={(event) => setPassword(event.target.value)} type="password" required minLength={6} /></label>}
        {!resettingPassword && mode === 'login' && <button className="text-button forgot-link" type="button" onClick={() => { setResettingPassword(true); setError(''); setNotice(''); }}>Forgot password?</button>}
        {error && <div className="banner error"><AlertTriangle size={16} />{error}</div>}
        {notice && <div className="banner notice"><CheckCircle2 size={16} />{notice}</div>}
        <button className="primary" disabled={busy}>{busy ? 'Working...' : resettingPassword ? 'Send reset link' : mode === 'login' ? 'Sign in' : 'Create owner account'}</button>
        {resettingPassword && <button className="text-button" type="button" onClick={() => { setResettingPassword(false); setError(''); setNotice(''); }}>Back to sign in</button>}
        <a
          className="secondary app-download"
          href={appDownloadUrl}
        >
          <svg className="android-mark" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7.2 4.2 5.8 2m11 2.2L18.2 2" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" />
            <path d="M4.5 10a7.5 7.5 0 0 1 15 0h-15Z" />
            <circle cx="8.5" cy="7" r=".65" fill="#fff" />
            <circle cx="15.5" cy="7" r=".65" fill="#fff" />
            <rect x="4.5" y="10.5" width="15" height="7" rx="1.5" />
            <rect x="1.8" y="10.8" width="2" height="6" rx="1" />
            <rect x="20.2" y="10.8" width="2" height="6" rx="1" />
            <rect x="7.1" y="16.7" width="2.4" height="5" rx="1.1" />
            <rect x="14.5" y="16.7" width="2.4" height="5" rx="1.1" />
          </svg>
          <span>Download ShopaFlow for Android</span>
        </a>
        {downloadLinkWarning && <p className="download-link-warning">{downloadLinkWarning}</p>}
      </form>
    </main>
  );
}

function useMembership(user: User | null) {
  const [membership, setMembership] = useState<Membership | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let unsubscribeCompany = () => {};
    async function load() {
      if (!user) {
        setMembership(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      const memberships = await getDocs(query(collection(db, 'user_memberships', user.uid, 'companies'), limit(1)));
      let companyId = memberships.docs[0]?.id ?? '';
      let data = memberships.docs[0]?.data() as { role?: Role; company_name?: string; company_id?: string; store_id?: string; register_id?: string; email?: string } | undefined;

      if (!companyId) {
        const companyUsers = await getDocs(query(collectionGroup(db, 'users'), where('id', '==', user.uid), limit(1)));
        const userDoc = companyUsers.docs[0];
        companyId = userDoc?.ref.parent.parent?.id ?? '';
        data = userDoc?.data() as typeof data;
        if (companyId && data) {
          await setDoc(doc(db, 'user_memberships', user.uid, 'companies', companyId), {
            company_id: companyId,
            company_name: data.company_name || companyId,
            user_id: user.uid,
            store_id: data.store_id,
            register_id: data.register_id,
            email: data.email || user.email,
            role: data.role || 'cashier',
            updated_at: new Date(),
          }, { merge: true });
        }
      }

      if (!active) return;
      if (!companyId || !data) {
        setMembership(null);
        setLoading(false);
        return;
      }
      const company = await getDoc(doc(db, 'companies', companyId));
      const companyData = company.data() as CompanyRow | undefined;
      setMembership({
        companyId,
        userId: user.uid,
        role: (data.role ?? 'cashier') as Role,
        companyName: companyData?.name || data.company_name || companyId,
        subscriptionStatus: companyData?.subscription_status === 'active' && companyData?.operating_status === 'active' ? 'active' : 'pending',
      });
      unsubscribeCompany = onSnapshot(doc(db, 'companies', companyId), (snapshot) => {
        if (!active) return;
        const nextCompany = snapshot.data() as CompanyRow | undefined;
        setMembership((current) => current ? {
          ...current,
          companyName: nextCompany?.name || current.companyName,
          subscriptionStatus: nextCompany?.subscription_status === 'active' && nextCompany?.operating_status === 'active' ? 'active' : 'pending',
        } : current);
      });
      setLoading(false);
    }
    load().catch(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      unsubscribeCompany();
    };
  }, [user]);

  return { membership, loading };
}

function AdminApp({ user }: { user: User }) {
  const { membership, loading } = useMembership(user);
  const [tab, setTab] = useState<Tab>('overview');
  const [stores, setStores] = useState<StoreRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [saleItems, setSaleItems] = useState<SaleItemRow[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [team, setTeam] = useState<TeamRow[]>([]);
  const [documents, setDocuments] = useState<CommercialDocument[]>([]);
  const [queryText, setQueryText] = useState('');
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState('');

  async function loadWorkspace(nextMembership = membership) {
    if (!nextMembership || nextMembership.subscriptionStatus !== 'active') return;
    setLoadingData(true);
    setDataError('');
    try {
      const base = doc(db, 'companies', nextMembership.companyId);
      const [storeDocs, productDocs, categoryDocs, saleDocs, saleItemDocs, expenseDocs, teamDocs, documentDocs] = await Promise.all([
        getDocs(collection(base, 'stores')),
        getDocs(collection(base, 'products')),
        getDocs(collection(base, 'categories')).catch(() => null),
        getDocs(collection(base, 'sales')),
        getDocs(collection(base, 'sale_items')),
        getDocs(collection(base, 'expenses')),
        getDocs(collection(base, 'users')),
        getDocs(collection(base, 'documents')).catch(() => null),
      ]);
      const onlyCompany = <T extends { company_id?: string }>(row: T) => !row.company_id || row.company_id === nextMembership.companyId;
      setStores(storeDocs.docs.map((item) => ({ ...item.data(), id: item.id } as StoreRow)).filter(onlyCompany).sort((a, b) => (a.name || '').localeCompare(b.name || '')));
      setProducts(productDocs.docs.map((item) => {
        const data = item.data() as ProductRow;
        return { ...data, local_id: data.id, id: item.id };
      }).filter(onlyCompany).filter((item) => !item.deleted_at).sort((a, b) => (a.name || '').localeCompare(b.name || '')));
      setCategories((categoryDocs?.docs ?? []).map((item) => ({ ...item.data(), id: item.id } as CategoryRow)).filter(onlyCompany).filter((item) => !item.deleted_at).sort((a, b) => (a.name || '').localeCompare(b.name || '')));
      setSales(saleDocs.docs.map((item) => {
        const data = item.data() as SaleRow;
        return { ...data, local_id: data.id, id: item.id };
      }).filter(onlyCompany).filter((item) => !item.deleted_at));
      setSaleItems(saleItemDocs.docs.map((item) => ({ ...item.data(), id: item.id } as SaleItemRow)).filter(onlyCompany).filter((item) => !item.deleted_at));
      setExpenses(expenseDocs.docs.map((item) => ({ ...item.data(), id: item.id } as ExpenseRow)).filter(onlyCompany));
      setTeam(teamDocs.docs.map((item) => ({ ...item.data(), id: item.id } as TeamRow)).filter((item) => item.company_id === nextMembership.companyId).sort((a, b) => roleRank[b.role || 'cashier'] - roleRank[a.role || 'cashier'] || (a.name || '').localeCompare(b.name || '')));
      setDocuments((documentDocs?.docs ?? []).map((item) => ({ ...item.data(), id: item.id } as CommercialDocument)).filter(onlyCompany).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || '')));
    } catch (error) {
      setDataError(friendlyError(error, 'Unable to load dashboard data. Please try again.'));
    } finally {
      setLoadingData(false);
    }
  }

  useEffect(() => {
    loadWorkspace();
  }, [membership?.companyId]);

  const lowStock = useMemo(() => products.filter((item) => Number(item.stock_quantity ?? 0) <= Number(item.min_stock_level ?? 5)), [products]);
  const inventoryValue = useMemo(() => products.reduce((sum, item) => sum + Number(item.stock_quantity ?? 0) * Number(item.price ?? 0), 0), [products]);
  if (loading) return <div className="center">Loading workspace...</div>;
  if (!membership) return <NoMembershipView user={user} />;
  if (membership.subscriptionStatus !== 'active') return <SubscriptionPendingView companyName={membership.companyName} user={user} />;
  if (membership.role === 'cashier') return <div className="center"><Lock size={24} /> Cashiers use the POS app. Admin dashboard access requires manager or higher.</div>;

  const nav = [
    ['overview', BarChart3, 'Overview'],
    ['sales', ReceiptText, 'Sales'],
    ['stock-flow', ArrowLeftRight, 'Stock flow'],
    ['expenses', CircleDollarSign, 'Expenses'],
    ['documents', Files, 'Invoices & quotes'],
    ['stores', Store, 'Stores'],
    ['inventory', Boxes, 'Inventory'],
    ...(canManageCompany(membership.role) ? [['team', Users, 'Team'] as const] : []),
  ] as const;

  return (
    <div className="app-shell">
      <aside>
        <div className="aside-brand"><Building2 /> <span>ShopaFlow</span></div>
        <nav>
          {nav.map(([id, Icon, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id as Tab)}>
              <Icon size={18} /> {label}
            </button>
          ))}
        </nav>
        <div className="aside-user">
          <span>{user.email}</span>
          <strong>{roleLabel(membership.role)}</strong>
        </div>
        <button className="ghost" onClick={() => signOut(auth)}><LogOut size={18} /> Sign out</button>
      </aside>
      <main>
        <header>
          <div>
            <p className="eyebrow">Company workspace</p>
            <h1>{membership.companyName}</h1>
            <p><ShieldCheck size={16} /> {roleLabel(membership.role)} access</p>
          </div>
          <button className="secondary" onClick={() => loadWorkspace()} disabled={loadingData}>
            <RefreshCw size={16} /> {loadingData ? 'Refreshing...' : 'Refresh'}
          </button>
        </header>
        {dataError && <div className="banner error"><AlertTriangle size={16} />{dataError}</div>}
        {tab === 'overview' && <Overview stores={stores} products={products} lowStock={lowStock} team={team} inventoryValue={inventoryValue} />}
        {tab === 'sales' && <SalesPage stores={stores} products={products} sales={sales} saleItems={saleItems} />}
        {tab === 'stock-flow' && <StockFlowPage companyId={membership.companyId} stores={stores} products={products} />}
        {tab === 'expenses' && <ExpensesPage companyId={membership.companyId} userId={user.uid} stores={stores} expenses={expenses} canEdit={canManageInventory(membership.role)} onChanged={() => loadWorkspace()} />}
        {tab === 'documents' && <DocumentsPage companyId={membership.companyId} companyName={membership.companyName} userId={user.uid} canManageSettings={canManageCompany(membership.role)} stores={stores} products={products} documents={documents} onChanged={() => loadWorkspace()} />}
        {tab === 'stores' && <Stores companyId={membership.companyId} stores={stores} canEdit={canManageCompany(membership.role)} onChanged={() => loadWorkspace()} />}
        {tab === 'inventory' && <Inventory companyId={membership.companyId} userId={user.uid} userEmail={user.email || ''} stores={stores} products={products} categories={categories} canEdit={canManageInventory(membership.role)} queryText={queryText} onQuery={setQueryText} onChanged={() => loadWorkspace()} />}
        {tab === 'team' && <Team companyId={membership.companyId} companyName={membership.companyName} actorRole={membership.role} stores={stores} team={team} canEdit={canManageCompany(membership.role)} onChanged={() => loadWorkspace()} />}
      </main>
    </div>
  );
}

function SubscriptionPendingView({ companyName, user }: { companyName: string; user: User }) {
  return (
    <main className="subscription-shell">
      <section className="subscription-card">
        <div className="subscription-icon"><CircleDollarSign size={34} /></div>
        <p className="eyebrow">Subscription required</p>
        <h1>{companyName} is currently paused</h1>
        <p>Your workspace and point-of-sale data remain safely stored. Complete your subscription payment, then ask the ShopaFlow team to activate your shop.</p>
        <div className="subscription-status"><span /><div><strong>Payment pending</strong><small>Access resumes immediately after activation.</small></div></div>
        <div className="subscription-actions">
          <a className="primary" href="mailto:support@shopaflow.app?subject=Activate%20my%20ShopaFlow%20subscription">Contact ShopaFlow</a>
          <button className="secondary" onClick={() => window.location.reload()}><RefreshCw size={16} /> Check again</button>
        </div>
        <button className="text-button" onClick={() => signOut(auth)}><LogOut size={16} /> Sign out of {user.email}</button>
      </section>
    </main>
  );
}

function NoMembershipView({ user }: { user: User }) {
  return (
    <main className="access-state-shell">
      <section className="access-state-card">
        <div className="access-state-icon"><Lock size={30} /></div>
        <p className="eyebrow">Account not linked</p>
        <h1>No company membership found</h1>
        <p>This browser is signed in as <strong>{user.email || user.uid}</strong>, but that account is not linked to a company or the platform administration team.</p>
        <div className="signed-identity"><span>Current Firebase UID</span><code>{user.uid}</code></div>
        <button className="primary" onClick={() => signOut(auth)}><LogOut size={17} /> Switch account</button>
      </section>
    </main>
  );
}

const BILLING_CYCLE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function asDate(value?: FirestoreDate) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : typeof value === 'object' && 'toDate' in value ? value.toDate() : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatShortDate(value?: FirestoreDate | null) {
  const date = value ? asDate(value) : null;
  return date ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not scheduled';
}

function billingAnchor(company: CompanyRow) {
  return asDate(company.subscription_started_at) || asDate(company.created_at);
}

function paymentDueDate(company: CompanyRow) {
  const storedDue = asDate(company.next_payment_due_at);
  if (storedDue) return storedDue;
  const anchor = billingAnchor(company);
  return anchor ? new Date(anchor.getTime() + BILLING_CYCLE_DAYS * DAY_MS) : null;
}

function nextAnniversary(anchor: Date, from: Date) {
  const elapsed = Math.max(0, from.getTime() - anchor.getTime());
  const completedCycles = Math.floor(elapsed / (BILLING_CYCLE_DAYS * DAY_MS));
  return new Date(anchor.getTime() + (completedCycles + 1) * BILLING_CYCLE_DAYS * DAY_MS);
}

function dueState(company: CompanyRow, now = new Date()) {
  const due = paymentDueDate(company);
  if (!due) return { due: null, days: null, tone: 'unscheduled' as const, label: 'Not scheduled' };
  const days = Math.ceil((due.getTime() - now.getTime()) / DAY_MS);
  if (days < 0) return { due, days, tone: 'overdue' as const, label: `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} overdue` };
  if (days === 0) return { due, days, tone: 'due-soon' as const, label: 'Due today' };
  if (days <= 7) return { due, days, tone: 'due-soon' as const, label: `Due in ${days} day${days === 1 ? '' : 's'}` };
  return { due, days, tone: 'upcoming' as const, label: `Due in ${days} days` };
}

type PlatformAuditAction =
  | 'subscription_activated'
  | 'subscription_paused'
  | 'payment_recorded'
  | 'tenant_archived'
  | 'tenant_restored'
  | 'mobile_download_updated';

type PlatformAuditRow = {
  id: string;
  action: PlatformAuditAction;
  actor_email: string;
  company_id: string | null;
  company_name: string;
  summary: string;
  created_at?: FirestoreDate;
};

type TenantHealthRow = {
  id: string;
  company_id: string;
  store_id: string;
  last_attempt_at?: FirestoreDate;
  status: 'healthy' | 'pending' | 'attention';
  pending_count: number;
  failed_count: number;
};

type PlatformPaymentRow = {
  id: string;
  company_id: string;
  company_name: string;
  amount: number;
  currency: string;
  payment_reference: string;
  period_started_at: FirestoreDate;
  next_payment_due_at: FirestoreDate;
  recorded_at: FirestoreDate;
  recorded_by_email: string;
};

function addPlatformAudit(
  batch: ReturnType<typeof writeBatch>,
  user: User,
  action: PlatformAuditAction,
  company: CompanyRow | null,
  summary: string,
) {
  const auditRef = doc(collection(db, 'platform_audit_logs'));
  batch.set(auditRef, {
    action,
    actor_uid: user.uid,
    actor_email: user.email || '',
    company_id: company?.id || null,
    company_name: company?.name || '',
    summary,
    created_at: serverTimestamp(),
  });
}

function SuperAdminApp({ user }: { user: User }) {
  const [companies, setCompanies] = useState<CompanyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [queryText, setQueryText] = useState('');
  const [filter, setFilter] = useState<'all' | SubscriptionStatus | 'archived'>('all');
  const [view, setView] = useState<'shops' | 'calendar' | 'payments' | 'health' | 'audit' | 'download'>('shops');
  const [auditRows, setAuditRows] = useState<PlatformAuditRow[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState('all');
  const [auditCompanyFilter, setAuditCompanyFilter] = useState('all');
  const [healthRows, setHealthRows] = useState<TenantHealthRow[]>([]);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState('');
  const [paymentHistoryRows, setPaymentHistoryRows] = useState<PlatformPaymentRow[]>([]);
  const [paymentHistoryLoading, setPaymentHistoryLoading] = useState(false);
  const [paymentHistoryError, setPaymentHistoryError] = useState('');
  const [paymentHistoryCompanyFilter, setPaymentHistoryCompanyFilter] = useState('all');
  const [paymentHistorySearch, setPaymentHistorySearch] = useState('');
  const [paymentCompany, setPaymentCompany] = useState<CompanyRow | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentCurrency, setPaymentCurrency] = useState('USD');
  const [paymentReference, setPaymentReference] = useState('');

  async function loadCompanies() {
    setLoading(true);
    setError('');
    try {
      const snapshot = await getDocs(collection(db, 'companies'));
      setCompanies(snapshot.docs.map((item) => ({ ...item.data(), id: item.id } as CompanyRow)).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)));
    } catch (err) {
      setError(friendlyError(err, 'Unable to load shops.'));
    } finally {
      setLoading(false);
    }
  }

  async function loadAuditLogs() {
    setAuditLoading(true);
    setAuditError('');
    try {
      const snapshot = await getDocs(query(
        collection(db, 'platform_audit_logs'),
        orderBy('created_at', 'desc'),
        limit(100),
      ));
      setAuditRows(snapshot.docs.map((item) => ({
        ...item.data(),
        id: item.id,
      } as PlatformAuditRow)));
    } catch (err) {
      setAuditError(friendlyError(err, 'Unable to load platform audit history.'));
    } finally {
      setAuditLoading(false);
    }
  }

  async function loadTenantHealth() {
    setHealthLoading(true);
    setHealthError('');
    try {
      const snapshot = await getDocs(query(
        collection(db, 'platform_tenant_health'),
        orderBy('last_attempt_at', 'desc'),
        limit(200),
      ));
      setHealthRows(snapshot.docs.map((item) => ({
        ...item.data(),
        id: item.id,
      } as TenantHealthRow)));
    } catch (err) {
      setHealthError(friendlyError(err, 'Unable to load tenant sync reports.'));
    } finally {
      setHealthLoading(false);
    }
  }

  async function loadPaymentHistory() {
    setPaymentHistoryLoading(true);
    setPaymentHistoryError('');
    try {
      const snapshot = await getDocs(query(
        collection(db, 'platform_payment_records'),
        orderBy('recorded_at', 'desc'),
        limit(100),
      ));
      setPaymentHistoryRows(snapshot.docs.map((item) => ({
        ...item.data(),
        id: item.id,
      } as PlatformPaymentRow)));
    } catch (err) {
      setPaymentHistoryError(friendlyError(err, 'Unable to load payment history.'));
    } finally {
      setPaymentHistoryLoading(false);
    }
  }

  useEffect(() => { loadCompanies(); }, []);
  useEffect(() => {
    if (view === 'audit') loadAuditLogs();
    if (view === 'health') loadTenantHealth();
    if (view === 'payments') loadPaymentHistory();
  }, [view]);

  const statusOf = (company: CompanyRow): SubscriptionStatus => company.subscription_status === 'active' && company.operating_status === 'active' ? 'active' : 'pending';
  const activeCount = companies.filter((company) => !company.archived_at && statusOf(company) === 'active').length;
  const archivedCount = companies.filter((company) => Boolean(company.archived_at)).length;
  const billingRows = companies.filter((company) => !company.archived_at).map((company) => ({ company, ...dueState(company) })).sort((a, b) => (a.due?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.due?.getTime() ?? Number.MAX_SAFE_INTEGER));
  const overdueCount = billingRows.filter((row) => row.tone === 'overdue').length;
  const dueSoonCount = billingRows.filter((row) => row.tone === 'due-soon').length;
  const visible = companies.filter((company) => {
    const archived = Boolean(company.archived_at);
    const status = statusOf(company);
    const matchesFilter = filter === 'all' || (filter === 'archived' ? archived : !archived && filter === status);
    const haystack = `${company.name || ''} ${company.id} ${company.plan || ''}`.toLowerCase();
    return matchesFilter && haystack.includes(queryText.trim().toLowerCase());
  });
  const reportedCompanyIds = new Set(healthRows.map((row) => row.company_id));
  const companiesWithoutReports = healthRows.length < 200
    ? companies.filter((company) => !reportedCompanyIds.has(company.id))
    : [];
  const matchingAuditRows = auditRows.filter((row) =>
    (auditActionFilter === 'all' || row.action === auditActionFilter) &&
    (auditCompanyFilter === 'all' || row.company_id === auditCompanyFilter));
  const normalizedPaymentSearch = paymentHistorySearch.trim().toLowerCase();
  const matchingPaymentRows = paymentHistoryRows.filter((row) => {
    const matchesCompany = paymentHistoryCompanyFilter === 'all' ||
      row.company_id === paymentHistoryCompanyFilter;
    const haystack = `${row.company_name} ${row.company_id} ${row.payment_reference}`.toLowerCase();
    return matchesCompany && haystack.includes(normalizedPaymentSearch);
  });
  const legacyPaymentSummaries = companies.filter((company) =>
    Number(company.payment_count || 0) > 0 ||
    Boolean(company.last_payment_at) ||
    Number(company.last_payment_amount || 0) > 0);

  async function setCompanyAccess(company: CompanyRow, active: boolean) {
    if (company.archived_at) return;
    setBusyId(company.id);
    setError('');
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'companies', company.id), {
        subscription_status: active ? 'active' : 'pending',
        operating_status: active ? 'active' : 'paused',
        suspension_reason: active ? '' : 'Subscription payment pending',
        subscription_updated_at: new Date().toISOString(),
        subscription_updated_by: user.uid,
      });
      addPlatformAudit(
        batch,
        user,
        active ? 'subscription_activated' : 'subscription_paused',
        company,
        active ? 'Activated tenant subscription access.' : 'Paused tenant subscription access.',
      );
      await batch.commit();
      setCompanies((current) => current.map((item) => item.id === company.id ? {
        ...item,
        subscription_status: active ? 'active' : 'pending',
        operating_status: active ? 'active' : 'paused',
        suspension_reason: active ? '' : 'Subscription payment pending',
        subscription_updated_at: new Date().toISOString(),
      } : item));
    } catch (err) {
      setError(friendlyError(err, 'Unable to change this shop subscription.'));
    } finally {
      setBusyId('');
    }
  }

  function openPayment(company: CompanyRow) {
    setPaymentCompany(company);
    setPaymentAmount(company.last_payment_amount ? String(company.last_payment_amount) : '');
    setPaymentCurrency(company.billing_currency || 'USD');
    setPaymentReference('');
  }

  async function recordPayment(event: React.FormEvent) {
    event.preventDefault();
    if (!paymentCompany) return;
    if (paymentCompany.archived_at) {
      setError('Restore this archived shop before recording a payment.');
      return;
    }
    const amount = Number(paymentAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Enter a payment amount greater than zero.');
      return;
    }
    const now = new Date();
    const anchor = billingAnchor(paymentCompany) || now;
    const nextDue = nextAnniversary(anchor, now);
    const changes = {
      subscription_status: 'active', operating_status: 'active', suspension_reason: '',
      subscription_started_at: anchor.toISOString(), billing_cycle_days: BILLING_CYCLE_DAYS,
      last_payment_at: now.toISOString(), next_payment_due_at: nextDue.toISOString(),
      last_payment_amount: amount, billing_currency: paymentCurrency,
      payment_reference: paymentReference.trim(), payment_count: Number(paymentCompany.payment_count || 0) + 1,
      subscription_updated_at: now.toISOString(), subscription_updated_by: user.uid,
    };
    setBusyId(paymentCompany.id);
    setError('');
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'companies', paymentCompany.id), changes);
      batch.set(doc(collection(db, 'platform_payment_records')), {
        company_id: paymentCompany.id,
        company_name: paymentCompany.name || 'Unnamed shop',
        amount,
        currency: paymentCurrency,
        payment_reference: paymentReference.trim(),
        period_started_at: Timestamp.fromDate(anchor),
        next_payment_due_at: Timestamp.fromDate(nextDue),
        recorded_at: serverTimestamp(),
        recorded_by_uid: user.uid,
        recorded_by_email: user.email || '',
      });
      addPlatformAudit(batch, user, 'payment_recorded', paymentCompany,
        'Recorded a subscription payment and activated tenant access.');
      await batch.commit();
      setCompanies((current) => current.map((company) => company.id === paymentCompany.id ? { ...company, ...changes } : company));
      setPaymentCompany(null);
      setPaymentAmount('');
      setPaymentReference('');
    } catch (err) {
      setError(friendlyError(err, 'Unable to record this payment.'));
    } finally {
      setBusyId('');
    }
  }

  async function archiveCompany(company: CompanyRow) {
    if (company.archived_at || !window.confirm(
      `Archive ${company.name || company.id}?\n\nThis pauses the tenant but keeps its records and user accounts. You can restore it later.`,
    )) return;
    const now = new Date().toISOString();
    setBusyId(company.id);
    setError('');
    try {
      const changes = {
        archived_at: now,
        archived_by: user.uid,
        archive_reason: 'Archived by platform administrator',
        subscription_status: 'pending',
        operating_status: 'paused',
        suspension_reason: 'Tenant archived by platform administrator',
        subscription_updated_at: now,
        subscription_updated_by: user.uid,
      };
      const batch = writeBatch(db);
      batch.update(doc(db, 'companies', company.id), changes);
      addPlatformAudit(batch, user, 'tenant_archived', company,
        'Archived tenant access; tenant data was retained.');
      await batch.commit();
      setCompanies((current) => current.map((item) => item.id === company.id ? { ...item, ...changes } : item));
    } catch (err) {
      setError(friendlyError(err, 'Unable to archive this shop.'));
    } finally {
      setBusyId('');
    }
  }

  async function restoreCompany(company: CompanyRow) {
    if (!company.archived_at) return;
    const now = new Date().toISOString();
    setBusyId(company.id);
    setError('');
    try {
      const changes = {
        archived_at: null,
        archived_by: null,
        archive_reason: null,
        subscription_status: 'pending',
        operating_status: 'paused',
        suspension_reason: 'Restored; subscription activation required',
        subscription_updated_at: now,
        subscription_updated_by: user.uid,
      };
      const batch = writeBatch(db);
      batch.update(doc(db, 'companies', company.id), changes);
      addPlatformAudit(batch, user, 'tenant_restored', company,
        'Restored tenant record in paused state.');
      await batch.commit();
      setCompanies((current) => current.map((item) => item.id === company.id ? { ...item, ...changes } : item));
    } catch (err) {
      setError(friendlyError(err, 'Unable to restore this shop.'));
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="super-shell">
      <aside className="super-aside">
        <div className="aside-brand"><ShieldCheck /> <span>ShopaFlow</span></div>
        <nav className="super-nav">
          <button className={view === 'shops' ? 'active' : ''} onClick={() => setView('shops')}><Building2 size={18} /> Shop access</button>
          <button className={view === 'calendar' ? 'active' : ''} onClick={() => setView('calendar')}><CalendarDays size={18} /> Payment calendar</button>
          <button className={view === 'payments' ? 'active' : ''} onClick={() => setView('payments')}><CircleDollarSign size={18} /> Payment history</button>
          <button className={view === 'health' ? 'active' : ''} onClick={() => setView('health')}><Activity size={18} /> Sync health</button>
          <button className={view === 'audit' ? 'active' : ''} onClick={() => setView('audit')}><History size={18} /> Audit history</button>
          <button className={view === 'download' ? 'active' : ''} onClick={() => setView('download')}><Files size={18} /> App download</button>
        </nav>
        <div className="aside-user"><span>{user.email}</span><strong>Super admin</strong></div>
        <button className="ghost" onClick={() => signOut(auth)}><LogOut size={18} /> Sign out</button>
      </aside>
      <main className="super-main">
        <header className="super-header">
          <div><p className="eyebrow">Platform control centre</p><h1>{view === 'shops' ? 'Subscription access' : view === 'calendar' ? 'Payment calendar' : view === 'payments' ? 'Payment history' : view === 'health' ? 'Tenant sync health' : view === 'audit' ? 'Platform audit history' : 'App download link'}</h1><p>{view === 'shops' ? 'Activate paid shops or pause access when a subscription is outstanding.' : view === 'calendar' ? 'A lightweight 30-day payment schedule anchored to each shop signup date.' : view === 'payments' ? 'Review recorded subscription payments and tenant-level legacy summaries.' : view === 'health' ? 'Compact, on-demand store sync reports; no live polling or tenant-data scans.' : view === 'audit' ? 'Recent super-admin changes, written atomically with the action they record.' : 'Manage the public Android download link without redeploying the dashboard.'}</p></div>
          {view !== 'download' && <button className="secondary" onClick={() => view === 'audit' ? loadAuditLogs() : view === 'health' ? loadTenantHealth() : view === 'payments' ? loadPaymentHistory() : loadCompanies()} disabled={view === 'audit' ? auditLoading : view === 'health' ? healthLoading : view === 'payments' ? paymentHistoryLoading : loading}><RefreshCw size={16} /> {(view === 'audit' ? auditLoading : view === 'health' ? healthLoading : view === 'payments' ? paymentHistoryLoading : loading) ? 'Refreshing...' : 'Refresh'}</button>}
        </header>
        {error && <div className="banner error"><AlertTriangle size={16} />{error}</div>}
        {(view === 'shops' || view === 'calendar') && <section className="super-metrics">
          <div><span>Total shops</span><strong>{companies.length - archivedCount}</strong><small>Active tenant records</small></div>
          <div className="success"><span>Operating</span><strong>{activeCount}</strong><small>Subscription active</small></div>
          <div className="warning"><span>Due within 7 days</span><strong>{dueSoonCount}</strong><small>Including payments due today</small></div>
          <div className="danger"><span>Overdue</span><strong>{overdueCount}</strong><small>Needs subscription follow-up</small></div>
          <div><span>Archived</span><strong>{archivedCount}</strong><small>Recoverable tenant records</small></div>
        </section>}
        {view === 'shops' && <section className="shop-directory">
          <div className="directory-head"><div><h2>Shop directory</h2><p>Changes take effect in the POS and back office immediately.</p></div><div className="directory-tools"><label className="search-box"><Search size={16} /><input value={queryText} onChange={(event) => setQueryText(event.target.value)} placeholder="Search shops" /></label><select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}><option value="all">All statuses</option><option value="active">Active</option><option value="pending">Payment pending</option><option value="archived">Archived</option></select></div></div>
          <div className="shop-list">
            {visible.map((company) => {
              const status = company.archived_at ? 'archived' : statusOf(company);
              const activating = busyId === company.id;
              const schedule = dueState(company);
              return <article className="shop-row" key={company.id}>
                <div className="shop-avatar">{(company.name || 'S').slice(0, 2).toUpperCase()}</div>
                <div className="shop-identity"><strong>{company.name || 'Unnamed shop'}</strong><span>{company.id}</span><small>Plan: {company.plan || 'Starter'} · Joined {formatShortDate(company.created_at)}</small></div>
                <small className={`due-label ${schedule.tone}`}>{company.archived_at ? `Archived ${formatShortDate(company.archived_at)}` : `Next payment: ${formatShortDate(schedule.due)} · ${schedule.label}`}</small>
                <span className={`subscription-badge ${status}`}><i />{status === 'active' ? 'Operating' : status === 'archived' ? 'Archived' : 'Payment pending'}</span>
                <div className="shop-actions">{status === 'archived' ? <button className="activate-button" disabled={activating} onClick={() => restoreCompany(company)}><RefreshCw size={16} />{activating ? 'Restoring...' : 'Restore shop'}</button> : <><button className="record-button" disabled={activating} onClick={() => openPayment(company)}><CircleDollarSign size={16} /> Record payment</button><button className={status === 'active' ? 'pause-button' : 'activate-button'} disabled={activating} onClick={() => setCompanyAccess(company, status !== 'active')}><Power size={16} />{activating ? 'Updating...' : status === 'active' ? 'Pause shop' : 'Activate shop'}</button><button className="pause-button" disabled={activating} onClick={() => archiveCompany(company)}><Lock size={16} /> Archive</button></>}</div>
              </article>;
            })}
            {!loading && visible.length === 0 && <div className="empty">No shops match this view.</div>}
            {loading && <div className="empty">Loading registered shops...</div>}
          </div>
        </section>}
        {view === 'calendar' && <section className="billing-calendar">
          <div className="directory-head"><div><h2>Upcoming payment anniversaries</h2><p>No background jobs required. Dates are calculated from signup and stored after each payment.</p></div><span className="cycle-pill"><CalendarDays size={15} /> Every {BILLING_CYCLE_DAYS} days</span></div>
          <div className="calendar-list">
            {billingRows.map(({ company, due, tone, label }) => <article className="calendar-row" key={company.id}>
              <div className={`calendar-date ${tone}`}><strong>{due ? due.toLocaleDateString(undefined, { day: '2-digit' }) : '—'}</strong><span>{due ? due.toLocaleDateString(undefined, { month: 'short' }) : 'No date'}</span></div>
              <div className="calendar-company"><strong>{company.name || 'Unnamed shop'}</strong><span>{company.plan || 'Starter'} plan · {statusOf(company) === 'active' ? 'Operating' : 'Paused'}</span></div>
              <div className={`due-status ${tone}`}><strong>{label}</strong><span>{due ? formatShortDate(due) : 'Starts when the first payment is recorded'}</span></div>
              <button className="record-button" disabled={busyId === company.id} onClick={() => openPayment(company)}><CircleDollarSign size={16} /> Record payment</button>
            </article>)}
            {!loading && billingRows.length === 0 && <div className="empty">No shops have been registered yet.</div>}
            {loading && <div className="empty">Loading payment schedule...</div>}
          </div>
        </section>}
        {view === 'payments' && <section className="platform-payments">
          <div className="directory-head">
            <div><h2>Recorded payments</h2><p>Latest 100 ledger entries. Refresh or reopen this view to load current records.</p></div>
            <div className="directory-tools">
              <label className="search-box"><Search size={16} /><input aria-label="Search payments" value={paymentHistorySearch} onChange={(event) => setPaymentHistorySearch(event.target.value)} placeholder="Search tenant or reference" /></label>
              <select aria-label="Filter payments by tenant" value={paymentHistoryCompanyFilter} onChange={(event) => setPaymentHistoryCompanyFilter(event.target.value)}><option value="all">All tenants</option>{companies.map((company) => <option value={company.id} key={company.id}>{company.name || company.id}</option>)}</select>
            </div>
          </div>
          {paymentHistoryError && <div className="banner error"><AlertTriangle size={16} />{paymentHistoryError}</div>}
          <div className="platform-payment-list">
            <div className="platform-payment-head"><span>Recorded</span><span>Tenant</span><span>Amount</span><span>Reference</span><span>Covered period</span><span>Recorded by</span></div>
            {matchingPaymentRows.map((row) => {
              const recordedAt = asDate(row.recorded_at);
              return <article className="platform-payment-row" key={row.id}>
                <span>{recordedAt ? recordedAt.toLocaleString() : '—'}</span>
                <span className="payment-tenant"><strong>{row.company_name}</strong><small>{row.company_id}</small></span>
                <strong>{row.currency} {row.amount.toFixed(2)}</strong>
                <span>{row.payment_reference || '—'}</span>
                <span>{formatShortDate(row.period_started_at)} – {formatShortDate(row.next_payment_due_at)}</span>
                <span>{row.recorded_by_email || 'Platform admin'}</span>
              </article>;
            })}
            {!paymentHistoryLoading && paymentHistoryRows.length > 0 && matchingPaymentRows.length === 0 && <div className="empty">No payment records match these filters.</div>}
            {!paymentHistoryLoading && paymentHistoryRows.length === 0 && <div className="empty">No new payment ledger entries yet. Payments recorded from now on will appear here.</div>}
            {paymentHistoryLoading && <div className="empty">Loading recent payment records...</div>}
          </div>
          {legacyPaymentSummaries.length > 0 && <div className="payment-legacy">
            <div><h3>Existing tenant payment summaries</h3><p>These are the latest values already stored on each tenant; they are not a complete transaction history.</p></div>
            <div className="payment-legacy-list">
              {legacyPaymentSummaries.map((company) => <article className="payment-legacy-row" key={company.id}>
                <span><strong>{company.name || 'Unnamed shop'}</strong><small>{company.id}</small></span>
                <span>{Number(company.payment_count || 0)} payment{Number(company.payment_count || 0) === 1 ? '' : 's'} recorded</span>
                <span>{company.billing_currency || '—'} {Number(company.last_payment_amount || 0).toFixed(2)}</span>
                <span>Last payment: {formatShortDate(company.last_payment_at)}</span>
                <span>Reference: {company.payment_reference || '—'}</span>
              </article>)}
            </div>
          </div>}
        </section>}
        {view === 'download' && <MobileDownloadSettings user={user} />}
        {view === 'audit' && <section className="platform-audit">
          <div className="directory-head"><div><h2>Recent administrator actions</h2><p>Showing the latest 100 entries. Entries are append-only and never contain payment references.</p></div><div className="directory-tools"><select aria-label="Filter audit actions" value={auditActionFilter} onChange={(event) => setAuditActionFilter(event.target.value)}><option value="all">All actions</option><option value="subscription_activated">Subscription activated</option><option value="subscription_paused">Subscription paused</option><option value="payment_recorded">Payment recorded</option><option value="tenant_archived">Tenant archived</option><option value="tenant_restored">Tenant restored</option><option value="mobile_download_updated">Download link updated</option></select><select aria-label="Filter audit tenants" value={auditCompanyFilter} onChange={(event) => setAuditCompanyFilter(event.target.value)}><option value="all">All tenants</option><option value="">Platform-wide</option>{companies.map((company) => <option value={company.id} key={company.id}>{company.name || company.id}</option>)}</select></div></div>
          {auditError && <div className="banner error"><AlertTriangle size={16} />{auditError}</div>}
          <div className="platform-audit-list">
            {matchingAuditRows.map((row) => <article className="platform-audit-row" key={row.id}>
              <span className="platform-audit-icon"><History size={17} /></span>
              <div><strong>{row.summary}</strong><span>{row.company_name || 'Platform-wide'}{row.company_id ? ` · ${row.company_id}` : ''}</span></div>
              <div><span>{row.actor_email || row.actor_uid}</span><small>{formatShortDate(row.created_at)}</small></div>
            </article>)}
            {!auditLoading && auditRows.length === 0 && <div className="empty">No administrator actions have been recorded yet.</div>}
            {!auditLoading && auditRows.length > 0 && matchingAuditRows.length === 0 && <div className="empty">No recent actions match these filters.</div>}
            {auditLoading && <div className="empty">Loading recent audit entries...</div>}
          </div>
        </section>}
        {view === 'health' && <section className="tenant-health">
          <div className="directory-head"><div><h2>Store sync reports</h2><p>One compact summary per store, updated no more than every 15 minutes per app installation. Reports appear after the updated POS is online.</p></div></div>
          {healthError && <div className="banner error"><AlertTriangle size={16} />{healthError}</div>}
          <div className="tenant-health-list">
            {healthRows.map((row) => {
              const company = companies.find((item) => item.id === row.company_id);
              const lastAttempt = asDate(row.last_attempt_at);
              const stale = !lastAttempt || Date.now() - lastAttempt.getTime() > 24 * 60 * 60 * 1000;
              const status = stale ? 'stale' : row.status;
              const label = status === 'attention' ? 'Needs attention' : status === 'pending' ? 'Uploads pending' : status === 'stale' ? 'No recent report' : 'Healthy';
              return <article className="tenant-health-row" key={row.id}>
                <div className={`health-dot ${status}`} />
                <div className="health-identity"><strong>{company?.name || 'Unknown tenant'}</strong><span>{row.store_id} · {row.company_id}</span></div>
                <span className={`health-status ${status}`}>{label}</span>
                <div className="health-counts"><span>{row.pending_count} pending</span><small>{row.failed_count} failed in last report</small></div>
                <small className="health-time">{lastAttempt ? lastAttempt.toLocaleString() : 'No timestamp'}</small>
              </article>;
            })}
            {companiesWithoutReports.map((company) => <article className="tenant-health-row" key={`no-report-${company.id}`}>
              <div className="health-dot stale" />
              <div className="health-identity"><strong>{company.name || 'Unnamed tenant'}</strong><span>{company.id}</span></div>
              <span className="health-status stale">No report yet</span>
              <div className="health-counts"><span>Waiting for a store report</span><small>Requires a newer POS client to report health</small></div>
              <small className="health-time">Not reported</small>
            </article>)}
            {healthRows.length === 200 && <div className="stock-flow-notice">Showing the latest 200 store reports. Older stores may not appear in this view.</div>}
            {!healthLoading && healthRows.length === 0 && companiesWithoutReports.length === 0 && <div className="empty">No store sync reports yet. Reports will appear after POS clients update and sync online.</div>}
            {healthLoading && <div className="empty">Loading store sync reports...</div>}
          </div>
        </section>}
      </main>
      {paymentCompany && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPaymentCompany(null); }}>
        <form className="payment-dialog" onSubmit={recordPayment}>
          <div><p className="eyebrow">Subscription payment</p><h2>Record payment</h2><p>Activates <strong>{paymentCompany.name || 'this shop'}</strong> and advances its fixed 30-day anniversary.</p></div>
          <div className="payment-fields"><label>Amount<input type="number" min="0.01" step="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} autoFocus required /></label><label>Currency<select value={paymentCurrency} onChange={(event) => setPaymentCurrency(event.target.value)}><option value="USD">USD</option><option value="ZWG">ZWG</option><option value="ZAR">ZAR</option></select></label></div>
          <label>Reference (optional)<input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Receipt or transfer reference" /></label>
          <div className="payment-preview"><CalendarDays size={18} /><span>Next due date<strong>{formatShortDate(nextAnniversary(billingAnchor(paymentCompany) || new Date(), new Date()))}</strong></span></div>
          <div className="dialog-actions"><button type="button" className="secondary" onClick={() => setPaymentCompany(null)}>Cancel</button><button className="primary" disabled={busyId === paymentCompany.id}><CircleDollarSign size={16} /> {busyId === paymentCompany.id ? 'Saving...' : 'Save payment & activate'}</button></div>
        </form>
      </div>}
    </div>
  );
}

function MobileDownloadSettings({ user }: { user: User }) {
  const [downloadUrl, setDownloadUrl] = useState(DEFAULT_APP_DOWNLOAD_URL);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    getDoc(doc(db, 'app_config', 'mobile_download')).then((snapshot) => {
      if (!active || !snapshot.exists()) return;
      const configuredUrl = safeHttpsUrl(snapshot.data().download_url);
      if (!configuredUrl) {
        setError('The saved download URL is invalid. The default link is still active.');
        return;
      }
      setDownloadUrl(configuredUrl);
    }).catch((err) => {
      if (active) setError(friendlyError(err, 'Unable to load the saved download link.'));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  async function saveDownloadUrl(event: React.FormEvent) {
    event.preventDefault();
    const validatedUrl = safeHttpsUrl(downloadUrl);
    if (!validatedUrl) {
      setError('Enter a valid HTTPS download URL.');
      setNotice('');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'app_config', 'mobile_download'), {
        download_url: validatedUrl,
        updated_at: serverTimestamp(),
        updated_by: user.uid,
      });
      addPlatformAudit(batch, user, 'mobile_download_updated', null,
        'Updated the public Android app download link.');
      await batch.commit();
      setDownloadUrl(validatedUrl);
      setNotice('The public Android download link has been updated.');
    } catch (err) {
      setError(friendlyError(err, 'Unable to save the download link.'));
    } finally {
      setSaving(false);
    }
  }

  const previewUrl = safeHttpsUrl(downloadUrl) ?? DEFAULT_APP_DOWNLOAD_URL;

  return (
    <section className="mobile-release-settings">
      <div className="section-head">
        <div><h2>Android app download</h2><p>The sign-in page reads this link directly from Firestore. Link changes do not require a dashboard deployment.</p></div>
      </div>
      {error && <div className="banner error"><AlertTriangle size={16} />{error}</div>}
      {notice && <div className="banner notice"><CheckCircle2 size={16} />{notice}</div>}
      <form className="download-settings-form" onSubmit={saveDownloadUrl}>
        <label>Download URL<input type="url" value={downloadUrl} onChange={(event) => setDownloadUrl(event.target.value)} placeholder="https://example.com/app-release.apk" required /></label>
        <a href={previewUrl} target="_blank" rel="noopener noreferrer">{previewUrl}</a>
        <button className="primary" disabled={loading || saving}>{loading ? 'Loading...' : saving ? 'Saving...' : 'Save download link'}</button>
      </form>
    </section>
  );
}

function Overview({ stores, products, lowStock, team, inventoryValue }: { stores: StoreRow[]; products: ProductRow[]; lowStock: ProductRow[]; team: TeamRow[]; inventoryValue: number }) {
  return (
    <div className="page-stack">
      <section className="metrics-grid">
        <Metric label="Stores" value={stores.length} detail="Active locations" />
        <Metric label="Products" value={products.length} detail="Company catalogue" />
        <Metric label="Low stock" value={lowStock.length} detail="Needs attention" tone={lowStock.length ? 'warn' : 'ok'} />
        <Metric label="Team" value={team.length} detail="Company users" />
      </section>
      <section>
        <div className="section-head">
          <div>
            <h2>Operational Snapshot</h2>
            <p>Quick health check across stores and inventory.</p>
          </div>
        </div>
        <div className="insight-grid">
          <div><span>Inventory value</span><strong>${inventoryValue.toFixed(2)}</strong></div>
          <div><span>Stock coverage</span><strong>{products.length - lowStock.length}/{products.length}</strong></div>
          <div><span>RBAC state</span><strong>Company scoped</strong></div>
        </div>
      </section>
      <section>
        <div className="section-head">
          <div>
            <h2>Low Stock Watchlist</h2>
            <p>Products at or below their minimum stock level.</p>
          </div>
        </div>
        <DataTable
          empty="No low stock products."
          columns={['Product', 'Category', 'Stock', 'Min']}
          rows={lowStock.slice(0, 8).map((item) => [item.name || item.id, item.category || 'Uncategorised', String(item.stock_quantity ?? 0), String(item.min_stock_level ?? 5)])}
        />
      </section>
    </div>
  );
}

function Metric({ label, value, detail, tone }: { label: string; value: number | string; detail: string; tone?: 'warn' | 'ok' }) {
  return (
    <div className={`metric ${tone ?? ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function localDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseFirestoreDate(value?: FirestoreDate) {
  if (!value) return null;
  const parsed = value instanceof Date
    ? value
    : typeof value === 'string'
      ? new Date(value)
      : value.toDate();
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatQuantity(value: number) {
  return value.toFixed(3).replace(/\.?0+$/, '');
}

function createStockChangeRecords({
  companyId,
  productId,
  productSyncId,
  localProductId,
  productName,
  storeId,
  actorId,
  actorEmail,
  action,
  reason,
  quantityBefore,
  quantityAfter,
  createdAt,
}: {
  companyId: string;
  productId: string;
  productSyncId: string;
  localProductId: string | number;
  productName: string;
  storeId: string;
  actorId: string;
  actorEmail: string;
  action: InventoryAuditAction;
  reason: string;
  quantityBefore: number;
  quantityAfter: number;
  createdAt: string;
}) {
  const movementId = `mov_${crypto.randomUUID()}`;
  const auditId = `audit_${crypto.randomUUID()}`;
  const quantityDelta = quantityAfter - quantityBefore;
  return {
    movementId,
    auditId,
    movement: {
      id: movementId,
      sync_id: movementId,
      company_id: companyId,
      store_id: storeId,
      product_id: localProductId,
      product_sync_id: productSyncId,
      movement_type: action,
      quantity_delta: quantityDelta,
      quantity_before: quantityBefore,
      quantity_after: quantityAfter,
      reason,
      created_at: createdAt,
      created_by: actorId,
      sync_status: 'pending',
      version: 1,
    },
    audit: {
      id: auditId,
      company_id: companyId,
      store_id: storeId,
      product_id: productId,
      product_sync_id: productSyncId,
      product_name: productName,
      action,
      quantity_before: quantityBefore,
      quantity_after: quantityAfter,
      quantity_delta: quantityDelta,
      reason,
      actor_id: actorId,
      actor_email: actorEmail,
      source: 'admin-dashboard',
      created_at: serverTimestamp(),
    },
  };
}

function parseSaleDate(value?: string) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function saleDateKey(value?: string) {
  if (value && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return parseSaleDate(value)?.toISOString().slice(0, 10) ?? '';
}

function money(value: number) {
  return `$${value.toFixed(2)}`;
}

function csvCell(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value == null ? '' : String(value);
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const contents = [headers, ...rows]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
  const blob = new Blob(['\uFEFF', contents], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function filenamePart(value: string) {
  return value.trim().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'all';
}

function SalesPage({ stores, products, sales, saleItems }: { stores: StoreRow[]; products: ProductRow[]; sales: SaleRow[]; saleItems: SaleItemRow[] }) {
  const [startDate, setStartDate] = useState(todayIsoDate());
  const [endDate, setEndDate] = useState(todayIsoDate());
  const [storeId, setStoreId] = useState('all');
  const [paymentMethod, setPaymentMethod] = useState('all');
  const [searchText, setSearchText] = useState('');

  const productLookup = useMemo(() => {
    const lookup = new Map<string, ProductRow>();
    for (const product of products) {
      lookup.set(product.id, product);
      if (product.sync_id) lookup.set(product.sync_id, product);
      if (product.local_id !== undefined) lookup.set(String(product.local_id), product);
    }
    return lookup;
  }, [products]);

  const filteredSales = useMemo(() => {
    return sales
      .filter((sale) => {
        const key = saleDateKey(sale.sale_date);
        if (!key) return false;
        if (startDate && key < startDate) return false;
        if (endDate && key > endDate) return false;
        if (storeId !== 'all' && sale.store_id !== storeId) return false;
        if (paymentMethod !== 'all' && (sale.payment_method || '').toLowerCase() !== paymentMethod) return false;
        return true;
      })
      .sort((a, b) => (parseSaleDate(b.sale_date)?.getTime() ?? 0) - (parseSaleDate(a.sale_date)?.getTime() ?? 0));
  }, [sales, startDate, endDate, storeId, paymentMethod]);

  const filteredSaleIds = useMemo(() => new Set(filteredSales.flatMap((sale) => [sale.id, sale.sync_id, sale.local_id?.toString()].filter(Boolean) as string[])), [filteredSales]);
  const saleLookup = useMemo(() => {
    const lookup = new Map<string, SaleRow>();
    for (const sale of filteredSales) {
      for (const key of [sale.id, sale.sync_id, sale.local_id?.toString()]) {
        if (key) lookup.set(String(key), sale);
      }
    }
    return lookup;
  }, [filteredSales]);

  const soldItems = useMemo(() => {
    const rows = saleItems
      .filter((item) => filteredSaleIds.has(String(item.sale_sync_id || item.sale_id || '')))
      .map((item) => {
        const product = productLookup.get(String(item.product_sync_id || item.product_id || ''));
        const quantity = Number(item.quantity ?? 0);
        const unitPrice = Number(item.unit_price ?? product?.price ?? 0);
        const cost = Number(product?.cost ?? 0);
        const sale = saleLookup.get(String(item.sale_sync_id || item.sale_id || ''));
        const grossRevenue = Number(item.total_price ?? unitPrice * quantity);
        const subtotal = Number(sale?.subtotal_amount ?? 0);
        const discount = Number(sale?.discount_amount ?? 0);
        const revenue = Math.max(0, grossRevenue - (subtotal > 0 ? discount * grossRevenue / subtotal : 0));
        const profit = revenue - cost * quantity;
        return {
          id: item.id,
          productName: product?.name || String(item.product_id || item.product_sync_id || 'Unknown product'),
          category: product?.category || 'Uncategorised',
          quantity,
          unitPrice,
          cost,
          revenue,
          profit,
        };
      })
      .filter((item) => `${item.productName} ${item.category}`.toLowerCase().includes(searchText.toLowerCase()));

    const grouped = new Map<string, typeof rows[number]>();
    for (const row of rows) {
      const current = grouped.get(row.productName) || { ...row, quantity: 0, revenue: 0, profit: 0 };
      current.quantity += row.quantity;
      current.revenue += row.revenue;
      current.profit += row.profit;
      grouped.set(row.productName, current);
    }
    return Array.from(grouped.values()).sort((a, b) => b.revenue - a.revenue);
  }, [saleItems, filteredSaleIds, productLookup, saleLookup, searchText]);

  const paymentMethods = useMemo(() => {
    return Array.from(new Set(sales.map((sale) => (sale.payment_method || '').toLowerCase()).filter(Boolean))).sort();
  }, [sales]);

  const totals = useMemo(() => {
    const revenue = filteredSales.reduce((sum, sale) => sum + Number(sale.total_amount ?? 0), 0);
    const profit = soldItems.reduce((sum, item) => sum + item.profit, 0);
    const quantity = soldItems.reduce((sum, item) => sum + item.quantity, 0);
    return { revenue, profit, quantity };
  }, [filteredSales, soldItems]);

  return (
    <div className="page-stack">
      <section>
        <div className="section-head">
          <div>
            <h2>Sales</h2>
            <p>Review what sold during the selected period. Profit is tentative and uses product cost at the time of viewing.</p>
          </div>
        </div>
        <div className="filter-grid">
          <label>From<input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label>
          <label>To<input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
          <label>
            Store
            <select value={storeId} onChange={(event) => setStoreId(event.target.value)}>
              <option value="all">All stores</option>
              {stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}
            </select>
          </label>
          <label>
            Payment
            <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
              <option value="all">All methods</option>
              {paymentMethods.map((method) => <option key={method} value={method}>{method}</option>)}
            </select>
          </label>
          <label>Product search<input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Name or category" /></label>
        </div>
      </section>

      <section className="metrics-grid">
        <Metric label="Revenue" value={money(totals.revenue)} detail={`${filteredSales.length} transactions`} />
        <Metric label="Profit" value={money(totals.profit)} detail="Tentative gross profit" tone={totals.profit >= 0 ? 'ok' : 'warn'} />
        <Metric label="Quantity sold" value={totals.quantity.toFixed(3).replace(/\.?0+$/, '')} detail="Units or kg sold" />
        <Metric label="Products sold" value={soldItems.length} detail="Unique products" />
      </section>

      <section>
        <div className="section-head">
          <div>
            <h2>Items Sold</h2>
            <p>Grouped by product for the selected filters.</p>
          </div>
          <button className="secondary" type="button" disabled={!soldItems.length} onClick={() => downloadCsv(
            `sales-items_${startDate}_to_${endDate}_${filenamePart(storeId)}.csv`,
            ['Product', 'Category', 'Quantity', 'Revenue', 'Unit Cost', 'Profit'],
            soldItems.map((item) => [item.productName, item.category, item.quantity, item.revenue, item.cost, item.profit]),
          )}><Download size={16} /> Export items CSV</button>
        </div>
        <DataTable
          empty="No sold items found for this filter."
          columns={['Product', 'Category', 'Qty', 'Revenue', 'Unit cost', 'Profit']}
          rows={soldItems.map((item) => [
            item.productName,
            item.category,
            item.quantity.toFixed(3).replace(/\.?0+$/, ''),
            money(item.revenue),
            money(item.cost),
            money(item.profit),
          ])}
        />
      </section>

      <section>
        <div className="section-head">
          <div>
            <h2>Transactions</h2>
            <p>Receipts included in the selected period.</p>
          </div>
          <button className="secondary" type="button" disabled={!filteredSales.length} onClick={() => downloadCsv(
            `sales-transactions_${startDate}_to_${endDate}_${filenamePart(storeId)}.csv`,
            ['Receipt', 'Date', 'Store', 'Payment Method', 'Subtotal', 'Discount', 'Total'],
            filteredSales.map((sale) => [
              sale.receipt_number || sale.id,
              parseSaleDate(sale.sale_date)?.toISOString() || '',
              stores.find((store) => store.id === sale.store_id)?.name || sale.store_id || '',
              sale.payment_method || '',
              Number(sale.subtotal_amount ?? sale.total_amount ?? 0),
              Number(sale.discount_amount ?? 0),
              Number(sale.total_amount ?? 0),
            ]),
          )}><Download size={16} /> Export transactions CSV</button>
        </div>
        <DataTable
          empty="No transactions found for this filter."
          columns={['Receipt', 'Date', 'Store', 'Payment', 'Subtotal', 'Discount', 'Total']}
          rows={filteredSales.map((sale) => [
            sale.receipt_number || sale.id,
            parseSaleDate(sale.sale_date)?.toLocaleString() || '',
            stores.find((store) => store.id === sale.store_id)?.name || sale.store_id || '',
            sale.payment_method || '',
            money(Number(sale.subtotal_amount ?? sale.total_amount ?? 0)),
            money(Number(sale.discount_amount ?? 0)),
            money(Number(sale.total_amount ?? 0)),
          ])}
        />
      </section>
    </div>
  );
}

function ExpensesPage({ companyId, userId, stores, expenses, canEdit, onChanged }: {
  companyId: string;
  userId: string;
  stores: StoreRow[];
  expenses: ExpenseRow[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [month, setMonth] = useState(todayIsoDate().slice(0, 7));
  const [storeId, setStoreId] = useState('all');
  const [entryStoreId, setEntryStoreId] = useState('');
  const [category, setCategory] = useState('Rent');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState(todayIsoDate());
  const [paymentMethod, setPaymentMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const monthStart = `${month}-01`;
  const filteredExpenses = useMemo(() => expenses
    .filter((expense) => {
      const date = expenseDateKey(expense.expense_date);
      return date.startsWith(month) && (storeId === 'all' || expense.store_id === storeId);
    })
    .sort((a, b) => expenseDateKey(b.expense_date).localeCompare(expenseDateKey(a.expense_date))),
  [expenses, month, storeId]);
  const total = filteredExpenses.reduce((sum, expense) => sum + Number(expense.amount ?? 0), 0);

  async function saveExpense(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedAmount = Number(amount);
    const selectedStore = entryStoreId || stores[0]?.id || '';
    if (!selectedStore) {
      setError('Select a store for this expense.');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const expenseRef = doc(collection(db, 'companies', companyId, 'expenses'));
      await setDoc(expenseRef, {
        sync_id: expenseRef.id,
        company_id: companyId,
        store_id: selectedStore,
        category,
        description: description.trim(),
        amount: parsedAmount,
        expense_date: `${expenseDate}T12:00:00`,
        payment_method: paymentMethod,
        notes: notes.trim(),
        created_at: new Date().toISOString(),
        created_by: userId,
        sync_status: 'synced',
        version: 1,
      });
      setMonth(expenseDate.slice(0, 7));
      setDescription('');
      setAmount('');
      setNotes('');
      onChanged();
    } catch (saveError) {
      setError(friendlyError(saveError, 'Unable to save the expense.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <section>
        <div className="section-head">
          <div><h2>Expenses</h2><p>Record operating costs and export a monthly CSV for bookkeeping.</p></div>
          <button className="secondary" type="button" disabled={!filteredExpenses.length} onClick={() => downloadCsv(
            `expenses_${month}_${filenamePart(storeId)}.csv`,
            ['Date', 'Store', 'Category', 'Description', 'Amount', 'Payment Method', 'Notes', 'Recorded By'],
            filteredExpenses.map((expense) => [
              expenseDateKey(expense.expense_date),
              stores.find((store) => store.id === expense.store_id)?.name || expense.store_id || '',
              expense.category || '',
              expense.description || '',
              Number(expense.amount ?? 0),
              expense.payment_method || '',
              expense.notes || '',
              expense.created_by || '',
            ]),
          )}><Download size={16} /> Export monthly CSV</button>
        </div>
        <div className="filter-grid">
          <label>Month<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label>
          <label>
            Store
            <select value={storeId} onChange={(event) => setStoreId(event.target.value)}>
              <option value="all">All stores</option>
              {stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}
            </select>
          </label>
        </div>
      </section>
      <section className="metrics-grid">
        <Metric label="Monthly expenses" value={money(total)} detail={`${filteredExpenses.length} records`} tone="warn" />
      </section>
      {canEdit && <section>
        <div className="section-head"><div><h2>Record an expense</h2><p>Examples: rent, rates, utilities, transport, or supplies.</p></div></div>
        {error && <div className="banner error"><AlertTriangle size={16} />{error}</div>}
        <form className="filter-grid" onSubmit={saveExpense}>
          <label>Store<select value={entryStoreId || stores[0]?.id || ''} onChange={(event) => setEntryStoreId(event.target.value)} required>
            {stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}
          </select></label>
          <label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}>
            {['Rent', 'Rates', 'Utilities', 'Salaries', 'Transport', 'Supplies', 'Maintenance', 'Other'].map((value) => <option key={value}>{value}</option>)}
          </select></label>
          <label>Description<input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={200} required /></label>
          <label>Amount (USD)<input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required /></label>
          <label>Date<input type="date" value={expenseDate} onChange={(event) => setExpenseDate(event.target.value)} required /></label>
          <label>Payment method<input value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)} maxLength={80} placeholder="Cash, bank transfer..." /></label>
          <label>Notes<input value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} /></label>
          <button className="primary" type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save expense'}</button>
        </form>
      </section>}
      <section>
        <div className="section-head"><div><h2>Monthly records</h2><p>Expenses for {monthStart}{storeId === 'all' ? ' across all stores' : ''}.</p></div></div>
        <DataTable
          empty="No expenses recorded for this month."
          columns={['Date', 'Store', 'Category', 'Description', 'Amount', 'Payment']}
          rows={filteredExpenses.map((expense) => [
            expenseDateKey(expense.expense_date),
            stores.find((store) => store.id === expense.store_id)?.name || expense.store_id || '',
            expense.category || '',
            expense.description || '',
            money(Number(expense.amount ?? 0)),
            expense.payment_method || '',
          ])}
        />
      </section>
    </div>
  );
}

function expenseDateKey(value?: FirestoreDate) {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.toDate().toISOString().slice(0, 10);
}

function StockFlowPage({ companyId, stores, products }: { companyId: string; stores: StoreRow[]; products: ProductRow[] }) {
  const [reportDate, setReportDate] = useState(() => localDateKey(new Date()));
  const [storeId, setStoreId] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [movements, setMovements] = useState<InventoryMovementRow[]>([]);
  const [auditEntries, setAuditEntries] = useState<InventoryAuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadMovements() {
    setLoading(true);
    setError('');
    try {
      const [movementSnapshot, auditSnapshot] = await Promise.all([
        getDocs(collection(db, 'companies', companyId, 'inventory_movements')),
        getDocs(collection(db, 'companies', companyId, 'inventory_audit_logs')),
      ]);
      setMovements(movementSnapshot.docs.map((item) => ({ ...item.data(), id: item.id } as InventoryMovementRow)));
      setAuditEntries(auditSnapshot.docs.map((item) => ({ ...item.data(), id: item.id } as InventoryAuditRow)));
    } catch (loadError) {
      setError(friendlyError(loadError, 'Unable to load stock movements. Please try again.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMovements();
  }, [companyId]);

  const reportRows = useMemo(() => {
    const reportStart = new Date(`${reportDate}T00:00:00`);
    const reportEnd = new Date(reportStart);
    reportEnd.setDate(reportEnd.getDate() + 1);
    const reportStartTime = reportStart.getTime();
    const reportEndTime = reportEnd.getTime();
    const productsByAlias = new Map<string, ProductRow[]>();

    for (const product of products) {
      for (const alias of [product.sync_id, product.id, product.local_id].filter((value) => value !== undefined && value !== null).map(String)) {
        const matches = productsByAlias.get(alias) || [];
        matches.push(product);
        productsByAlias.set(alias, matches);
      }
    }

    const movementsByProduct = new Map<string, { at: number; delta: number }[]>();
    for (const movement of movements) {
      if (movement.company_id && movement.company_id !== companyId) continue;
      if (storeId !== 'all' && movement.store_id !== storeId) continue;
      const at = parseFirestoreDate(movement.created_at)?.getTime();
      const delta = Number(movement.quantity_delta ?? 0);
      if (at === undefined || !Number.isFinite(at) || !Number.isFinite(delta)) continue;

      const aliases = [movement.product_sync_id, movement.product_id]
        .filter((value) => value !== undefined && value !== null)
        .map(String);
      let product: ProductRow | undefined;
      for (const alias of aliases) {
        const matches = productsByAlias.get(alias) || [];
        product = matches.find((item) => item.store_id === movement.store_id);
        if (!product && matches.length === 1) product = matches[0];
        if (product) break;
      }
      if (!product || (storeId !== 'all' && product.store_id !== storeId)) continue;
      const entries = movementsByProduct.get(product.id) || [];
      entries.push({ at, delta });
      movementsByProduct.set(product.id, entries);
    }

    return products
      .filter((product) => storeId === 'all' || product.store_id === storeId)
      .filter((product) => {
        const createdAt = parseFirestoreDate(product.created_at);
        return !createdAt || localDateKey(createdAt) <= reportDate;
      })
      .map((product) => {
        const productMovements = movementsByProduct.get(product.id) || [];
        const dayMovements = productMovements.filter((item) => item.at >= reportStartTime && item.at < reportEndTime);
        const increased = dayMovements.reduce((sum, item) => sum + Math.max(item.delta, 0), 0);
        const decreased = dayMovements.reduce((sum, item) => sum + Math.max(-item.delta, 0), 0);
        const anchor = parseFirestoreDate(product.updated_at) || parseFirestoreDate(product.created_at);
        const stockAtAnchor = Number(product.stock_quantity ?? 0);
        let opening: number | null = null;
        let closing: number | null = null;
        if (anchor && Number.isFinite(stockAtAnchor)) {
          const anchorTime = anchor.getTime();
          const stockAt = (at: number) => at <= anchorTime
            ? stockAtAnchor - productMovements
              .filter((item) => item.at >= at && item.at <= anchorTime)
              .reduce((sum, item) => sum + item.delta, 0)
            : stockAtAnchor + productMovements
              .filter((item) => item.at > anchorTime && item.at < at)
              .reduce((sum, item) => sum + item.delta, 0);
          opening = stockAt(reportStartTime);
          closing = stockAt(reportEndTime);
        }
        return {
          id: product.id,
          name: product.name || product.id,
          storeName: stores.find((store) => store.id === product.store_id)?.name || product.store_id || '',
          opening,
          increased,
          decreased,
          closing,
          net: increased - decreased,
        };
      })
      .filter((item) => `${item.name} ${item.storeName}`.toLowerCase().includes(searchText.toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name) || a.storeName.localeCompare(b.storeName));
  }, [companyId, movements, products, reportDate, searchText, storeId, stores]);

  const totals = useMemo(() => reportRows.reduce((result, item) => ({
    increased: result.increased + item.increased,
    decreased: result.decreased + item.decreased,
    net: result.net + item.net,
  }), { increased: 0, decreased: 0, net: 0 }), [reportRows]);

  const auditRows = useMemo(() => auditEntries
    .filter((entry) => !entry.company_id || entry.company_id === companyId)
    .filter((entry) => storeId === 'all' || entry.store_id === storeId)
    .map((entry) => {
      const changedAt = parseFirestoreDate(entry.created_at);
      const storeName = stores.find((store) => store.id === entry.store_id)?.name || entry.store_id || '';
      return { entry, changedAt, storeName };
    })
    .filter(({ entry, changedAt, storeName }) => {
      if (!changedAt || localDateKey(changedAt) !== reportDate) return false;
      const query = searchText.trim().toLowerCase();
      if (!query) return true;
      return `${entry.product_name || ''} ${storeName} ${entry.action || ''} ${entry.reason || ''} ${entry.actor_email || ''} ${entry.actor_id || ''}`
        .toLowerCase()
        .includes(query);
    })
    .sort((a, b) => (b.changedAt?.getTime() ?? 0) - (a.changedAt?.getTime() ?? 0))
    .map(({ entry, changedAt, storeName }) => {
      const actionLabels: Record<InventoryAuditAction, string> = {
        adjustment: 'Manual adjustment',
        restock: 'Restock',
        csv_import: 'CSV import',
        opening_stock: 'Opening stock',
      };
      const delta = Number(entry.quantity_delta ?? 0);
      return [
        changedAt?.toLocaleString() || 'Unknown',
        entry.product_name || entry.product_id || 'Product',
        storeName,
        entry.action ? actionLabels[entry.action] : 'Stock change',
        formatQuantity(Number(entry.quantity_before ?? 0)),
        `${delta > 0 ? '+' : ''}${formatQuantity(delta)}`,
        formatQuantity(Number(entry.quantity_after ?? 0)),
        entry.reason || '',
        entry.actor_email || entry.actor_id || 'Unknown user',
      ];
    }), [auditEntries, companyId, reportDate, searchText, storeId, stores]);

  return (
    <div className="page-stack">
      <section>
        <div className="section-head">
          <div>
            <h2>Stock flow</h2>
            <p>Daily stock balances and recorded increases and decreases by product.</p>
          </div>
          <button className="secondary" type="button" onClick={loadMovements} disabled={loading}>
            <RefreshCw size={16} /> {loading ? 'Loading...' : 'Refresh movements'}
          </button>
        </div>
        <div className="stock-flow-notice">
          Opening and closing are reconstructed from the latest product stock snapshot and recorded movements. Dashboard stock edits, restocks, and imports are recorded from this release onward; older unrecorded changes and mobile movements that have not synced may be missing.
        </div>
        <div className="filter-grid stock-flow-filters">
          <label>Day<input type="date" value={reportDate} onChange={(event) => setReportDate(event.target.value)} /></label>
          <label>
            Store
            <select value={storeId} onChange={(event) => setStoreId(event.target.value)}>
              <option value="all">All stores</option>
              {stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}
            </select>
          </label>
          <label>Product search<input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Product or store" /></label>
        </div>
        {error && <div className="banner error"><AlertTriangle size={16} />{error}</div>}
      </section>

      <section className="metrics-grid">
        <Metric label="Increased" value={formatQuantity(totals.increased)} detail="Recorded stock additions" tone="ok" />
        <Metric label="Decreased" value={formatQuantity(totals.decreased)} detail="Recorded stock reductions" tone={totals.decreased ? 'warn' : 'ok'} />
        <Metric label="Net movement" value={formatQuantity(totals.net)} detail="Increase minus decrease" />
        <Metric label="Products" value={reportRows.length} detail={`For ${reportDate}`} />
      </section>

      <section>
        <div className="section-head">
          <div>
            <h2>Daily product balances</h2>
            <p>Opening + increased − decreased = closing for recorded movement activity.</p>
          </div>
          <button className="secondary" type="button" disabled={loading || !reportRows.length} onClick={() => downloadCsv(
            `stock-flow_${reportDate}_${filenamePart(storeId)}.csv`,
            ['Date', 'Product', 'Store', 'Opening', 'Increased', 'Decreased', 'Closing', 'Net Movement'],
            reportRows.map((item) => [reportDate, item.name, item.storeName, item.opening, item.increased, item.decreased, item.closing, item.net]),
          )}><Download size={16} /> Export balances CSV</button>
        </div>
        {loading ? <div className="empty">Loading stock movement records...</div> : (
          <DataTable
            empty="No products found for this day and filter."
            columns={['Product', 'Store', 'Opening', 'Increased', 'Decreased', 'Closing']}
            rows={reportRows.map((item) => [
              item.name,
              item.storeName,
              item.opening === null ? '—' : formatQuantity(item.opening),
              formatQuantity(item.increased),
              formatQuantity(item.decreased),
              item.closing === null ? '—' : formatQuantity(item.closing),
            ])}
          />
        )}
      </section>

      <section>
        <div className="section-head">
          <div>
            <h2>Stock audit trail</h2>
            <p>Admin stock changes with the previous quantity, new quantity, reason, and user.</p>
          </div>
          <button className="secondary" type="button" disabled={loading || !auditRows.length} onClick={() => downloadCsv(
            `stock-audit_${reportDate}_${filenamePart(storeId)}.csv`,
            ['When', 'Product', 'Store', 'Action', 'Before', 'Change', 'After', 'Reason', 'Changed By'],
            auditRows,
          )}><Download size={16} /> Export audit CSV</button>
        </div>
        <div className="stock-flow-notice">
          Audit entries are append-only. They begin when this feature is deployed; earlier stock edits cannot be reconstructed.
        </div>
        {loading ? <div className="empty">Loading stock audit entries...</div> : (
          <div className="stock-audit-scroll">
            <DataTable
              empty="No admin stock changes found for this day and filter."
              columns={['When', 'Product', 'Store', 'Action', 'Before', 'Change', 'After', 'Reason', 'Changed by']}
              rows={auditRows}
            />
          </div>
        )}
      </section>
    </div>
  );
}

function Stores({ companyId, stores, canEdit, onChanged }: { companyId: string; stores: StoreRow[]; canEdit: boolean; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');

  async function addStore(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !name.trim()) return;
    const id = `store_${crypto.randomUUID()}`;
    await setDoc(doc(db, 'companies', companyId, 'stores', id), {
      id,
      company_id: companyId,
      name: name.trim(),
      address: address.trim(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      sync_status: 'pending',
    });
    setName('');
    setAddress('');
    onChanged();
  }

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>Stores</h2>
          <p>Locations are scoped to this company only.</p>
        </div>
        {!canEdit && <span className="pill"><Lock size={14} /> read only</span>}
      </div>
      {canEdit && (
        <form className="inline-form" onSubmit={addStore}>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Store name" />
          <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Address" />
          <button className="primary"><Plus size={16} /> Add store</button>
        </form>
      )}
      <DataTable empty="No stores yet." columns={['Name', 'Address']} rows={stores.map((store) => [store.name || store.id, store.address || ''])} />
    </section>
  );
}

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"';
        index++;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      row.push(cell.trim());
      cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(cell.trim());
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some((value) => value.length > 0)) rows.push(row);
  return rows;
}

function csvColumn(header: string[], names: string[], fallback = -1) {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const name of names) {
    const found = header.findIndex((value) => normalize(value) === normalize(name));
    if (found >= 0) return found;
  }
  return fallback;
}

function Inventory({ companyId, userId, userEmail, stores, products, categories, canEdit, queryText, onQuery, onChanged }: { companyId: string; userId: string; userEmail: string; stores: StoreRow[]; products: ProductRow[]; categories: CategoryRow[]; canEdit: boolean; queryText: string; onQuery: (value: string) => void; onChanged: () => void }) {
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [restockItem, setRestockItem] = useState<ProductRow | null>(null);
  const [restockQuantity, setRestockQuantity] = useState('');
  const [restockReason, setRestockReason] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [storeFilter, setStoreFilter] = useState('all');
  const [draft, setDraft] = useState({ name: '', category: '', newCategory: '', storeId: stores[0]?.id || '', price: '', cost: '', stock: '', minStock: '5', unitOfMeasure: '' });
  const [editingId, setEditingId] = useState('');
  const [editDraft, setEditDraft] = useState({ name: '', category: '', storeId: '', price: '', cost: '', stock: '', minStock: '', barcode: '', sku: '', unitOfMeasure: '' });
  const categoryNames = useMemo(() => Array.from(new Set([...categories.map((item) => item.name || ''), ...products.map((item) => item.category || '')].map((item) => item.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b)), [categories, products]);
  const visibleProducts = products.filter((item) =>
    (storeFilter === 'all' || item.store_id === storeFilter) &&
    `${item.name ?? ''} ${item.category ?? ''}`.toLowerCase().includes(queryText.toLowerCase()));
  const selectedProducts = visibleProducts.filter((item) => selectedIds.has(item.id));
  const allProductsSelected = visibleProducts.length > 0 && selectedProducts.length === visibleProducts.length;
  const inventoryColumns = '36px minmax(140px, 1.4fr) minmax(110px, 1fr) minmax(110px, 1fr) 90px 100px 100px 250px';

  useEffect(() => {
    if (!draft.storeId && stores[0]?.id) setDraft((current) => ({ ...current, storeId: stores[0].id }));
  }, [stores]);

  async function addProduct(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !draft.name.trim() || !draft.storeId) return;
    const stock = Number(draft.stock || 0);
    if (!Number.isFinite(stock) || stock < 0) {
      setMessage('Enter a valid opening stock quantity.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const categoryName = (draft.category === '__new__' ? draft.newCategory : draft.category).trim();
      const now = new Date().toISOString();
      const productId = `prd_${crypto.randomUUID()}`;
      const batch = writeBatch(db);
      if (categoryName) {
        const categoryId = await stableId('cat', `${companyId}:${categoryName}`);
        batch.set(doc(db, 'companies', companyId, 'categories', categoryId), { id: categoryId, sync_id: categoryId, company_id: companyId, name: categoryName, normalized_name: categoryName.toLowerCase(), created_at: now, updated_at: now, sync_status: 'pending', version: 1 }, { merge: true });
      }
      batch.set(doc(db, 'companies', companyId, 'products', productId), {
        id: productId,
        sync_id: productId,
        company_id: companyId,
        store_id: draft.storeId,
        name: draft.name.trim(),
        category: categoryName,
        price: Number(draft.price || 0),
        cost: Number(draft.cost || 0),
        stock_quantity: stock,
        min_stock_level: Number(draft.minStock || 0),
        unit_of_measure: draft.unitOfMeasure.trim() || null,
        created_at: now,
        updated_at: now,
        sync_status: 'pending',
        version: 1,
      });
      if (stock > 0) {
        const records = createStockChangeRecords({
          companyId,
          productId,
          productSyncId: productId,
          localProductId: productId,
          productName: draft.name.trim(),
          storeId: draft.storeId,
          actorId: userId,
          actorEmail: userEmail,
          action: 'opening_stock',
          reason: 'Opening stock set when product was created',
          quantityBefore: 0,
          quantityAfter: stock,
          createdAt: now,
        });
        batch.set(doc(db, 'companies', companyId, 'inventory_movements', records.movementId), records.movement);
        batch.set(doc(db, 'companies', companyId, 'inventory_audit_logs', records.auditId), records.audit);
      }
      await batch.commit();
      setDraft({ name: '', category: categoryName, newCategory: '', storeId: draft.storeId, price: '', cost: '', stock: '', minStock: '5', unitOfMeasure: '' });
      setMessage('Product added.');
      setShowForm(false);
      onChanged();
    } catch (error) {
      setMessage(friendlyError(error, 'Unable to add the product. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  function startEdit(item: ProductRow) {
    setEditingId(item.id);
    setEditDraft({
      name: item.name || '',
      category: item.category || '',
      storeId: item.store_id || stores[0]?.id || '',
      price: String(item.price ?? 0),
      cost: String(item.cost ?? 0),
      stock: String(item.stock_quantity ?? 0),
      minStock: String(item.min_stock_level ?? 0),
      barcode: item.barcode || '',
      sku: item.sku || '',
      unitOfMeasure: item.unit_of_measure || '',
    });
  }

  async function saveEdit(item: ProductRow) {
    if (!canEdit || !editDraft.name.trim()) return;
    const nextStock = Number(editDraft.stock || 0);
    if (!Number.isFinite(nextStock)) {
      setMessage('Enter a valid stock quantity.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const now = new Date().toISOString();
      const categoryName = editDraft.category.trim();
      if (categoryName) {
        const categoryId = await stableId('cat', `${companyId}:${categoryName}`);
        await setDoc(doc(db, 'companies', companyId, 'categories', categoryId), {
          id: categoryId,
          sync_id: categoryId,
          company_id: companyId,
          name: categoryName,
          normalized_name: categoryName.toLowerCase(),
          updated_at: now,
          sync_status: 'pending',
          version: 1,
        }, { merge: true });
      }
      const productRef = doc(db, 'companies', companyId, 'products', item.id);
      const expectedUpdatedAt = parseFirestoreDate(item.updated_at)?.getTime() ?? null;
      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(productRef);
        if (!snapshot.exists()) throw new Error('PRODUCT_MISSING');
        const latestProduct = snapshot.data() as ProductRow;
        const latestUpdatedAt = parseFirestoreDate(latestProduct.updated_at)?.getTime() ?? null;
        const latestVersion = Number(latestProduct.version ?? 1);
        if (latestVersion !== Number(item.version ?? 1) || latestUpdatedAt !== expectedUpdatedAt) {
          throw new Error('STOCK_CHANGED');
        }
        const previousStock = Number(latestProduct.stock_quantity ?? 0);
        if (!Number.isFinite(previousStock)) throw new Error('INVALID_STOCK');

        transaction.update(productRef, {
          name: editDraft.name.trim(),
          category: categoryName,
          store_id: editDraft.storeId,
          price: Number(editDraft.price || 0),
          cost: Number(editDraft.cost || 0),
          stock_quantity: nextStock,
          min_stock_level: Number(editDraft.minStock || 0),
          barcode: editDraft.barcode.trim() || null,
          sku: editDraft.sku.trim() || null,
          unit_of_measure: editDraft.unitOfMeasure.trim() || null,
          updated_at: now,
          sync_status: 'pending',
          version: latestVersion + 1,
        });

        if (nextStock !== previousStock) {
          const records = createStockChangeRecords({
            companyId,
            productId: item.id,
            productSyncId: latestProduct.sync_id || item.sync_id || item.id,
            localProductId: latestProduct.id ?? item.local_id ?? item.id,
            productName: editDraft.name.trim(),
            storeId: editDraft.storeId,
            actorId: userId,
            actorEmail: userEmail,
            action: 'adjustment',
            reason: `Stock edited from ${formatQuantity(previousStock)} to ${formatQuantity(nextStock)}`,
            quantityBefore: previousStock,
            quantityAfter: nextStock,
            createdAt: now,
          });
          transaction.set(doc(db, 'companies', companyId, 'inventory_movements', records.movementId), records.movement);
          transaction.set(doc(db, 'companies', companyId, 'inventory_audit_logs', records.auditId), records.audit);
        }
      });
      setEditingId('');
      setMessage('Product updated.');
      onChanged();
    } catch (error) {
      const fallback = error instanceof Error && error.message === 'STOCK_CHANGED'
        ? 'This product changed while you were editing it. Refresh inventory and try again.'
        : 'Unable to update the product. Please try again.';
      setMessage(friendlyError(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  async function receiveStock(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !restockItem || busy) return;
    const quantity = Number(restockQuantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setMessage('Enter a quantity greater than zero.');
      return;
    }

    setBusy(true);
    setMessage('');
    try {
      const productRef = doc(db, 'companies', companyId, 'products', restockItem.id);
      const initialSnapshot = await getDoc(productRef);
      if (!initialSnapshot.exists()) throw new Error('PRODUCT_MISSING');
      const initialProduct = initialSnapshot.data() as ProductRow;
      const productSyncId = initialProduct.sync_id || restockItem.sync_id || restockItem.id;
      const localProductId = restockItem.local_id ?? initialProduct.id;
      const movementCollection = collection(db, 'companies', companyId, 'inventory_movements');
      const movementQueries = [
        getDocs(query(movementCollection, where('product_sync_id', '==', productSyncId))),
      ];
      if (localProductId !== undefined && localProductId !== null) {
        movementQueries.push(getDocs(query(movementCollection, where('product_id', '==', localProductId))));
      }
      const movementSnapshots = await Promise.all(movementQueries);
      const uniqueMovements = new Map<string, InventoryMovementRow>();
      for (const snapshot of movementSnapshots) {
        for (const movementDoc of snapshot.docs) {
          uniqueMovements.set(movementDoc.id, { ...movementDoc.data(), id: movementDoc.id } as InventoryMovementRow);
        }
      }

      const stockAnchor = parseFirestoreDate(initialProduct.updated_at) || parseFirestoreDate(initialProduct.created_at);
      const stockAnchorTime = stockAnchor?.getTime();
      const recordedMovementsSinceAnchor = Array.from(uniqueMovements.values()).reduce((sum, movement) => {
        if (movement.store_id !== initialProduct.store_id) return sum;
        const matchesProduct = movement.product_sync_id
          ? movement.product_sync_id === productSyncId
          : String(movement.product_id ?? '') === String(localProductId ?? '');
        if (!matchesProduct) return sum;
        const movementTime = parseFirestoreDate(movement.created_at)?.getTime();
        if (stockAnchorTime === undefined || movementTime === undefined || movementTime <= stockAnchorTime) return sum;
        return sum + Number(movement.quantity_delta ?? 0);
      }, 0);
      const currentStock = Number(initialProduct.stock_quantity ?? 0) + recordedMovementsSinceAnchor;
      if (!Number.isFinite(currentStock)) throw new Error('INVALID_STOCK');
      const nextStock = currentStock + quantity;
      if (!Number.isFinite(nextStock)) throw new Error('INVALID_STOCK');

      const version = Number(initialProduct.version ?? 1);
      const updatedAt = parseFirestoreDate(initialProduct.updated_at)?.getTime() ?? null;
      const now = new Date().toISOString();
      const reason = restockReason.trim() || 'Stock received';
      await runTransaction(db, async (transaction) => {
        const latestSnapshot = await transaction.get(productRef);
        if (!latestSnapshot.exists()) throw new Error('PRODUCT_MISSING');
        const latestProduct = latestSnapshot.data() as ProductRow;
        const latestUpdatedAt = parseFirestoreDate(latestProduct.updated_at)?.getTime() ?? null;
        if (Number(latestProduct.version ?? 1) !== version || latestUpdatedAt !== updatedAt) {
          throw new Error('STOCK_CHANGED');
        }
        if (latestProduct.deleted_at || latestProduct.store_id !== initialProduct.store_id) {
          throw new Error('PRODUCT_UNAVAILABLE');
        }

        transaction.update(productRef, {
          stock_quantity: nextStock,
          updated_at: now,
          sync_status: 'pending',
          version: version + 1,
        });
        const records = createStockChangeRecords({
          companyId,
          productId: restockItem.id,
          productSyncId,
          localProductId,
          productName: initialProduct.name || restockItem.name || restockItem.id,
          storeId: initialProduct.store_id || restockItem.store_id || '',
          actorId: userId,
          actorEmail: userEmail,
          action: 'restock',
          reason,
          quantityBefore: currentStock,
          quantityAfter: nextStock,
          createdAt: now,
        });
        transaction.set(doc(movementCollection, records.movementId), records.movement);
        transaction.set(doc(db, 'companies', companyId, 'inventory_audit_logs', records.auditId), records.audit);
      });

      setRestockItem(null);
      setRestockQuantity('');
      setRestockReason('');
      setMessage(`Restocked ${restockItem.name || 'product'} by ${quantity}.`);
      onChanged();
    } catch (error) {
      const fallback = error instanceof Error && error.message === 'STOCK_CHANGED'
        ? 'Stock changed while you were recording this delivery. Refresh the inventory and try again.'
        : error instanceof Error && error.message === 'PRODUCT_MISSING'
          ? 'This product no longer exists. Refresh the inventory and try again.'
          : error instanceof Error && error.message === 'PRODUCT_UNAVAILABLE'
            ? 'This product is no longer available at this store.'
            : 'Unable to record the restock. Please try again.';
      setMessage(friendlyError(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  async function deleteProducts(targets: ProductRow[]) {
    if (!canEdit || busy || targets.length === 0) return;
    const confirmation = targets.length === 1
      ? `Delete "${targets[0].name || targets[0].id}"? This removes it from inventory but preserves sales history.`
      : `Delete ${targets.length} selected products? This removes them from inventory but preserves sales history.`;
    if (!window.confirm(confirmation)) return;

    setBusy(true);
    setMessage('');
    let deletedCount = 0;
    try {
      const now = new Date().toISOString();
      for (let start = 0; start < targets.length; start += 500) {
        const batch = writeBatch(db);
        const chunk = targets.slice(start, start + 500);
        for (const item of chunk) {
          batch.update(doc(db, 'companies', companyId, 'products', item.id), {
            deleted_at: now,
            updated_at: now,
            sync_status: 'pending',
            version: Number(item.version ?? 1) + 1,
          });
        }
        await batch.commit();
        deletedCount += chunk.length;
      }
      const deletedIds = new Set(targets.map((item) => item.id));
      setSelectedIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))));
      setEditingId('');
      setMessage(targets.length === 1 ? 'Product deleted.' : `${targets.length} products deleted.`);
      onChanged();
    } catch (error) {
      if (deletedCount > 0) {
        const deletedIds = new Set(targets.slice(0, deletedCount).map((item) => item.id));
        setSelectedIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))));
        onChanged();
        setMessage(`Unable to delete all selected products. ${deletedCount} of ${targets.length} were deleted. ${friendlyError(error, 'Please try again.')}`);
      } else {
        setMessage(friendlyError(error, 'Unable to delete the selected products. Please try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function importCsv(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canEdit) return;
    setImporting(true);
    setMessage('');
    try {
      const text = await file.text();
      const table = parseCsv(text.replace(/^\uFEFF/, ''));
      if (table.length < 2) throw new Error('CSV is empty or has no data rows.');
      const header = table[0];
      const nameIndex = csvColumn(header, ['Name'], 0);
      const descriptionIndex = csvColumn(header, ['Description'], 1);
      const priceIndex = csvColumn(header, ['Price'], 2);
      const costIndex = csvColumn(header, ['Cost'], 3);
      const stockIndex = csvColumn(header, ['Stock', 'Stock Quantity'], 4);
      const minStockIndex = csvColumn(header, ['Min Stock', 'Minimum Stock', 'Min Stock Level'], 5);
      const barcodeIndex = csvColumn(header, ['Barcode'], 6);
      const categoryIndex = csvColumn(header, ['Category'], 7);
      const skuIndex = csvColumn(header, ['SKU'], 8);
      const unitIndex = csvColumn(header, ['Unit of Measure', 'Unit']);
      const dataRows = table.slice(1).filter((row) => row.some((value) => value.trim()));
      if (!dataRows.length) throw new Error('No product rows were found.');

      const now = new Date().toISOString();
      const storeId = storeFilter;
      if (storeId === 'all') throw new Error('Select one store before importing products.');
      if (!stores.some((store) => store.id === storeId)) throw new Error('Select a valid store before importing products.');

      let imported = 0;
      let updated = 0;
      const storeProducts = products.filter((item) => item.store_id === storeId);
      const existingByName = new Map(storeProducts.map((item) => [item.name?.trim().toLowerCase(), item]));
      const existingByBarcode = new Map(storeProducts.filter((item) => item.barcode).map((item) => [item.barcode?.trim().toLowerCase(), item]));
      const existingBySku = new Map(storeProducts.filter((item) => item.sku).map((item) => [item.sku?.trim().toLowerCase(), item]));
      const importedStockByProduct = new Map<string, number>();
      for (let start = 0; start < dataRows.length; start += 100) {
        const batch = writeBatch(db);
        const chunk = dataRows.slice(start, start + 100);
        for (const row of chunk) {
          const valueAt = (index: number) => index >= 0 && index < row.length ? row[index]?.trim() || '' : '';
          const name = valueAt(nameIndex);
          if (!name) continue;
          const category = valueAt(categoryIndex);
          const barcode = valueAt(barcodeIndex);
          const sku = valueAt(skuIndex);
          const unitOfMeasure = valueAt(unitIndex);
          if (category) {
            const categoryId = await stableId('cat', `${companyId}:${category}`);
            batch.set(doc(db, 'companies', companyId, 'categories', categoryId), {
              id: categoryId,
              sync_id: categoryId,
              company_id: companyId,
              name: category,
              normalized_name: category.toLowerCase(),
              updated_at: now,
              sync_status: 'pending',
              version: 1,
            }, { merge: true });
          }
          const existing = (barcode && existingByBarcode.get(barcode.toLowerCase()))
            || (sku && existingBySku.get(sku.toLowerCase()))
            || existingByName.get(name.toLowerCase());
          const productId = existing?.id || `prd_${crypto.randomUUID()}`;
          const stock = Number(valueAt(stockIndex) || 0);
          if (!Number.isFinite(stock)) throw new Error(`Invalid stock quantity for ${name}.`);
          const payload = {
            id: productId,
            sync_id: existing?.sync_id || productId,
            company_id: companyId,
            store_id: existing?.store_id || storeId,
            name,
            description: valueAt(descriptionIndex),
            price: Number(valueAt(priceIndex) || 0),
            cost: Number(valueAt(costIndex) || 0),
            stock_quantity: stock,
            min_stock_level: Number(valueAt(minStockIndex) || 5),
            barcode: barcode || null,
            category,
            sku: sku || null,
            unit_of_measure: unitIndex < 0
              ? existing?.unit_of_measure ?? null
              : unitOfMeasure || null,
            created_at: existing?.created_at || now,
            updated_at: now,
            sync_status: 'pending',
            version: existing ? Number(existing.version ?? 1) + 1 : 1,
          };
          batch.set(doc(db, 'companies', companyId, 'products', productId), payload, { merge: true });
          const stockBefore = importedStockByProduct.get(productId)
            ?? Number(existing?.stock_quantity ?? 0);
          if (!Number.isFinite(stockBefore)) throw new Error(`Invalid existing stock quantity for ${name}.`);
          if (stock !== stockBefore) {
            const records = createStockChangeRecords({
              companyId,
              productId,
              productSyncId: payload.sync_id,
              localProductId: existing?.local_id ?? existing?.id ?? productId,
              productName: name,
              storeId,
              actorId: userId,
              actorEmail: userEmail,
              action: existing ? 'csv_import' : 'opening_stock',
              reason: existing
                ? `CSV import: ${file.name}`
                : `Opening stock imported from ${file.name}`,
              quantityBefore: stockBefore,
              quantityAfter: stock,
              createdAt: now,
            });
            batch.set(doc(db, 'companies', companyId, 'inventory_movements', records.movementId), records.movement);
            batch.set(doc(db, 'companies', companyId, 'inventory_audit_logs', records.auditId), records.audit);
          }
          importedStockByProduct.set(productId, stock);
          if (existing) updated++; else imported++;
        }
        await batch.commit();
      }
      setMessage(`CSV imported: ${imported} added, ${updated} updated.`);
      onChanged();
    } catch (error) {
      setMessage(friendlyError(error, 'Unable to import the CSV. Please check the file format.'));
    } finally {
      setImporting(false);
    }
  }

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>Inventory</h2>
          <p>See stock across the company or select one store to manage its separate inventory.</p>
        </div>
        {canEdit ? <button className="primary" onClick={() => {
          if (!showForm && storeFilter !== 'all') setDraft((current) => ({ ...current, storeId: storeFilter }));
          setShowForm((current) => !current);
        }}><Plus size={16} /> {showForm ? 'Close form' : 'Add product'}</button> : <span className="pill"><Lock size={14} /> read only</span>}
      </div>
      {showForm && <form className="inventory-form" onSubmit={addProduct}>
        <label>Product name<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required /></label>
        <label>Store<select value={draft.storeId} onChange={(event) => setDraft({ ...draft, storeId: event.target.value })}>{stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}</select></label>
        <label>Category<select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value, newCategory: event.target.value === '__new__' ? draft.newCategory : '' })}><option value="">Uncategorised</option>{categoryNames.map((category) => <option key={category} value={category}>{category}</option>)}<option value="__new__">+ Create new category</option></select></label>
        {draft.category === '__new__' && <label>New category<input autoFocus value={draft.newCategory} onChange={(event) => setDraft({ ...draft, newCategory: event.target.value })} required /></label>}
        <label>Price<input type="number" min="0" step="0.01" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} required /></label>
        <label>Cost<input type="number" min="0" step="0.01" value={draft.cost} onChange={(event) => setDraft({ ...draft, cost: event.target.value })} /></label>
        <label>Opening stock<input type="number" min="0" step="any" value={draft.stock} onChange={(event) => setDraft({ ...draft, stock: event.target.value })} required /></label>
        <label>Minimum stock<input type="number" min="0" step="any" value={draft.minStock} onChange={(event) => setDraft({ ...draft, minStock: event.target.value })} required /></label>
        <label>Unit of measure (optional)<input value={draft.unitOfMeasure} onChange={(event) => setDraft({ ...draft, unitOfMeasure: event.target.value })} placeholder="box, bottle, kg" /></label>
        <button className="primary" disabled={busy || !draft.storeId}>{busy ? 'Saving...' : 'Save product'}</button>
      </form>}
      {message && <div className={`banner ${message === 'Product added.' || message === 'Product updated.' || message === 'Product deleted.' || message.startsWith('Restocked ') || message.startsWith('CSV imported:') || message.endsWith(' products deleted.') ? 'notice' : 'error'}`}>{message}</div>}
      <div className="toolbar">
        <div className="search-box"><Search size={16} /><input value={queryText} onChange={(event) => { setSelectedIds(new Set()); onQuery(event.target.value); }} placeholder="Search products" /></div>
        <select aria-label="Filter inventory by store" value={storeFilter} onChange={(event) => { setStoreFilter(event.target.value); setSelectedIds(new Set()); }}>
          <option value="all">All stores</option>
          {stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}
        </select>
        <button className="secondary" type="button" disabled={!visibleProducts.length} onClick={() => downloadCsv(
          `products_${filenamePart(storeFilter)}.csv`,
          ['Product', 'Store', 'Category', 'Description', 'Barcode', 'SKU', 'Unit of Measure', 'Stock', 'Minimum Stock', 'Cost', 'Price'],
          visibleProducts.map((item) => [
            item.name || item.id,
            stores.find((store) => store.id === item.store_id)?.name || item.store_id || '',
            item.category || '',
            item.description || '',
            item.barcode || '',
            item.sku || '',
            item.unit_of_measure || '',
            Number(item.stock_quantity ?? 0),
            Number(item.min_stock_level ?? 0),
            Number(item.cost ?? 0),
            Number(item.price ?? 0),
          ]),
        )}><Download size={16} /> Export products CSV</button>
        {canEdit && <label className="secondary import-button">
          <Upload size={16} /> {importing ? 'Importing...' : 'Import CSV'}
          <input type="file" accept=".csv,text/csv" onChange={importCsv} disabled={importing} />
        </label>}
      </div>
      {canEdit && selectedProducts.length > 0 && <div className="inventory-selection-toolbar">
        <span>{selectedProducts.length} selected</span>
        <button className="danger-button" type="button" disabled={busy} onClick={() => deleteProducts(selectedProducts)}>
          <Trash2 size={15} /> Delete selected
        </button>
      </div>}
      <div className="data-table inventory-table">
        <div className="table-head" style={{ gridTemplateColumns: inventoryColumns }}>
          <span>{canEdit && <input className="inventory-select" type="checkbox" aria-label="Select all products" checked={allProductsSelected} onChange={(event) => setSelectedIds(event.target.checked ? new Set(visibleProducts.map((item) => item.id)) : new Set())} />}</span>
          <span>Product</span><span>Store</span><span>Category</span><span>Stock</span><span>Cost</span><span>Price</span><span>Actions</span>
        </div>
        {visibleProducts.map((item) => editingId === item.id ? (
          <div className="table-row inventory-edit-row" key={item.id} style={{ gridTemplateColumns: inventoryColumns }}>
            <span />
            <span className="inventory-edit-product-fields">
              <input value={editDraft.name} onChange={(event) => setEditDraft({ ...editDraft, name: event.target.value })} aria-label="Product name" />
              <input value={editDraft.unitOfMeasure} onChange={(event) => setEditDraft({ ...editDraft, unitOfMeasure: event.target.value })} aria-label="Unit of measure" placeholder="Unit of measure" />
            </span>
            <span>{stores.find((store) => store.id === item.store_id)?.name || item.store_id || 'Unassigned'}</span>
            <select value={editDraft.category} onChange={(event) => setEditDraft({ ...editDraft, category: event.target.value })}>
              <option value="">Uncategorised</option>
              {categoryNames.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
            <input type="number" min="0" step="any" value={editDraft.stock} onChange={(event) => setEditDraft({ ...editDraft, stock: event.target.value })} aria-label="Stock" />
            <input type="number" min="0" step="0.01" value={editDraft.cost} onChange={(event) => setEditDraft({ ...editDraft, cost: event.target.value })} aria-label="Cost" />
            <input type="number" min="0" step="0.01" value={editDraft.price} onChange={(event) => setEditDraft({ ...editDraft, price: event.target.value })} aria-label="Price" />
            <div className="row-actions">
              <button className="primary" type="button" disabled={busy} onClick={() => saveEdit(item)}>Save</button>
              <button className="secondary" type="button" onClick={() => setEditingId('')}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="table-row" key={item.id} style={{ gridTemplateColumns: inventoryColumns }}>
            <span>{canEdit && <input className="inventory-select" type="checkbox" aria-label={`Select ${item.name || 'product'}`} checked={selectedIds.has(item.id)} onChange={(event) => setSelectedIds((current) => {
              const next = new Set(current);
              if (event.target.checked) next.add(item.id); else next.delete(item.id);
              return next;
            })} />}</span>
            <span>{item.name || item.id}</span>
            <span>{stores.find((store) => store.id === item.store_id)?.name || item.store_id || 'Unassigned'}</span>
            <span>{item.category || 'Uncategorised'}</span>
            <span>{String(item.stock_quantity ?? 0)}{item.unit_of_measure ? ` ${item.unit_of_measure}` : ''}</span>
            <span>${Number(item.cost ?? 0).toFixed(2)}</span>
            <span>${Number(item.price ?? 0).toFixed(2)}</span>
            <div className="row-actions">
              {canEdit && <>
                <button className="secondary row-edit-button" type="button" disabled={busy} onClick={() => {
                  setRestockItem(item);
                  setRestockQuantity('');
                  setRestockReason('');
                }}><PackagePlus size={14} /> Restock</button>
                <button className="secondary row-edit-button" type="button" disabled={busy} onClick={() => startEdit(item)}><Pencil size={14} /> Edit</button>
                <button className="danger-button row-delete-button" type="button" disabled={busy} aria-label={`Delete ${item.name || 'product'}`} onClick={() => deleteProducts([item])}><Trash2 size={14} /> Delete</button>
              </>}
            </div>
          </div>
        ))}
        {visibleProducts.length === 0 && <div className="empty">No products found for this store and search.</div>}
      </div>
      {restockItem && <div className="modal-backdrop" role="presentation">
        <form className="stock-restock-dialog" onSubmit={receiveStock}>
          <div>
            <p className="eyebrow">Inventory update</p>
            <h2>Receive stock</h2>
            <p><strong>{restockItem.name || restockItem.id}</strong></p>
            <p>Enter the quantity delivered. This adds to existing stock; it does not replace it.</p>
          </div>
          <label>Quantity received<input type="number" min="0" step="any" value={restockQuantity} onChange={(event) => setRestockQuantity(event.target.value)} autoFocus required /></label>
          <label>Supplier, invoice, or note (optional)<input value={restockReason} onChange={(event) => setRestockReason(event.target.value)} maxLength={120} /></label>
          <div className="dialog-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => setRestockItem(null)}>Cancel</button>
            <button className="primary" disabled={busy}>{busy ? 'Recording...' : 'Record delivery'}</button>
          </div>
        </form>
      </div>}
    </section>
  );
}

function Team({ companyId, companyName, actorRole, stores, team, canEdit, onChanged }: { companyId: string; companyName: string; actorRole: Role; stores: StoreRow[]; team: TeamRow[]; canEdit: boolean; onChanged: () => void }) {
  const [draft, setDraft] = useState<EmployeeDraft>({ name: '', email: '', password: '', role: 'cashier', storeId: stores[0]?.id ?? '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    setDraft((current) => current.storeId ? current : { ...current, storeId: stores[0]?.id ?? '' });
  }, [stores]);

  async function addMember(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !canCreateRole(actorRole, draft.role)) return;
    setBusy(true);
    setMessage('');
    const provisioningApp = initializeApp(firebaseConfig, `employee-provisioning-${Date.now()}`);
    const provisioningAuth = getAuth(provisioningApp);
    let createdEmployee: User | null = null;
    try {
      const cleanEmail = draft.email.trim().toLowerCase();
      const cleanName = draft.name.trim();
      const credential = await createUserWithEmailAndPassword(provisioningAuth, cleanEmail, draft.password);
      createdEmployee = credential.user;
      await updateProfile(credential.user, { displayName: cleanName });

      const uid = credential.user.uid;
      const registerId = `${draft.storeId}_register`;
      const now = new Date().toISOString();
      const batch = writeBatch(db);
      batch.set(doc(db, 'companies', companyId, 'users', uid), {
        id: uid,
        company_id: companyId,
        store_id: draft.storeId,
        register_id: registerId,
        name: cleanName,
        email: cleanEmail,
        role: draft.role,
        created_at: now,
        updated_at: now,
        sync_status: 'synced',
      });
      batch.set(doc(db, 'user_memberships', uid, 'companies', companyId), {
        company_id: companyId,
        company_name: companyName,
        user_id: uid,
        store_id: draft.storeId,
        register_id: registerId,
        email: cleanEmail,
        role: draft.role,
        updated_at: new Date(),
      });
      await batch.commit();
      createdEmployee = null;
      setDraft({ name: '', email: '', password: '', role: 'cashier', storeId: stores[0]?.id ?? '' });
      setMessage('Employee created.');
      onChanged();
    } catch (error) {
      if (createdEmployee) {
        try {
          await deleteUser(createdEmployee);
        } catch {
          // If rollback fails, surface the original Firestore/Auth error. An owner can retry with another email.
        }
      }
      setMessage(friendlyError(error, 'Unable to create employee. Please try again.'));
    } finally {
      await provisioningAuth.signOut().catch(() => undefined);
      await deleteApp(provisioningApp).catch(() => undefined);
      setBusy(false);
    }
  }

  async function updateRole(member: TeamRow, role: Role) {
    if (!canEdit || member.role === 'owner' || !canCreateRole(actorRole, role)) return;
    const batch = writeBatch(db);
    batch.update(doc(db, 'companies', companyId, 'users', member.id), { role, updated_at: new Date().toISOString() });
    batch.set(doc(db, 'user_memberships', member.id, 'companies', companyId), { role, company_id: companyId, user_id: member.id, updated_at: new Date() }, { merge: true });
    await batch.commit();
    onChanged();
  }

  async function updateStore(member: TeamRow, storeId: string) {
    if (!canEdit || member.role === 'owner' || !stores.some((store) => store.id === storeId) || member.store_id === storeId) return;
    setBusy(true);
    setMessage('');
    try {
      const registerId = `${storeId}_register`;
      const batch = writeBatch(db);
      batch.update(doc(db, 'companies', companyId, 'users', member.id), {
        store_id: storeId,
        register_id: registerId,
        updated_at: new Date().toISOString(),
      });
      batch.set(doc(db, 'user_memberships', member.id, 'companies', companyId), {
        company_id: companyId,
        user_id: member.id,
        store_id: storeId,
        register_id: registerId,
        role: member.role ?? 'cashier',
        updated_at: new Date(),
      }, { merge: true });
      await batch.commit();
      setMessage('Employee store assignment updated. They will use the new store on their next sign-in.');
      onChanged();
    } catch (error) {
      setMessage(friendlyError(error, 'Unable to update this employee store assignment.'));
    } finally {
      setBusy(false);
    }
  }

  const roleOptions: Role[] = actorRole === 'owner' ? ['admin', 'manager', 'cashier'] : ['manager', 'cashier'];

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>Team & RBAC</h2>
          <p>Assign staff to a store here. Changes apply on their next sign-in; owner accounts stay protected.</p>
        </div>
      </div>
      {canEdit && (
        <form className="employee-form" onSubmit={addMember}>
          <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Employee name" required />
          <input value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} placeholder="Email" type="email" required />
          <input value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} placeholder="Temporary password" type="password" minLength={6} required />
          <select value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as Role })}>{roleOptions.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}</select>
          <select value={draft.storeId} onChange={(event) => setDraft({ ...draft, storeId: event.target.value })}>{stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}</select>
          <button className="primary" disabled={busy || !draft.storeId}><Plus size={16} /> {busy ? 'Creating...' : 'Create employee'}</button>
        </form>
      )}
      {message && <p className="banner notice"><CheckCircle2 size={16} />{message}</p>}
      <div className="team-list">
        {team.map((member) => (
          <div className="team-row" key={member.id}>
            <div>
              <strong>{member.name || member.email || member.id}</strong>
              <span>{member.email}</span>
            </div>
            <span className={`role-badge ${member.role ?? 'cashier'}`}>{roleLabel(member.role ?? 'cashier')}</span>
            <select aria-label={`Store for ${member.name || member.email || member.id}`} disabled={!canEdit || member.role === 'owner' || busy} value={member.store_id ?? ''} onChange={(event) => updateStore(member, event.target.value)}>
              {stores.map((store) => <option key={store.id} value={store.id}>{store.name || store.id}</option>)}
            </select>
            <select aria-label={`Role for ${member.name || member.email || member.id}`} disabled={!canEdit || member.role === 'owner' || busy} value={member.role ?? 'cashier'} onChange={(event) => updateRole(member, event.target.value as Role)}>
              {member.role === 'owner' && <option value="owner">Owner</option>}
              {roleOptions.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
            </select>
          </div>
        ))}
        {team.length === 0 && <div className="empty">No team members found for this company.</div>}
      </div>
    </section>
  );
}

function DataTable({ columns, rows, empty }: { columns: string[]; rows: string[][]; empty: string }) {
  return (
    <div className="data-table">
      <div className="table-head" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
        {columns.map((column) => <span key={column}>{column}</span>)}
      </div>
      {rows.map((row, index) => (
        <div className="table-row" key={index} style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
          {row.map((cell, cellIndex) => <span key={cellIndex}>{cell}</span>)}
        </div>
      ))}
      {rows.length === 0 && <div className="empty">{empty}</div>}
    </div>
  );
}

function Root() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingPlatformRole, setCheckingPlatformRole] = useState(false);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [resolvedPlatformUid, setResolvedPlatformUid] = useState('');
  useEffect(() => onAuthStateChanged(auth, (next) => {
    setUser(next);
    setLoading(false);
  }), []);
  useEffect(() => {
    let active = true;
    if (!user) {
      setIsPlatformAdmin(false);
      setCheckingPlatformRole(false);
      setResolvedPlatformUid('');
      return () => { active = false; };
    }
    setCheckingPlatformRole(true);
    setResolvedPlatformUid('');
    getDoc(doc(db, 'platform_admins', user.uid))
      .then((snapshot) => {
        if (active) setIsPlatformAdmin(snapshot.exists() || user.uid === SUPER_ADMIN_UID);
      })
      .catch(() => {
        if (active) setIsPlatformAdmin(user.uid === SUPER_ADMIN_UID);
      })
      .finally(() => {
        if (active) {
          setResolvedPlatformUid(user.uid);
          setCheckingPlatformRole(false);
        }
      });
    return () => { active = false; };
  }, [user?.uid]);
  if (loading || checkingPlatformRole || (user && resolvedPlatformUid !== user.uid)) return <div className="center">Verifying account access...</div>;
  return user ? (isPlatformAdmin ? <SuperAdminApp user={user} /> : <AdminApp user={user} />) : <LoginScreen />;
}

createRoot(document.getElementById('root')!).render(<Root />);
