/**
 * Admin department model — the Admin Panel is split into departments, each
 * managed by a separate manager. A manager only sees and can only reach their
 * own department's pages. The Super Admin sees every department and is the only
 * role that can assign credentials (roles), view the marketplace dashboard, the
 * audit log and global settings.
 *
 * Hard rule: an Operations manager must never reach Finance, and vice-versa.
 */

import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  Users,
  Boxes,
  Truck,
  Shield,
  Package,
  ShoppingCart,
  RotateCcw,
  AlertTriangle,
  DollarSign,
  Wallet,
  Settings,
  Headphones,
  Zap,
  FileText,
  BarChart3,
  Star,
  Megaphone,
  Send,
  RefreshCw,
  ArrowLeftRight,
  Bell,
  Globe2,
  Route,
  ShieldCheck,
  ScrollText,
  MessagesSquare,
  MessageCircleQuestion,
  PanelTop,
  Bike,
} from "lucide-react";

export type AdminDepartment =
  | "super"
  | "finance"
  | "operations"
  | "warehouse"
  | "moderation"
  | "marketing"
  | "support";

export type AdminNavItem = {
  href: string;
  /** Either an i18n key (when i18n = true) or a literal label. */
  label: string;
  icon: LucideIcon;
  i18n?: boolean;
};

export type AdminNavSection = {
  id: AdminDepartment;
  titleEn: string;
  titleFr: string;
  /** First item is treated as the department's landing/dashboard. */
  items: AdminNavItem[];
};

/** Pages only the Super Admin can reach. */
const SUPER_SECTION: AdminNavSection = {
  id: "super",
  titleEn: "Administration",
  titleFr: "Administration",
  items: [
    { href: "/admin", label: "dashboard", icon: LayoutDashboard, i18n: true },
    { href: "/admin/roles", label: "roles", icon: Users, i18n: true },
    { href: "/admin/notifications", label: "notifications", icon: Bell, i18n: true },
    { href: "/admin/account", label: "myAccount", icon: ShieldCheck, i18n: true },
    { href: "/admin/audit", label: "auditLog", icon: FileText, i18n: true },
    { href: "/admin/settings", label: "settings", icon: Settings, i18n: true },
  ],
};

