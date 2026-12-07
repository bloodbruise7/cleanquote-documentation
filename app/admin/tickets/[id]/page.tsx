import { notFound, redirect } from 'next/navigation';
import { uuid } from '@/lib/tickets';
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!uuid.test(id)) notFound();
  redirect('/admin?ticket=' + id);
}
