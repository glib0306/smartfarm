// Variety layout: farm map with soil numbers and cultivar names. Drag a cultivar name onto another field to swap
// the two cultivars, or drag a cultivar from the legend list onto a field to assign it. Changes are saved to the DB.
import React, { useEffect, useState } from 'react';
import { api, post, put } from '../server/frontend/src/api';
import FarmMap, { MapField } from '../server/frontend/src/components/FarmMap';
import { Loading, PageTitle, Panel, notify, notifyError } from '../server/frontend/src/components/ui';

interface LayoutField extends MapField { soil_no: string; cultivar_id: number; cultivar_name: string; cultivar_color: string; area_ha: number }
interface Cultivar { id: number; name: string; color: string; crop: string; maturity_days: number; potential_yield: number }
type Drag = { type: 'field'; field: LayoutField } | { type: 'cultivar'; cultivar: Cultivar };

export default function VarietyLayout() {
  const [fields, setFields] = useState<LayoutField[] | null>(null);
  const [cultivars, setCultivars] = useState<Cultivar[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    api<LayoutField[]>('/farm/fields').then(setFields).catch(notifyError);
    api<Cultivar[]>('/farm/cultivars').then(setCultivars).catch(notifyError);
  }, []);
  if (!fields) return <Loading />;

  async function drop(target: LayoutField) {
    setHover(null);
    if (!drag) return;
    try {
      let r: { fields: LayoutField[] };
      if (drag.type === 'field') {
        if (drag.field.id === target.id) return;
        r = await post('/farm/layout/swap', { from_field: drag.field.id, to_field: target.id });
        notify(`Swapped cultivars of ${drag.field.soil_no} and ${target.soil_no}. Layout saved.`);
      } else {
        r = await put('/farm/fields/' + target.id + '/cultivar', { cultivar_id: drag.cultivar.id });
        notify(`${target.soil_no} is now planted with ${drag.cultivar.name}. Layout saved.`);
      }
      setFields(r.fields);
    } catch (e) { notifyError(e); } finally { setDrag(null); }
  }

  const areaBy: Record<number, number> = {};
  fields.forEach((f) => { areaBy[f.cultivar_id] = (areaBy[f.cultivar_id] || 0) + f.area_ha; });

  return (
    <div>
      <PageTitle>Variety layout plan</PageTitle>
      <div className="grid g-side-r">
        <Panel title="Farm map — drag a cultivar name onto another field">
          <FarmMap fields={fields} selectedId={hover}
            fillFor={(f) => f.cultivar_color}
            labelFor={(f) => [f.soil_no, f.cultivar_name]} showLabels={false}
            onFieldDragOver={(f) => setHover(f.id)}
            onFieldDrop={drop}
            legend={cultivars.map((c) => ({ color: c.color, label: c.name.replace(/ \(.*\)/, '') }))}
            renderFieldExtra={(f, shape, k) => (
              <foreignObject x={shape.cx - 26 * k} y={shape.cy - 9 * k} width={52 * k} height={18 * k}>
                <div draggable onDragStart={() => setDrag({ type: 'field', field: f })} onDragEnd={() => setHover(null)}
                  title={`${f.soil_no}: ${f.cultivar_name} — drag to another field to swap`} className="map-chip"
                  style={{ fontSize: 11 * k + 'px', borderRadius: 4 * k + 'px', lineHeight: 16 * k + 'px' }}>
                  {f.soil_no}
                </div>
              </foreignObject>
            )} />
        </Panel>
        <Panel title="Cultivars (drag onto a field)">
          {cultivars.map((c) => (
            <div key={c.id} draggable onDragStart={() => setDrag({ type: 'cultivar', cultivar: c })}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 6px', borderBottom: '1px solid var(--line)', cursor: 'grab' }}>
              <span style={{ width: 16, height: 16, borderRadius: 3, background: c.color, display: 'inline-block' }} />
              <span style={{ flex: 1 }}>{c.name}<div className="small muted">{c.crop} · {c.maturity_days} days · {c.potential_yield} t/ha</div></span>
              <span className="small">{(areaBy[c.id] || 0).toFixed(1)} ha</span>
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}