/** Department sections, in display order. */
const DEPARTMENT_SECTIONS: AdminNavSection[] = [
  {
    id: "finance",
    titleEn: "Finance",
    titleFr: "Finance",
    items: [
      { href: "/admin/finance", label: "finance", icon: DollarSign, i18n: true },
      { href: "/admin/payouts", label: "payouts", icon: Wallet, i18n: true },
      { href: "/admin/refunds", label: "refunds", icon: DollarSign, i18n: true },
      // Per-parcel rider incentives: approve, pay and void (server group: Super Admin and Finance, `riderPay:*`).
      { href: "/admin/rider-pay", label: "riderPay", icon: Bike, i18n: true },
      { href: "/admin/fraud", label: "fraudPayments", icon: AlertTriangle, i18n: true },
      { href: "/admin/analytics", label: "analytics", icon: BarChart3, i18n: true },
    ],
  },
  {
    id: "operations",
    titleEn: "Operations",
    titleFr: "Opérations",
    items: [
      { href: "/admin/orders", label: "orders", icon: ShoppingCart, i18n: true },
      { href: "/admin/fulfillment", label: "fulfillmentOps", icon: Truck, i18n: true },
      { href: "/admin/fulfillment/desk", label: "adminWarehouseDesk", icon: Send, i18n: true },
      { href: "/admin/geography", label: "geography", icon: Globe2, i18n: true },
      { href: "/admin/disputes", label: "disputes", icon: AlertTriangle, i18n: true },
      { href: "/admin/returns", label: "returns", icon: RotateCcw, i18n: true },
      { href: "/admin/replacements", label: "replacements", icon: RefreshCw, i18n: true },
      { href: "/admin/exchanges", label: "exchanges", icon: ArrowLeftRight, i18n: true },
      // Operations switches express delivery per store (server group `logisticsDesk`): the toggle is on the store page.
      { href: "/admin/sellers", label: "sellers", icon: Users, i18n: true },
      // The seller portal's read-only after-sale sections (server group `sellerAfterSaleManage`: Super Admin, Operations, Support).
      { href: "/admin/seller-portal", label: "sellerPortal", icon: PanelTop, i18n: true },
      // Customer questions on products (server `questions:adminList`: Super Admin, Operations, Moderation answer; Support reads).
      { href: "/admin/questions", label: "productQuestions", icon: MessageCircleQuestion, i18n: true },
    ],
  },
  {
    id: "warehouse",
    titleEn: "Warehouse Admin",
    titleFr: "Admin entrepôt",
    items: [
      { href: "/admin/warehouses", label: "warehouses", icon: Boxes, i18n: true },
      { href: "/admin/geography", label: "geography", icon: Globe2, i18n: true },
      { href: "/admin/warehouses/lanes", label: "lanes", icon: Route, i18n: true },
      { href: "/admin/warehouses/staff", label: "warehouseStaff", icon: Users, i18n: true },
      { href: "/admin/fulfillment/inventory", label: "inventory", icon: Boxes, i18n: true },
      { href: "/admin/fulfillment/dispatch", label: "dispatch", icon: Send, i18n: true },
    ],
  },
  {
    id: "moderation",
    titleEn: "Moderation",
    titleFr: "Modération",
    items: [
      { href: "/admin/moderation", label: "moderation", icon: Shield, i18n: true },
      // Every change to a store policy needs approval (server group `storePolicy`: Super Admin and Moderation).
      { href: "/admin/policies", label: "storePolicies", icon: ScrollText, i18n: true },
      { href: "/admin/products", label: "products", icon: Package, i18n: true },
      { href: "/admin/sellers", label: "sellers", icon: Users, i18n: true },
      { href: "/admin/reviews", label: "reviews", icon: Star, i18n: true },
      { href: "/admin/questions", label: "productQuestions", icon: MessageCircleQuestion, i18n: true },
    ],
  },
  {
    id: "marketing",
    titleEn: "Marketing",
    titleFr: "Marketing",
    items: [
      { href: "/admin/flash-sales", label: "flashSale", icon: Zap, i18n: true },
      { href: "/admin/promotions", label: "promotions", icon: Megaphone, i18n: true },
      { href: "/admin/cms", label: "cms", icon: FileText, i18n: true },
      { href: "/admin/broadcasts", label: "broadcasts", icon: Megaphone, i18n: true },
      { href: "/admin/marketing", label: "marketing", icon: Megaphone, i18n: true },
      // The server lets only the Super Admin, Operations and Marketing change categories (`catalog` group), so the page lives here, not under Moderation.
      { href: "/admin/categories", label: "categories", icon: Package, i18n: true },
    ],
  },
  {
    id: "support",
    titleEn: "Support",
    titleFr: "Support",
    items: [
      { href: "/admin/support", label: "support", icon: Headphones, i18n: true },
      { href: "/admin/disputes", label: "disputes", icon: AlertTriangle, i18n: true },
      { href: "/admin/returns", label: "returns", icon: RotateCcw, i18n: true },
      // Support decides replacements and exchanges, price-difference ones included (server group `exchangeDecide`), and its
      // notices open these pages. The desk actions (moving an exchange through its steps) stay Operations'.
      { href: "/admin/replacements", label: "replacements", icon: RefreshCw, i18n: true },
      { href: "/admin/exchanges", label: "exchanges", icon: ArrowLeftRight, i18n: true },
      // Old customer-seller chats, read-only (`chat:adminList` / `chat:adminMessages`: Super Admin and Support).
      { href: "/admin/chats", label: "chatsReadOnly", icon: MessagesSquare, i18n: true },
      // Which after-sale sections stores see (read-only), and the private seller threads (`sellerAfterSaleManage`).
      { href: "/admin/seller-portal", label: "sellerPortal", icon: PanelTop, i18n: true },
      { href: "/admin/customers", label: "customers", icon: Users, i18n: true },
      // Customer questions on products, read-only for Support (it may not answer: the server's MODERATORS rule).
      { href: "/admin/questions", label: "productQuestions", icon: MessageCircleQuestion, i18n: true },
      // Support may suspend accounts (`customers:setActive`), so it sees the fraud alerts whose action is a block.
      { href: "/admin/fraud", label: "fraudPayments", icon: AlertTriangle, i18n: true },
    ],
  },
];

