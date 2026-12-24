import { Inject, Injectable } from "@nestjs/common";

export const EMAIL_DELIVERY = Symbol("EMAIL_DELIVERY");
export interface EmailDelivery {
  send(to: string, subject: string, text: string): Promise<void>;
}

@Injectable()
export class EmailService {
  constructor(
    @Inject(EMAIL_DELIVERY) private readonly delivery: EmailDelivery,
  ) {}
  send(to: string, subject: string, text: string): Promise<void> {
    return this.delivery.send(to, subject, text);
  }
}
