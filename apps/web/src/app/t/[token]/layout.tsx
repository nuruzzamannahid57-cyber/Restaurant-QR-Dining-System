import type { ReactNode } from 'react';
import { GuestProvider } from '@/lib/guest';

export default async function GuestLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ token: string }>;
}): Promise<ReactNode> {
  const { token } = await params;
  return <GuestProvider tableToken={token}>{children}</GuestProvider>;
}
