// Farm map (land register view): the bird's-eye photo with every traced seed field, parcel and facility; GeoJSON export.
import React, { ReactElement, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import FarmMap, { MapInfo, Point, centroid, useMapInfo, useMapView } from '../components/FarmMap';
import { DataTable, Loading, PageTitle, Panel, Tabs } from '../components/ui';
import { downloadCsv } from '../components/kit';

const CROP_FILL: Record<string, string> = { rice: '#3fbf5f', wheat: '#f0c419' };
const PARCEL_FILL = '#3fa7b5';

/** a traced feature of the photo: a parcel, a facility or a settlement */
interface Feature { code: string; kind: string; name: string; land_use?: string | null; block_code?: string | null; area_ha: number; points: Point[] }
/** a traced seed field of the map (soil_no, crop, block_code, area_ha, ...) */
type MapFieldRow = MapInfo['fields'][number];
interface RegisterRow { key: string | number; code: string; kind: string; use: string | null | undefined; block: string | null | undefined; ha: number }

function Parcels({ items, selected, onSelect }: { items: Feature[]; selected: string | number | null; onSelect: (code: string) => void }): ReactElement {
  const { k } = useMapView();
  return <>{items.map((p) => {
    const [cx, cy] = centroid(p.points);
    const sel = selected === p.code;
    return (
      <g key={p.code} onClick={(e) => { e.stopPropagation(); onSelect(p.code); }} style={{ cursor: 'pointer' }}>
        <polygon points={p.points.map((q) => q.join(',')).join(' ')} fill={PARCEL_FILL} fillOpacity={sel ? 0.7 : 0.4}
          stroke={sel ? '#ffe066' : '#fff'} strokeWidth={(sel ? 3 : 1.2) * k}>
          <title>{p.code} · {p.land_use} · {p.area_ha} ha</title>
        </polygon>
        <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" className="lbl" style={{ fontSize: 11 * k }}>{p.code}</text>
      </g>
    );
  })}</>;
}

export default function FarmMapPage() {
  const info = useMapInfo();
  const [layer, setLayer] = useState('all');
  const [sel, setSel] = useState<string | number | null>(null);
  const parcels = useMemo<Feature[]>(() => (info ? (info.features as Feature[]).filter((f) => f.kind === 'parcel') : []), [info]);
  if (!info) return <Loading text="Loading the farm map..." />;
  const features = info.features as Feature[];
  const mapFields: MapFieldRow[] = info.fields;
  const facilities = features.filter((f) => f.kind !== 'parcel');
  const selField = mapFields.find((f) => f.id === sel);
  const selFeature = features.find((f) => f.code === sel);
  const showFields = layer === 'all' || layer === 'fields';
  const showParcels = layer === 'all' || layer === 'parcels';
  const rows = ([] as RegisterRow[]).concat(
    showFields ? mapFields.map((f) => ({ key: f.id, code: f.soil_no, kind: 'Seed field', use: f.crop === 'rice' ? 'Seed rice' : 'Seed wheat', block: f.block_code, ha: f.area_ha })) : [],
    showParcels ? parcels.map((p) => ({ key: p.code, code: p.code, kind: 'Parcel', use: p.land_use, block: p.block_code, ha: p.area_ha })) : [],
    layer === 'all' || layer === 'facilities' ? facilities.map((p) => ({ key: p.code, code: p.code, kind: p.kind, use: p.name, block: '', ha: p.area_ha })) : []
  );
  const total = rows.reduce((a, r) => a + (Number(r.ha) || 0), 0);
  return (
    <div>
      <PageTitle right={<span className="row"><span className="small muted">Photo {info.width} × {info.height} px · about {info.meters_per_unit} m per pixel · areas estimated from the photo</span>
        <Button className="btn" title="Seed fields, parcels and facilities as GeoJSON polygons" onClick={() => downloadCsv('/map/geojson?download=1', 'farm-map.geojson')}>GeoJSON</Button></span>}>
        Farm map
      </PageTitle>
      <Tabs tabs={[{ key: 'all', label: 'Everything' }, { key: 'fields', label: `Seed fields (${info.fields.length})` },
        { key: 'parcels', label: `Parcels (${parcels.length})` }, { key: 'facilities', label: `Facilities & settlements (${facilities.length})` }]}
      active={layer} onChange={setLayer} />
      <div className="grid g-side-r">
        <Panel>
          <FarmMap fields={showFields ? mapFields : []} selectedId={typeof sel === 'number' ? sel : null} onFieldClick={(f: MapFieldRow) => setSel(f.id)} onMapClick={() => setSel(null)}
            fillFor={(f: MapFieldRow) => CROP_FILL[f.crop]} labelFor={(f: MapFieldRow) => [f.soil_no, f.crop === 'rice' ? 'Seed rice' : 'Seed wheat']}
            featureLabels={layer !== 'fields'} showFeatures={layer !== 'fields'}
            legend={[{ color: CROP_FILL.rice, label: 'Seed rice' }, { color: CROP_FILL.wheat, label: 'Seed wheat' }, { color: PARCEL_FILL, label: 'Other cropland parcel' }]}>
            {showParcels && <Parcels items={parcels} selected={sel} onSelect={setSel} />}
          </FarmMap>
        </Panel>
        <div className="grid" style={{ alignContent: 'start' }}>
          <Panel title="Selection">
            {selField ? (
              <dl className="mm-dl"><dt>Field</dt><dd>{selField.soil_no}</dd><dt>Crop</dt><dd>{selField.crop}</dd>
                <dt>Block</dt><dd>{selField.block_code}</dd><dt>Area</dt><dd>{selField.area_ha} ha (estimated)</dd></dl>
            ) : selFeature ? (
              <dl className="mm-dl"><dt>Code</dt><dd>{selFeature.code}</dd><dt>Kind</dt><dd>{selFeature.kind}</dd>
                <dt>Name</dt><dd>{selFeature.name}</dd>{selFeature.land_use && <><dt>Land use</dt><dd>{selFeature.land_use}</dd></>}
                <dt>Area</dt><dd>{selFeature.area_ha} ha (estimated)</dd></dl>
            ) : <span className="small muted">Click a field or parcel on the map, or a row below.</span>}
          </Panel>
          <Panel title={`Land register · ${total.toFixed(1)} ha`}>
            <DataTable rows={rows} rowKey={(r) => r.key} onRowClick={(r) => setSel(r.key)} selectedKey={sel === null ? undefined : sel} maxHeight={460} columns={[
              { key: 'code', label: 'Code' }, { key: 'kind', label: 'Kind' }, { key: 'use', label: 'Use / name' },
              { key: 'ha', label: 'ha', align: 'right' }]} />
          </Panel>
        </div>
      </div>
    </div>
  );
}
