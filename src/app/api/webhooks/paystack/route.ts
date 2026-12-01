import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { verifyWebhookSignature } from "@/lib/paystack";
import { markGiftEligibilityIfQualifying } from "@/lib/loyalty";
import { BIRTHDAY_DISCOUNT_CODE, markBirthdayDiscountUsed } from "@/lib/discount";
import { markGiftVoucherUsed } from "@/lib/giftVoucher";
import { markReferralCreditsUsed, creditReferralForOrder } from "@/lib/referral";
import { markBrevoBirthdayDiscountUsed, notifyOrderPaid } from "@/lib/brevo";
import { sendPurchaseConversionEvent } from "@/lib/metaConversions";

type OrderItemDoc = { product_id: string; product_name: string; quantity: number; unit_price: number };
type OrderDoc = {
  _id: ObjectId;
  customer_name: string;
  email: string;
  phone: string;
  status: string;
  total: number;
  order_type: "retail" | "wholesale";
  order_items: OrderItemDoc[];
  paystack_reference: string;
  discount_code?: string | null;
  gift_voucher_code?: string | null;
  referral_credit_ids?: string[] | null;
};

/**
 * Paystack calls this URL directly (configured in your Paystack dashboard
 * under Settings -> API Keys & Webhooks) whenever a payment event happens.
 * This is the authoritative confirmation path - unlike the browser
 * redirect in /checkout/success, this can't be skipped by closing the tab
 * or faked by someone hitting the URL themselves, because every request
 * is verified against its HMAC signature below.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-paystack-signature");

  const isValid = await verifyWebhookSignature(rawBody, signature);
  if (!isValid) {
    console.warn("Rejected Paystack webhook with invalid signature");
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const event = JSON.parse(rawBody);

  if (event.event !== "charge.success") {
    // Acknowledge everything else so Paystack doesn't keep retrying.
    return NextResponse.json({ received: true });
  }

  const reference = event.data?.reference;
  if (!reference) {
    return NextResponse.json({ received: true });
  }

  try {
    const db = await getDb();
    const orders = db.collection<OrderDoc>("orders");

    const order = await orders.findOne({ paystack_reference: reference });

    if (!order || order.status === "paid") {
      return NextResponse.json({ received: true });
    }

    // Only reject underpayment - see the matching comment in
    // /api/checkout/verify for why this isn't an exact-equality check.
    const expectedKobo = Math.round(order.total * 100);
    if (event.data.amount < expectedKobo) {
      console.error("Webhook underpayment for", reference);
      return NextResponse.json({ received: true });
    }

    await orders.updateOne({ _id: order._id }, { $set: { status: "paid" } });

    if (order.order_type === "retail") {
      const products = db.collection("products");
      for (const item of order.order_items) {
        await products.updateOne({ _id: new ObjectId(item.product_id) }, [
          { $set: { stock: { $max: [{ $subtract: ["$stock", item.quantity] }, 0] } } },
        ]);
      }
    }

    await markGiftEligibilityIfQualifying(
      db,
      order._id,
      order.email,
      order.customer_name,
      order.order_type,
      order.total
    );

    if (order.discount_code === BIRTHDAY_DISCOUNT_CODE) {
      await markBirthdayDiscountUsed(db, order.email);
      await markBrevoBirthdayDiscountUsed(order.email);
    } else if (order.gift_voucher_code) {
      await markGiftVoucherUsed(db, order.gift_voucher_code, order._id);
    } else if (order.referral_credit_ids?.length) {
      await markReferralCreditsUsed(db, order.referral_credit_ids, order._id);
    }

    await creditReferralForOrder(db, {
      email: order.email,
      orderType: order.order_type,
      total: order.total,
      orderId: order._id,
    });

    await notifyOrderPaid(order);
    await sendPurchaseConversionEvent({
      email: order.email,
      phone: order.phone,
      total: order.total,
      eventId: order.paystack_reference,
    });

    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("Webhook processing failed:", err);
    // Still 200 so Paystack doesn't hammer retries on our internal error;
    // this is logged for manual follow-up instead.
    return NextResponse.json({ received: true });
  }
}
