// Joint ratification of edits to data stored on earlier dates (entering person + manager).
import React, { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import { api, post } from '../server/frontend/src/api';
import { DataTable, Loading, PageTitle, Panel, notify, notifyError } from '../server/frontend/src/components/ui';

interface EditRequest {
  id: number; created_at: string; table_name: string; record_id: number; payload: string; requested_by_name: string; owner_name: string;
  owner_id: number; owner_approved: boolean | number; manager_approved: boolean | number;
}

export default function EditRequests({ user }: { user: any }) {
  const [rows, setRows] = useState<EditRequest[] | null>(null);
  const load = () => api<EditRequest[]>('/edit-requests').then(setRows).catch(notifyError);
  useEffect(() => { load(); }, []);
  async function act(r: EditRequest, what: 'approve' | 'reject') {
    try {
      const res = await post<{ status: string }>('/edit-requests/' + r.id + '/' + what);
      notify(what === 'reject' ? 'Request rejected' : res.status === 'applied' ? 'Both parties ratified: change applied.' : 'Ratified. Waiting for the other party.');
      load();
    } catch (e) { notifyError(e); }
  }
  if (!rows) return <Loading />;
  return (
    <div>
      <PageTitle>Ratification of data edits</PageTitle>
      <div className="info-box">Only data stored today can be edited directly. Changes to earlier data need joint ratification by the person who entered it and a manager.</div>
      <Panel>
        <DataTable<EditRequest> rowKey={(r) => r.id} rows={rows} empty="No pending requests" columns={[
          { key: 'created_at', label: 'Requested' }, { key: 'table_name', label: 'Data' }, { key: 'record_id', label: 'Record' },
          { key: 'payload', label: 'Change', render: (r) => <code>{r.payload}</code> },
          { key: 'requested_by_name', label: 'Requested by' }, { key: 'owner_name', label: 'Entered by' },
          { key: 'owner_approved', label: 'Owner', render: (r) => (r.owner_approved ? '✔' : '…') },
          { key: 'manager_approved', label: 'Manager', render: (r) => (r.manager_approved ? '✔' : '…') },
          { key: 'a', label: '', render: (r) => {
            const canOwner = r.owner_id === user.id && !r.owner_approved;
            const canMgr = (user.role === 'manager' || user.role === 'admin') && r.owner_id !== user.id && !r.manager_approved;
            return (
              <span className="row" style={{ flexWrap: 'nowrap' }}>
                <Button className="btn btn-primary" variant="contained" color="primary" disabled={!canOwner && !canMgr} onClick={() => act(r, 'approve')}>Ratify</Button>
                <Button className="btn btn-danger" color="error" onClick={() => act(r, 'reject')}>Reject</Button>
              </span>
            );
          } }]} />
      </Panel>
    </div>
  );
}
