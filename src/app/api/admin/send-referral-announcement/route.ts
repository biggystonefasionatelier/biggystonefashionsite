import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { ensureReferralCode } from "@/lib/referral";
import { sendReferralProgramAnnouncementEmail } from "@/lib/brevo";

type SignupDoc = { email: string; name: string };

// Individual emails (not a single Brevo campaign, since each person's
// referral code differs) take longer than one request - a plain sequential
// loop over the full list risks hitting the default function timeout.
export const maxDuration = 60;
const CONCURRENCY = 5;

/**
 * One-off admin action: emails every existing signup the redesigned
 * referral program plus a Christmas Sale nudge, each with their own
 * referral code (generating one first for any older signup that predates
 * the referral program). Safe to re-run - it just re-sends the same
 * announcement, which is harmless if done again by mistake.
 */
export async function POST() {
  try {
    const db = await getDb();
    const signups = await db.collection<SignupDoc>("email_signups").find({}).toArray();

    let sent = 0;
    let failed = 0;
    let next = 0;
    async function worker() {
      while (next < signups.length) {
        const signup = signups[next++];
        try {
          const code = await ensureReferralCode(db, signup.email);
          await sendReferralProgramAnnouncementEmail({
            email: signup.email,
            name: signup.name,
            referralCode: code,
          });
          sent++;
        } catch (err) {
          console.error("Referral announcement failed for", signup.email, err);
          failed++;
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    return NextResponse.json({ total: signups.length, sent, failed });
  } catch (err) {
    console.error("Send referral announcement failed:", err);
    return NextResponse.json({ error: "Failed to send announcement" }, { status: 500 });
  }
}
