import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";

type ReferralCreditDoc = { referrer_email: string; amount: number; used: boolean };

/**
 * Total outstanding referral credit still owed across every referrer -
 * surfaced on the admin dashboard so Faith can keep an eye on it, since the
 * reward is now an uncapped 1% of every order a referred customer ever
 * places (see src/lib/referral.ts), not a one-time flat amount.
 */
export async function GET() {
  try {
    const db = await getDb();
    const unused = await db
      .collection<ReferralCreditDoc>("referral_credits")
      .find({ used: false })
      .toArray();

    const totalOutstanding = unused.reduce((sum, c) => sum + c.amount, 0);
    const referrersOwed = new Set(unused.map((c) => c.referrer_email)).size;

    return NextResponse.json({ totalOutstanding, referrersOwed });
  } catch (err) {
    console.error("Referral credits summary failed:", err);
    return NextResponse.json({ error: "Failed to load referral credit summary" }, { status: 500 });
  }
}
