import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { toProduct, type ProductDoc } from "@/lib/products";
import { getCategoryMoqMap, getCategoryDozenPriceMap } from "@/lib/categoryMoq";
import {
  BIRTHDAY_DISCOUNT_PERCENT,
  checkBirthdayDiscountEligibility,
  discountIneligibilityMessage,
} from "@/lib/discount";
import { checkGiftVoucherEligibility, giftVoucherIneligibilityMessage } from "@/lib/giftVoucher";
import { checkReferralCodeEligibility, referralCodeIneligibilityMessage } from "@/lib/referral";
import { calculateBundleDiscount } from "@/lib/bundleDiscount";
import { PROMO, isPromoActive } from "@/lib/promo";
import { flashSaleUnitPrice } from "@/lib/flashSale";

// Manually distributed by Faith to approved resellers. Runs through the
// same retail catalog and checkout as everyone else - resellers pick the
// same photographed products, just in bulk - so unlike the dormant
// "wholesale" product type (MOQ/deposit, no products currently use it),
// this code doesn't need its own product listing. Not tied to any
// customer record either, so there's no eligibility lookup - just the
// code, and a minimum order size.
export const WHOLESALE_DISCOUNT_CODE = "BSTONEWHOLESALE";
export const WHOLESALE_DISCOUNT_PERCENT = 25;
export const WHOLESALE_MIN_ORDER = 10000;

/**
 * Shared between /api/checkout/initialize (the real, payment-creating
 * route) and /api/checkout/preview-discount (a read-only "what would this
 * code do" check for the checkout page UI) - kept in one place so the two
 * can never drift apart and disagree on what a code is actually worth.
 */

export type CartItemInput = { productId: string; quantity: number; color?: string };

export type ResolvedCart =
  | {
      ok: true;
      products: ReturnType<typeof toProduct>[];
      orderItems: {
        product_id: string;
        product_name: string;
        quantity: number;
        unit_price: number;
        color: string | null;
        image_url: string | null;
      }[];
      total: number;
      bundleDiscount: number;
      dozenDiscount: number;
      amountDue: number;
    }
  | { ok: false; error: string };

