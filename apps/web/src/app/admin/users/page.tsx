'use client';

import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';

interface StaffRow {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
}

/** Staff accounts. Creating and editing lives in the API; this is the read view. */
export default function AdminUsersPage(): ReactNode {
  const { t } = useI18n();
  const users = usePolledResource<StaffRow[]>(
    useCallback(async () => {
      const payload = await api<StaffRow[] | { data: StaffRow[] }>('/admin/users');
      return Array.isArray(payload) ? payload : payload.data;
    }, []),
  );

  return (
    <section className="card">
      <h2>{t('admin.users')}</h2>
      {users.error && <p className="error">{users.error.message}</p>}
      <table className="table-list">
        <thead>
          <tr>
            <th scope="col">{t('staff.email')}</th>
            <th scope="col">{t('admin.users')}</th>
            <th scope="col">{t('admin.settings')}</th>
          </tr>
        </thead>
        <tbody>
          {(users.data ?? []).map((user) => (
            <tr key={user.id}>
              <td>{user.email}</td>
              <td>{user.role}</td>
              <td>
                <span className={`badge ${user.isActive ? 'badge--ok' : 'badge--danger'}`}>
                  {user.isActive ? 'ACTIVE' : 'OFF'}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
