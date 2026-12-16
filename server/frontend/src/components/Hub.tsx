// An area of the ERP-style screens that gathers several pages under pill tabs (MES and CPS hubs): a tab shows only for
// users with one of its menu keys, and the open tab is kept in the address (?tab= by default; the CPS uses ?page=
// because its pages keep their own ?tab=).
import React, { ReactNode } from 'react';
import { Redirect, useLocation } from 'react-router-dom';
import { Tabs } from './ui';
import { useQueryParam } from './common';
import { allowed } from './Shell';

export interface HubTab { key: string; label: string; icon: string; need: string | string[]; render: () => ReactNode }

export default function Hub({ user, tabs, param = 'tab' }: { user: any; tabs: HubTab[]; param?: string }) {
  const mine = tabs.filter((t) => allowed(user, t.need));
  const [tab, setTab] = useQueryParam(param, mine.length ? mine[0].key : '');
  const open = mine.find((t) => t.key === tab) || mine[0];
  if (!open) return null;
  return (
    <div className="mes-hub">
      {mine.length > 1 && <Tabs tabs={mine.map((t) => ({ key: t.key, label: t.label, icon: t.icon }))} active={open.key} onChange={setTab} />}
      <div className="mes-hub-body">{open.render()}</div>
    </div>
  );
}

/** a former address: the tab of its area now (its own query is kept) */
export function moved(to: string) {
  return function Moved() {
    const loc = useLocation();
    const [path, query] = to.split('?');
    const q = new URLSearchParams(query || '');
    new URLSearchParams(loc.search).forEach((v, k) => { if (!q.has(k)) q.set(k, v); });
    return <Redirect to={{ pathname: path, search: '?' + q.toString() }} />;
  };
}
