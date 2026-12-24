import { CustomerTicketPage } from "../../components/customer-ticket";

export default async function TicketPage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  const { reference } = await params;
  return <CustomerTicketPage reference={reference} />;
}
