import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { randomBytes } from "node:crypto";
import { sendReferralCreditEmail } from "@/lib/brevo";

/**
 * Refer-a-friend rewards: every signup gets a personal code, permanently -
 * there's no expiry on the code itself or on credit earned through it, so
 * it's a standing "refer friends, anytime" program rather than a limited-time
 * push. A referrer earns REFERRAL_PERCENT of every retail order their
 * referred friend ever pays for - not a one-time bonus, so it keeps paying
 * out for as long as that friend keeps shopping (₦10,000 spent = ₦100,
 * ₦1,000 spent = ₦10, and so on every single time). Credits stack: a
 * referrer can accumulate many of these and spend as much of the total as
 * fits a single order, redeemed by typing their own code in as a discount
 * code at checkout - reusing the existing checkout field rather than a
 * separate "my rewards" page, since there are no customer accounts on this
 * site.
 */
export const REFERRAL_PERCENT = 1;
const CODE_PREFIX = "REF-";

export type ReferralCreditDoc = {
  _id: ObjectId;
  referrer_email: string;
  referred_email: string;
  amount: number;
  source_order_id: ObjectId | null;
  earned_at: Date;
  used: boolean;
  used_at: Date | null;
  used_order_id: ObjectId | null;
};

// 6 hex chars (24 bits, ~16.7M combinations) is plenty for this scale and
// keeps the shareable code/link short - collisions are still checked for
// below regardless.
function generateCode(): string {
  return CODE_PREFIX + randomBytes(3).toString("hex").toUpperCase();
}

/** Every signup should have one - generated once at signup time, but this
 * can also backfill an older record that predates the referral program. */
export async function ensureReferralCode(db: Db, email: string): Promise<string> {
  const existing = await db.collection("email_signups").findOne({ email });
  if (existing?.referral_code) return existing.referral_code;

  let code = generateCode();
  // Astronomically unlikely to collide (32 bits of randomness), but loop
  // just in case rather than trust that blindly.
  while (await db.collection("email_signups").findOne({ referral_code: code })) {
    code = generateCode();
  }

  await db.collection("email_signups").updateOne({ email }, { $set: { referral_code: code } });
  return code;
}

export type ReferralLinkResult =
  | { linked: true; referrerName: string; referrerEmail: string }
  | { linked: false };

/**
 * Called at signup time when someone arrives via ?ref=CODE. This just
 * records who referred them (permanently, on their own signup record) - it
 * does NOT pay out anything yet, since the reward is earned from this
 * person's actual purchases (see creditReferralForOrder), not from signing
 * up. Silently does nothing on any invalid input (unknown code,
 * self-referral) - a wrong referral code should never block someone from
 * signing up.
 */
export async function recordReferralIfValid(
  db: Db,
  referralCode: string,
  referredEmail: string
): Promise<ReferralLinkResult> {
  const code = referralCode.trim().toUpperCase();
  if (!code) return { linked: false };

  const referrer = await db.collection("email_signups").findOne({ referral_code: code });
  if (!referrer || referrer.email === referredEmail) return { linked: false };

  await db
    .collection("email_signups")
    .updateOne(
      { email: referredEmail, referred_by_code: { $exists: false } },
      { $set: { referred_by_code: code } }
    );

  return { linked: true, referrerName: referrer.name, referrerEmail: referrer.email };
}

export type ReferralCreditResult =
  | { credited: true; referrerName: string; referrerEmail: string; amount: number }
  | { credited: false };

/**
 * Called right after an order is marked paid (all three "order becomes
 * paid" paths: checkout/verify, the Paystack webhook, and the admin manual
 * mark-paid). If this customer was ever referred by someone, credits that
 * referrer REFERRAL_PERCENT of this order's total - every time, for every
 * retail order this customer ever places, not just their first. Each order
 * can only trigger this once since it only ever transitions to "paid" once
 * (enforced by the callers, before this is reached).
 */
export async function creditReferralForOrder(
  db: Db,
  params: { email: string; orderType: "retail" | "wholesale"; total: number; orderId: ObjectId }
): Promise<ReferralCreditResult> {
  if (params.orderType !== "retail") return { credited: false };

  const amount = Math.round((params.total * REFERRAL_PERCENT) / 100);
  if (amount <= 0) return { credited: false };

  const referred = await db
    .collection("email_signups")
    .findOne({ email: params.email, referred_by_code: { $exists: true } });
  if (!referred?.referred_by_code) return { credited: false };

  const referrer = await db.collection("email_signups").findOne({ referral_code: referred.referred_by_code });
  if (!referrer || referrer.email === params.email) return { credited: false };

  await db.collection<ReferralCreditDoc>("referral_credits").insertOne({
    referrer_email: referrer.email,
    referred_email: params.email,
    amount,
    source_order_id: params.orderId,
    earned_at: new Date(),
    used: false,
    used_at: null,
    used_order_id: null,
  } as ReferralCreditDoc);

  const balance = await getBalance(db, referrer.email);
  await sendReferralCreditEmail({
    email: referrer.email,
    name: referrer.name,
    referredName: referred.name,
    amount,
    balance,
    referralCode: referred.referred_by_code,
  });

  return { credited: true, referrerName: referrer.name, referrerEmail: referrer.email, amount };
}

export async function getAvailableCredits(db: Db, email: string): Promise<ReferralCreditDoc[]> {
  return db
    .collection<ReferralCreditDoc>("referral_credits")
    .find({ referrer_email: email, used: false })
    .sort({ earned_at: 1 })
    .toArray();
}

export async function getBalance(db: Db, email: string): Promise<number> {
  const credits = await getAvailableCredits(db, email);
  return credits.reduce((sum, c) => sum + c.amount, 0);
}

export type ReferralCodeEligibility =
  | { eligible: true; credits: ReferralCreditDoc[] }
  | { eligible: false; reason: "invalid_code" | "wrong_email" | "no_credit" };

export async function checkReferralCodeEligibility(
  db: Db,
  checkoutEmail: string,
  code: string
): Promise<ReferralCodeEligibility> {
  const owner = await db.collection("email_signups").findOne({ referral_code: code.trim().toUpperCase() });
  if (!owner) return { eligible: false, reason: "invalid_code" };
  // Matches by exact string, same as the birthday-discount check in
  // src/lib/discount.ts - emails aren't case-normalized at signup, so
  // this stays consistent with how that lookup already behaves.
  if (owner.email !== checkoutEmail.trim()) {
    return { eligible: false, reason: "wrong_email" };
  }

  const credits = await getAvailableCredits(db, owner.email);
  if (credits.length === 0) return { eligible: false, reason: "no_credit" };

  return { eligible: true, credits };
}

export function referralCodeIneligibilityMessage(
  reason: Exclude<ReferralCodeEligibility, { eligible: true }>["reason"]
): string {
  switch (reason) {
    case "invalid_code":
      return "That referral code isn't valid.";
    case "wrong_email":
      return "That referral code belongs to a different email address.";
    case "no_credit":
      return "You don't have any referral credit available right now - it may already be used up.";
  }
}

export async function markReferralCreditsUsed(
  db: Db,
  creditIds: string[],
  orderId: ObjectId
): Promise<void> {
  if (creditIds.length === 0) return;
  await db.collection("referral_credits").updateMany(
    { _id: { $in: creditIds.map((id) => new ObjectId(id)) }, used: false },
    { $set: { used: true, used_at: new Date(), used_order_id: orderId } }
  );
}
