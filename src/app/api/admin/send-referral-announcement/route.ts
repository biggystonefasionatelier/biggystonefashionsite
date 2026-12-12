import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { ensureReferralCode } from "@/lib/referral";
import {
  sendReferralProgramAnnouncementEmail,
  sendSaleReminderEmail,
  sendHolidayThankYouEmail,
} from "@/lib/brevo";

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
 * announcement, which is harmless if done again by mistake. An optional
 * {email} in the body targets just that one signup instead of everyone -
 * e.g. to resend to someone after a fix, without spamming the whole list
 * again. {reminder: true} sends the short days-left/invite-a-friend
 * follow-up (sendSaleReminderEmail) instead of the full explainer.
 * {holiday: true} sends the sale-closed thank-you/Merry Christmas message
 * (sendHolidayThankYouEmail) instead.
 */
export async function POST(request: Request) {
  let targetEmail: string | undefined;
  let reminder = false;
  let holiday = false;
  try {
    const body = await request.json();
    if (typeof body?.email === "string" && body.email.trim()) {
      targetEmail = body.email.trim();
    }
    if (body?.reminder === true) {
      reminder = true;
    }
    if (body?.holiday === true) {
      holiday = true;
    }
  } catch {
    // No body (or invalid JSON) just means "send the full announcement to everyone" - fine.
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

    let sent = 0;
    let failed = 0;
    let next = 0;
    async function worker() {
      while (next < signups.length) {
        const signup = signups[next++];
        try {
          const code = await ensureReferralCode(db, signup.email);
          if (holiday) {
            await sendHolidayThankYouEmail({ email: signup.email, name: signup.name, referralCode: code });
          } else if (reminder) {
            await sendSaleReminderEmail({ email: signup.email, name: signup.name, referralCode: code });
          } else {
            await sendReferralProgramAnnouncementEmail({
              email: signup.email,
              name: signup.name,
              referralCode: code,
            });
          }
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
