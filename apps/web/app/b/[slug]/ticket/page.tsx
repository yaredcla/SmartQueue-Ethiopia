import { CustomerTicketPage } from "../../../components/customer-ticket";

// Previously issued registration links keep working with their fragment.
export default async function LegacyTicketPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <CustomerTicketPage reference={slug} />;
}