/** Every department reaches its notices (the bell's "see all" page). */
const NOTIFICATIONS_SECTION: AdminNavSection = {
  id: "super",
  titleEn: "Account",
  titleFr: "Compte",
  items: [
    { href: "/admin/notifications", label: "notifications", icon: Bell, i18n: true },
    { href: "/admin/account", label: "myAccount", icon: ShieldCheck, i18n: true },
  ],
};

/** Pages open to every department. */
const SHARED_PATHS = ["/admin/notifications", "/admin/account"];

const SECTION_BY_ID = new Map<AdminDepartment, AdminNavSection>(
  DEPARTMENT_SECTIONS.map((s) => [s.id, s])
);

/**
 * Sidebar sections visible to a department. The Super Admin sees the
 * Administration section plus every department, grouped by role. A department
 * manager sees only their own section.
 */
export function getAdminSections(dept: AdminDepartment): AdminNavSection[] {
  if (dept === "super") {
    // Geography belongs to both Operations and Warehouse Admin; the Super Admin lists it once, next to Warehouses.
    // The Stores page is Moderation's for the Super Admin (Operations reaches it for the express toggle).
    // Product questions are listed once for the Super Admin, under Moderation (Operations and Support keep their own entry).
    const sections = DEPARTMENT_SECTIONS.map((section) =>
      section.id === "operations"
        ? { ...section, items: section.items.filter((i) => i.href !== "/admin/geography" && i.href !== "/admin/sellers" && i.href !== "/admin/seller-portal" && i.href !== "/admin/questions") }
        : section.id === "support"
          ? { ...section, items: section.items.filter((i) => i.href !== "/admin/questions") }
          : section,
    );
    return [SUPER_SECTION, ...sections];
  }
  const section = SECTION_BY_ID.get(dept);
  return section ? [section, NOTIFICATIONS_SECTION] : [NOTIFICATIONS_SECTION];
}

/** Where a department lands after login. */
export function getAdminHome(dept: AdminDepartment): string {
  if (dept === "super") return "/admin";
  return SECTION_BY_ID.get(dept)?.items[0]?.href ?? "/admin";
}

/** Path prefixes a department is allowed to reach inside /admin. */
function allowedPrefixes(dept: AdminDepartment): string[] {
  if (dept === "super") return ["/admin"];
  const section = SECTION_BY_ID.get(dept);
  return [...SHARED_PATHS, ...(section ? section.items.map((i) => i.href) : [])];
}

/**
 * Departments that open ONE order (`/admin/orders/<id>`) from the tickets, disputes, returns, customers, sellers and fraud
 * alerts they work, without the Orders list: Support (the whole order, read-only), Finance and Moderation (the order
 * without the customer's delivery address). The server decides what each reads (`orders:list`); the page is read-only
 * for them. Marketing has no business with an order, so it neither reads nor links to one.
 */
const ORDER_VIEW_DEPARTMENTS: AdminDepartment[] = ["support", "finance", "moderation"];
const ORDER_PAGE = /^\/admin\/orders\/[^/]+\/?$/;

/**
 * Authoritative access check for an admin path. Super Admin reaches everything;
 * every other manager is confined to their department's pages.
 */
export function canAdminAccess(dept: AdminDepartment, pathname: string): boolean {
  if (!pathname.startsWith("/admin")) return true;
  if (dept === "super") return true;
  if (ORDER_VIEW_DEPARTMENTS.includes(dept) && ORDER_PAGE.test(pathname)) return true;
  return allowedPrefixes(dept).some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
  );
}

const DEPARTMENT_LABELS: Record<AdminDepartment, { en: string; fr: string }> = {
  super: { en: "Super Admin", fr: "Super admin" },
  finance: { en: "Finance", fr: "Finance" },
  operations: { en: "Operations", fr: "Opérations" },
  warehouse: { en: "Warehouse Admin", fr: "Admin entrepôt" },
  moderation: { en: "Moderation", fr: "Modération" },
  marketing: { en: "Marketing", fr: "Marketing" },
  support: { en: "Support", fr: "Support" },
};

export function getDepartmentLabel(dept: AdminDepartment, fr: boolean): string {
  const l = DEPARTMENT_LABELS[dept];
  return fr ? l.fr : l.en;
}
