// Equipment management: non-editable equipment table and equipment positions on the farm map.
import React, { useEffect, useState } from 'react';
import { api } from '../server/frontend/src/api';
import FarmMap, { MapField, MapMarker } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, PageTitle, Panel, StatusPill, notifyError } from '../server/frontend/src/components/ui';

interface EquipmentRow { id: number; designation: string; equipment_no: string; status: string; range_desc: string | null; reason: string | null; x: number; y: number }
interface EquipmentView { equipment: EquipmentRow[]; fields: MapField[] }

const EQ_COLORS: Record<string, string> = { operating: '#2f9e44', idle: '#e0a100', repair: '#d64545' };

export default function Equipment() {
  const [d, setD] = useState<EquipmentView | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => { api<EquipmentView>('/farm/equipment').then(setD).catch(notifyError); }, []);
  if (!d) return <Loading />;
  return (
    <div>
      <PageTitle>Equipment management</PageTitle>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)' }}>
        <Panel title={`Equipment (${d.equipment.length})`}>
          <DataTable<EquipmentRow> maxHeight={640} rowKey={(r) => r.id} rows={d.equipment} onRowClick={(r) => setSel(r.id)} selectedKey={sel === null ? undefined : sel} columns={[
            { key: 'designation', label: 'Designation' }, { key: 'equipment_no', label: 'No.' },
            { key: 'status', label: 'Operating status', render: (r) => <StatusPill status={r.status} /> },
            { key: 'range_desc', label: 'Range' }, { key: 'reason', label: 'Reason for not operating' }]} />
        </Panel>
        <Panel title="Equipment location">
          <FarmMap fields={d.fields} fillFor={() => '#cfe3c6'} fieldOpacity={0.25} labelFor={(f) => [f.soil_no]}
            legend={[{ color: EQ_COLORS.operating, label: 'Operating', shape: 'circle' }, { color: EQ_COLORS.idle, label: 'Idle', shape: 'circle' },
              { color: EQ_COLORS.repair, label: 'Under repair', shape: 'circle' }]}>
            {d.equipment.map((e) => (
              <MapMarker key={e.id} x={e.x} y={e.y} r={sel === e.id ? 10 : 7} color={EQ_COLORS[e.status]} stroke={sel === e.id ? '#13311e' : '#fff'}
                onClick={() => setSel(e.id)} title={`${e.designation} (${e.equipment_no}) — ${e.status}`} label={sel === e.id ? e.designation : undefined} />
            ))}
          </FarmMap>
        </Panel>
      </div>
    </div>
  );
}
