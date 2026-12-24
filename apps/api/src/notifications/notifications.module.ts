import { Module } from "@nestjs/common";
import { EmailService, EMAIL_DELIVERY } from "./email.service";

const emailDelivery = {
  async send(to: string, subject: string, text: string): Promise<void> {
    const endpoint = process.env.EMAIL_API_URL;
    const apiKey = process.env.EMAIL_API_KEY;
    if (!endpoint || !apiKey)
      throw new Error("Email delivery is not configured");
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && process.env.NODE_ENV === "production")
      throw new Error("Email delivery endpoint must use HTTPS in production");
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to, subject, text }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Email delivery failed");
  },
};

@Module({
  providers: [
    EmailService,
    { provide: EMAIL_DELIVERY, useValue: emailDelivery },
  ],
  exports: [EmailService],
})
export class NotificationsModule {}
