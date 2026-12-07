import { redirect } from 'next/navigation';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ conversationId?: string }>;
}) {
  const { conversationId } = await searchParams;
  redirect(
    typeof conversationId === 'string'
      ? '/support?conversation=' + encodeURIComponent(conversationId)
      : '/support',
  );
}
