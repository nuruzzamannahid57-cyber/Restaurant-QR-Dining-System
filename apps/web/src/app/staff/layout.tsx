import type { ReactNode } from 'react';
import { StaffProvider } from '@/lib/staff';

export default function StaffLayout({ children }: { children: ReactNode }): ReactNode {
  return <StaffProvider>{children}</StaffProvider>;
}