export async function resolveCart(
  db: Db,
  params: { orderType: "retail" | "wholesale"; items: CartItemInput[]; depositOnly?: boolean }
): Promise<ResolvedCart> {
  const { orderType, items, depositOnly } = params;

  const productIds = items.map((i) => new ObjectId(i.productId));
  const productDocs = await db
    .collection<ProductDoc>("products")
    .find({ _id: { $in: productIds }, active: true })
    .toArray();
  const products = productDocs.map(toProduct);

  // Compare by distinct product ID, not array length - the same product can
  // legitimately appear as more than one cart line (e.g. two different
  // colors of the same design), which would make the arrays differ in
  // length even though every product in the cart is actually available.
  const foundIds = new Set(products.map((p) => p.id));
  const missingIds = new Set(items.map((i) => i.productId).filter((id) => !foundIds.has(id)));
  if (missingIds.size > 0) {
    return {
      ok: false,
      error:
        missingIds.size === 1
          ? "One item in your cart is no longer available. Please remove it and try again."
          : `${missingIds.size} items in your cart are no longer available. Please remove them and try again.`,
    };
  }

  const mismatched = products.find((p) => p.product_type !== orderType);
  if (mismatched) {
    return {
      ok: false,
      error: "Retail and pre-order wholesale items can't be checked out together. Please check out separately.",
    };
  }

  // MOQ is per category, not per design - a customer ordering 10 brooches
  // can mix any 10 brooch designs together, they aren't required to order
  // 10 of one exact piece. Category minimums are configured by Faith at
  // /admin/preorder-moq (see src/lib/categoryMoq.ts) rather than being a
  // property of any one product.
  if (orderType === "wholesale") {
    const categoryMoqMap = await getCategoryMoqMap(db);
    const quantityByCategory = new Map<string, number>();
    for (const item of items) {
      const product = products.find((p) => p.id === item.productId)!;
      const category = product.category || "Uncategorized";
      quantityByCategory.set(category, (quantityByCategory.get(category) ?? 0) + item.quantity);
    }
    for (const [category, orderedQuantity] of quantityByCategory) {
      const moq = categoryMoqMap.get(category);
      if (!moq) continue;
      if (orderedQuantity < moq) {
        return {
          ok: false,
          error: `${category} has a minimum order of ${moq} pieces (mix any designs) - you have ${orderedQuantity} in your cart.`,
        };
      }
    }
  }

  let total = 0;
  let stockError: string | null = null;
  const orderItems = items.map((item) => {
    const product = products.find((p) => p.id === item.productId)!;

    if (orderType === "retail" && product.stock < item.quantity) {
      stockError = `Not enough stock for ${product.name}`;
    }

    const unitPrice = flashSaleUnitPrice(product.price, product.product_type);
    const lineTotal = unitPrice * item.quantity;
    total += lineTotal;

    return {
      product_id: product.id,
      product_name: product.name,
      quantity: item.quantity,
      unit_price: unitPrice,
      color: item.color || null,
      image_url: product.image_url || null,
    };
  });
  if (stockError) return { ok: false, error: stockError };

  const bundleDiscount =
    orderType === "retail"
      ? calculateBundleDiscount(
          orderItems.map((i) => ({ productId: i.product_id, price: i.unit_price, quantity: i.quantity }))
        )
      : 0;

  // Dozen pricing is a per-category bulk discount, same mixing rule as
  // MOQ: every full 12 pieces across any designs in a category are
  // charged at the configured flat dozen rate instead of 12x the normal
  // per-piece price. A weighted average unit price handles categories
  // where designs happen to be priced slightly differently.
  let dozenDiscount = 0;
  if (orderType === "wholesale") {
    const categoryDozenPriceMap = await getCategoryDozenPriceMap(db);
    if (categoryDozenPriceMap.size > 0) {
      const categoryTotals = new Map<string, { qty: number; value: number }>();
      for (const item of orderItems) {
        const product = products.find((p) => p.id === item.product_id)!;
        const category = product.category || "Uncategorized";
        const entry = categoryTotals.get(category) ?? { qty: 0, value: 0 };
        entry.qty += item.quantity;
        entry.value += item.unit_price * item.quantity;
        categoryTotals.set(category, entry);
      }
      for (const [category, { qty, value }] of categoryTotals) {
        const dozenPrice = categoryDozenPriceMap.get(category);
        if (!dozenPrice) continue;
        const fullDozens = Math.floor(qty / 12);
        if (fullDozens === 0) continue;
        const avgUnitPrice = value / qty;
        const saved = avgUnitPrice * 12 * fullDozens - dozenPrice * fullDozens;
        if (saved > 0) dozenDiscount += Math.round(saved);
      }
    }
  }

  let amountDue = total - bundleDiscount - dozenDiscount;
  if (orderType === "wholesale" && depositOnly) {
    const depositPercents = products
      .map((p) => p.deposit_percent ?? 100)
      .filter((n) => !Number.isNaN(n));
    const depositPercent = depositPercents.length ? Math.max(...depositPercents) : 100;
    amountDue = Math.round((total * depositPercent) / 100);
  }

  return { ok: true, products, orderItems, total, bundleDiscount, dozenDiscount, amountDue };
}

export type ResolvedDiscount =
  | {
      ok: true;
      discountAmount: number;
      appliedDiscountCode: string;
      appliedGiftVoucherCode: string | null;
      referralCreditIds: string[];
      freeDeliveryFromVoucher: boolean;
      referralBalance: number | null;
    }
  | { ok: false; error: string };

