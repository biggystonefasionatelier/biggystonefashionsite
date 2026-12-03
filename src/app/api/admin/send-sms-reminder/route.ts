import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { ensureReferralCode } from "@/lib/referral";
import { sendSaleReminderSms } from "@/lib/brevo";

type SignupDoc = { email: string; name: string; phone?: string };

// SMS sends (one HTTP call to Brevo per recipient) over the full list could
// run long - same reasoning as the email reminder's maxDuration.
export const maxDuration = 60;
const CONCURRENCY = 5;

/**
 * Admin action: texts every existing signup the same days-left/invite-a-
 * friend reminder as sendSaleReminderEmail, but as a plain SMS to their
 * phone number instead. Costs real SMS credits per message - test with a
 * single {email} first before sending to everyone, same pattern as
 * /api/admin/send-referral-announcement.
 */
export async function POST(request: Request) {
  let targetEmail: string | undefined;
  try {
    const body = await request.json();
    if (typeof body?.email === "string" && body.email.trim()) {
      targetEmail = body.email.trim();
    }
  } catch {
    // No body (or invalid JSON) just means "send to everyone" - fine.
  }

  try {
    const db = await getDb();
    const signups = await db
      .collection<SignupDoc>("email_signups")
      .find(targetEmail ? { email: targetEmail } : {})
      .toArray();

    if (targetEmail && signups.length === 0) {
      return NextResponse.json({ error: "No signup found with that email" }, { status: 404 });
    }

    const withPhone = signups.filter((s) => s.phone && s.phone.trim());
    const skippedNoPhone = signups.length - withPhone.length;

    let sent = 0;
    let failed = 0;
    let next = 0;
    async function worker() {
      while (next < withPhone.length) {
        const signup = withPhone[next++];
        try {
          const code = await ensureReferralCode(db, signup.email);
          await sendSaleReminderSms({ phone: signup.phone!, name: signup.name, referralCode: code });
          sent++;
        } catch (err) {
          console.error("SMS reminder failed for", signup.email, err);
          failed++;
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    return NextResponse.json({ total: signups.length, sent, failed, skippedNoPhone });
  } catch (err) {
    console.error("Send SMS reminder failed:", err);
    return NextResponse.json({ error: "Failed to send SMS reminder" }, { status: 500 });
  }
}
