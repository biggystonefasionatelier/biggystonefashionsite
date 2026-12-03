import { NextResponse } from "next/server";

// Temporary diagnostic route - returns Brevo's raw SMS API response instead
// of swallowing it, to figure out why a send isn't arriving (missing SMS
// credits, unapproved sender, bad API key scope, etc.). Safe to delete once
// SMS sending is confirmed working - this is not meant to stay long-term.
export async function POST(request: Request) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "BREVO_API_KEY not set" }, { status: 500 });
  }

  let body: { phone?: string } = {};
  try {
    body = await request.json();
  } catch {
    // no body - fine, will error below on missing phone
  }
  if (!body.phone) {
    return NextResponse.json({ error: "Missing phone in request body" }, { status: 400 });
  }

  const trimmed = body.phone.trim();
  const recipient = trimmed.startsWith("0")
    ? `234${trimmed.slice(1)}`
    : trimmed.startsWith("+")
      ? trimmed.slice(1)
      : trimmed;

  const sender = process.env.BREVO_SMS_SENDER || "Biggystone";

  const res = await fetch("https://api.brevo.com/v3/transactionalSMS/send", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender,
      recipient,
      content: "Biggystone SMS test - please ignore.",
      type: "transactional",
    }),
  });

  const responseBody = await res.text();
  return NextResponse.json({
    sentTo: recipient,
    senderUsed: sender,
    brevoStatus: res.status,
    brevoBody: responseBody,
  });
}