export async function resolveDiscountCode(
  db: Db,
  params: {
    orderType: "retail" | "wholesale";
    email: string;
    discountCode: string;
    amountDue: number;
    total: number;
  }
): Promise<ResolvedDiscount> {
  const { orderType, email, amountDue, total } = params;

  const code = params.discountCode.trim().toUpperCase();

  // Every discount code, including the wholesale reseller one, runs
  // through the retail catalog and checkout - resellers buy the exact
  // same photographed products everyone else does, just in bulk, with
  // this code applying the wholesale price instead of a separate
  // wholesale-only product listing.
  if (orderType !== "retail") {
    return { ok: false, error: "Discount codes only apply to retail orders." };
  }

  if (code === WHOLESALE_DISCOUNT_CODE) {
    if (total < WHOLESALE_MIN_ORDER) {
      return {
        ok: false,
        error: `This code needs a minimum order of ₦${WHOLESALE_MIN_ORDER.toLocaleString()} (your order is ₦${total.toLocaleString()}).`,
      };
    }
    return {
      ok: true,
      discountAmount: Math.round((amountDue * WHOLESALE_DISCOUNT_PERCENT) / 100),
      appliedDiscountCode: code,
      appliedGiftVoucherCode: null,
      referralCreditIds: [],
      freeDeliveryFromVoucher: false,
      referralBalance: null,
    };
  }

  if (orderType !== "retail") {
    return { ok: false, error: "Discount codes only apply to retail orders." };
  }

  if (code === PROMO.code) {
    if (!isPromoActive()) {
      return { ok: false, error: "That code isn't active right now." };
    }
    return {
      ok: true,
      discountAmount: Math.round((amountDue * PROMO.percent) / 100),
      appliedDiscountCode: code,
      appliedGiftVoucherCode: null,
      referralCreditIds: [],
      freeDeliveryFromVoucher: false,
      referralBalance: null,
    };
  }

  if (code.startsWith("GIFT-")) {
    const eligibility = await checkGiftVoucherEligibility(db, email, code);
    if (!eligibility.eligible) {
      return { ok: false, error: giftVoucherIneligibilityMessage(eligibility.reason) };
    }
    const isFixed = eligibility.voucher.type === "fixed_discount";
    return {
      ok: true,
      discountAmount: isFixed ? Math.min(amountDue, eligibility.voucher.amount ?? 0) : 0,
      appliedDiscountCode: code,
      appliedGiftVoucherCode: code,
      referralCreditIds: [],
      freeDeliveryFromVoucher: !isFixed,
      referralBalance: null,
    };
  }

  if (code.startsWith("REF-")) {
    const eligibility = await checkReferralCodeEligibility(db, email, code);
    if (!eligibility.eligible) {
      return { ok: false, error: referralCodeIneligibilityMessage(eligibility.reason) };
    }
    const balance = eligibility.credits.reduce((sum, c) => sum + c.amount, 0);
    // Credits now come in whatever amount each order earned (1% of that
    // order's total, so never a round number) rather than a fixed ₦100 unit
    // - spend whole credits only (never split one), picking as many as fit
    // without exceeding the order, oldest-earned first.
    const creditsToUse: typeof eligibility.credits = [];
    let spendable = 0;
    for (const credit of eligibility.credits) {
      if (spendable + credit.amount > amountDue) continue;
      creditsToUse.push(credit);
      spendable += credit.amount;
    }
    if (creditsToUse.length === 0) {
      return {
        ok: false,
        error: `Your order isn't large enough to use any of your ₦${balance.toLocaleString()} referral credit yet.`,
      };
    }
    return {
      ok: true,
      discountAmount: spendable,
      appliedDiscountCode: code,
      appliedGiftVoucherCode: null,
      referralCreditIds: creditsToUse.map((c) => c._id.toString()),
      freeDeliveryFromVoucher: false,
      referralBalance: balance,
    };
  }

  const eligibility = await checkBirthdayDiscountEligibility(db, email, code);
  if (!eligibility.eligible) {
    return { ok: false, error: discountIneligibilityMessage(eligibility.reason) };
  }
  return {
    ok: true,
    discountAmount: Math.round((amountDue * BIRTHDAY_DISCOUNT_PERCENT) / 100),
    appliedDiscountCode: code,
    appliedGiftVoucherCode: null,
    referralCreditIds: [],
    freeDeliveryFromVoucher: false,
    referralBalance: null,
  };
}
