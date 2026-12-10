import { NextResponse } from "next/server";

import {
  buildHubSpotConsentOptions,
  getRequestIpAddress,
  sendFallbackEmail,
  submitToHubSpot,
  verifyTurnstile,
} from "@/lib/integrations";
import { leadSchema } from "@/lib/schemas";
import { formErrors } from "@/lib/form-errors";
import { consultationHubSpotDestination, consultationHubSpotSubscriptionTypeId } from "@/lib/consultation-hubspot";

export async function POST(request: Request) {
  const payload = await request.json().catch(() => null);
  const parsed = leadSchema.safeParse(payload);

  if (!parsed.success) {
    return NextResponse.json(
      formErrors(parsed.error.issues),
      { status: 400 },
    );
  }

  const isHuman = await verifyTurnstile(parsed.data.turnstileToken);

  if (!isHuman) {
    return NextResponse.json({ error: "Bot verification failed." }, { status: 400 });
  }

  const emailLines = [
    `Context: ${parsed.data.context}`,
    `Name: ${parsed.data.name}`,
    `Company: ${parsed.data.company}`,
    `Email: ${parsed.data.email}`,
    `Phone: ${parsed.data.phone}`,
    `Service: ${parsed.data.serviceInterest}`,
    "",
    parsed.data.message,
  ];
  const [hubSpotSuccess, officialEmailSuccess] = await Promise.all([
    submitToHubSpot({
      ...(parsed.data.context === "consultation" ? consultationHubSpotDestination() : {}),
      fields: [
        { name: "firstname", value: parsed.data.name },
        { name: "company", value: parsed.data.company },
        { name: "email", value: parsed.data.email },
        { name: "phone", value: parsed.data.phone },
        { name: "service_interest", value: parsed.data.serviceInterest },
        { name: "message", value: parsed.data.message },
        { name: "lead_source", value: parsed.data.context },
      ],
      pageUri: new URL(parsed.data.context === "consultation" ? "/book-consultation" : "/contact", request.url).href,
      pageName: parsed.data.context === "consultation" ? "Book Consultation" : "Contact",
      hutk: parsed.data.hubspotTrackingCookie,
      ipAddress: getRequestIpAddress(request),
      legalConsentOptions: buildHubSpotConsentOptions(
        parsed.data.context === "consultation" ? consultationHubSpotSubscriptionTypeId() : undefined,
      ),
    }),
    sendFallbackEmail("Ideal Solutions website enquiry", emailLines, "info@idealsolutions.com.ng"),
  ]);

  if (!officialEmailSuccess) {
    console.error("Official enquiry email was not accepted by the email provider.");
  }

  if (!hubSpotSuccess && !officialEmailSuccess) {
    const delivered = await sendFallbackEmail("Ideal Solutions website lead", emailLines);
    if (!delivered) {
      return NextResponse.json({error:"Your enquiry could not be delivered. Please try again or contact us directly."},{status:503});
    }
  }

  return NextResponse.json({ ok: true });
}
